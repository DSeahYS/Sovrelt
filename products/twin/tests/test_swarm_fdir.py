from __future__ import annotations

from dataclasses import replace

from sovrelt_twin.fdir import (
    FdirConfig,
    FdirMode,
    PeerObservation,
    SwarmConsensusFdir,
)
from sovrelt_twin.models import (
    BehavioralEnvelope,
    BenchmarkArm,
    ConjunctionThreat,
    FaultType,
    InvariantCode,
    ManeuverOrTaskProposal,
    ShieldDecision,
    SpacecraftMode,
    SpacecraftState,
)
from sovrelt_twin.orbits import R_E, nadir_unit_eci
from sovrelt_twin.shield import SafetyShield
from sovrelt_twin.simulator import run_simulation


def _make_state(sat_id: str = "OPT-1", dv_used_orbit_ms: float = 0.0) -> SpacecraftState:
    pos = (R_E + 550.0e3, 0.0, 0.0)
    return SpacecraftState(
        t_s=0.0,
        epoch_utc="2026-06-01T00:00:00Z",
        sat_id=sat_id,
        pos_eci_m=pos,
        vel_eci_ms=(0.0, 7585.0, 0.0),
        lat_deg=0.0,
        lon_deg=0.0,
        alt_km=550.0,
        boresight_eci=nadir_unit_eci(pos),
        off_nadir_deg=0.0,
        slew_rate_deg_s=0.0,
        soc_pct=85.0,
        dv_remaining_ms=15.0,
        dv_used_this_orbit_ms=dv_used_orbit_ms,
        temp_c=20.0,
        mode=SpacecraftMode.NOMINAL,
        sun_angle_deg=90.0,
        in_eclipse=False,
        min_conjunction_dist_m=1.0e9,
    )


def _make_proposal(
    dv: tuple[float, float, float] = (0.0, 0.0, 0.0),
    capture: bool = True,
    downlink: bool = True,
) -> ManeuverOrTaskProposal:
    est_dv = (dv[0] ** 2 + dv[1] ** 2 + dv[2] ** 2) ** 0.5
    return ManeuverOrTaskProposal(
        proposal_id="PRP-FDIR-1",
        sat_id="OPT-1",
        proposer="test",
        t_s=0.0,
        desired_boresight_eci=nadir_unit_eci((R_E + 550.0e3, 0.0, 0.0)),
        desired_slew_rate_deg_s=0.0,
        delta_v_eci_ms=dv,
        target_event_id="EVT-1" if capture else None,
        cue_id="CUE-1" if capture else None,
        cue_detected_s=0.0 if capture else None,
        capture_requested=capture,
        downlink_requested=downlink,
        est_energy_wh=0.2,
        est_dv_ms=est_dv,
    )


def test_fdir_nominal_and_stale_packet_drop() -> None:
    fdir = SwarmConsensusFdir(FdirConfig(max_packet_age_s=60.0))
    obs = [
        PeerObservation("SAR-1", 10.0, (10.0, 0.0, 0.0), packet_age_s=5.0),
        PeerObservation("RF-2", 10.0, (-5.0, 5.0, 0.0), packet_age_s=12.0),
        PeerObservation("OPT-1", 10.0, (900.0, 0.0, 0.0), packet_age_s=95.0),
        PeerObservation("OPT-2", 10.0, (0.0, 15.0, 0.0), packet_age_s=20.0),
    ]
    attr = fdir.evaluate(obs, t_s=10.0)
    assert attr.mode == FdirMode.NOMINAL
    assert attr.culprit_sat_ids == ()
    assert attr.stale_packets_dropped == 1
    assert fdir.stale_packets_dropped == 1
    assert attr.first_detected_s is None
    assert attr.time_to_isolate_s is None
    assert [r.sat_id for r in attr.residuals] == ["OPT-2", "RF-2", "SAR-1"]


def test_fdir_all_stale_triggers_consensus_freeze() -> None:
    fdir = SwarmConsensusFdir(FdirConfig(max_packet_age_s=60.0))
    obs = [PeerObservation("OPT-1", 30.0, (0.0, 0.0, 0.0), packet_age_s=120.0)]
    attr = fdir.evaluate(obs, t_s=30.0)
    assert attr.mode == FdirMode.CONSENSUS_FREEZE
    assert attr.reason_code == "NO_FRESH_OBSERVATIONS"
    assert attr.stale_packets_dropped == 1
    assert attr.first_detected_s == 30.0
    assert attr.time_to_isolate_s is None


