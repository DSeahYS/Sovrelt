from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

Vec3 = tuple[float, float, float]


class SatelliteRole(str, Enum):
    SAR_SCOUT = "SAR_SCOUT"
    RF_SCOUT = "RF_SCOUT"
    OPTICAL_IMAGER = "OPTICAL_IMAGER"


class SpacecraftMode(str, Enum):
    NOMINAL = "NOMINAL"
    SLEWING = "SLEWING"
    IMAGING = "IMAGING"
    SAFE_HOLD = "SAFE_HOLD"


class BenchmarkArm(str, Enum):
    A_UNCUED = "A_UNCUED"
    B_GROUND_PASS = "B_GROUND_PASS"
    C_DECENTRALIZED = "C_DECENTRALIZED"


class ShieldDecision(str, Enum):
    APPROVED = "APPROVED"
    CLAMPED = "CLAMPED"
    REJECTED = "REJECTED"


class InvariantCode(str, Enum):
    FUEL_RESERVE_FLOOR = "FUEL_RESERVE_FLOOR"
    PER_ORBIT_DV_CAP = "PER_ORBIT_DV_CAP"
    CONJUNCTION_CORRIDOR = "CONJUNCTION_CORRIDOR"
    SUN_KEEPOUT_CONE = "SUN_KEEPOUT_CONE"
    SLEW_RATE_LIMIT = "SLEW_RATE_LIMIT"
    BATTERY_SOC_FLOOR = "BATTERY_SOC_FLOOR"
    THERMAL_CEILING = "THERMAL_CEILING"
    WATCHDOG_SEU_SAFE_HOLD = "WATCHDOG_SEU_SAFE_HOLD"
    CONSENSUS_FREEZE_ACTIVE = "CONSENSUS_FREEZE_ACTIVE"
    GLOBAL_BIAS_DECOUPLED = "GLOBAL_BIAS_DECOUPLED"
    LOCAL_NODE_ISOLATED = "LOCAL_NODE_ISOLATED"


class FaultType(str, Enum):
    GROUND_BLACKOUT = "GROUND_BLACKOUT"
    OPTICAL_DROPOUT = "OPTICAL_DROPOUT"
    ADVERSARIAL_PROPOSAL = "ADVERSARIAL_PROPOSAL"
    SEU_WATCHDOG = "SEU_WATCHDOG"
    SHARED_EPHEMERIS_BIAS = "SHARED_EPHEMERIS_BIAS"
    THRUSTER_LOE_40PCT = "THRUSTER_LOE_40PCT"
    STAR_TRACKER_BLIND_90S = "STAR_TRACKER_BLIND_90S"
    STALE_ISL_PACKET = "STALE_ISL_PACKET"
    CONSENSUS_CONFLICT = "CONSENSUS_CONFLICT"


@dataclass(frozen=True, slots=True)
class SatelliteSpec:
    sat_id: str
    role: SatelliteRole
    sma_km: float
    ecc: float
    inc_deg: float
    raan_deg: float
    argp_deg: float
    ta_deg: float
    mass_kg: float
    inertia_kgm2: Vec3
    battery_wh: float
    max_slew_deg_s: float
    max_off_nadir_deg: float
    propellant_dv_ms: float
    sensor_fov_deg: float


@dataclass(frozen=True, slots=True)
class ConstellationConfig:
    config_id: str
    epoch_utc: str
    satellites: tuple[SatelliteSpec, ...]
    max_isl_range_m: float
    downlink_mb_per_frame: float
    cloud_usable_threshold: float
    orbit_period_s: float


@dataclass(frozen=True, slots=True)
class SpacecraftState:
    t_s: float
    epoch_utc: str
    sat_id: str
    pos_eci_m: Vec3
    vel_eci_ms: Vec3
    lat_deg: float
    lon_deg: float
    alt_km: float
    boresight_eci: Vec3
    off_nadir_deg: float
    slew_rate_deg_s: float
    soc_pct: float
    dv_remaining_ms: float
    dv_used_this_orbit_ms: float
    temp_c: float
    mode: SpacecraftMode
    sun_angle_deg: float
    in_eclipse: bool
    min_conjunction_dist_m: float
    seu_active: bool = False
    sensor_degraded: bool = False
    fdir_mode: str = "NOMINAL"
    isolated: bool = False
    thruster_efficiency: float = 1.0
    star_tracker_blind: bool = False


