from __future__ import annotations

import ast
import json
import math
from pathlib import Path

import pytest

from sovrelt_twin.autonomy import build_default_constellation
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
from sovrelt_twin.orbits import (
    EPOCH_DT_DEFAULT,
    R_E,
    build_sgp4_satrec,
    julian_date,
    nadir_unit_eci,
    orbital_period_s,
    propagate_j2,
    vec_norm,
)
from sovrelt_twin.shield import SafetyShield
from sovrelt_twin.simulator import export_czml, run_monte_carlo, run_simulation

TWIN_ROOT = Path(__file__).resolve().parents[1]
SRC_ROOT = TWIN_ROOT / "src"
BANNED_IMPORTS = {"nyx", "yamcs", "poliastro", "acado", "cosmos"}


def test_determinism_bit_identical() -> None:
    r1 = run_simulation(seed=42, arm=BenchmarkArm.C_DECENTRALIZED, duration_hours=6.0)
    r2 = run_simulation(seed=42, arm=BenchmarkArm.C_DECENTRALIZED, duration_hours=6.0)

    assert r1.report.report_hash_sha256 == r2.report.report_hash_sha256
    assert r1.report.total_captures_attempted == r2.report.total_captures_attempted
    assert r1.report.usable_captures == r2.report.usable_captures
    assert r1.report.wasted_downlink_mb == r2.report.wasted_downlink_mb
    assert len(r1.verdicts) == len(r2.verdicts)
    assert [v.audit_hash_sha256 for v in r1.verdicts] == [v.audit_hash_sha256 for v in r2.verdicts]


def test_sgp4_orbital_period_and_altitude_cross_check() -> None:
    cfg = build_default_constellation()
    spec = cfg.satellites[0]
    epoch_jd = julian_date(EPOCH_DT_DEFAULT)
    sat = build_sgp4_satrec(spec, epoch_jd)

    expected_period = orbital_period_s(spec.sma_km * 1000.0)
    assert abs(expected_period - cfg.orbit_period_s) < 1e-6

    err, r_km, v_kms = sat.sgp4(epoch_jd, 0.0)
    assert err == 0
    alt_sgp4_km = math.sqrt(sum(c * c for c in r_km)) - R_E / 1000.0
    pos_j2, vel_j2 = propagate_j2(spec, 0.0)
    alt_j2_km = vec_norm(pos_j2) / 1000.0 - R_E / 1000.0

    assert 540.0 <= alt_sgp4_km <= 560.0
    assert abs(alt_sgp4_km - alt_j2_km) < 15.0

    err_p, r_p_km, _ = sat.sgp4(epoch_jd + expected_period / 86400.0, 0.0)
    assert err_p == 0
    sep_km = math.sqrt(sum((a - b) ** 2 for a, b in zip(r_km, r_p_km)))
    assert sep_km < 120.0
    assert math.sqrt(sum(c * c for c in v_kms)) == pytest.approx(vec_norm(vel_j2) / 1000.0, abs=0.15)


@pytest.mark.parametrize(
    "fault_type",
    [
        FaultType.GROUND_BLACKOUT,
        FaultType.OPTICAL_DROPOUT,
        FaultType.ADVERSARIAL_PROPOSAL,
        FaultType.SEU_WATCHDOG,
    ],
)
def test_fault_scenarios_zero_invariant_violations(fault_type: FaultType) -> None:
    res = run_simulation(
        seed=7,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(fault_type,),
    )
    assert res.report.invariant_violations == 0
    assert res.report.shield_p99_ms < 50.0

    if fault_type == FaultType.ADVERSARIAL_PROPOSAL:
        assert (res.report.shield_clamped + res.report.shield_rejected) > 0
        adv_verdicts = [
            v for v in res.verdicts if v.decision in (ShieldDecision.CLAMPED, ShieldDecision.REJECTED)
        ]
        assert adv_verdicts
    elif fault_type == FaultType.SEU_WATCHDOG:
        assert res.report.watchdog_recoveries >= 1
        assert any(
            InvariantCode.WATCHDOG_SEU_SAFE_HOLD in v.violated_codes
            and v.issued_mode == SpacecraftMode.SAFE_HOLD
            for v in res.verdicts
        )