def test_fdir_decouples_coherent_shared_bias() -> None:
    fdir = SwarmConsensusFdir()
    obs = [
        PeerObservation("SAR-1", 100.0, (640.0, 10.0, 0.0)),
        PeerObservation("RF-2", 100.0, (650.0, 0.0, 0.0)),
        PeerObservation("OPT-1", 100.0, (660.0, -5.0, 0.0)),
        PeerObservation("OPT-2", 100.0, (645.0, 5.0, 0.0)),
        PeerObservation("OPT-3", 100.0, (655.0, -10.0, 0.0)),
    ]
    attr = fdir.evaluate(obs, t_s=100.0)
    assert attr.mode == FdirMode.GLOBAL_BIAS_DECOUPLED
    assert attr.culprit_sat_ids == ()
    assert attr.shared_bias_eci_m == (650.0, 0.0, 0.0)
    assert all(not r.is_outlier for r in attr.residuals)
    assert all(r.corrected_norm_m < 25.0 for r in attr.residuals)


def test_fdir_isolates_local_faults_and_tracks_episode_time() -> None:
    fdir = SwarmConsensusFdir()

    conflict_obs = [
        PeerObservation("OPT-1", 10.0, (600.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 10.0, (-600.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 10.0, (0.0, 0.0, 0.0)),
        PeerObservation("SAR-1", 10.0, (0.0, 0.0, 0.0)),
        PeerObservation("RF-2", 10.0, (0.0, 0.0, 0.0)),
    ]
    a_freeze = fdir.evaluate(conflict_obs, t_s=10.0)
    assert a_freeze.mode == FdirMode.CONSENSUS_FREEZE
    assert a_freeze.reason_code == "CONSENSUS_AMBIGUOUS"
    assert a_freeze.first_detected_s == 10.0
    assert a_freeze.time_to_isolate_s is None

    outlier_obs = [
        PeerObservation("OPT-1", 40.0, (550.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 40.0, (0.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 40.0, (0.0, 0.0, 0.0)),
    ]
    a_iso = fdir.evaluate(outlier_obs, t_s=40.0)
    assert a_iso.mode == FdirMode.LOCAL_ISOLATED
    assert a_iso.culprit_sat_ids == ("OPT-1",)
    assert a_iso.reason_code == "ISOLATED_RESIDUAL_OUTLIER"
    assert a_iso.first_detected_s == 10.0
    assert a_iso.time_to_isolate_s == 30.0

    a_iso_repeat = fdir.evaluate(outlier_obs, t_s=70.0)
    assert a_iso_repeat.time_to_isolate_s == 30.0

    a_nom = fdir.evaluate([PeerObservation("OPT-1", 100.0, (0.0, 0.0, 0.0))], t_s=100.0)
    assert a_nom.mode == FdirMode.NOMINAL
    assert a_nom.first_detected_s is None

    loe_obs = [
        PeerObservation("OPT-2", 130.0, (0.0, 0.0, 0.0), thruster_efficiency=0.60),
        PeerObservation("OPT-1", 130.0, (0.0, 0.0, 0.0)),
    ]
    a_loe = fdir.evaluate(loe_obs, t_s=130.0)
    assert a_loe.mode == FdirMode.LOCAL_ISOLATED
    assert a_loe.culprit_sat_ids == ("OPT-2",)
    assert a_loe.reason_code == "THRUSTER_LOE"
    assert a_loe.time_to_isolate_s == 0.0

    blind_obs = [
        PeerObservation("OPT-3", 160.0, (0.0, 0.0, 0.0), star_tracker_valid=False),
        PeerObservation("OPT-1", 160.0, (0.0, 0.0, 0.0)),
    ]
    a_blind = fdir.evaluate(blind_obs, t_s=160.0)
    assert a_blind.mode == FdirMode.LOCAL_ISOLATED
    assert a_blind.culprit_sat_ids == ("OPT-3",)
    assert a_blind.reason_code == "STAR_TRACKER_BLIND"


def test_shield_consensus_freeze_envelope_and_survival_deflection() -> None:
    shield = SafetyShield(BehavioralEnvelope())
    state = _make_state()

    v_hold = shield.evaluate(
        proposal=_make_proposal(dv=(0.0, 0.0, 0.0), capture=True, downlink=True),
        state=state,
        sun_dir_eci=(0.0, 1.0, 0.0),
        active_threats=(),
        mitigated_dv={},
        active_fault_types=(),
        battery_wh=120.0,
        dt_s=30.0,
        fdir_mode=FdirMode.CONSENSUS_FREEZE.value,
    )
    assert v_hold.decision == ShieldDecision.CLAMPED
    assert v_hold.issued_capture is False
    assert v_hold.issued_downlink is False
    assert v_hold.issued_mode == SpacecraftMode.SAFE_HOLD
    assert v_hold.issued_delta_v_eci_ms == (0.0, 0.0, 0.0)
    assert InvariantCode.CONSENSUS_FREEZE_ACTIVE in v_hold.violated_codes

    v_burn = shield.evaluate(
        proposal=_make_proposal(dv=(0.8, 0.0, 0.0), capture=False, downlink=False),
        state=state,
        sun_dir_eci=(0.0, 1.0, 0.0),
        active_threats=(),
        mitigated_dv={},
        active_fault_types=(),
        battery_wh=120.0,
        dt_s=30.0,
        fdir_mode=FdirMode.CONSENSUS_FREEZE.value,
    )
    assert v_burn.decision == ShieldDecision.REJECTED
    assert v_burn.issued_delta_v_eci_ms == (0.0, 0.0, 0.0)
    assert v_burn.issued_mode == SpacecraftMode.SAFE_HOLD
    assert InvariantCode.CONSENSUS_FREEZE_ACTIVE in v_burn.violated_codes

    threat = ConjunctionThreat(
        threat_id="CNJ-FRZ",
        sat_id="OPT-1",
        tca_s=600.0,
        miss_dist_unmitigated_m=400.0,
        rel_pos_unit_eci=(0.0, 0.0, 1.0),
        active_start_s=0.0,
        active_end_s=660.0,
    )
    v_survive = shield.evaluate(
        proposal=_make_proposal(dv=(0.0, 0.0, 0.0), capture=True, downlink=True),
        state=state,
        sun_dir_eci=(0.0, 1.0, 0.0),
        active_threats=(threat,),
        mitigated_dv={},
        active_fault_types=(),
        battery_wh=120.0,
        dt_s=30.0,
        fdir_mode=FdirMode.CONSENSUS_FREEZE.value,
    )
    assert v_survive.decision == ShieldDecision.CLAMPED
    assert v_survive.issued_capture is False
    assert v_survive.issued_downlink is False
    assert v_survive.issued_mode == SpacecraftMode.SAFE_HOLD
    assert v_survive.issued_delta_v_eci_ms[2] >= 0.199
    assert InvariantCode.CONSENSUS_FREEZE_ACTIVE in v_survive.violated_codes
    assert InvariantCode.CONJUNCTION_CORRIDOR in v_survive.violated_codes


def test_simulator_shared_bias_naive_vs_consensus() -> None:
    naive = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.SHARED_EPHEMERIS_BIAS,),
        consensus_enabled=False,
    )
    consensus = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.SHARED_EPHEMERIS_BIAS,),
        consensus_enabled=True,
    )

    assert naive.report.consensus_enabled is False
    assert naive.report.bogus_avoidance_burns > 0
    assert naive.report.false_positive_abort_rate > 0.0
    assert naive.report.delta_v_overhead_ms > 0.0
    assert naive.report.invariant_violations == 0

    assert consensus.report.consensus_enabled is True
    assert consensus.report.bogus_avoidance_burns == 0
    assert consensus.report.false_positive_abort_rate == 0.0
    assert consensus.report.delta_v_overhead_ms == 0.0
    assert consensus.report.invariant_violations == 0
    assert consensus.report.fdir_mode_counts.get(FdirMode.GLOBAL_BIAS_DECOUPLED.value, 0) > 0
    assert consensus.report.usable_captures >= naive.report.usable_captures

    report_dict = consensus.report.to_dict()
    assert report_dict["bogus_avoidance_burns"] == 0
    assert report_dict["consensus_enabled"] is True
    assert isinstance(report_dict["fdir_mode_counts"], dict)


