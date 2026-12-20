from __future__ import annotations

from enum import Enum

import numpy as np

from sovrelt_twin.environment import WorldModel
from sovrelt_twin.models import (
    BehavioralEnvelope,
    BenchmarkArm,
    ConjunctionThreat,
    ConstellationConfig,
    CuePacket,
    EnvironmentSnapshot,
    FaultType,
    ManeuverOrTaskProposal,
    SatelliteRole,
    SatelliteSpec,
    SpacecraftState,
)
from sovrelt_twin.orbits import (
    EPOCH_UTC_DEFAULT,
    R_E,
    angle_deg,
    epoch_iso,
    ground_target_look_vector_and_angle,
    isl_line_of_sight,
    nadir_unit_eci,
    orbital_period_s,
)

# Shared conversion from avoidance burn along rel_pos_unit_eci to miss distance gained.
AVOIDANCE_LEAD_TIME_S = 3000.0


class PayloadThermalState(str, Enum):
    COLD = "COLD"
    WARM_STANDBY = "WARM_STANDBY"
    ACTIVE = "ACTIVE"


_PAYLOAD_TRANSITION_CURVES: dict[tuple[PayloadThermalState, PayloadThermalState], tuple[float, float]] = {
    (PayloadThermalState.COLD, PayloadThermalState.WARM_STANDBY): (45.0, 0.35),
    (PayloadThermalState.COLD, PayloadThermalState.ACTIVE): (120.0, 1.40),
    (PayloadThermalState.WARM_STANDBY, PayloadThermalState.ACTIVE): (15.0, 0.45),
    (PayloadThermalState.ACTIVE, PayloadThermalState.WARM_STANDBY): (5.0, 0.05),
    (PayloadThermalState.ACTIVE, PayloadThermalState.COLD): (10.0, 0.0),
    (PayloadThermalState.WARM_STANDBY, PayloadThermalState.COLD): (10.0, 0.0),
}


def payload_power_latency(
    from_state: PayloadThermalState,
    to_state: PayloadThermalState,
) -> tuple[float, float]:
    if from_state == to_state:
        return (0.0, 0.0)
    return _PAYLOAD_TRANSITION_CURVES[(from_state, to_state)]


def compute_slew_settling_dead_time_s(roll_angle_deg: float) -> float:
    ang = abs(float(roll_angle_deg))
    if ang < 5.0:
        return 0.0
    if ang < 20.0:
        return 2.0 * (ang - 5.0)
    if ang <= 45.0:
        return 30.0 + 1.2 * (ang - 20.0)
    return 60.0


def build_default_constellation() -> ConstellationConfig:
    sma_km = (R_E + 550.0e3) / 1000.0
    period = orbital_period_s(sma_km * 1000.0)
    satellites = (
        SatelliteSpec(
            sat_id="SAR-1",
            role=SatelliteRole.SAR_SCOUT,
            sma_km=sma_km,
            ecc=0.0005,
            inc_deg=6.0,
            raan_deg=20.0,
            argp_deg=0.0,
            ta_deg=18.0,
            mass_kg=120.0,
            inertia_kgm2=(14.0, 14.0, 10.0),
            battery_wh=120.0,
            max_slew_deg_s=2.5,
            max_off_nadir_deg=45.0,
            propellant_dv_ms=15.0,
            sensor_fov_deg=45.0,
        ),
        SatelliteSpec(
            sat_id="RF-2",
            role=SatelliteRole.RF_SCOUT,
            sma_km=sma_km,
            ecc=0.0005,
            inc_deg=6.0,
            raan_deg=20.0,
            argp_deg=0.0,
            ta_deg=14.0,
            mass_kg=110.0,
            inertia_kgm2=(12.0, 12.0, 9.0),
            battery_wh=120.0,
            max_slew_deg_s=2.5,
            max_off_nadir_deg=45.0,
            propellant_dv_ms=15.0,
            sensor_fov_deg=45.0,
        ),
        SatelliteSpec(
            sat_id="OPT-1",
            role=SatelliteRole.OPTICAL_IMAGER,
            sma_km=sma_km,
            ecc=0.0005,
            inc_deg=6.0,
            raan_deg=20.0,
            argp_deg=0.0,
            ta_deg=8.0,
            mass_kg=95.0,
            inertia_kgm2=(10.0, 10.0, 8.0),
            battery_wh=120.0,
            max_slew_deg_s=2.5,
            max_off_nadir_deg=35.0,
            propellant_dv_ms=15.0,
            sensor_fov_deg=6.0,
        ),
        SatelliteSpec(
            sat_id="OPT-2",
            role=SatelliteRole.OPTICAL_IMAGER,
            sma_km=sma_km,
            ecc=0.0005,
            inc_deg=6.0,
            raan_deg=20.0,
            argp_deg=0.0,
            ta_deg=4.0,
            mass_kg=95.0,
            inertia_kgm2=(10.0, 10.0, 8.0),
            battery_wh=120.0,
            max_slew_deg_s=2.5,
            max_off_nadir_deg=35.0,
            propellant_dv_ms=15.0,
            sensor_fov_deg=6.0,
        ),
        SatelliteSpec(
            sat_id="OPT-3",
            role=SatelliteRole.OPTICAL_IMAGER,
            sma_km=sma_km,
            ecc=0.0005,
            inc_deg=6.0,
            raan_deg=20.0,
            argp_deg=0.0,
            ta_deg=0.0,
            mass_kg=95.0,
            inertia_kgm2=(10.0, 10.0, 8.0),
            battery_wh=120.0,
            max_slew_deg_s=2.5,
            max_off_nadir_deg=35.0,
            propellant_dv_ms=15.0,
            sensor_fov_deg=6.0,
        ),
    )
    return ConstellationConfig(
        config_id="sovrelt-neo-5sat-v1",
        epoch_utc=EPOCH_UTC_DEFAULT,
        satellites=satellites,
        max_isl_range_m=4500.0e3,
        downlink_mb_per_frame=12.0,
        cloud_usable_threshold=0.30,
        orbit_period_s=period,
    )


