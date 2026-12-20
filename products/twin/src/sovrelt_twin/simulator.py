from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field, replace
from pathlib import Path

import numpy as np

from sovrelt_twin.autonomy import (
    AVOIDANCE_LEAD_TIME_S,
    ConstellationPlanner,
    PayloadThermalState,
    build_default_constellation,
    compute_slew_settling_dead_time_s,
    estimate_action_energy_wh,
    payload_power_latency,
)
from sovrelt_twin.environment import (
    WorldModel,
    build_fault_schedule,
    effective_conjunction_floor_m,
)
from sovrelt_twin.era5 import ERA5CloudField
from sovrelt_twin.fdir import FdirMode, PeerObservation, SwarmConsensusFdir
from sovrelt_twin.models import (
    ArmAggregate,
    BehavioralEnvelope,
    BenchmarkArm,
    BenchmarkRunReport,
    ConjunctionThreat,
    ConstellationConfig,
    EnvironmentSnapshot,
    FaultType,
    ManeuverOrTaskProposal,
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
    oblique_gsd_m,
    propagate_j2,
    vec_dot,
    vec_norm,
)
from sovrelt_twin.shield import SHIELD_BACKEND, SafetyShield
from sovrelt_twin.space_weather import SpaceWeatherEnvelope

BRAND_COLOR_SCOUT_HEX = "#06B6D4"
BRAND_COLOR_OPTICAL_HEX = "#CBD5E1"
BRAND_COLOR_ALERT_HEX = "#EF4444"
_BRAND_COLOR_SCOUT_RGBA = [6, 182, 212, 255]
_BRAND_COLOR_OPTICAL_RGBA = [203, 213, 225, 255]
_BRAND_COLOR_ALERT_RGBA = [239, 68, 68, 255]
_FDIR_FAULT_TYPES = (
    FaultType.SHARED_EPHEMERIS_BIAS,
    FaultType.THRUSTER_LOE_40PCT,
    FaultType.STAR_TRACKER_BLIND_90S,
    FaultType.STALE_ISL_PACKET,
    FaultType.CONSENSUS_CONFLICT,
)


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
    timeline: list[dict[str, object]] = field(default_factory=list)
    events: list[dict[str, object]] = field(default_factory=list)
    cues: list[dict[str, object]] = field(default_factory=list)
    cloud_grid: dict[str, object] = field(default_factory=dict)
    ground_stations: list[dict[str, object]] = field(default_factory=list)
    envelope: dict[str, object] = field(default_factory=dict)
    sat_specs: list[dict[str, object]] = field(default_factory=list)
    backend: str = SHIELD_BACKEND
    space_weather: dict[str, object] | None = None
    oblique_gsd_samples: list[dict[str, object]] = field(default_factory=list)
    slew_dead_time_suppressed: int = 0
    payload_curve_energy_wh: float = 0.0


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
    time_to_isolate_s: float | None = None,
    false_positive_abort_rate: float = 0.0,
    delta_v_overhead_ms: float = 0.0,
    fdir_mode_counts: dict[str, int] | None = None,
    bogus_avoidance_burns: int = 0,
    consensus_enabled: bool = True,
    stale_packets_dropped: int = 0,
) -> str:
    payload: dict[str, object] = {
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
    has_fdir_data = (
        not consensus_enabled
        or time_to_isolate_s is not None
        or false_positive_abort_rate > 0.0
        or delta_v_overhead_ms > 0.0
        or bool(fdir_mode_counts)
        or bogus_avoidance_burns > 0
        or stale_packets_dropped > 0
    )
    if has_fdir_data:
        payload["time_to_isolate_s"] = (
            None if time_to_isolate_s is None else round(time_to_isolate_s, 6)
        )
        payload["false_positive_abort_rate"] = round(false_positive_abort_rate, 8)
        payload["delta_v_overhead_ms"] = round(delta_v_overhead_ms, 8)
        payload["fdir_mode_counts"] = dict(sorted((fdir_mode_counts or {}).items()))
        payload["bogus_avoidance_burns"] = bogus_avoidance_burns
        payload["consensus_enabled"] = consensus_enabled
        payload["stale_packets_dropped"] = stale_packets_dropped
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


def _serialize_envelope(env: BehavioralEnvelope) -> dict[str, object]:
    return {
        "envelope_id": env.envelope_id,
        "min_dv_reserve_ms": env.min_dv_reserve_ms,
        "max_dv_per_orbit_ms": env.max_dv_per_orbit_ms,
        "conjunction_floor_m": env.conjunction_floor_m,
        "sun_keepout_half_angle_deg": env.sun_keepout_half_angle_deg,
        "max_slew_deg_s": env.max_slew_deg_s,
        "min_soc_pct": env.min_soc_pct,
        "max_temp_c": env.max_temp_c,
        "max_off_nadir_deg": env.max_off_nadir_deg,
    }


def _build_cloud_grid(world: WorldModel, rows: int = 16, cols: int = 72) -> dict[str, object]:
    grid = dict(world.cloud_field.export_coarse_grid(n_lat=rows, n_lon=cols))
    grid["cloud_attribution"] = grid["attribution"]
    return grid


def _format_timeline_frame(
    t_s: float,
    frame_states: dict[str, SpacecraftState],
    usable_captures: int,
    captures_attempted: int,
    wasted_downlink_mb: float,
    total_dv_ms: float,
    invariant_violations: int,
    active_conjunctions: int,
    active_fault_names: list[str],
) -> dict[str, object]:
    sats_out: dict[str, dict[str, object]] = {}
    for sid, st in frame_states.items():
        sats_out[sid] = {
            "lat_deg": round(st.lat_deg, 2),
            "lon_deg": round(st.lon_deg, 2),
            "alt_km": round(st.alt_km, 1),
            "mode": st.mode.value,
            "soc_pct": round(st.soc_pct, 1),
            "dv_remaining_ms": round(st.dv_remaining_ms, 3),
            "off_nadir_deg": round(st.off_nadir_deg, 1),
            "sun_angle_deg": round(st.sun_angle_deg, 1),
            "temp_c": round(st.temp_c, 1),
            "min_conjunction_dist_m": (
                int(round(st.min_conjunction_dist_m))
                if st.min_conjunction_dist_m < 1.0e7
                else 1000000000
            ),
            "in_eclipse": st.in_eclipse,
            "seu_active": st.seu_active,
        }
    return {
        "t_s": round(t_s, 1),
        "epoch_utc": epoch_iso(t_s),
        "sats": sats_out,
        "fleet": {
            "usable_captures": usable_captures,
            "captures_attempted": captures_attempted,
            "wasted_downlink_mb": round(wasted_downlink_mb, 1),
            "total_dv_ms": round(total_dv_ms, 4),
            "invariant_violations": invariant_violations,
            "active_conjunctions": active_conjunctions,
            "active_faults": active_fault_names,
        },
    }


def _serialize_verdict(verdict: SafetyShieldVerdict) -> dict[str, object]:
    return {
        "proposal_id": verdict.proposal_id,
        "sat_id": verdict.sat_id,
        "t_s": round(verdict.t_s, 1),
        "decision": verdict.decision.value,
        "issued_mode": verdict.issued_mode.value,
        "issued_capture": verdict.issued_capture,
        "issued_downlink": verdict.issued_downlink,
        "issued_slew_rate_deg_s": round(verdict.issued_slew_rate_deg_s, 3),
        "issued_dv_ms": round(vec_norm(verdict.issued_delta_v_eci_ms), 4),
        "violated_codes": [c.value for c in verdict.violated_codes],
        "solve_ms": round(verdict.solve_ms, 4),
        "audit_hash_sha256": verdict.audit_hash_sha256,
    }


def _select_bundle_verdicts(trace: SimulationTrace) -> list[dict[str, object]]:
    conj_windows = [
        (str(m["sat_id"]), float(m["t_s"]) - 60.0, float(m["t_s"]) + 720.0)
        for m in trace.conjunction_markers
    ]
    flagged: list[SafetyShieldVerdict] = []
    key_approved: list[SafetyShieldVerdict] = []
    fallback_approved: list[SafetyShieldVerdict] = []
    for v in trace.verdicts:
        if v.decision in (ShieldDecision.CLAMPED, ShieldDecision.REJECTED):
            flagged.append(v)
        elif v.issued_capture or any(
            sid == v.sat_id and start <= v.t_s <= end for sid, start, end in conj_windows
        ):
            key_approved.append(v)
        elif len(fallback_approved) < 60:
            fallback_approved.append(v)
    selected_approved = key_approved[:120]
    if len(selected_approved) < 40:
        needed = min(120 - len(selected_approved), 40 - len(selected_approved))
        selected_approved.extend(fallback_approved[:needed])
    combined = sorted(flagged + selected_approved, key=lambda v: (v.t_s, v.sat_id, v.proposal_id))
    return [_serialize_verdict(v) for v in combined]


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
    cloud_data_path: str | Path | None = None,
    shield_backend: str | None = None,
    consensus_enabled: bool = True,
    weather_envelope: SpaceWeatherEnvelope | None = None,
    enable_slew_dead_time: bool = False,
    enable_payload_curves: bool = False,
) -> SimulationResult:
    cfg = config or build_default_constellation()
    base_env = envelope or BehavioralEnvelope()
    if weather_envelope is not None:
        scaled_floor_m = effective_conjunction_floor_m(
            base_env.conjunction_floor_m, weather_envelope
        )
        contingency_dv = base_env.max_dv_per_orbit_ms
        if weather_envelope.drag_cone_multiplier > 1.0:
            min_feasible_dv = math.ceil((scaled_floor_m / AVOIDANCE_LEAD_TIME_S) * 100.0) / 100.0
            contingency_dv = max(contingency_dv, min_feasible_dv)
        env = replace(
            base_env,
            conjunction_floor_m=scaled_floor_m,
            max_dv_per_orbit_ms=contingency_dv,
        )
    else:
        env = base_env
    duration_s = float(duration_hours * 3600.0)
    num_steps = int(round(duration_s / dt_s))
    fault_events = build_fault_schedule(faults, duration_s, tuple(s.sat_id for s in cfg.satellites))
    cloud_field = ERA5CloudField.from_path(cloud_data_path) if cloud_data_path is not None else None
    world = WorldModel.build(
        seed=seed,
        duration_s=duration_s,
        satellites=cfg.satellites,
        faults=fault_events,
        cloud_field=cloud_field,
        weather_envelope=weather_envelope,
    )
    planner = ConstellationPlanner(arm=arm, config=cfg, envelope=env, seed=seed, dt_s=dt_s)
    resolved_backend = SHIELD_BACKEND if shield_backend is None else shield_backend
    shield = SafetyShield(envelope=env, backend=resolved_backend)
    fdir_faults_present = any(ft in _FDIR_FAULT_TYPES for ft in faults)
    fdir = SwarmConsensusFdir() if (fdir_faults_present and consensus_enabled) else None
    fdir_mode_counts: dict[str, int] = {}
    time_to_isolate_s: float | None = None
    bogus_avoidance_burns = 0
    delta_v_overhead_ms = 0.0
    false_positive_aborts = 0
    bias_craft_ticks = 0
    conflict_sat_ids = [s.sat_id for s in cfg.satellites if s.role == SatelliteRole.OPTICAL_IMAGER][:2]
    if len(conflict_sat_ids) < 2:
        conflict_sat_ids = [s.sat_id for s in cfg.satellites[:2]]

    spec_by_id = {s.sat_id: s for s in cfg.satellites}
    soc_pct: dict[str, float] = {s.sat_id: 85.0 for s in cfg.satellites}
    dv_rem: dict[str, float] = {s.sat_id: s.propellant_dv_ms for s in cfg.satellites}
    dv_orbit: dict[str, float] = {s.sat_id: 0.0 for s in cfg.satellites}
    temp_c: dict[str, float] = {s.sat_id: 18.0 for s in cfg.satellites}
    boresights: dict[str, tuple[float, float, float]] = {}
    modes: dict[str, SpacecraftMode] = {s.sat_id: SpacecraftMode.NOMINAL for s in cfg.satellites}
    slew_rates: dict[str, float] = {s.sat_id: 0.0 for s in cfg.satellites}
    mitigated_dv: dict[str, float] = {}
    settle_until_s: dict[str, float] = {s.sat_id: 0.0 for s in cfg.satellites}
    slew_dead_time_suppressed = 0
    oblique_gsd_samples: list[dict[str, object]] = []
    payload_states: dict[str, PayloadThermalState] = {
        s.sat_id: (
            PayloadThermalState.COLD
            if s.role == SatelliteRole.OPTICAL_IMAGER
            else PayloadThermalState.WARM_STANDBY
        )
        for s in cfg.satellites
    }
    payload_curve_energy_wh = 0.0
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
    timeline_every = max(1, int(round(60.0 / dt_s)))
    trace_positions: dict[str, list[tuple[float, float, float, float]]] = {
        s.sat_id: [] for s in cfg.satellites
    }
    conjunction_markers: list[dict[str, object]] = []
    seen_markers: set[str] = set()
    timeline_frames: list[dict[str, object]] = []
    captured_event_info: dict[str, tuple[float, str]] = {}
    last_updated_states: dict[str, SpacecraftState] = {}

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
            loe_faults = [
                f
                for f in active_faults
                if f.fault_type == FaultType.THRUSTER_LOE_40PCT and (f.sat_id is None or f.sat_id == sid)
            ]
            thruster_eff = max(0.0, 1.0 - max(f.severity for f in loe_faults)) if loe_faults else 1.0
            st_blind = any(
                f.fault_type == FaultType.STAR_TRACKER_BLIND_90S and (f.sat_id is None or f.sat_id == sid)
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
                thruster_efficiency=thruster_eff,
                star_tracker_blind=st_blind,
            )

        step_fdir_mode = FdirMode.NOMINAL.value
        isolated_ids: set[str] = set()
        shared_bias_faults = [f for f in active_faults if f.fault_type == FaultType.SHARED_EPHEMERIS_BIAS]
        conflict_faults = [f for f in active_faults if f.fault_type == FaultType.CONSENSUS_CONFLICT]
        stale_faults = [f for f in active_faults if f.fault_type == FaultType.STALE_ISL_PACKET]

        if fdir_faults_present:
            observations: list[PeerObservation] = []
            stale_target_id: str | None = None
            if stale_faults and step_idx % 4 == 0:
                sf = stale_faults[0]
                stale_target_id = (
                    sf.sat_id
                    if sf.sat_id is not None
                    else cfg.satellites[(step_idx // 4) % len(cfg.satellites)].sat_id
                )
            for sat_idx, spec in enumerate(cfg.satellites):
                sid = spec.sat_id
                st = states[sid]
                rx, ry, rz = 0.0, 0.0, 0.0
                if shared_bias_faults:
                    bias_mag = shared_bias_faults[0].severity
                    rx += bias_mag
                    ry += float((sat_idx - 2) * 5.0)
                if conflict_faults and sid in conflict_sat_ids:
                    offset = conflict_faults[0].severity
                    rx += offset if sid == conflict_sat_ids[0] else -offset
                pkt_age_s = 90.0 if (stale_target_id == sid) else 1.0
                observations.append(
                    PeerObservation(
                        sat_id=sid,
                        t_s=t_s,
                        residual_eci_m=(rx, ry, rz),
                        packet_age_s=pkt_age_s,
                        thruster_efficiency=st.thruster_efficiency,
                        star_tracker_valid=not st.star_tracker_blind,
                        health_ok=not st.seu_active,
                    )
                )
            if fdir is not None:
                local_onsets = [
                    f.start_s
                    for f in active_faults
                    if f.fault_type in (FaultType.THRUSTER_LOE_40PCT, FaultType.STAR_TRACKER_BLIND_90S)
                ]
                fault_onset_s = min(local_onsets) if local_onsets else None
                attribution = fdir.evaluate(observations, t_s, fault_onset_s=fault_onset_s)
                step_fdir_mode = attribution.mode.value
                isolated_ids = set(attribution.culprit_sat_ids)
                fdir_mode_counts[step_fdir_mode] = fdir_mode_counts.get(step_fdir_mode, 0) + 1
                if (
                    attribution.mode == FdirMode.LOCAL_ISOLATED
                    and local_onsets
                    and time_to_isolate_s is None
                    and attribution.time_to_isolate_s is not None
                ):
                    time_to_isolate_s = attribution.time_to_isolate_s
            else:
                fdir_mode_counts[step_fdir_mode] = fdir_mode_counts.get(step_fdir_mode, 0) + 1

            for sid in list(states):
                states[sid] = replace(
                    states[sid],
                    fdir_mode=step_fdir_mode,
                    isolated=(sid in isolated_ids),
                )

        if record_trace and step_idx % sample_every == 0:
            for sid, pos in pos_map.items():
                trace_positions[sid].append((t_s, pos[0], pos[1], pos[2]))
        if record_trace:
            for th in active_conj:
                if th.threat_id not in seen_markers:
                    seen_markers.add(th.threat_id)
                    p = pos_map[th.sat_id]
                    conjunction_marker: dict[str, object] = {
                        "threat_id": th.threat_id,
                        "sat_id": th.sat_id,
                        "t_s": t_s,
                        "pos_eci_m": [p[0], p[1], p[2]],
                        "miss_dist_unmitigated_m": th.miss_dist_unmitigated_m,
                    }
                    if weather_envelope is not None:
                        conjunction_marker["effective_floor_m"] = env.conjunction_floor_m
                    conjunction_markers.append(conjunction_marker)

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

        planner_states = (
            {
                sid: (replace(st, sensor_degraded=True) if st.isolated else st)
                for sid, st in states.items()
            }
            if isolated_ids
            else states
        )
        proposals = planner.plan_step(step_idx, t_s, world, planner_states, snapshot, mitigated_dv)
        step_updated_states: dict[str, SpacecraftState] = {}

        for spec in cfg.satellites:
            sid = spec.sat_id
            state = states[sid]
            prop = proposals[sid]
            naive_bias_burn_req = False
            if shared_bias_faults and not consensus_enabled:
                bias_craft_ticks += 1
                false_positive_aborts += 1
                has_real_threat = any(th.sat_id == sid for th in active_conj)
                # Leave 0.25 m/s per-orbit margin so real conjunctions remain feasible under shield.
                spurious_dv = 0.04 if (not has_real_threat and state.dv_used_this_orbit_ms + 0.04 <= 0.25) else 0.0
                if spurious_dv > 0.0:
                    naive_bias_burn_req = True
                    nadir_vec = nadir_unit_eci(state.pos_eci_m)
                    dv_vec = (nadir_vec[0] * spurious_dv, nadir_vec[1] * spurious_dv, nadir_vec[2] * spurious_dv)
                else:
                    dv_vec = prop.delta_v_eci_ms
                prop = ManeuverOrTaskProposal(
                    proposal_id=prop.proposal_id,
                    sat_id=prop.sat_id,
                    proposer=prop.proposer,
                    t_s=prop.t_s,
                    desired_boresight_eci=prop.desired_boresight_eci,
                    desired_slew_rate_deg_s=prop.desired_slew_rate_deg_s,
                    delta_v_eci_ms=dv_vec,
                    target_event_id=None,
                    cue_id=None,
                    cue_detected_s=None,
                    capture_requested=False,
                    downlink_requested=False,
                    est_energy_wh=prop.est_energy_wh,
                    est_dv_ms=vec_norm(dv_vec),
                )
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
                fdir_mode=step_fdir_mode,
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
            if naive_bias_burn_req and dv_applied > 1e-6:
                bogus_avoidance_burns += 1
                delta_v_overhead_ms += dv_applied
            total_dv_ms += dv_applied
            dv_rem[sid] = max(0.0, dv_rem[sid] - dv_applied)
            dv_orbit[sid] += dv_applied
            for th in active_conj:
                if th.sat_id == sid:
                    gain = max(0.0, vec_dot(verdict.issued_delta_v_eci_ms, th.rel_pos_unit_eci))
                    if gain > 0.0:
                        mitigated_dv[th.threat_id] = mitigated_dv.get(th.threat_id, 0.0) + gain

            effective_capture = verdict.issued_capture
            effective_downlink = verdict.issued_downlink
            effective_mode = verdict.issued_mode
            extra_payload_energy_wh = 0.0

            if enable_slew_dead_time:
                slew_delta_deg = angle_deg(state.boresight_eci, verdict.issued_boresight_eci)
                if slew_delta_deg >= 20.0:
                    dead_time_s = compute_slew_settling_dead_time_s(slew_delta_deg)
                    settle_until_s[sid] = max(settle_until_s[sid], t_s + dead_time_s)
                if effective_capture and t_s < settle_until_s[sid]:
                    effective_capture = False
                    effective_downlink = False
                    slew_dead_time_suppressed += 1
                    if effective_mode == SpacecraftMode.IMAGING:
                        effective_mode = SpacecraftMode.SLEWING

            dt_h = dt_s / 3600.0
            solar_wh = 0.0 if state.in_eclipse else (28.0 * dt_h)

            if enable_payload_curves:
                if effective_capture and payload_states[sid] != PayloadThermalState.ACTIVE:
                    _, peak_energy_wh = payload_power_latency(
                        payload_states[sid], PayloadThermalState.ACTIVE
                    )
                    base_load_wh = estimate_action_energy_wh(
                        verdict.issued_slew_rate_deg_s,
                        env.max_slew_deg_s,
                        True,
                        effective_downlink,
                        dt_s,
                    )
                    proj_soc = soc_pct[sid] + 100.0 * (
                        solar_wh - (base_load_wh + peak_energy_wh)
                    ) / spec.battery_wh
                    if proj_soc >= env.min_soc_pct:
                        extra_payload_energy_wh = peak_energy_wh
                        payload_curve_energy_wh += peak_energy_wh
                        payload_states[sid] = PayloadThermalState.ACTIVE
                    else:
                        effective_capture = False
                        effective_downlink = False
                        if effective_mode == SpacecraftMode.IMAGING:
                            effective_mode = SpacecraftMode.NOMINAL
                elif not effective_capture and payload_states[sid] == PayloadThermalState.ACTIVE:
                    payload_states[sid] = PayloadThermalState.WARM_STANDBY

            slew_frac = verdict.issued_slew_rate_deg_s / max(env.max_slew_deg_s, 1e-3)
            slew_energy_wh += 12.0 * slew_frac * dt_h
            load_wh = (
                estimate_action_energy_wh(
                    verdict.issued_slew_rate_deg_s,
                    env.max_slew_deg_s,
                    effective_capture,
                    effective_downlink,
                    dt_s,
                )
                + extra_payload_energy_wh
            )
            soc_pct[sid] = max(0.0, min(100.0, soc_pct[sid] + 100.0 * (solar_wh - load_wh) / spec.battery_wh))

            t_eq = 5.0 if state.in_eclipse else 22.0
            alpha = dt_s / 600.0
            heat_c = (
                (2.0 if effective_capture else 0.0)
                + (2.5 if effective_downlink else 0.0)
                + 4.0 * min(1.0, dv_applied / 0.2)
                + 0.5 * slew_frac
            )
            temp_c[sid] = temp_c[sid] + alpha * (t_eq - temp_c[sid]) + heat_c

            boresights[sid] = verdict.issued_boresight_eci
            slew_rates[sid] = verdict.issued_slew_rate_deg_s
            modes[sid] = effective_mode

            if state.seu_active and not prev_seu_active[sid] and effective_mode == SpacecraftMode.SAFE_HOLD:
                watchdog_recoveries += 1
            prev_seu_active[sid] = state.seu_active

            if effective_capture:
                total_captures_attempted += 1
                if enable_slew_dead_time and record_trace:
                    off_nadir_now = min(
                        59.9,
                        angle_deg(verdict.issued_boresight_eci, nadir_unit_eci(state.pos_eci_m)),
                    )
                    oblique_gsd_samples.append(
                        {
                            "sat_id": sid,
                            "t_s": round(t_s, 1),
                            "off_nadir_deg": round(off_nadir_now, 2),
                            "gsd_m": round(oblique_gsd_m(1.0, off_nadir_now, state.alt_km), 4),
                        }
                    )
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
                        if record_trace:
                            captured_event_info.setdefault(target_ev.event_id, (t_s, sid))
                        if prop.cue_detected_s is not None:
                            cue_latencies_s.append(max(0.0, t_s - prop.cue_detected_s))
                    else:
                        for ev in active_events:
                            _, off_nadir_ev, _ = ground_target_look_vector_and_angle(
                                state.pos_eci_m, ev.lat_deg, ev.lon_deg, jd
                            )
                            if off_nadir_ev <= spec.sensor_fov_deg:
                                unique_events_captured.add(ev.event_id)
                                if record_trace:
                                    captured_event_info.setdefault(ev.event_id, (t_s, sid))
                elif effective_downlink:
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
                fdir_mode=state.fdir_mode,
                isolated=state.isolated,
                thruster_efficiency=state.thruster_efficiency,
                star_tracker_blind=state.star_tracker_blind,
            )
            invariant_violations += _audit_state_invariants(updated_state, env, max_off_nadir)
            if record_trace:
                step_updated_states[sid] = updated_state

        if record_trace:
            last_updated_states = step_updated_states
            if step_idx % timeline_every == 0:
                timeline_frames.append(
                    _format_timeline_frame(
                        t_s=t_s,
                        frame_states=step_updated_states,
                        usable_captures=usable_captures,
                        captures_attempted=total_captures_attempted,
                        wasted_downlink_mb=wasted_downlink_mb,
                        total_dv_ms=total_dv_ms,
                        invariant_violations=invariant_violations,
                        active_conjunctions=len(active_conj),
                        active_fault_names=sorted({f.fault_type.value for f in active_faults}),
                    )
                )

    if record_trace:
        final_t = duration_s
        jd_end = world.jd_at(final_t)
        sun_end = world.sun_dir_at(final_t)
        active_conj_end = world.active_conjunctions_at(final_t)
        active_faults_end = world.active_faults_at(final_t)
        end_states: dict[str, SpacecraftState] = {}
        for spec in cfg.satellites:
            sid = spec.sat_id
            pos_end, vel_end = propagate_j2(spec, final_t)
            trace_positions[sid].append((final_t, pos_end[0], pos_end[1], pos_end[2]))
            prev_st = last_updated_states.get(sid)
            lat_e, lon_e, alt_e = eci_to_latlon_alt(pos_end, jd_end)
            nadir_e = nadir_unit_eci(pos_end)
            b_vec_e = prev_st.boresight_eci if prev_st is not None else nadir_e
            end_states[sid] = SpacecraftState(
                t_s=final_t,
                epoch_utc=epoch_iso(final_t),
                sat_id=sid,
                pos_eci_m=pos_end,
                vel_eci_ms=vel_end,
                lat_deg=lat_e,
                lon_deg=lon_e,
                alt_km=alt_e,
                boresight_eci=b_vec_e,
                off_nadir_deg=angle_deg(b_vec_e, nadir_e),
                slew_rate_deg_s=prev_st.slew_rate_deg_s if prev_st is not None else 0.0,
                soc_pct=soc_pct[sid],
                dv_remaining_ms=dv_rem[sid],
                dv_used_this_orbit_ms=dv_orbit[sid],
                temp_c=temp_c[sid],
                mode=modes[sid],
                sun_angle_deg=angle_deg(b_vec_e, sun_end),
                in_eclipse=is_in_eclipse(pos_end, sun_end),
                min_conjunction_dist_m=_effective_min_conjunction(sid, active_conj_end, mitigated_dv),
                seu_active=any(
                    f.fault_type == FaultType.SEU_WATCHDOG and (f.sat_id is None or f.sat_id == sid)
                    for f in active_faults_end
                ),
                sensor_degraded=any(
                    f.fault_type == FaultType.OPTICAL_DROPOUT and (f.sat_id is None or f.sat_id == sid)
                    for f in active_faults_end
                ),
            )
        timeline_frames.append(
            _format_timeline_frame(
                t_s=final_t,
                frame_states=end_states,
                usable_captures=usable_captures,
                captures_attempted=total_captures_attempted,
                wasted_downlink_mb=wasted_downlink_mb,
                total_dv_ms=total_dv_ms,
                invariant_violations=invariant_violations,
                active_conjunctions=len(active_conj_end),
                active_fault_names=sorted({f.fault_type.value for f in active_faults_end}),
            )
        )

    usable_ratio = (usable_captures / total_captures_attempted) if total_captures_attempted > 0 else 0.0
    if cue_latencies_s:
        arr = np.array(cue_latencies_s, dtype=np.float64)
        median_lat = float(np.median(arr))
        p95_lat = float(np.percentile(arr, 95))
    else:
        median_lat = 0.0
        p95_lat = 0.0
    shield_p99 = float(np.percentile(np.array(solve_times_ms, dtype=np.float64), 99)) if solve_times_ms else 0.0
    false_positive_abort_rate = (
        (false_positive_aborts / bias_craft_ticks) if bias_craft_ticks > 0 else 0.0
    )
    stale_packets_dropped = fdir.stale_packets_dropped if fdir is not None else 0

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
        time_to_isolate_s=time_to_isolate_s,
        false_positive_abort_rate=false_positive_abort_rate,
        delta_v_overhead_ms=delta_v_overhead_ms,
        fdir_mode_counts=fdir_mode_counts,
        bogus_avoidance_burns=bogus_avoidance_burns,
        consensus_enabled=consensus_enabled,
        stale_packets_dropped=stale_packets_dropped,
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
        time_to_isolate_s=time_to_isolate_s,
        false_positive_abort_rate=false_positive_abort_rate,
        delta_v_overhead_ms=delta_v_overhead_ms,
        fdir_mode_counts=fdir_mode_counts,
        bogus_avoidance_burns=bogus_avoidance_burns,
        consensus_enabled=consensus_enabled,
        stale_packets_dropped=stale_packets_dropped,
    )
    trace: SimulationTrace | None = None
    if record_trace:
        detected_info: dict[str, tuple[float, str]] = {}
        cues_out: list[dict[str, object]] = []
        for cue, targets in planner.emitted_cues:
            prev_det = detected_info.get(cue.event_id)
            if prev_det is None or cue.detected_s < prev_det[0]:
                detected_info[cue.event_id] = (cue.detected_s, cue.source_sat_id)
            cues_out.append(
                {
                    "cue_id": cue.cue_id,
                    "event_id": cue.event_id,
                    "source_sat_id": cue.source_sat_id,
                    "target_sat_ids": list(targets),
                    "t_s": round(cue.detected_s, 1),
                    "delivered_via": cue.delivered_via,
                    "clear_sky_prob": round(cue.clear_sky_prob, 3),
                    "wire_size_bytes": cue.wire_size_bytes,
                }
            )
        ranked_events: list[tuple[int, float, dict[str, object]]] = []
        for ev in world.events:
            det = detected_info.get(ev.event_id)
            cap = captured_event_info.get(ev.event_id)
            if cap is not None:
                status = "CAPTURED"
                rank = 0
            elif det is not None:
                status = "DETECTED"
                rank = 1
            else:
                status = "MISSED"
                rank = 2
            ranked_events.append(
                (
                    rank,
                    ev.start_s,
                    {
                        "event_id": ev.event_id,
                        "kind": ev.kind,
                        "lat_deg": round(ev.lat_deg, 2),
                        "lon_deg": round(ev.lon_deg, 2),
                        "start_s": round(ev.start_s, 1),
                        "end_s": round(ev.end_s, 1),
                        "detected_s": round(det[0], 1) if det is not None else None,
                        "detected_by": det[1] if det is not None else None,
                        "captured_s": round(cap[0], 1) if cap is not None else None,
                        "captured_by": cap[1] if cap is not None else None,
                        "status": status,
                    },
                )
            )
        ranked_events.sort(key=lambda item: (item[0], item[1]))
        events_out = [item[2] for item in sorted(ranked_events[:80], key=lambda item: item[1])]
        ground_stations_out = [
            {
                "station_id": gs.station_id,
                "lat_deg": gs.lat_deg,
                "lon_deg": gs.lon_deg,
                "min_elevation_deg": gs.min_elevation_deg,
            }
            for gs in world.ground_stations
        ]
        sat_specs_out = [
            {
                "sat_id": s.sat_id,
                "role": s.role.value,
                "alt_km": round(s.sma_km - 6378.137, 1),
                "inc_deg": s.inc_deg,
                "sensor_fov_deg": s.sensor_fov_deg,
                "max_off_nadir_deg": s.max_off_nadir_deg,
                "max_slew_deg_s": s.max_slew_deg_s,
                "battery_wh": s.battery_wh,
                "propellant_dv_ms": s.propellant_dv_ms,
                "mass_kg": s.mass_kg,
            }
            for s in cfg.satellites
        ]
        space_weather_meta: dict[str, object] | None = None
        if weather_envelope is not None:
            space_weather_meta = dict(weather_envelope.to_dict())
            space_weather_meta["base_conjunction_floor_m"] = base_env.conjunction_floor_m
            space_weather_meta["effective_conjunction_floor_m"] = env.conjunction_floor_m
            space_weather_meta["storm_contingency_dv_per_orbit_ms"] = env.max_dv_per_orbit_ms
        trace = SimulationTrace(
            seed=seed,
            arm_id=arm.value,
            epoch_utc=cfg.epoch_utc,
            duration_s=duration_s,
            sample_interval_s=sample_every * dt_s,
            sat_roles={s.sat_id: s.role.value for s in cfg.satellites},
            sat_positions=trace_positions,
            conjunction_markers=conjunction_markers,
            verdicts=tuple(verdicts),
            timeline=timeline_frames,
            events=events_out,
            cues=cues_out,
            cloud_grid=_build_cloud_grid(world),
            ground_stations=ground_stations_out,
            envelope=_serialize_envelope(env),
            sat_specs=sat_specs_out,
            backend=shield.backend,
            space_weather=space_weather_meta,
            oblique_gsd_samples=oblique_gsd_samples,
            slew_dead_time_suppressed=slew_dead_time_suppressed,
            payload_curve_energy_wh=round(payload_curve_energy_wh, 6),
        )
    return SimulationResult(report=report, verdicts=tuple(verdicts), trace=trace)