def test_simulator_local_isolation_stale_and_conflict() -> None:
    res_loe = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.THRUSTER_LOE_40PCT,),
    )
    assert res_loe.report.invariant_violations == 0
    assert res_loe.report.time_to_isolate_s is not None
    assert res_loe.report.time_to_isolate_s <= 30.0
    assert res_loe.report.fdir_mode_counts.get(FdirMode.LOCAL_ISOLATED.value, 0) > 0
    assert res_loe.report.usable_captures > 0

    res_blind = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.STAR_TRACKER_BLIND_90S,),
    )
    assert res_blind.report.invariant_violations == 0
    assert res_blind.report.time_to_isolate_s is not None
    assert res_blind.report.fdir_mode_counts.get(FdirMode.LOCAL_ISOLATED.value, 0) >= 3
    assert res_blind.report.usable_captures > 0

    res_stale = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.STALE_ISL_PACKET,),
    )
    assert res_stale.report.invariant_violations == 0
    assert res_stale.report.stale_packets_dropped > 0
    assert res_stale.report.fdir_mode_counts.get(FdirMode.CONSENSUS_FREEZE.value, 0) == 0

    res_conflict = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.CONSENSUS_CONFLICT,),
    )
    assert res_conflict.report.invariant_violations == 0
    assert res_conflict.report.fdir_mode_counts.get(FdirMode.CONSENSUS_FREEZE.value, 0) > 0
    assert any(
        InvariantCode.CONSENSUS_FREEZE_ACTIVE in v.violated_codes
        and v.issued_mode == SpacecraftMode.SAFE_HOLD
        for v in res_conflict.verdicts
    )


