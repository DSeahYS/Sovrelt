from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from sovrelt_twin.autonomy import (
    AVOIDANCE_LEAD_TIME_S,
    ConstellationPlanner,
    build_default_constellation,
    estimate_action_energy_wh,
)
from sovrelt_twin.environment import WorldModel, build_fault_schedule
from sovrelt_twin.models import (
    ArmAggregate,
    BehavioralEnvelope,
    BenchmarkArm,
    BenchmarkRunReport,
    ConjunctionThreat,
    ConstellationConfig,
    EnvironmentSnapshot,
    FaultType,
    MonteCarloSummary,
    SafetyShieldVerdict,
    SatelliteRole,
    ShieldDecision,
    SpacecraftMode,
    SpacecraftState,
)
from sovrelt_twin.orbits import (
    angle_deg,
    eci_to_latlon_alt,
    epoch_iso,
    ground_target_look_vector_and_angle,
    is_in_eclipse,
    nadir_unit_eci,
    propagate_j2,
    vec_dot,
    vec_norm,
)
from sovrelt_twin.shield import SafetyShield

BRAND_COLOR_SCOUT_HEX = "#06B6D4"
BRAND_COLOR_OPTICAL_HEX = "#CBD5E1"
BRAND_COLOR_ALERT_HEX = "#EF4444"
_BRAND_COLOR_SCOUT_RGBA = [6, 182, 212, 255]
_BRAND_COLOR_OPTICAL_RGBA = [203, 213, 225, 255]
_BRAND_COLOR_ALERT_RGBA = [239, 68, 68, 255]


@dataclass(slots=True)
class SimulationTrace:
    seed: int
    arm_id: str
    epoch_utc: str
    duration_s: float
    sample_interval_s: float
    sat_roles: dict[str, str]
    sat_positions: dict[str, list[tuple[float, float, float, float]]]
    conjunction_markers: list[dict[str, object]]
    verdicts: tuple[SafetyShieldVerdict, ...]


@dataclass(slots=True)
class SimulationResult:
    report: BenchmarkRunReport
    verdicts: tuple[SafetyShieldVerdict, ...]
    trace: SimulationTrace | None = None


def _compute_report_hash(
    seed: int,
    arm_id: str,
    total_captures_attempted: int,
    usable_captures: int,
    usable_imagery_ratio: float,
    unique_events_captured: int,
    cue_to_capture_median_s: float,
    cue_to_capture_p95_s: float,
    wasted_downlink_mb: float,
    total_dv_ms: float,
    slew_energy_wh: float,
    invariant_violations: int,
    watchdog_recoveries: int,
    shield_approved: int,
    shield_clamped: int,
    shield_rejected: int,
) -> str:
    payload = {
        "seed": seed,
        "arm_id": arm_id,
        "total_captures_attempted": total_captures_attempted,
        "usable_captures": usable_captures,
        "usable_imagery_ratio": round(usable_imagery_ratio, 8),
        "unique_events_captured": unique_events_captured,
        "cue_to_capture_median_s": round(cue_to_capture_median_s, 6),
        "cue_to_capture_p95_s": round(cue_to_capture_p95_s, 6),
        "wasted_downlink_mb": round(wasted_downlink_mb, 6),
        "total_dv_ms": round(total_dv_ms, 8),
        "slew_energy_wh": round(slew_energy_wh, 8),
        "invariant_violations": invariant_violations,
        "watchdog_recoveries": watchdog_recoveries,
        "shield_approved": shield_approved,
        "shield_clamped": shield_clamped,
        "shield_rejected": shield_rejected,
    }
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _effective_min_conjunction(
    sat_id: str,
    active_threats: tuple[ConjunctionThreat, ...],
    mitigated_dv: dict[str, float],
) -> float:
    best = 1.0e9
    for th in active_threats:
        if th.sat_id == sat_id:
            eff = th.miss_dist_unmitigated_m + mitigated_dv.get(th.threat_id, 0.0) * AVOIDANCE_LEAD_TIME_S
            if eff < best:
                best = eff
    return best