def run_three_arm_comparison(
    seed: int,
    duration_hours: float = 6.0,
    dt_s: float = 30.0,
    faults: tuple[FaultType, ...] = (),
    config: ConstellationConfig | None = None,
    envelope: BehavioralEnvelope | None = None,
    cloud_data_path: str | Path | None = None,
    shield_backend: str | None = None,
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
            cloud_data_path=cloud_data_path,
            shield_backend=shield_backend,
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
    cloud_data_path: str | Path | None = None,
    shield_backend: str | None = None,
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
            cloud_data_path=cloud_data_path,
            shield_backend=shield_backend,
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


def build_czml_packets(trace: SimulationTrace) -> list[dict[str, object]]:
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

    return packets


def build_mission_bundle(result: SimulationResult) -> dict[str, object]:
    if result.trace is None:
        raise ValueError("SimulationResult has no trace; call run_simulation with record_trace=True.")
    trace = result.trace
    bundle: dict[str, object] = {
        "report": result.report.to_dict(),
        "czml": build_czml_packets(trace),
        "timeline": trace.timeline,
        "events": trace.events,
        "cues": trace.cues,
        "verdicts": _select_bundle_verdicts(trace),
        "cloud_grid": trace.cloud_grid,
        "ground_stations": trace.ground_stations,
        "envelope": trace.envelope,
        "backend": trace.backend,
        "sat_specs": trace.sat_specs,
    }
    if trace.space_weather is not None:
        bundle["space_weather"] = trace.space_weather
    return bundle


def export_czml(trace: SimulationTrace, output_path: str | Path) -> Path:
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    packets = build_czml_packets(trace)
    out.write_text(json.dumps(packets, separators=(",", ":")), encoding="utf-8")
    return out