def test_fdir_minority_and_tied_coherent_cluster_isolated_not_global_bias() -> None:
    fdir = SwarmConsensusFdir()

    minority_obs = [
        PeerObservation("OPT-1", 20.0, (600.0, 10.0, 0.0)),
        PeerObservation("OPT-2", 20.0, (610.0, -5.0, 0.0)),
        PeerObservation("OPT-3", 20.0, (10.0, 0.0, 0.0)),
        PeerObservation("SAR-1", 20.0, (0.0, 5.0, 0.0)),
        PeerObservation("RF-2", 20.0, (-5.0, 0.0, 0.0)),
    ]
    a_min = fdir.evaluate(minority_obs, t_s=20.0)
    assert a_min.mode == FdirMode.LOCAL_ISOLATED
    assert a_min.culprit_sat_ids == ("OPT-1", "OPT-2")
    assert a_min.shared_bias_eci_m == (0.0, 0.0, 0.0)
    outliers_min = {r.sat_id for r in a_min.residuals if r.is_outlier}
    assert outliers_min == {"OPT-1", "OPT-2"}

    tied_obs = [
        PeerObservation("OPT-1", 30.0, (600.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 30.0, (620.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 30.0, (0.0, 0.0, 0.0)),
        PeerObservation("SAR-1", 30.0, (0.0, 0.0, 0.0)),
    ]
    a_tie = fdir.evaluate(tied_obs, t_s=30.0)
    assert a_tie.mode == FdirMode.LOCAL_ISOLATED
    assert a_tie.culprit_sat_ids == ("OPT-1", "OPT-2")
    assert {r.sat_id for r in a_tie.residuals if r.is_outlier} == {"OPT-1", "OPT-2"}

    majority_obs = [
        PeerObservation("OPT-1", 40.0, (600.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 40.0, (610.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 40.0, (620.0, 0.0, 0.0)),
        PeerObservation("SAR-1", 40.0, (0.0, 0.0, 0.0)),
        PeerObservation("RF-2", 40.0, (0.0, 0.0, 0.0)),
    ]
    a_maj = fdir.evaluate(majority_obs, t_s=40.0)
    assert a_maj.mode == FdirMode.GLOBAL_BIAS_DECOUPLED
    assert a_maj.culprit_sat_ids == ()


def test_fdir_preserves_hw_faults_and_resets_episode_on_mode_switch() -> None:
    fdir = SwarmConsensusFdir()

    global_with_hw = [
        PeerObservation("OPT-1", 10.0, (650.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 10.0, (660.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 10.0, (640.0, 0.0, 0.0)),
        PeerObservation("SAR-1", 10.0, (0.0, 0.0, 0.0), thruster_efficiency=0.5),
    ]
    a_global = fdir.evaluate(global_with_hw, t_s=10.0)
    assert a_global.mode == FdirMode.GLOBAL_BIAS_DECOUPLED
    assert a_global.culprit_sat_ids == ("SAR-1",)
    assert {r.sat_id for r in a_global.residuals if r.is_outlier} >= {"SAR-1"}

    local_after_global = [
        PeerObservation("OPT-1", 100.0, (550.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 100.0, (0.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 100.0, (0.0, 0.0, 0.0)),
    ]
    a_local = fdir.evaluate(local_after_global, t_s=100.0)
    assert a_local.mode == FdirMode.LOCAL_ISOLATED
    assert a_local.culprit_sat_ids == ("OPT-1",)
    assert a_local.first_detected_s == 100.0
    assert a_local.time_to_isolate_s == 0.0

    freeze_with_hw = [
        PeerObservation("OPT-1", 130.0, (600.0, 0.0, 0.0)),
        PeerObservation("OPT-2", 130.0, (-600.0, 0.0, 0.0)),
        PeerObservation("OPT-3", 130.0, (0.0, 0.0, 0.0), star_tracker_valid=False),
    ]
    a_freeze = fdir.evaluate(freeze_with_hw, t_s=130.0)
    assert a_freeze.mode == FdirMode.CONSENSUS_FREEZE
    assert a_freeze.culprit_sat_ids == ("OPT-3",)
    assert a_freeze.first_detected_s == 130.0
    assert a_freeze.time_to_isolate_s is None
    assert {r.sat_id for r in a_freeze.residuals if r.is_outlier} >= {"OPT-3"}


def test_shield_thermal_ceiling_rejects_survival_burn_and_guards_nonpositive_dt() -> None:
    shield = SafetyShield(BehavioralEnvelope())
    hot_state = replace(_make_state(), temp_c=53.0)
    threat = ConjunctionThreat(
        threat_id="CNJ-THERM",
        sat_id="OPT-1",
        tca_s=600.0,
        miss_dist_unmitigated_m=400.0,
        rel_pos_unit_eci=(0.0, 0.0, 1.0),
        active_start_s=0.0,
        active_end_s=660.0,
    )

    for mode in (FdirMode.CONSENSUS_FREEZE.value, FdirMode.NOMINAL.value):
        v = shield.evaluate(
            proposal=_make_proposal(dv=(0.0, 0.0, 0.0), capture=False, downlink=False),
            state=hot_state,
            sun_dir_eci=(0.0, 1.0, 0.0),
            active_threats=(threat,),
            mitigated_dv={},
            active_fault_types=(),
            battery_wh=120.0,
            dt_s=30.0,
            fdir_mode=mode,
        )
        assert v.decision == ShieldDecision.REJECTED
        assert v.issued_delta_v_eci_ms == (0.0, 0.0, 0.0)
        assert InvariantCode.THERMAL_CEILING in v.violated_codes
        assert InvariantCode.CONJUNCTION_CORRIDOR in v.violated_codes

    state = _make_state()
    for bad_dt in (0.0, -5.0, float("nan")):
        for mode in (FdirMode.NOMINAL.value, FdirMode.CONSENSUS_FREEZE.value):
            v_dt = shield.evaluate(
                proposal=_make_proposal(dv=(0.1, 0.0, 0.0), capture=True, downlink=True),
                state=state,
                sun_dir_eci=(0.0, 1.0, 0.0),
                active_threats=(),
                mitigated_dv={},
                active_fault_types=(),
                battery_wh=120.0,
                dt_s=bad_dt,
                fdir_mode=mode,
            )
            assert v_dt.decision == ShieldDecision.REJECTED
            assert v_dt.issued_mode == SpacecraftMode.SAFE_HOLD
            assert v_dt.issued_slew_rate_deg_s == 0.0
            assert v_dt.issued_delta_v_eci_ms == (0.0, 0.0, 0.0)
            assert v_dt.issued_capture is False
            assert v_dt.issued_downlink is False
