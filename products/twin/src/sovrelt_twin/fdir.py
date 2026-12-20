from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from enum import Enum

import numpy as np

from sovrelt_twin.models import Vec3
from sovrelt_twin.orbits import normalize_vec3, vec_dot, vec_norm


class FdirMode(str, Enum):
    NOMINAL = "NOMINAL"
    LOCAL_ISOLATED = "LOCAL_ISOLATED"
    GLOBAL_BIAS_DECOUPLED = "GLOBAL_BIAS_DECOUPLED"
    CONSENSUS_FREEZE = "CONSENSUS_FREEZE"


@dataclass(frozen=True, slots=True)
class PeerObservation:
    sat_id: str
    t_s: float
    residual_eci_m: Vec3
    packet_age_s: float = 0.0
    thruster_efficiency: float = 1.0
    star_tracker_valid: bool = True
    health_ok: bool = True


@dataclass(frozen=True, slots=True)
class ConsensusResidual:
    sat_id: str
    raw_residual_m: Vec3
    corrected_residual_m: Vec3
    norm_m: float
    corrected_norm_m: float
    is_outlier: bool


@dataclass(frozen=True, slots=True)
class FaultAttribution:
    mode: FdirMode
    culprit_sat_ids: tuple[str, ...]
    shared_bias_eci_m: Vec3
    reason_code: str
    residuals: tuple[ConsensusResidual, ...]
    stale_packets_dropped: int
    first_detected_s: float | None
    time_to_isolate_s: float | None
    t_s: float


@dataclass(frozen=True, slots=True)
class FdirConfig:
    max_packet_age_s: float = 60.0
    residual_threshold_m: float = 250.0
    shared_bias_coherence_cos: float = 0.85
    min_coherent_peers: int = 2
    thruster_loe_threshold: float = 0.75


def _find_coherent_cluster(
    peers: Sequence[PeerObservation],
    cos_threshold: float,
    min_size: int,
) -> list[PeerObservation]:
    if len(peers) < min_size:
        return []
    unit_vecs = [normalize_vec3(p.residual_eci_m) for p in peers]
    best: list[PeerObservation] = []
    for i in range(len(peers)):
        cluster_idx = [i]
        for j in range(len(peers)):
            if j == i:
                continue
            if all(vec_dot(unit_vecs[j], unit_vecs[k]) >= cos_threshold for k in cluster_idx):
                cluster_idx.append(j)
        if len(cluster_idx) > len(best):
            best = [peers[k] for k in cluster_idx]
    return best if len(best) >= min_size else []


def _median_bias(peers: Sequence[PeerObservation]) -> Vec3:
    arr = np.array([p.residual_eci_m for p in peers], dtype=np.float64)
    med = np.median(arr, axis=0)
    return (float(med[0]), float(med[1]), float(med[2]))