@dataclass(frozen=True, slots=True)
class BehavioralEnvelope:
    envelope_id: str = "neo-phase0-v1"
    min_dv_reserve_ms: float = 3.0
    max_dv_per_orbit_ms: float = 0.50
    conjunction_floor_m: float = 1000.0
    sun_keepout_half_angle_deg: float = 25.0
    max_slew_deg_s: float = 2.5
    min_soc_pct: float = 20.0
    max_temp_c: float = 55.0
    max_off_nadir_deg: float = 35.0
    target_priority_weights: tuple[tuple[str, float], ...] = (
        ("dark_vessel", 1.0),
        ("oil_spill", 0.85),
    )


@dataclass(frozen=True, slots=True)
class MaritimeEvent:
    event_id: str
    kind: str
    lat_deg: float
    lon_deg: float
    bbox_km: float
    start_s: float
    end_s: float
    priority: float


@dataclass(frozen=True, slots=True)
class GroundStation:
    station_id: str
    lat_deg: float
    lon_deg: float
    min_elevation_deg: float = 10.0


@dataclass(frozen=True, slots=True)
class ConjunctionThreat:
    threat_id: str
    sat_id: str
    tca_s: float
    miss_dist_unmitigated_m: float
    rel_pos_unit_eci: Vec3
    active_start_s: float
    active_end_s: float


@dataclass(frozen=True, slots=True)
class FaultEvent:
    fault_id: str
    fault_type: FaultType
    sat_id: str | None
    start_s: float
    end_s: float
    severity: float = 1.0


@dataclass(frozen=True, slots=True)
class EnvironmentSnapshot:
    t_s: float
    epoch_utc: str
    cloud_mean: float
    sun_dir_eci: Vec3
    active_events: tuple[MaritimeEvent, ...]
    visible_station_links: tuple[tuple[str, str], ...]
    active_conjunctions: tuple[ConjunctionThreat, ...]
    active_faults: tuple[FaultEvent, ...]


@dataclass(frozen=True, slots=True)
class CuePacket:
    cue_id: str
    event_id: str
    source_sat_id: str
    detected_s: float
    detected_utc: str
    target_lat_deg: float
    target_lon_deg: float
    bbox_km: float
    confidence: float
    clear_sky_prob: float
    expiry_s: float
    expiry_utc: str
    wire_size_bytes: int = 256
    delivered_via: str = "ISL"


@dataclass(frozen=True, slots=True)
class ManeuverOrTaskProposal:
    proposal_id: str
    sat_id: str
    proposer: str
    t_s: float
    desired_boresight_eci: Vec3 | None
    desired_slew_rate_deg_s: float
    delta_v_eci_ms: Vec3
    target_event_id: str | None
    cue_id: str | None
    cue_detected_s: float | None
    capture_requested: bool
    downlink_requested: bool
    est_energy_wh: float
    est_dv_ms: float


@dataclass(frozen=True, slots=True)
class SafetyShieldVerdict:
    proposal_id: str
    sat_id: str
    t_s: float
    decision: ShieldDecision
    issued_boresight_eci: Vec3
    issued_slew_rate_deg_s: float
    issued_delta_v_eci_ms: Vec3
    issued_capture: bool
    issued_downlink: bool
    issued_mode: SpacecraftMode
    violated_codes: tuple[InvariantCode, ...]
    backend: str
    solve_ms: float
    audit_hash_sha256: str


