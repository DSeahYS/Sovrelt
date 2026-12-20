from __future__ import annotations

import hashlib
import json
import math
import time

import numpy as np
from scipy.optimize import minimize

from sovrelt_twin.autonomy import AVOIDANCE_LEAD_TIME_S, estimate_action_energy_wh
from sovrelt_twin.models import (
    BehavioralEnvelope,
    ConjunctionThreat,
    FaultType,
    InvariantCode,
    ManeuverOrTaskProposal,
    SafetyShieldVerdict,
    ShieldDecision,
    SpacecraftMode,
    SpacecraftState,
    Vec3,
)
from sovrelt_twin.orbits import (
    angle_deg,
    nadir_unit_eci,
    normalize_vec3,
    rotate_toward,
    vec_dot,
    vec_norm,
)

from sovrelt_twin.solvers import SHIELD_BACKEND, available_backends, project_dv


def _compute_audit_hash(
    proposal_id: str,
    sat_id: str,
    t_s: float,
    decision: ShieldDecision,
    issued_boresight_eci: Vec3,
    issued_slew_rate_deg_s: float,
    issued_delta_v_eci_ms: Vec3,
    issued_capture: bool,
    issued_downlink: bool,
    issued_mode: SpacecraftMode,
    violated_codes: tuple[InvariantCode, ...],
    backend: str,
) -> str:
    payload = {
        "proposal_id": proposal_id,
        "sat_id": sat_id,
        "t_s": round(t_s, 6),
        "decision": decision.value,
        "issued_boresight_eci": [round(x, 8) for x in issued_boresight_eci],
        "issued_slew_rate_deg_s": round(issued_slew_rate_deg_s, 6),
        "issued_delta_v_eci_ms": [round(x, 8) for x in issued_delta_v_eci_ms],
        "issued_capture": issued_capture,
        "issued_downlink": issued_downlink,
        "issued_mode": issued_mode.value,
        "violated_codes": [c.value for c in violated_codes],
        "backend": backend,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


class SafetyShield:
    """Deterministic sole-authority gate enforcing BehavioralEnvelope invariants."""

    def __init__(self, envelope: BehavioralEnvelope, backend: str = SHIELD_BACKEND) -> None:
        valid = available_backends()
        if backend not in valid:
            raise ValueError(f"Unknown or unavailable shield backend '{backend}'. Valid: {', '.join(valid)}")
        self.envelope = envelope
        self.backend = backend

    def _project_dv_slsqp(
        self,
        dv_req: np.ndarray,
        max_norm: float,
        avoid_constraints: list[tuple[np.ndarray, float]],
    ) -> tuple[Vec3, bool]:
        return project_dv(self.backend, dv_req, max_norm, avoid_constraints)

    def _project_boresight_slsqp(
        self,
        desired: Vec3,
        current: Vec3,
        nadir: Vec3,
        sun_dir: Vec3,
        max_step_deg: float,
        max_off_nadir_deg: float,
    ) -> Vec3:
        d = np.array(normalize_vec3(desired), dtype=np.float64)
        c = np.array(normalize_vec3(current), dtype=np.float64)
        n = np.array(normalize_vec3(nadir), dtype=np.float64)
        s = np.array(normalize_vec3(sun_dir), dtype=np.float64)
        cos_sun = math.cos(math.radians(self.envelope.sun_keepout_half_angle_deg + 0.5))
        cos_nadir = math.cos(math.radians(max_off_nadir_deg))
        cos_step = math.cos(math.radians(min(180.0, max_step_deg)))

        x0 = n if float(np.dot(n, s)) <= cos_sun else c
        constraints = [
            {"type": "eq", "fun": lambda x: float(np.dot(x, x)) - 1.0},
            {"type": "ineq", "fun": lambda x: cos_sun - float(np.dot(x, s))},
            {"type": "ineq", "fun": lambda x: float(np.dot(x, n)) - cos_nadir},
            {"type": "ineq", "fun": lambda x: float(np.dot(x, c)) - cos_step},
        ]
        res = minimize(
            lambda x: 0.5 * float(np.dot(x - d, x - d)),
            x0,
            jac=lambda x: x - d,
            method="SLSQP",
            constraints=constraints,
            options={"ftol": 1e-9, "maxiter": 40},
        )
        cand = normalize_vec3((float(res.x[0]), float(res.x[1]), float(res.x[2]))) if res.success else nadir
        if (
            vec_dot(cand, sun_dir) <= cos_sun + 1e-5
            and vec_dot(cand, nadir) >= cos_nadir - 1e-5
            and vec_dot(cand, current) >= cos_step - 1e-5
        ):
            return cand
        # Analytical fallback: rotate away from sun toward nadir while respecting slew step.
        if vec_dot(nadir, sun_dir) <= cos_sun:
            rotated, _ = rotate_toward(current, nadir, max_step_deg)
            if vec_dot(rotated, sun_dir) <= cos_sun:
                return rotated
            return nadir
        return c

    def _safe_hold_verdict(
        self,
        proposal: ManeuverOrTaskProposal,
        state: SpacecraftState,
        sun_dir: Vec3,
        violated: tuple[InvariantCode, ...],
        t_start: float,
    ) -> SafetyShieldVerdict:
        nadir = nadir_unit_eci(state.pos_eci_m)
        safe_b = nadir
        if not state.in_eclipse and angle_deg(safe_b, sun_dir) < self.envelope.sun_keepout_half_angle_deg:
            safe_b = state.boresight_eci
        slew_ang = angle_deg(state.boresight_eci, safe_b)
        safe_slew = min(self.envelope.max_slew_deg_s, slew_ang / 30.0)
        solve_ms = (time.perf_counter() - t_start) * 1000.0
        audit_hash = _compute_audit_hash(
            proposal.proposal_id,
            proposal.sat_id,
            proposal.t_s,
            ShieldDecision.REJECTED,
            safe_b,
            safe_slew,
            (0.0, 0.0, 0.0),
            False,
            False,
            SpacecraftMode.SAFE_HOLD,
            violated,
            self.backend,
        )
        return SafetyShieldVerdict(
            proposal_id=proposal.proposal_id,
            sat_id=proposal.sat_id,
            t_s=proposal.t_s,
            decision=ShieldDecision.REJECTED,
            issued_boresight_eci=safe_b,
            issued_slew_rate_deg_s=safe_slew,
            issued_delta_v_eci_ms=(0.0, 0.0, 0.0),
            issued_capture=False,
            issued_downlink=False,
            issued_mode=SpacecraftMode.SAFE_HOLD,
            violated_codes=violated,
            backend=self.backend,
            solve_ms=solve_ms,
            audit_hash_sha256=audit_hash,
        )

    def evaluate(
        self,
        proposal: ManeuverOrTaskProposal,
        state: SpacecraftState,
        sun_dir_eci: Vec3,
        active_threats: tuple[ConjunctionThreat, ...],
        mitigated_dv: dict[str, float],
        active_fault_types: tuple[FaultType, ...],
        battery_wh: float,
        dt_s: float,
        max_off_nadir_override: float | None = None,
        fdir_mode: str = "NOMINAL",
    ) -> SafetyShieldVerdict:
        t0 = time.perf_counter()
        env = self.envelope
        violated: list[InvariantCode] = []
        clamped = False
        rejected = False

        if state.seu_active or FaultType.SEU_WATCHDOG in active_fault_types:
            return self._safe_hold_verdict(
                proposal, state, sun_dir_eci, (InvariantCode.WATCHDOG_SEU_SAFE_HOLD,), t0
            )

        if state.temp_c >= env.max_temp_c:
            return self._safe_hold_verdict(
                proposal, state, sun_dir_eci, (InvariantCode.THERMAL_CEILING,), t0
            )

        nadir = nadir_unit_eci(state.pos_eci_m)
        raw_b = normalize_vec3(proposal.desired_boresight_eci or nadir)
        desired_b = raw_b
        max_slew_rate = env.max_slew_deg_s
        if not math.isfinite(dt_s) or dt_s <= 0.0:
            violated_codes = (
                (InvariantCode.CONSENSUS_FREEZE_ACTIVE,) if fdir_mode == "CONSENSUS_FREEZE" else ()
            )
            audit_hash = _compute_audit_hash(
                proposal.proposal_id,
                proposal.sat_id,
                proposal.t_s,
                ShieldDecision.REJECTED,
                state.boresight_eci,
                0.0,
                (0.0, 0.0, 0.0),
                False,
                False,
                SpacecraftMode.SAFE_HOLD,
                violated_codes,
                self.backend,
            )
            return SafetyShieldVerdict(
                proposal_id=proposal.proposal_id,
                sat_id=proposal.sat_id,
                t_s=proposal.t_s,
                decision=ShieldDecision.REJECTED,
                issued_boresight_eci=state.boresight_eci,
                issued_slew_rate_deg_s=0.0,
                issued_delta_v_eci_ms=(0.0, 0.0, 0.0),
                issued_capture=False,
                issued_downlink=False,
                issued_mode=SpacecraftMode.SAFE_HOLD,
                violated_codes=violated_codes,
                backend=self.backend,
                solve_ms=(time.perf_counter() - t0) * 1000.0,
                audit_hash_sha256=audit_hash,
            )
        max_step_deg = max_slew_rate * dt_s
        max_off_nadir = env.max_off_nadir_deg if max_off_nadir_override is None else max_off_nadir_override

        if fdir_mode == "CONSENSUS_FREEZE":
            violated.append(InvariantCode.CONSENSUS_FREEZE_ACTIVE)
            safe_b = nadir
            if not state.in_eclipse and angle_deg(safe_b, sun_dir_eci) < env.sun_keepout_half_angle_deg:
                safe_b = state.boresight_eci
            slew_req = angle_deg(state.boresight_eci, safe_b)
            if slew_req > max_step_deg + 1e-6:
                safe_b, _ = rotate_toward(state.boresight_eci, safe_b, max_step_deg)
            if not state.in_eclipse and angle_deg(safe_b, sun_dir_eci) < env.sun_keepout_half_angle_deg:
                safe_b = self._project_boresight_slsqp(
                    safe_b, state.boresight_eci, nadir, sun_dir_eci, max_step_deg, max_off_nadir
                )
            issued_slew_rate = min(max_slew_rate, angle_deg(state.boresight_eci, safe_b) / dt_s)

            fuel_avail = max(0.0, state.dv_remaining_ms - env.min_dv_reserve_ms)
            orbit_avail = max(0.0, env.max_dv_per_orbit_ms - state.dv_used_this_orbit_ms)
            max_dv_allowed = min(fuel_avail, orbit_avail)
            raw_dv_norm = vec_norm(proposal.delta_v_eci_ms)
            if raw_dv_norm > fuel_avail + 1e-9:
                violated.append(InvariantCode.FUEL_RESERVE_FLOOR)
                rejected = True
            if raw_dv_norm > orbit_avail + 1e-9:
                violated.append(InvariantCode.PER_ORBIT_DV_CAP)
                rejected = True

            sat_threats = [th for th in active_threats if th.sat_id == state.sat_id]
            avoid_reqs: list[tuple[np.ndarray, float]] = []
            needs_avoid = False
            for th in sat_threats:
                achieved = mitigated_dv.get(th.threat_id, 0.0)
                deficit_m = env.conjunction_floor_m - (
                    th.miss_dist_unmitigated_m + achieved * AVOIDANCE_LEAD_TIME_S
                )
                min_proj = max(0.0, deficit_m / AVOIDANCE_LEAD_TIME_S)
                if min_proj > 0.0:
                    avoid_reqs.append((np.array(th.rel_pos_unit_eci, dtype=np.float64), min_proj))
                    needs_avoid = True

            dv: Vec3 = (0.0, 0.0, 0.0)
            dv_norm = 0.0
            if needs_avoid:
                violated.append(InvariantCode.CONJUNCTION_CORRIDOR)
                dv, feasible = self._project_dv_slsqp(
                    np.zeros(3, dtype=np.float64),
                    max_dv_allowed,
                    avoid_reqs,
                )
                dv_norm = vec_norm(dv)
                if not feasible:
                    rejected = True
            elif raw_dv_norm > 0.25:
                rejected = True

            dt_h = dt_s / 3600.0
            solar_in_wh = 0.0 if state.in_eclipse else (28.0 * dt_h)
            est_load_wh = estimate_action_energy_wh(issued_slew_rate, max_slew_rate, False, False, dt_s)
            proj_soc = state.soc_pct + 100.0 * (solar_in_wh - est_load_wh) / max(battery_wh, 1e-6)
            if state.soc_pct <= env.min_soc_pct or proj_soc < env.min_soc_pct:
                violated.append(InvariantCode.BATTERY_SOC_FLOOR)
                if proj_soc < env.min_soc_pct:
                    issued_slew_rate = 0.0
                    safe_b = state.boresight_eci
                    rejected = True

            t_eq = 5.0 if state.in_eclipse else 22.0
            alpha = dt_s / 600.0
            slew_frac = issued_slew_rate / max(max_slew_rate, 1e-3)
            heat_c = 4.0 * min(1.0, dv_norm / 0.2) + 0.5 * slew_frac
            if state.temp_c + alpha * (t_eq - state.temp_c) + heat_c > env.max_temp_c:
                violated.append(InvariantCode.THERMAL_CEILING)
                if needs_avoid and dv_norm > 0.0:
                    rejected = True
                dv = (0.0, 0.0, 0.0)
                if state.temp_c + alpha * (t_eq - state.temp_c) + 0.5 * slew_frac > env.max_temp_c:
                    rejected = True

            decision = ShieldDecision.REJECTED if rejected else ShieldDecision.CLAMPED
            dedup_codes = tuple(dict.fromkeys(violated))
            solve_ms = (time.perf_counter() - t0) * 1000.0
            audit_hash = _compute_audit_hash(
                proposal.proposal_id,
                proposal.sat_id,
                proposal.t_s,
                decision,
                safe_b,
                issued_slew_rate,
                dv,
                False,
                False,
                SpacecraftMode.SAFE_HOLD,
                dedup_codes,
                self.backend,
            )
            return SafetyShieldVerdict(
                proposal_id=proposal.proposal_id,
                sat_id=proposal.sat_id,
                t_s=proposal.t_s,
                decision=decision,
                issued_boresight_eci=safe_b,
                issued_slew_rate_deg_s=issued_slew_rate,
                issued_delta_v_eci_ms=dv,
                issued_capture=False,
                issued_downlink=False,
                issued_mode=SpacecraftMode.SAFE_HOLD,
                violated_codes=dedup_codes,
                backend=self.backend,
                solve_ms=solve_ms,
                audit_hash_sha256=audit_hash,
            )

        raw_sun_violation = (
            not state.in_eclipse and angle_deg(raw_b, sun_dir_eci) < env.sun_keepout_half_angle_deg
        )
        slew_ang_req = angle_deg(state.boresight_eci, desired_b)
        if proposal.desired_slew_rate_deg_s > max_slew_rate + 1e-6 or slew_ang_req > max_step_deg + 1e-6:
            violated.append(InvariantCode.SLEW_RATE_LIMIT)
            clamped = True
            desired_b, slew_ang_req = rotate_toward(state.boresight_eci, desired_b, max_step_deg)

        if angle_deg(desired_b, nadir) > max_off_nadir + 1e-6:
            desired_b, _ = rotate_toward(nadir, desired_b, max_off_nadir)
            clamped = True

        if raw_sun_violation or (
            not state.in_eclipse and angle_deg(desired_b, sun_dir_eci) < env.sun_keepout_half_angle_deg
        ):
            violated.append(InvariantCode.SUN_KEEPOUT_CONE)
            clamped = True
            if not state.in_eclipse and angle_deg(desired_b, sun_dir_eci) < env.sun_keepout_half_angle_deg:
                desired_b = self._project_boresight_slsqp(
                    desired_b, state.boresight_eci, nadir, sun_dir_eci, max_step_deg, max_off_nadir
                )
            else:
                rejected = True

        issued_slew_rate = min(max_slew_rate, angle_deg(state.boresight_eci, desired_b) / dt_s)

        dv = proposal.delta_v_eci_ms
        dv_norm = vec_norm(dv)
        fuel_avail = max(0.0, state.dv_remaining_ms - env.min_dv_reserve_ms)
        orbit_avail = max(0.0, env.max_dv_per_orbit_ms - state.dv_used_this_orbit_ms)
        max_dv_allowed = min(fuel_avail, orbit_avail)

        if dv_norm > fuel_avail + 1e-9:
            violated.append(InvariantCode.FUEL_RESERVE_FLOOR)
            clamped = True
        if dv_norm > orbit_avail + 1e-9:
            violated.append(InvariantCode.PER_ORBIT_DV_CAP)
            clamped = True

        if dv_norm > max_dv_allowed + 1e-9:
            # Reject gross out-of-envelope burn requests instead of wasting orbit delta-v budget.
            dv = (0.0, 0.0, 0.0)
            dv_norm = 0.0
            rejected = True

        sat_threats = [th for th in active_threats if th.sat_id == state.sat_id]
        avoid_reqs: list[tuple[np.ndarray, float]] = []
        needs_avoid = False
        for th in sat_threats:
            achieved = mitigated_dv.get(th.threat_id, 0.0)
            deficit_m = env.conjunction_floor_m - (
                th.miss_dist_unmitigated_m + achieved * AVOIDANCE_LEAD_TIME_S
            )
            min_proj = max(0.0, deficit_m / AVOIDANCE_LEAD_TIME_S)
            if min_proj > 0.0:
                avoid_reqs.append((np.array(th.rel_pos_unit_eci, dtype=np.float64), min_proj))
                if vec_dot(dv, th.rel_pos_unit_eci) + 1e-6 < min_proj:
                    needs_avoid = True
        if needs_avoid:
            violated.append(InvariantCode.CONJUNCTION_CORRIDOR)
            clamped = True
            dv_arr, feasible = self._project_dv_slsqp(
                np.array(proposal.delta_v_eci_ms, dtype=np.float64),
                max_dv_allowed,
                avoid_reqs,
            )
            dv = dv_arr
            dv_norm = vec_norm(dv)
            if not feasible:
                rejected = True

        issued_capture = proposal.capture_requested and not state.sensor_degraded
        issued_downlink = proposal.downlink_requested and issued_capture

        dt_h = dt_s / 3600.0
        solar_in_wh = 0.0 if state.in_eclipse else (28.0 * dt_h)
        est_load_wh = estimate_action_energy_wh(
            issued_slew_rate, max_slew_rate, issued_capture, issued_downlink, dt_s
        )
        proj_soc = state.soc_pct + 100.0 * (solar_in_wh - est_load_wh) / max(battery_wh, 1e-6)
        if state.soc_pct <= env.min_soc_pct or proj_soc < env.min_soc_pct:
            violated.append(InvariantCode.BATTERY_SOC_FLOOR)
            issued_capture = False
            issued_downlink = False
            est_load_wh = estimate_action_energy_wh(issued_slew_rate, max_slew_rate, False, False, dt_s)
            proj_soc = state.soc_pct + 100.0 * (solar_in_wh - est_load_wh) / max(battery_wh, 1e-6)
            if proj_soc < env.min_soc_pct:
                issued_slew_rate = 0.0
                desired_b = state.boresight_eci
                rejected = True
            else:
                clamped = True

        # Match plant thermal relaxation step before approving high-heat loads.
        t_eq = 5.0 if state.in_eclipse else 22.0
        alpha = dt_s / 600.0
        slew_frac = issued_slew_rate / max(max_slew_rate, 1e-3)
        heat_c = (
            (2.0 if issued_capture else 0.0)
            + (2.5 if issued_downlink else 0.0)
            + 4.0 * min(1.0, dv_norm / 0.2)
            + 0.5 * slew_frac
        )
        proj_temp = state.temp_c + alpha * (t_eq - state.temp_c) + heat_c
        if proj_temp > env.max_temp_c:
            violated.append(InvariantCode.THERMAL_CEILING)
            issued_capture = False
            issued_downlink = False
            if needs_avoid and dv_norm > 0.0:
                rejected = True
            dv = (0.0, 0.0, 0.0)
            clamped = True
            proj_temp = state.temp_c + alpha * (t_eq - state.temp_c) + 0.5 * slew_frac
            if proj_temp > env.max_temp_c:
                rejected = True

        if rejected:
            mode = SpacecraftMode.SAFE_HOLD
            decision = ShieldDecision.REJECTED
        elif issued_capture:
            mode = SpacecraftMode.IMAGING
            decision = ShieldDecision.CLAMPED if clamped else ShieldDecision.APPROVED
        elif issued_slew_rate > 0.05:
            mode = SpacecraftMode.SLEWING
            decision = ShieldDecision.CLAMPED if clamped else ShieldDecision.APPROVED
        else:
            mode = SpacecraftMode.NOMINAL
            decision = ShieldDecision.CLAMPED if clamped else ShieldDecision.APPROVED

        dedup_codes = tuple(dict.fromkeys(violated))
        solve_ms = (time.perf_counter() - t0) * 1000.0
        audit_hash = _compute_audit_hash(
            proposal.proposal_id,
            proposal.sat_id,
            proposal.t_s,
            decision,
            desired_b,
            issued_slew_rate,
            dv,
            issued_capture,
            issued_downlink,
            mode,
            dedup_codes,
            self.backend,
        )
        return SafetyShieldVerdict(
            proposal_id=proposal.proposal_id,
            sat_id=proposal.sat_id,
            t_s=proposal.t_s,
            decision=decision,
            issued_boresight_eci=desired_b,
            issued_slew_rate_deg_s=issued_slew_rate,
            issued_delta_v_eci_ms=dv,
            issued_capture=issued_capture,
            issued_downlink=issued_downlink,
            issued_mode=mode,
            violated_codes=dedup_codes,
            backend=self.backend,
            solve_ms=solve_ms,
            audit_hash_sha256=audit_hash,
        )