class SwarmConsensusFdir:
    """Separates shared ephemeris biases from single-craft faults and ambiguous conflicts."""

    def __init__(self, config: FdirConfig | None = None) -> None:
        self.config = config or FdirConfig()
        self.stale_packets_dropped: int = 0
        self._active_episode_start_s: float | None = None
        self._active_episode_key: str | None = None
        self._active_mode: FdirMode | None = None
        self._episode_first_detected_s: dict[str, float] = {}
        self._episode_time_to_isolate_s: dict[str, float] = {}

    def _local_fault_reasons(self, obs: PeerObservation) -> list[str]:
        reasons: list[str] = []
        if obs.thruster_efficiency < self.config.thruster_loe_threshold:
            reasons.append("THRUSTER_LOE")
        if not obs.star_tracker_valid:
            reasons.append("STAR_TRACKER_BLIND")
        if not obs.health_ok:
            reasons.append("LOCAL_HEALTH_FAULT")
        return reasons

    def _record_episode(
        self,
        episode_key: str,
        mode: FdirMode,
        t_s: float,
        fault_onset_s: float | None,
    ) -> tuple[float | None, float | None]:
        if mode == FdirMode.NOMINAL:
            self._active_episode_start_s = None
            self._active_episode_key = None
            self._active_mode = None
            self._episode_first_detected_s.clear()
            self._episode_time_to_isolate_s.clear()
            return (None, None)

        if (
            self._active_episode_key is not None
            and episode_key != self._active_episode_key
            and self._active_mode != FdirMode.CONSENSUS_FREEZE
        ):
            self._active_episode_start_s = None
            self._episode_first_detected_s.clear()
            self._episode_time_to_isolate_s.clear()

        if self._active_episode_start_s is None:
            self._active_episode_start_s = t_s if fault_onset_s is None else min(t_s, fault_onset_s)

        self._active_episode_key = episode_key
        self._active_mode = mode

        if episode_key not in self._episode_first_detected_s:
            self._episode_first_detected_s[episode_key] = self._active_episode_start_s

        first_detected_s = self._episode_first_detected_s[episode_key]
        if mode == FdirMode.CONSENSUS_FREEZE:
            return (first_detected_s, None)

        if episode_key not in self._episode_time_to_isolate_s:
            self._episode_time_to_isolate_s[episode_key] = round(max(0.0, t_s - first_detected_s), 6)
        return (first_detected_s, self._episode_time_to_isolate_s[episode_key])

    def evaluate(
        self,
        observations: Sequence[PeerObservation],
        t_s: float,
        fault_onset_s: float | None = None,
    ) -> FaultAttribution:
        cfg = self.config
        fresh: list[PeerObservation] = []
        dropped_this_step = 0
        for obs in observations:
            if obs.packet_age_s > cfg.max_packet_age_s:
                dropped_this_step += 1
            else:
                fresh.append(obs)
        self.stale_packets_dropped += dropped_this_step
        fresh.sort(key=lambda o: o.sat_id)

        if not fresh:
            if dropped_this_step > 0:
                first_s, tti_s = self._record_episode(
                    "NO_FRESH_OBSERVATIONS", FdirMode.CONSENSUS_FREEZE, t_s, fault_onset_s
                )
                return FaultAttribution(
                    mode=FdirMode.CONSENSUS_FREEZE,
                    culprit_sat_ids=(),
                    shared_bias_eci_m=(0.0, 0.0, 0.0),
                    reason_code="NO_FRESH_OBSERVATIONS",
                    residuals=(),
                    stale_packets_dropped=dropped_this_step,
                    first_detected_s=first_s,
                    time_to_isolate_s=tti_s,
                    t_s=t_s,
                )
            first_s, tti_s = self._record_episode("NOMINAL", FdirMode.NOMINAL, t_s, fault_onset_s)
            return FaultAttribution(
                mode=FdirMode.NOMINAL,
                culprit_sat_ids=(),
                shared_bias_eci_m=(0.0, 0.0, 0.0),
                reason_code="NO_OBSERVATIONS",
                residuals=(),
                stale_packets_dropped=0,
                first_detected_s=first_s,
                time_to_isolate_s=tti_s,
                t_s=t_s,
            )

        hw_fault_map: dict[str, list[str]] = {}
        healthy_high: list[PeerObservation] = []
        healthy_low: list[PeerObservation] = []
        for obs in fresh:
            reasons = self._local_fault_reasons(obs)
            if reasons:
                hw_fault_map[obs.sat_id] = reasons
                continue
            if vec_norm(obs.residual_eci_m) > cfg.residual_threshold_m:
                healthy_high.append(obs)
            else:
                healthy_low.append(obs)

        cluster = _find_coherent_cluster(
            healthy_high,
            cos_threshold=cfg.shared_bias_coherence_cos,
            min_size=cfg.min_coherent_peers,
        )
        cluster_ids = {p.sat_id for p in cluster}
        unclustered_high = [p for p in healthy_high if p.sat_id not in cluster_ids]

        mode = FdirMode.NOMINAL
        culprit_sat_ids: tuple[str, ...] = ()
        shared_bias: Vec3 = (0.0, 0.0, 0.0)
        reason_code = "NOMINAL"
        episode_key = "NOMINAL"

        if cluster and not unclustered_high:
            if len(cluster) > len(healthy_low):
                mode = FdirMode.GLOBAL_BIAS_DECOUPLED
                culprit_sat_ids = tuple(sorted(hw_fault_map))
                shared_bias = _median_bias(cluster)
                reason_code = "SHARED_EPHEMERIS_BIAS"
                episode_key = "GLOBAL_BIAS"
            else:
                culprits = sorted(set(hw_fault_map) | cluster_ids)
                mode = FdirMode.LOCAL_ISOLATED
                culprit_sat_ids = tuple(culprits)
                reason_code = "ISOLATED_RESIDUAL_OUTLIER"
                episode_key = f"LOCAL:{','.join(culprits)}"
        elif len(healthy_high) == 1 and len(healthy_low) >= 2:
            culprits = sorted(set(hw_fault_map) | {healthy_high[0].sat_id})
            mode = FdirMode.LOCAL_ISOLATED
            culprit_sat_ids = tuple(culprits)
            reason_code = "ISOLATED_RESIDUAL_OUTLIER"
            episode_key = f"LOCAL:{','.join(culprits)}"
        elif healthy_high:
            mode = FdirMode.CONSENSUS_FREEZE
            culprit_sat_ids = tuple(sorted(hw_fault_map))
            reason_code = "CONSENSUS_AMBIGUOUS"
            episode_key = "CONSENSUS_AMBIGUOUS"
        elif hw_fault_map:
            culprits = sorted(hw_fault_map)
            distinct_reasons = sorted({r for rs in hw_fault_map.values() for r in rs})
            mode = FdirMode.LOCAL_ISOLATED
            culprit_sat_ids = tuple(culprits)
            reason_code = distinct_reasons[0] if len(distinct_reasons) == 1 else "LOCAL_HARDWARE_FAULT"
            episode_key = f"LOCAL:{','.join(culprits)}"

        first_s, tti_s = self._record_episode(episode_key, mode, t_s, fault_onset_s)
        culprit_set = set(culprit_sat_ids)
        residuals: list[ConsensusResidual] = []
        for obs in fresh:
            raw = obs.residual_eci_m
            corrected = (
                raw[0] - shared_bias[0],
                raw[1] - shared_bias[1],
                raw[2] - shared_bias[2],
            )
            raw_norm = vec_norm(raw)
            corr_norm = vec_norm(corrected)
            residuals.append(
                ConsensusResidual(
                    sat_id=obs.sat_id,
                    raw_residual_m=raw,
                    corrected_residual_m=corrected,
                    norm_m=raw_norm,
                    corrected_norm_m=corr_norm,
                    is_outlier=(obs.sat_id in culprit_set) or (corr_norm > cfg.residual_threshold_m),
                )
            )

        return FaultAttribution(
            mode=mode,
            culprit_sat_ids=culprit_sat_ids,
            shared_bias_eci_m=shared_bias,
            reason_code=reason_code,
            residuals=tuple(residuals),
            stale_packets_dropped=dropped_this_step,
            first_detected_s=first_s,
            time_to_isolate_s=tti_s,
            t_s=t_s,
        )