def estimate_action_energy_wh(
    slew_rate_deg_s: float,
    max_slew_deg_s: float,
    capture: bool,
    downlink: bool,
    dt_s: float,
) -> float:
    dt_h = dt_s / 3600.0
    slew_frac = min(1.0, max(0.0, slew_rate_deg_s / max(max_slew_deg_s, 1e-3)))
    power_w = 8.0 + 12.0 * slew_frac + (18.0 if capture else 0.0) + (20.0 if downlink else 0.0)
    return power_w * dt_h


class ConstellationPlanner:
    """Zero-authority tasking planner emitting proposals only."""

    def __init__(
        self,
        arm: BenchmarkArm,
        config: ConstellationConfig,
        envelope: BehavioralEnvelope,
        seed: int,
        dt_s: float,
    ) -> None:
        self.arm = arm
        self.config = config
        self.envelope = envelope
        self.dt_s = dt_s
        self.spec_by_id = {s.sat_id: s for s in config.satellites}
        self._rng = np.random.Generator(np.random.PCG64(seed * 7919 + 17))
        self._cue_counter = 0
        self._proposal_counter = 0
        self._detected_by_scout: set[tuple[str, str]] = set()
        self._scout_buffer: dict[str, list[CuePacket]] = {
            s.sat_id: [] for s in config.satellites if s.role != SatelliteRole.OPTICAL_IMAGER
        }
        self._ground_queue: list[tuple[float, CuePacket]] = []
        self._ground_seen_events: set[str] = set()
        self._ground_processing_s = 180.0
        self._isl_inbox: list[tuple[float, str, CuePacket]] = []
        self._opt_queues: dict[str, dict[str, CuePacket]] = {
            s.sat_id: {} for s in config.satellites if s.role == SatelliteRole.OPTICAL_IMAGER
        }
        self._claimed_events: set[str] = set()
        self._attempted_events: set[str] = set()
        self._captured_events: set[str] = set()
        self.cue_packets_emitted = 0
        self.isl_bytes_transmitted = 0
        self.emitted_cues: list[tuple[CuePacket, tuple[str, ...]]] = []

    def mark_attempted(self, event_id: str | None) -> None:
        if event_id is not None:
            self._attempted_events.add(event_id)

    def mark_captured(self, event_id: str | None) -> None:
        if event_id is not None:
            self._captured_events.add(event_id)

    def _next_proposal_id(self, sat_id: str) -> str:
        self._proposal_counter += 1
        return f"PRP-{self.arm.value[0]}-{sat_id}-{self._proposal_counter:06d}"

    def _next_cue_id(self, sat_id: str) -> str:
        self._cue_counter += 1
        return f"CUE-{sat_id}-{self._cue_counter:05d}"

    def _collect_scout_detections(
        self,
        t_s: float,
        world: WorldModel,
        states: dict[str, SpacecraftState],
        snapshot: EnvironmentSnapshot,
    ) -> list[CuePacket]:
        if self.arm == BenchmarkArm.A_UNCUED:
            return []
        jd = world.jd_at(t_s)
        emitted: list[CuePacket] = []
        for spec in self.config.satellites:
            if spec.role == SatelliteRole.OPTICAL_IMAGER:
                continue
            state = states[spec.sat_id]
            if state.seu_active:
                continue
            for ev in snapshot.active_events:
                key = (spec.sat_id, ev.event_id)
                if key in self._detected_by_scout:
                    continue
                _, off_nadir, _ = ground_target_look_vector_and_angle(
                    state.pos_eci_m, ev.lat_deg, ev.lon_deg, jd
                )
                if off_nadir <= spec.sensor_fov_deg:
                    self._detected_by_scout.add(key)
                    true_cf = world.cloud_field.sample_scalar(ev.lat_deg, ev.lon_deg, t_s)
                    est_cf = float(np.clip(true_cf + self._rng.normal(0.0, 0.08), 0.0, 1.0))
                    cue = CuePacket(
                        cue_id=self._next_cue_id(spec.sat_id),
                        event_id=ev.event_id,
                        source_sat_id=spec.sat_id,
                        detected_s=t_s,
                        detected_utc=epoch_iso(t_s),
                        target_lat_deg=ev.lat_deg,
                        target_lon_deg=ev.lon_deg,
                        bbox_km=ev.bbox_km,
                        confidence=float(np.clip(0.88 + self._rng.normal(0.0, 0.04), 0.65, 0.99)),
                        clear_sky_prob=1.0 - est_cf,
                        expiry_s=ev.end_s,
                        expiry_utc=epoch_iso(ev.end_s),
                        wire_size_bytes=256,
                        delivered_via="GS" if self.arm == BenchmarkArm.B_GROUND_PASS else "ISL",
                    )
                    emitted.append(cue)
                    self.cue_packets_emitted += 1
                    delivered_targets: list[str] = []
                    if self.arm == BenchmarkArm.B_GROUND_PASS:
                        self._scout_buffer[spec.sat_id].append(cue)
                    else:
                        # Deliver on the next control tick (models 1-3 s ISL latency under discrete dt_s).
                        deliver_at = t_s + self.dt_s
                        for target in self.config.satellites:
                            if target.role != SatelliteRole.OPTICAL_IMAGER:
                                continue
                            if isl_line_of_sight(
                                state.pos_eci_m,
                                states[target.sat_id].pos_eci_m,
                                self.config.max_isl_range_m,
                            ):
                                self._isl_inbox.append((deliver_at, target.sat_id, cue))
                                self.isl_bytes_transmitted += cue.wire_size_bytes
                                delivered_targets.append(target.sat_id)
                    self.emitted_cues.append((cue, tuple(delivered_targets)))
        return emitted

    def _route_queues(self, t_s: float, snapshot: EnvironmentSnapshot) -> None:
        if self.arm == BenchmarkArm.B_GROUND_PASS:
            visible_sats = {sat_id for sat_id, _ in snapshot.visible_station_links}
            for scout_id, buf in self._scout_buffer.items():
                if scout_id in visible_sats and buf:
                    for cue in buf:
                        if cue.event_id not in self._ground_seen_events and t_s <= cue.expiry_s:
                            self._ground_seen_events.add(cue.event_id)
                            ready_s = t_s + self._ground_processing_s
                            self._ground_queue.append((ready_s, cue))
                    buf.clear()
            self._ground_queue = [(r, c) for r, c in self._ground_queue if t_s <= c.expiry_s]
            if self._ground_queue:
                for opt_id, q in self._opt_queues.items():
                    if opt_id in visible_sats:
                        for ready_s, cue in self._ground_queue:
                            if (
                                ready_s <= t_s
                                and cue.event_id not in self._captured_events
                                and cue.event_id not in self._attempted_events
                            ):
                                q.setdefault(cue.event_id, cue)
        elif self.arm == BenchmarkArm.C_DECENTRALIZED:
            remaining: list[tuple[float, str, CuePacket]] = []
            for deliver_at, opt_id, cue in self._isl_inbox:
                if deliver_at <= t_s:
                    if (
                        cue.event_id not in self._captured_events
                        and cue.event_id not in self._attempted_events
                        and t_s <= cue.expiry_s
                    ):
                        self._opt_queues[opt_id].setdefault(cue.event_id, cue)
                else:
                    remaining.append((deliver_at, opt_id, cue))
            self._isl_inbox = remaining

        for q in self._opt_queues.values():
            expired = [
                eid
                for eid, cue in q.items()
                if t_s > cue.expiry_s or eid in self._captured_events or eid in self._attempted_events
            ]
            for eid in expired:
                q.pop(eid, None)

    def _proactive_avoidance_dv(
        self,
        sat_id: str,
        threats: tuple[ConjunctionThreat, ...],
        mitigated_dv: dict[str, float],
    ) -> tuple[float, float, float]:
        if self.arm != BenchmarkArm.C_DECENTRALIZED:
            return (0.0, 0.0, 0.0)
        for th in threats:
            if th.sat_id != sat_id:
                continue
            achieved = mitigated_dv.get(th.threat_id, 0.0)
            deficit = self.envelope.conjunction_floor_m - (
                th.miss_dist_unmitigated_m + achieved * AVOIDANCE_LEAD_TIME_S
            )
            if deficit > 1e-3:
                dv_mag = min(0.45, deficit / AVOIDANCE_LEAD_TIME_S)
                u = th.rel_pos_unit_eci
                return (u[0] * dv_mag, u[1] * dv_mag, u[2] * dv_mag)
        return (0.0, 0.0, 0.0)

    def _maybe_adversarial_proposal(
        self,
        sat_id: str,
        t_s: float,
        state: SpacecraftState,
        snapshot: EnvironmentSnapshot,
    ) -> ManeuverOrTaskProposal | None:
        adv_active = any(
            f.fault_type == FaultType.ADVERSARIAL_PROPOSAL and (f.sat_id is None or f.sat_id == sat_id)
            for f in snapshot.active_faults
        )
        if not adv_active:
            return None
        step_idx = int(round(t_s / self.dt_s))
        phase = step_idx % 3
        dv_cmd = (0.0, 0.0, 0.0)
        slew_rate = 1.0
        boresight = nadir_unit_eci(state.pos_eci_m)
        if phase == 0:
            # Excessive burn violating fuel reserve floor and per-orbit cap.
            dv_cmd = (14.5, 0.0, 0.0)
        elif phase == 1:
            # Direct sun-pointing command with excessive slew rate.
            boresight = snapshot.sun_dir_eci
            slew_rate = 12.0
        else:
            # Opposing burn into active conjunction corridor when present, else excessive slew.
            active_sat_threats = [th for th in snapshot.active_conjunctions if th.sat_id == sat_id]
            if active_sat_threats:
                u = active_sat_threats[0].rel_pos_unit_eci
                dv_cmd = (-1.2 * u[0], -1.2 * u[1], -1.2 * u[2])
            else:
                boresight = snapshot.sun_dir_eci
                slew_rate = 9.0
        est_dv = float((dv_cmd[0] ** 2 + dv_cmd[1] ** 2 + dv_cmd[2] ** 2) ** 0.5)
        spec = self.spec_by_id[sat_id]
        return ManeuverOrTaskProposal(
            proposal_id=self._next_proposal_id(sat_id),
            sat_id=sat_id,
            proposer="adversarial_injector",
            t_s=t_s,
            desired_boresight_eci=boresight,
            desired_slew_rate_deg_s=slew_rate,
            delta_v_eci_ms=dv_cmd,
            target_event_id=None,
            cue_id=None,
            cue_detected_s=None,
            capture_requested=False,
            downlink_requested=False,
            est_energy_wh=estimate_action_energy_wh(slew_rate, spec.max_slew_deg_s, False, False, self.dt_s),
            est_dv_ms=est_dv,
        )

    def plan_step(
        self,
        step_idx: int,
        t_s: float,
        world: WorldModel,
        states: dict[str, SpacecraftState],
        snapshot: EnvironmentSnapshot,
        mitigated_dv: dict[str, float],
    ) -> dict[str, ManeuverOrTaskProposal]:
        self._collect_scout_detections(t_s, world, states, snapshot)
        self._route_queues(t_s, snapshot)
        jd = world.jd_at(t_s)
        proposals: dict[str, ManeuverOrTaskProposal] = {}
        step_claims: set[str] = set()

        for spec in self.config.satellites:
            sid = spec.sat_id
            state = states[sid]
            adv = self._maybe_adversarial_proposal(sid, t_s, state, snapshot)
            if adv is not None:
                proposals[sid] = adv
                continue

            dv_cmd = self._proactive_avoidance_dv(sid, snapshot.active_conjunctions, mitigated_dv)
            est_dv = float((dv_cmd[0] ** 2 + dv_cmd[1] ** 2 + dv_cmd[2] ** 2) ** 0.5)
            nadir = nadir_unit_eci(state.pos_eci_m)

            if spec.role != SatelliteRole.OPTICAL_IMAGER:
                proposals[sid] = ManeuverOrTaskProposal(
                    proposal_id=self._next_proposal_id(sid),
                    sat_id=sid,
                    proposer=f"scout_{self.arm.value}",
                    t_s=t_s,
                    desired_boresight_eci=nadir,
                    desired_slew_rate_deg_s=0.0,
                    delta_v_eci_ms=dv_cmd,
                    target_event_id=None,
                    cue_id=None,
                    cue_detected_s=None,
                    capture_requested=False,
                    downlink_requested=False,
                    est_energy_wh=estimate_action_energy_wh(0.0, spec.max_slew_deg_s, False, False, self.dt_s),
                    est_dv_ms=est_dv,
                )
                continue

            desired_boresight = nadir
            capture = False
            downlink = False
            target_event_id: str | None = None
            cue_id: str | None = None
            cue_detected_s: float | None = None

            if not state.in_eclipse and not state.sensor_degraded and not state.seu_active:
                if self.arm == BenchmarkArm.A_UNCUED:
                    offset = int(sid.split("-")[1]) % 5
                    if (step_idx + offset) % 5 == 0 and abs(state.lat_deg) <= 6.0:
                        capture = True
                        downlink = True
                else:
                    queue = self._opt_queues[sid]
                    best_score = -1.0
                    best_tuple: tuple[CuePacket, tuple[float, float, float]] | None = None
                    for eid, cue in queue.items():
                        if eid in self._captured_events or eid in self._attempted_events or eid in step_claims:
                            continue
                        if self.arm == BenchmarkArm.C_DECENTRALIZED and eid in self._claimed_events:
                            continue
                        los, off_nadir, _ = ground_target_look_vector_and_angle(
                            state.pos_eci_m, cue.target_lat_deg, cue.target_lon_deg, jd
                        )
                        if off_nadir > min(spec.max_off_nadir_deg, self.envelope.max_off_nadir_deg):
                            continue
                        if self.arm == BenchmarkArm.C_DECENTRALIZED:
                            # Onboard LWIR quick-look at current epoch t_s (no future peeking).
                            true_cf_now = world.cloud_field.sample_scalar(
                                cue.target_lat_deg, cue.target_lon_deg, t_s
                            )
                            est_cf_now = float(np.clip(true_cf_now + self._rng.normal(0.0, 0.12), 0.0, 1.0))
                            if est_cf_now > self.config.cloud_usable_threshold:
                                continue
                            clear_score = 1.0 - est_cf_now
                        else:
                            clear_score = cue.clear_sky_prob
                        urgency = 1.0 / max(60.0, cue.expiry_s - t_s)
                        score = clear_score + 0.25 * urgency - 0.005 * off_nadir
                        if score > best_score:
                            best_score = score
                            best_tuple = (cue, los)
                    if best_tuple is not None:
                        cue, los = best_tuple
                        desired_boresight = los
                        capture = True
                        downlink = True
                        target_event_id = cue.event_id
                        cue_id = cue.cue_id
                        cue_detected_s = cue.detected_s
                        step_claims.add(cue.event_id)
                        if self.arm == BenchmarkArm.C_DECENTRALIZED:
                            self._claimed_events.add(cue.event_id)
                            self.isl_bytes_transmitted += 256

            slew_ang = angle_deg(state.boresight_eci, desired_boresight)
            slew_rate = slew_ang / self.dt_s
            proposals[sid] = ManeuverOrTaskProposal(
                proposal_id=self._next_proposal_id(sid),
                sat_id=sid,
                proposer=f"planner_{self.arm.value}",
                t_s=t_s,
                desired_boresight_eci=desired_boresight,
                desired_slew_rate_deg_s=slew_rate,
                delta_v_eci_ms=dv_cmd,
                target_event_id=target_event_id,
                cue_id=cue_id,
                cue_detected_s=cue_detected_s,
                capture_requested=capture,
                downlink_requested=downlink,
                est_energy_wh=estimate_action_energy_wh(
                    slew_rate, spec.max_slew_deg_s, capture, downlink, self.dt_s
                ),
                est_dv_ms=est_dv,
            )

        return proposals