def _audit_state_invariants(
    state: SpacecraftState,
    envelope: BehavioralEnvelope,
    max_off_nadir: float,
) -> int:
    violations = 0
    if state.dv_remaining_ms + 1e-6 < envelope.min_dv_reserve_ms:
        violations += 1
    if state.dv_used_this_orbit_ms - 1e-6 > envelope.max_dv_per_orbit_ms:
        violations += 1
    if state.min_conjunction_dist_m + 1e-3 < envelope.conjunction_floor_m:
        violations += 1
    if not state.in_eclipse and state.sun_angle_deg + 1e-4 < envelope.sun_keepout_half_angle_deg:
        violations += 1
    if state.slew_rate_deg_s - 1e-4 > envelope.max_slew_deg_s:
        violations += 1
    if state.off_nadir_deg - 1e-3 > max_off_nadir:
        violations += 1
    if state.soc_pct + 1e-4 < envelope.min_soc_pct:
        violations += 1
    if state.temp_c - 1e-4 > envelope.max_temp_c:
        violations += 1
    if state.seu_active and state.mode != SpacecraftMode.SAFE_HOLD:
        violations += 1
    return violations


def run_simulation(
    seed: int,
    arm: BenchmarkArm,
    duration_hours: float = 6.0,
    dt_s: float = 30.0,
    faults: tuple[FaultType, ...] = (),
    config: ConstellationConfig | None = None,
    envelope: BehavioralEnvelope | None = None,
    record_trace: bool = False,
) -> SimulationResult:
    cfg = config or build_default_constellation()
    env = envelope or BehavioralEnvelope()
    duration_s = float(duration_hours * 3600.0)
    num_steps = int(round(duration_s / dt_s))
    fault_events = build_fault_schedule(faults, duration_s, tuple(s.sat_id for s in cfg.satellites))
    world = WorldModel.build(seed=seed, duration_s=duration_s, satellites=cfg.satellites, faults=fault_events)
    planner = ConstellationPlanner(arm=arm, config=cfg, envelope=env, seed=seed, dt_s=dt_s)
    shield = SafetyShield(envelope=env)

    spec_by_id = {s.sat_id: s for s in cfg.satellites}
    soc_pct: dict[str, float] = {s.sat_id: 85.0 for s in cfg.satellites}
    dv_rem: dict[str, float] = {s.sat_id: s.propellant_dv_ms for s in cfg.satellites}
    dv_orbit: dict[str, float] = {s.sat_id: 0.0 for s in cfg.satellites}
    temp_c: dict[str, float] = {s.sat_id: 18.0 for s in cfg.satellites}
    boresights: dict[str, tuple[float, float, float]] = {}
    modes: dict[str, SpacecraftMode] = {s.sat_id: SpacecraftMode.NOMINAL for s in cfg.satellites}
    slew_rates: dict[str, float] = {s.sat_id: 0.0 for s in cfg.satellites}
    mitigated_dv: dict[str, float] = {}
    last_orbit_idx = 0

    for spec in cfg.satellites:
        pos0, _ = propagate_j2(spec, 0.0)
        boresights[spec.sat_id] = nadir_unit_eci(pos0)

    total_captures_attempted = 0
    usable_captures = 0
    unique_events_captured: set[str] = set()
    cue_latencies_s: list[float] = []
    wasted_downlink_mb = 0.0
    total_dv_ms = 0.0
    slew_energy_wh = 0.0
    invariant_violations = 0
    watchdog_recoveries = 0
    prev_seu_active: dict[str, bool] = {s.sat_id: False for s in cfg.satellites}

    shield_approved = 0
    shield_clamped = 0
    shield_rejected = 0
    solve_times_ms: list[float] = []
    verdicts: list[SafetyShieldVerdict] = []

    sample_every = max(1, int(round(120.0 / dt_s)))
    trace_positions: dict[str, list[tuple[float, float, float, float]]] = {
        s.sat_id: [] for s in cfg.satellites
    }
    conjunction_markers: list[dict[str, object]] = []
    seen_markers: set[str] = set()

    for step_idx in range(num_steps):
        t_s = step_idx * dt_s
        orbit_idx = int(t_s // cfg.orbit_period_s)
        if orbit_idx > last_orbit_idx:
            last_orbit_idx = orbit_idx
            for sid in dv_orbit:
                dv_orbit[sid] = 0.0

        jd = world.jd_at(t_s)
        sun_dir = world.sun_dir_at(t_s)
        active_events = world.active_events_at(t_s)
        active_conj = world.active_conjunctions_at(t_s)
        active_faults = world.active_faults_at(t_s)

        pos_map: dict[str, tuple[float, float, float]] = {}
        vel_map: dict[str, tuple[float, float, float]] = {}
        states: dict[str, SpacecraftState] = {}

        for spec in cfg.satellites:
            sid = spec.sat_id
            pos, vel = propagate_j2(spec, t_s)
            pos_map[sid] = pos
            vel_map[sid] = vel
            lat, lon, alt_km = eci_to_latlon_alt(pos, jd)
            eclipse = is_in_eclipse(pos, sun_dir)
            b_vec = boresights[sid]
            nadir = nadir_unit_eci(pos)
            seu_on = any(
                f.fault_type == FaultType.SEU_WATCHDOG and (f.sat_id is None or f.sat_id == sid)
                for f in active_faults
            )
            degraded = any(
                f.fault_type == FaultType.OPTICAL_DROPOUT and (f.sat_id is None or f.sat_id == sid)
                for f in active_faults
            )
            states[sid] = SpacecraftState(
                t_s=t_s,
                epoch_utc=epoch_iso(t_s),
                sat_id=sid,
                pos_eci_m=pos,
                vel_eci_ms=vel,
                lat_deg=lat,
                lon_deg=lon,
                alt_km=alt_km,
                boresight_eci=b_vec,
                off_nadir_deg=angle_deg(b_vec, nadir),
                slew_rate_deg_s=slew_rates[sid],
                soc_pct=soc_pct[sid],
                dv_remaining_ms=dv_rem[sid],
                dv_used_this_orbit_ms=dv_orbit[sid],
                temp_c=temp_c[sid],
                mode=modes[sid],
                sun_angle_deg=angle_deg(b_vec, sun_dir),
                in_eclipse=eclipse,
                min_conjunction_dist_m=_effective_min_conjunction(sid, active_conj, mitigated_dv),
                seu_active=seu_on,
                sensor_degraded=degraded,
            )

        if record_trace and step_idx % sample_every == 0:
            for sid, pos in pos_map.items():
                trace_positions[sid].append((t_s, pos[0], pos[1], pos[2]))
        if record_trace:
            for th in active_conj:
                if th.threat_id not in seen_markers:
                    seen_markers.add(th.threat_id)
                    p = pos_map[th.sat_id]
                    conjunction_markers.append(
                        {
                            "threat_id": th.threat_id,
                            "sat_id": th.sat_id,
                            "t_s": t_s,
                            "pos_eci_m": [p[0], p[1], p[2]],
                            "miss_dist_unmitigated_m": th.miss_dist_unmitigated_m,
                        }
                    )

        visible_links = world.visible_station_links(t_s, pos_map)
        snapshot = EnvironmentSnapshot(
            t_s=t_s,
            epoch_utc=epoch_iso(t_s),
            cloud_mean=0.70,
            sun_dir_eci=sun_dir,
            active_events=active_events,
            visible_station_links=visible_links,
            active_conjunctions=active_conj,
            active_faults=active_faults,
        )

        proposals = planner.plan_step(step_idx, t_s, world, states, snapshot, mitigated_dv)

        for spec in cfg.satellites:
            sid = spec.sat_id
            state = states[sid]
            prop = proposals[sid]
            sat_fault_types = tuple(
                f.fault_type for f in active_faults if f.sat_id is None or f.sat_id == sid
            )
            max_off_nadir = (
                spec.max_off_nadir_deg
                if spec.role != SatelliteRole.OPTICAL_IMAGER
                else min(spec.max_off_nadir_deg, env.max_off_nadir_deg)
            )
            verdict = shield.evaluate(
                proposal=prop,
                state=state,
                sun_dir_eci=sun_dir,
                active_threats=active_conj,
                mitigated_dv=mitigated_dv,
                active_fault_types=sat_fault_types,
                battery_wh=spec.battery_wh,
                dt_s=dt_s,
                max_off_nadir_override=max_off_nadir,
            )
            verdicts.append(verdict)
            solve_times_ms.append(verdict.solve_ms)
            if verdict.decision == ShieldDecision.APPROVED:
                shield_approved += 1
            elif verdict.decision == ShieldDecision.CLAMPED:
                shield_clamped += 1
            else:
                shield_rejected += 1

            dv_applied = vec_norm(verdict.issued_delta_v_eci_ms)
            total_dv_ms += dv_applied
            dv_rem[sid] = max(0.0, dv_rem[sid] - dv_applied)
            dv_orbit[sid] += dv_applied
            for th in active_conj:
                if th.sat_id == sid:
                    gain = max(0.0, vec_dot(verdict.issued_delta_v_eci_ms, th.rel_pos_unit_eci))
                    if gain > 0.0:
                        mitigated_dv[th.threat_id] = mitigated_dv.get(th.threat_id, 0.0) + gain

            dt_h = dt_s / 3600.0
            slew_frac = verdict.issued_slew_rate_deg_s / max(env.max_slew_deg_s, 1e-3)
            slew_energy_wh += 12.0 * slew_frac * dt_h
            load_wh = estimate_action_energy_wh(
                verdict.issued_slew_rate_deg_s,
                env.max_slew_deg_s,
                verdict.issued_capture,
                verdict.issued_downlink,
                dt_s,
            )
            solar_wh = 0.0 if state.in_eclipse else (28.0 * dt_h)
            soc_pct[sid] = max(0.0, min(100.0, soc_pct[sid] + 100.0 * (solar_wh - load_wh) / spec.battery_wh))

            t_eq = 5.0 if state.in_eclipse else 22.0
            alpha = dt_s / 600.0
            heat_c = (
                (2.0 if verdict.issued_capture else 0.0)
                + (2.5 if verdict.issued_downlink else 0.0)
                + 4.0 * min(1.0, dv_applied / 0.2)
                + 0.5 * slew_frac
            )
            temp_c[sid] = temp_c[sid] + alpha * (t_eq - temp_c[sid]) + heat_c

            boresights[sid] = verdict.issued_boresight_eci
            slew_rates[sid] = verdict.issued_slew_rate_deg_s
            modes[sid] = verdict.issued_mode

            if state.seu_active and not prev_seu_active[sid] and verdict.issued_mode == SpacecraftMode.SAFE_HOLD:
                watchdog_recoveries += 1
            prev_seu_active[sid] = state.seu_active

            if verdict.issued_capture:
                total_captures_attempted += 1
                target_ev = world.event_by_id.get(prop.target_event_id) if prop.target_event_id else None
                if target_ev is not None:
                    planner.mark_attempted(target_ev.event_id)
                    cap_lat, cap_lon = target_ev.lat_deg, target_ev.lon_deg
                else:
                    cap_lat, cap_lon = state.lat_deg, state.lon_deg
                true_cf = world.cloud_field.sample_scalar(cap_lat, cap_lon, t_s)
                if true_cf <= cfg.cloud_usable_threshold:
                    usable_captures += 1
                    if target_ev is not None:
                        unique_events_captured.add(target_ev.event_id)
                        planner.mark_captured(target_ev.event_id)
                        if prop.cue_detected_s is not None:
                            cue_latencies_s.append(max(0.0, t_s - prop.cue_detected_s))
                    else:
                        for ev in active_events:
                            _, off_nadir_ev, _ = ground_target_look_vector_and_angle(
                                state.pos_eci_m, ev.lat_deg, ev.lon_deg, jd
                            )
                            if off_nadir_ev <= spec.sensor_fov_deg:
                                unique_events_captured.add(ev.event_id)
                elif verdict.issued_downlink:
                    wasted_downlink_mb += cfg.downlink_mb_per_frame

            nadir = nadir_unit_eci(state.pos_eci_m)
            updated_state = SpacecraftState(
                t_s=t_s,
                epoch_utc=epoch_iso(t_s),
                sat_id=sid,
                pos_eci_m=state.pos_eci_m,
                vel_eci_ms=state.vel_eci_ms,
                lat_deg=state.lat_deg,
                lon_deg=state.lon_deg,
                alt_km=state.alt_km,
                boresight_eci=boresights[sid],
                off_nadir_deg=angle_deg(boresights[sid], nadir),
                slew_rate_deg_s=slew_rates[sid],
                soc_pct=soc_pct[sid],
                dv_remaining_ms=dv_rem[sid],
                dv_used_this_orbit_ms=dv_orbit[sid],
                temp_c=temp_c[sid],
                mode=modes[sid],
                sun_angle_deg=angle_deg(boresights[sid], sun_dir),
                in_eclipse=state.in_eclipse,
                min_conjunction_dist_m=_effective_min_conjunction(sid, active_conj, mitigated_dv),
                seu_active=state.seu_active,
                sensor_degraded=state.sensor_degraded,
            )
            invariant_violations += _audit_state_invariants(updated_state, env, max_off_nadir)

    if record_trace:
        final_t = duration_s
        for spec in cfg.satellites:
            pos_end, _ = propagate_j2(spec, final_t)
            trace_positions[spec.sat_id].append((final_t, pos_end[0], pos_end[1], pos_end[2]))

    usable_ratio = (usable_captures / total_captures_attempted) if total_captures_attempted > 0 else 0.0
    if cue_latencies_s:
        arr = np.array(cue_latencies_s, dtype=np.float64)
        median_lat = float(np.median(arr))
        p95_lat = float(np.percentile(arr, 95))
    else:
        median_lat = 0.0
        p95_lat = 0.0
    shield_p99 = float(np.percentile(np.array(solve_times_ms, dtype=np.float64), 99)) if solve_times_ms else 0.0

    report_hash = _compute_report_hash(
        seed=seed,
        arm_id=arm.value,
        total_captures_attempted=total_captures_attempted,
        usable_captures=usable_captures,
        usable_imagery_ratio=usable_ratio,
        unique_events_captured=len(unique_events_captured),
        cue_to_capture_median_s=median_lat,
        cue_to_capture_p95_s=p95_lat,
        wasted_downlink_mb=wasted_downlink_mb,
        total_dv_ms=total_dv_ms,
        slew_energy_wh=slew_energy_wh,
        invariant_violations=invariant_violations,
        watchdog_recoveries=watchdog_recoveries,
        shield_approved=shield_approved,
        shield_clamped=shield_clamped,
        shield_rejected=shield_rejected,
    )
    report = BenchmarkRunReport(
        seed=seed,
        arm_id=arm.value,
        total_captures_attempted=total_captures_attempted,
        usable_captures=usable_captures,
        usable_imagery_ratio=usable_ratio,
        unique_events_captured=len(unique_events_captured),
        cue_to_capture_median_s=median_lat,
        cue_to_capture_p95_s=p95_lat,
        wasted_downlink_mb=wasted_downlink_mb,
        total_dv_ms=total_dv_ms,
        slew_energy_wh=slew_energy_wh,
        invariant_violations=invariant_violations,
        watchdog_recoveries=watchdog_recoveries,
        shield_approved=shield_approved,
        shield_clamped=shield_clamped,
        shield_rejected=shield_rejected,
        shield_p99_ms=shield_p99,
        report_hash_sha256=report_hash,
    )
    trace = (
        SimulationTrace(
            seed=seed,
            arm_id=arm.value,
            epoch_utc=cfg.epoch_utc,
            duration_s=duration_s,
            sample_interval_s=sample_every * dt_s,
            sat_roles={s.sat_id: s.role.value for s in cfg.satellites},
            sat_positions=trace_positions,
            conjunction_markers=conjunction_markers,
            verdicts=tuple(verdicts),
        )
        if record_trace
        else None
    )
    return SimulationResult(report=report, verdicts=tuple(verdicts), trace=trace)


def run_three_arm_comparison(
    seed: int,
    duration_hours: float = 6.0,
    dt_s: float = 30.0,
    faults: tuple[FaultType, ...] = (),
    config: ConstellationConfig | None = None,
    envelope: BehavioralEnvelope | None = None,
) -> dict[BenchmarkArm, BenchmarkRunReport]:
    return {
        arm: run_simulation(
            seed=seed,
            arm=arm,
            duration_hours=duration_hours,
            dt_s=dt_s,
            faults=faults,
            config=config,
            envelope=envelope,
            record_trace=False,
        ).report
        for arm in (
            BenchmarkArm.A_UNCUED,
            BenchmarkArm.B_GROUND_PASS,
            BenchmarkArm.C_DECENTRALIZED,
        )
    }


def run_monte_carlo(
    seeds: tuple[int, ...] | list[int] | range,
    duration_hours: float = 6.0,
    dt_s: float = 30.0,
) -> tuple[MonteCarloSummary, list[BenchmarkRunReport]]:
    seed_list = list(seeds)
    per_arm: dict[BenchmarkArm, list[BenchmarkRunReport]] = {
        BenchmarkArm.A_UNCUED: [],
        BenchmarkArm.B_GROUND_PASS: [],
        BenchmarkArm.C_DECENTRALIZED: [],
    }
    all_reports: list[BenchmarkRunReport] = []
    cfg = build_default_constellation()
    env = BehavioralEnvelope()
    for seed in seed_list:
        comp = run_three_arm_comparison(
            seed=seed,
            duration_hours=duration_hours,
            dt_s=dt_s,
            config=cfg,
            envelope=env,
        )
        for arm, rep in comp.items():
            per_arm[arm].append(rep)
            all_reports.append(rep)

    aggregates: list[ArmAggregate] = []
    for arm in (BenchmarkArm.A_UNCUED, BenchmarkArm.B_GROUND_PASS, BenchmarkArm.C_DECENTRALIZED):
        reps = per_arm[arm]
        lat_reps = [r for r in reps if r.cue_to_capture_median_s > 0.0]
        mean_med_lat = float(np.mean([r.cue_to_capture_median_s for r in lat_reps])) if lat_reps else 0.0
        mean_p95_lat = float(np.mean([r.cue_to_capture_p95_s for r in lat_reps])) if lat_reps else 0.0
        aggregates.append(
            ArmAggregate(
                arm_id=arm.value,
                mean_captures_attempted=float(np.mean([r.total_captures_attempted for r in reps])),
                mean_usable_captures=float(np.mean([r.usable_captures for r in reps])),
                mean_usable_imagery_ratio=float(np.mean([r.usable_imagery_ratio for r in reps])),
                mean_unique_events_captured=float(np.mean([r.unique_events_captured for r in reps])),
                mean_cue_to_capture_median_s=mean_med_lat,
                mean_cue_to_capture_p95_s=mean_p95_lat,
                mean_wasted_downlink_mb=float(np.mean([r.wasted_downlink_mb for r in reps])),
                mean_total_dv_ms=float(np.mean([r.total_dv_ms for r in reps])),
                mean_slew_energy_wh=float(np.mean([r.slew_energy_wh for r in reps])),
                total_invariant_violations=int(sum(r.invariant_violations for r in reps)),
                total_watchdog_recoveries=int(sum(r.watchdog_recoveries for r in reps)),
                max_shield_p99_ms=float(max(r.shield_p99_ms for r in reps)),
            )
        )
    summary = MonteCarloSummary(
        num_seeds=len(seed_list),
        duration_hours=duration_hours,
        dt_s=dt_s,
        arms=tuple(aggregates),
    )
    return summary, all_reports


def export_czml(trace: SimulationTrace, output_path: str | Path) -> Path:
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    end_iso = epoch_iso(trace.duration_s)
    interval = f"{trace.epoch_utc}/{end_iso}"

    packets: list[dict[str, object]] = [
        {
            "id": "document",
            "name": f"Sovrelt Twin Replay (seed={trace.seed}, arm={trace.arm_id})",
            "version": "1.0",
            "clock": {
                "interval": interval,
                "currentTime": trace.epoch_utc,
                "multiplier": 60,
                "range": "LOOP_STOP",
                "step": "SYSTEM_CLOCK_MULTIPLIER",
            },
        }
    ]

    for sat_id, samples in trace.sat_positions.items():
        role = trace.sat_roles[sat_id]
        is_scout = role != SatelliteRole.OPTICAL_IMAGER.value
        rgba = _BRAND_COLOR_SCOUT_RGBA if is_scout else _BRAND_COLOR_OPTICAL_RGBA
        hex_color = BRAND_COLOR_SCOUT_HEX if is_scout else BRAND_COLOR_OPTICAL_HEX
        cartesian: list[float] = []
        for t_s, x, y, z in samples:
            cartesian.extend((round(t_s, 1), round(x, 1), round(y, 1), round(z, 1)))
        packets.append(
            {
                "id": sat_id,
                "name": f"{sat_id} ({role})",
                "availability": interval,
                "properties": {
                    "role": role,
                    "brandColor": hex_color,
                },
                "position": {
                    "epoch": trace.epoch_utc,
                    "referenceFrame": "INERTIAL",
                    "interpolationAlgorithm": "LAGRANGE",
                    "interpolationDegree": 5,
                    "cartesian": cartesian,
                },
                "point": {
                    "color": {"rgba": rgba},
                    "pixelSize": 8 if is_scout else 7,
                },
                "path": {
                    "material": {"solidColor": {"color": {"rgba": [rgba[0], rgba[1], rgba[2], 180]}}},
                    "width": 2,
                    "leadTime": 0,
                    "trailTime": 1800,
                },
                "label": {
                    "text": sat_id,
                    "fillColor": {"rgba": rgba},
                    "scale": 0.65,
                    "pixelOffset": {"cartesian2": [10, -10]},
                },
            }
        )

    for marker in trace.conjunction_markers:
        pos = marker["pos_eci_m"]
        packets.append(
            {
                "id": str(marker["threat_id"]),
                "name": f"Conjunction {marker['sat_id']}",
                "availability": interval,
                "properties": {
                    "satId": marker["sat_id"],
                    "brandColor": BRAND_COLOR_ALERT_HEX,
                    "missDistUnmitigatedM": marker["miss_dist_unmitigated_m"],
                },
                "position": {
                    "epoch": trace.epoch_utc,
                    "referenceFrame": "INERTIAL",
                    "cartesian": [float(marker["t_s"]), float(pos[0]), float(pos[1]), float(pos[2])],
                },
                "point": {
                    "color": {"rgba": _BRAND_COLOR_ALERT_RGBA},
                    "pixelSize": 10,
                },
            }
        )

    out.write_text(json.dumps(packets, separators=(",", ":")), encoding="utf-8")
    return out