@dataclass(frozen=True, slots=True)
class BenchmarkRunReport:
    seed: int
    arm_id: str
    total_captures_attempted: int
    usable_captures: int
    usable_imagery_ratio: float
    unique_events_captured: int
    cue_to_capture_median_s: float
    cue_to_capture_p95_s: float
    wasted_downlink_mb: float
    total_dv_ms: float
    slew_energy_wh: float
    invariant_violations: int
    watchdog_recoveries: int
    shield_approved: int
    shield_clamped: int
    shield_rejected: int
    shield_p99_ms: float
    report_hash_sha256: str
    time_to_isolate_s: float | None = None
    false_positive_abort_rate: float = 0.0
    delta_v_overhead_ms: float = 0.0
    fdir_mode_counts: dict[str, int] = field(default_factory=dict)
    bogus_avoidance_burns: int = 0
    consensus_enabled: bool = True
    stale_packets_dropped: int = 0

    def to_dict(self) -> dict[str, int | float | str | bool | None | dict[str, int]]:
        return {
            "seed": self.seed,
            "arm_id": self.arm_id,
            "total_captures_attempted": self.total_captures_attempted,
            "usable_captures": self.usable_captures,
            "usable_imagery_ratio": self.usable_imagery_ratio,
            "unique_events_captured": self.unique_events_captured,
            "cue_to_capture_median_s": self.cue_to_capture_median_s,
            "cue_to_capture_p95_s": self.cue_to_capture_p95_s,
            "wasted_downlink_mb": self.wasted_downlink_mb,
            "total_dv_ms": self.total_dv_ms,
            "slew_energy_wh": self.slew_energy_wh,
            "invariant_violations": self.invariant_violations,
            "watchdog_recoveries": self.watchdog_recoveries,
            "shield_approved": self.shield_approved,
            "shield_clamped": self.shield_clamped,
            "shield_rejected": self.shield_rejected,
            "shield_p99_ms": self.shield_p99_ms,
            "report_hash_sha256": self.report_hash_sha256,
            "time_to_isolate_s": self.time_to_isolate_s,
            "false_positive_abort_rate": self.false_positive_abort_rate,
            "delta_v_overhead_ms": self.delta_v_overhead_ms,
            "fdir_mode_counts": dict(self.fdir_mode_counts),
            "bogus_avoidance_burns": self.bogus_avoidance_burns,
            "consensus_enabled": self.consensus_enabled,
            "stale_packets_dropped": self.stale_packets_dropped,
        }


@dataclass(frozen=True, slots=True)
class ArmAggregate:
    arm_id: str
    mean_captures_attempted: float
    mean_usable_captures: float
    mean_usable_imagery_ratio: float
    mean_unique_events_captured: float
    mean_cue_to_capture_median_s: float
    mean_cue_to_capture_p95_s: float
    mean_wasted_downlink_mb: float
    mean_total_dv_ms: float
    mean_slew_energy_wh: float
    total_invariant_violations: int
    total_watchdog_recoveries: int
    max_shield_p99_ms: float

    def to_dict(self) -> dict[str, int | float | str]:
        return {
            "arm_id": self.arm_id,
            "mean_captures_attempted": self.mean_captures_attempted,
            "mean_usable_captures": self.mean_usable_captures,
            "mean_usable_imagery_ratio": self.mean_usable_imagery_ratio,
            "mean_unique_events_captured": self.mean_unique_events_captured,
            "mean_cue_to_capture_median_s": self.mean_cue_to_capture_median_s,
            "mean_cue_to_capture_p95_s": self.mean_cue_to_capture_p95_s,
            "mean_wasted_downlink_mb": self.mean_wasted_downlink_mb,
            "mean_total_dv_ms": self.mean_total_dv_ms,
            "mean_slew_energy_wh": self.mean_slew_energy_wh,
            "total_invariant_violations": self.total_invariant_violations,
            "total_watchdog_recoveries": self.total_watchdog_recoveries,
            "max_shield_p99_ms": self.max_shield_p99_ms,
        }


@dataclass(frozen=True, slots=True)
class MonteCarloSummary:
    num_seeds: int
    duration_hours: float
    dt_s: float
    arms: tuple[ArmAggregate, ...]

    def to_dict(self) -> dict[str, object]:
        return {
            "num_seeds": self.num_seeds,
            "duration_hours": self.duration_hours,
            "dt_s": self.dt_s,
            "arms": [arm.to_dict() for arm in self.arms],
        }