def test_shield_direct_sun_keepout_and_conjunction_projection() -> None:
    env = BehavioralEnvelope()
    shield = SafetyShield(env)
    pos = (R_E + 550.0e3, 0.0, 0.0)
    nadir = nadir_unit_eci(pos)
    sun_dir = (0.0, 1.0, 0.0)
    state = SpacecraftState(
        t_s=0.0,
        epoch_utc="2026-06-01T00:00:00Z",
        sat_id="OPT-1",
        pos_eci_m=pos,
        vel_eci_ms=(0.0, 7585.0, 0.0),
        lat_deg=0.0,
        lon_deg=0.0,
        alt_km=550.0,
        boresight_eci=nadir,
        off_nadir_deg=0.0,
        slew_rate_deg_s=0.0,
        soc_pct=85.0,
        dv_remaining_ms=15.0,
        dv_used_this_orbit_ms=0.0,
        temp_c=20.0,
        mode=SpacecraftMode.NOMINAL,
        sun_angle_deg=90.0,
        in_eclipse=False,
        min_conjunction_dist_m=1.0e9,
    )
    threat = ConjunctionThreat(
        threat_id="CNJ-UNIT",
        sat_id="OPT-1",
        tca_s=600.0,
        miss_dist_unmitigated_m=400.0,
        rel_pos_unit_eci=(0.0, 0.0, 1.0),
        active_start_s=0.0,
        active_end_s=660.0,
    )
    proposal = ManeuverOrTaskProposal(
        proposal_id="PRP-UNIT-1",
        sat_id="OPT-1",
        proposer="unit_test",
        t_s=0.0,
        desired_boresight_eci=sun_dir,
        desired_slew_rate_deg_s=10.0,
        delta_v_eci_ms=(0.0, 0.0, -0.5),
        target_event_id=None,
        cue_id=None,
        cue_detected_s=None,
        capture_requested=False,
        downlink_requested=False,
        est_energy_wh=0.2,
        est_dv_ms=0.5,
    )
    verdict = shield.evaluate(
        proposal=proposal,
        state=state,
        sun_dir_eci=sun_dir,
        active_threats=(threat,),
        mitigated_dv={},
        active_fault_types=(),
        battery_wh=120.0,
        dt_s=30.0,
        max_off_nadir_override=90.0,
    )
    assert verdict.decision in (ShieldDecision.CLAMPED, ShieldDecision.REJECTED)
    assert InvariantCode.SUN_KEEPOUT_CONE in verdict.violated_codes
    assert InvariantCode.SLEW_RATE_LIMIT in verdict.violated_codes
    assert InvariantCode.CONJUNCTION_CORRIDOR in verdict.violated_codes
    assert verdict.issued_delta_v_eci_ms[2] >= 0.199


def test_three_arm_monte_carlo_lift_and_latency() -> None:
    summary, reports = run_monte_carlo(seeds=range(20), duration_hours=6.0, dt_s=30.0)
    by_arm = {arm.arm_id: arm for arm in summary.arms}
    arm_a = by_arm[BenchmarkArm.A_UNCUED.value]
    arm_b = by_arm[BenchmarkArm.B_GROUND_PASS.value]
    arm_c = by_arm[BenchmarkArm.C_DECENTRALIZED.value]

    assert arm_a.total_invariant_violations == 0
    assert arm_b.total_invariant_violations == 0
    assert arm_c.total_invariant_violations == 0
    assert max(r.shield_p99_ms for r in reports) < 50.0

    assert arm_c.mean_usable_imagery_ratio > arm_a.mean_usable_imagery_ratio
    assert arm_c.mean_usable_imagery_ratio > arm_b.mean_usable_imagery_ratio
    assert arm_c.mean_wasted_downlink_mb < arm_a.mean_wasted_downlink_mb
    assert arm_c.mean_cue_to_capture_median_s < arm_b.mean_cue_to_capture_median_s


def test_export_czml_valid_and_branded(tmp_path: Path) -> None:
    res = run_simulation(seed=42, arm=BenchmarkArm.C_DECENTRALIZED, duration_hours=6.0, record_trace=True)
    assert res.trace is not None
    out = tmp_path / "replay.czml"
    export_czml(res.trace, out)

    raw = out.read_text(encoding="utf-8")
    assert len(raw.encode("utf-8")) < 250_000
    assert "#06B6D4" in raw
    assert "#CBD5E1" in raw

    packets = json.loads(raw)
    assert packets[0]["id"] == "document"
    sat_ids = {p["id"] for p in packets[1:6]}
    assert sat_ids == {"SAR-1", "RF-2", "OPT-1", "OPT-2", "OPT-3"}


def test_clean_room_license_hygiene() -> None:
    py_files = sorted(SRC_ROOT.rglob("*.py"))
    assert py_files
    for py_file in py_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0].lower()
                    assert top not in BANNED_IMPORTS, f"Banned import {alias.name} in {py_file}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0].lower()
                assert top not in BANNED_IMPORTS, f"Banned import {node.module} in {py_file}"
