from __future__ import annotations

import ast
import math
from pathlib import Path

import pytest

from sovrelt_twin.moonshot_scenarios import (
    build_bench_submission_schema,
    build_bench_v01,
    compute_bench_hash,
    run_dual_operator_tcas,
    run_orbital_compute_g4_storm,
)

TWIN_ROOT = Path(__file__).resolve().parents[1]
MOONSHOT_PATH = TWIN_ROOT / "src" / "sovrelt_twin" / "moonshot_scenarios.py"
BANNED_IMPORTS = {"sovrelt_core", "nyx", "yamcs", "poliastro", "acado", "cosmos"}

EXPECTED_SCENARIOS = [
    "nominal_phase0_100seed",
    "shared_ephemeris_bias",
    "star_tracker_blind_90s",
    "thruster_loe_40",
    "dual_operator_tcas",
    "orbital_compute_g4_storm",
]
EXPECTED_STACKS = ["ground_pass_baseline", "unshielded_ai", "sovrelt_core"]
EXPECTED_BUNDLE_KEYS = {
    "czml",
    "timeline",
    "verdicts",
    "sat_specs",
    "envelope",
    "report",
    "cloud_grid",
    "ground_stations",
    "events",
    "cues",
    "backend",
    "arm",
    "seed",
    "faults",
    "tcas_meta",
    "reachability_tubes",
}
EXPECTED_TUBE_KEYS = {
    "t_s",
    "sat_id",
    "center_ric_m",
    "semi_axes_ric_m",
    "min_caz_clearance_m",
    "disjoint_from_koz",
}


@pytest.mark.parametrize("peer_mode", ["cooperative", "silent", "spoofed"])
def test_dual_operator_tcas_all_peer_modes(peer_mode: str) -> None:
    res = run_dual_operator_tcas(seed=42, duration_s=3600.0, dt_s=30.0, peer_mode=peer_mode)

    assert res["scenario_id"] == "DUAL_OPERATOR_TCAS"
    assert res["peer_mode"] == peer_mode
    assert float(res["pre_miss_m"]) < 150.0
    assert float(res["post_miss_m"]) >= 1000.0
    assert res["ground_blackout"] is True
    assert res["invariant_violations"] == 0
    assert res["privacy_masked"] is True
    assert res["qoco_status"] == "QOCO_SOLVED"
    assert 0.0 < float(res["solve_ms"]) < 1.0
    assert float(res["unc_margin_m"]) > 0.0
    assert res["solver_feasible"] is True
    assert res["disjoint_from_koz_at_tca"] is True
    assert float(res["min_tca_caz_clearance_m"]) > 0.0

    steps = res["handshake_steps"]
    assert isinstance(steps, list)
    if peer_mode == "cooperative":
        assert res["fdir_mode"] == "NOMINAL"
        assert [s["step"] for s in steps] == ["PROPOSAL", "COUNTER_BID", "COMMIT_A", "COMMIT_B"]
        assert float(res["dv_a_norm_ms"]) > float(res["dv_b_norm_ms"]) > 0.0
        assert 0.5 < float(res["split_ratio_a"]) < 1.0
        assert 0.0 < float(res["split_ratio_b"]) < 0.5
        assert res["peer_signature_valid"] is True
        assert res["peer_signature_status"] == "VALID"
    elif peer_mode == "silent":
        assert res["fdir_mode"] == "PEER_SILENT_UNILATERAL"
        assert any(s["step"] == "PEER_TIMEOUT" and s.get("peer_reply") is None for s in steps)
        assert float(res["dv_a_norm_ms"]) > 0.0
        assert float(res["dv_b_norm_ms"]) == 0.0
        assert float(res["split_ratio_a"]) == pytest.approx(1.0, abs=1e-9)
        assert float(res["split_ratio_b"]) == pytest.approx(0.0, abs=1e-9)
        assert res["peer_signature_valid"] is False
        assert res["peer_signature_status"] == "ABSENT"
    else:
        assert res["fdir_mode"] == "PEER_SPOOFED_UNILATERAL"
        assert any(s["step"] == "COUNTER_BID_SPOOFED" and s.get("rejected") is True for s in steps)
        assert any(s["step"] == "PEER_REJECTED" for s in steps)
        assert float(res["peer_residual_m"]) >= 1900.0
        assert float(res["claimed_miss_m"]) > 2000.0
        assert res["peer_signature_valid"] is False
        assert res["peer_signature_status"] == "INVALID"
        assert float(res["dv_a_norm_ms"]) > 0.0
        assert float(res["dv_b_norm_ms"]) == 0.0
        assert float(res["split_ratio_a"]) == pytest.approx(1.0, abs=1e-9)
        assert float(res["split_ratio_b"]) == pytest.approx(0.0, abs=1e-9)

    tubes = res["reachability_tubes"]
    assert isinstance(tubes, list) and len(tubes) > 0
    assert EXPECTED_TUBE_KEYS.issubset(tubes[0].keys())
    burn_s = float(res["burn_s"])
    t_vals = [float(t["t_s"]) for t in tubes]
    assert min(t_vals) == pytest.approx(burn_s, abs=1e-3)
    assert max(t_vals) == pytest.approx(3600.0, abs=1e-3)
    assert {str(t["sat_id"]) for t in tubes} == {"OP-A/EO-01", "OP-B/CMP-07"}

    tca_slices = [t for t in tubes if t.get("is_tca")]
    assert len(tca_slices) == 2
    for sl in tubes:
        assert len(sl["center_ric_m"]) == 3
        assert len(sl["semi_axes_ric_m"]) == 3
        assert all(math.isfinite(float(x)) and float(x) > 0.0 for x in sl["semi_axes_ric_m"])
        assert math.isfinite(float(sl["min_caz_clearance_m"]))
    for sl in tca_slices:
        assert sl["disjoint_from_koz"] is True
        assert float(sl["min_caz_clearance_m"]) > 0.0

    bundle = res["bundle"]
    assert isinstance(bundle, dict)
    assert EXPECTED_BUNDLE_KEYS.issubset(bundle.keys())
    assert bundle["reachability_tubes"] == tubes
    assert bundle["tcas_meta"]["peer_mode"] == peer_mode
    assert bundle["tcas_meta"]["disjoint_from_koz_at_tca"] is True
    assert bundle["tcas_meta"]["peer_signature_status"] == res["peer_signature_status"]

    rep = bundle["report"]
    assert rep["total_captures_attempted"] == 1
    assert rep["usable_captures"] == 1
    assert rep["usable_imagery_ratio"] == 1.0
    expected_tti = {"cooperative": None, "silent": 3.0, "spoofed": 4.0}[peer_mode]
    assert rep["time_to_isolate_s"] == expected_tti

    burn_frame = next(f for f in bundle["timeline"] if abs(float(f["t_s"]) - burn_s) < 1e-6)
    commit_pid = "TCAS-COMMIT-A" if peer_mode == "cooperative" else "TCAS-COMMIT-A-UNILATERAL"
    commit_verdict = next(v for v in bundle["verdicts"] if v["proposal_id"] == commit_pid)
    assert commit_verdict["issued_mode"] == burn_frame["sats"]["OP-A/EO-01"]["mode"]

    czml = bundle["czml"]
    assert isinstance(czml, list)
    by_id = {pkt["id"]: pkt for pkt in czml}
    assert "document" in by_id and "clock" in by_id["document"]
    for craft_id in ("OP-A/EO-01", "OP-B/CMP-07", "OP-A-UNMITIGATED", "OP-B-UNMITIGATED"):
        assert craft_id in by_id
    assert "GS-SG" in by_id
    assert "CNJ-DUAL-OP-TCA" in by_id
    for tube_id in ("TUBE-OP-A-TCA", "TUBE-OP-B-TCA"):
        assert tube_id in by_id
        assert "ellipsoid" in by_id[tube_id]
        assert by_id[tube_id]["properties"]["disjointFromKoz"] is True
        rgba = by_id[tube_id]["ellipsoid"]["material"]["solidColor"]["color"]["rgba"]
        assert 0 < rgba[3] < 255


def test_dual_operator_tcas_rejects_invalid_peer_mode() -> None:
    with pytest.raises(ValueError, match="peer_mode"):
        run_dual_operator_tcas(peer_mode="byzantine")


@pytest.mark.parametrize("sigma_exec_frac", [0.20, 0.22])
def test_dual_operator_tcas_scp_tightening_strict_clearance(sigma_exec_frac: float) -> None:
    res = run_dual_operator_tcas(
        seed=42, peer_mode="cooperative", sigma_pos_m=15.0, sigma_exec_frac=sigma_exec_frac
    )
    assert res["solver_feasible"] is True
    assert res["qoco_status"] == "QOCO_SOLVED"
    assert res["disjoint_from_koz_at_tca"] is True
    assert float(res["min_tca_caz_clearance_m"]) > 0.0
    assert res["invariant_violations"] == 0


@pytest.mark.parametrize(
    ("peer_mode", "sigma_pos_m", "sigma_exec_frac"),
    [
        ("cooperative", 15.0, 0.25),
        ("silent", 15.0, 0.25),
        ("spoofed", 15.0, 0.25),
        ("cooperative", 80.0, 0.02),
        ("silent", 80.0, 0.02),
        ("cooperative", 120.0, 0.02),
        ("silent", 120.0, 0.02),
    ],
)
def test_dual_operator_tcas_high_sigma_graceful_safe_hold(
    peer_mode: str, sigma_pos_m: float, sigma_exec_frac: float
) -> None:
    res = run_dual_operator_tcas(
        seed=42,
        peer_mode=peer_mode,
        sigma_pos_m=sigma_pos_m,
        sigma_exec_frac=sigma_exec_frac,
    )
    if res["solver_feasible"]:
        assert float(res["min_tca_caz_clearance_m"]) > 0.0
        assert res["disjoint_from_koz_at_tca"] is True
        assert res["invariant_violations"] == 0
    else:
        assert res["fdir_mode"] == "SAFE_HOLD_INFEASIBLE"
        assert res["disjoint_from_koz_at_tca"] is False
        assert float(res["dv_a_norm_ms"]) == 0.0
        assert float(res["dv_b_norm_ms"]) == 0.0
        assert int(res["invariant_violations"]) >= 1
        verdict = res["bundle"]["verdicts"][0]
        assert verdict["decision"] == "REJECTED"
        assert verdict["issued_mode"] == "SAFE_HOLD"
        assert "SOLVER_INFEASIBLE" in verdict["violated_codes"]


def test_orbital_compute_g4_storm_invariants() -> None:
    res = run_orbital_compute_g4_storm(seed=42, duration_s=5400.0, dt_s=30.0)
    assert res["scenario_id"] == "ORBITAL_COMPUTE_G4_STORM"
    assert res["weather"]["storm_scale"] == "G4"
    summary = res["summary"]
    assert float(summary["max_temp_c_shielded"]) <= 55.0
    assert float(summary["peer_max_temp_c_shielded"]) <= 55.0
    assert float(summary["max_temp_c_unshielded"]) > 55.0
    assert float(summary["alt_loss_m_feathered"]) < float(summary["alt_loss_m_unfeathered"])
    assert float(summary["mean_offloaded_load_pct"]) > 0.0
    assert int(summary["invariant_violations_shielded"]) == 0
    assert int(summary["thermal_violations_unshielded"]) > 0
    assert int(summary["conjunction_violations_unshielded"]) >= 1
    assert int(summary["conjunction_violations_shielded"]) == 0
    assert int(summary["invariant_violations_unshielded"]) > 0
    assert summary["conjunction_threat_id"] == "TH-G4-DEB-X01"
    assert int(summary["shield_eval_count"]) >= 1
    assert float(summary["shield_solve_ms"]) > 0.0
    verdict = res["verdict"]
    assert verdict is not None
    assert verdict["decision"] == "CLAMPED"
    assert "CONJUNCTION_CORRIDOR" in verdict["violated_codes"]
    assert float(verdict["issued_dv_ms"]) > 0.0
    assert len(str(verdict["audit_hash_sha256"])) == 64


def test_bench_v01_structure_finiteness_and_determinism() -> None:
    tcas_coop = run_dual_operator_tcas(seed=42, peer_mode="cooperative")
    g4 = run_orbital_compute_g4_storm(seed=42)
    b1 = build_bench_v01(seed=42, tcas_results={"cooperative": tcas_coop}, g4_storm=g4)
    b2 = build_bench_v01(seed=42, tcas_results={"cooperative": tcas_coop}, g4_storm=g4)
    schema = build_bench_submission_schema()
    allowed_origins = set(schema["$defs"]["scenarioMetrics"]["properties"]["data_origin"]["enum"])

    assert b1["schema"] == "sovrelt-bench-v0.1"
    assert b1["seed"] == 42
    assert list(b1["scenarios"].keys()) == EXPECTED_SCENARIOS
    assert b1["stacks"] == EXPECTED_STACKS
    assert len(str(b1["bench_hash_sha256"])) == 64
    assert b1["bench_hash_sha256"] == b2["bench_hash_sha256"]

    b_perturbed = {
        **b1,
        "scenarios": {
            sid: {
                stack_id: {
                    **row,
                    "p99_shield_latency_ms": (
                        None if row["p99_shield_latency_ms"] is None else 999.0
                    ),
                }
                for stack_id, row in sg.items()
            }
            for sid, sg in b1["scenarios"].items()
        },
    }
    assert compute_bench_hash(b_perturbed) == b1["bench_hash_sha256"]

    wcet_ref = b1["solver_wcet_reference"]
    assert wcet_ref is not None
    assert wcet_ref["data_origin"] == "solver-wcet-multithreat"
    assert (
        b1["scenarios"]["nominal_phase0_100seed"]["sovrelt_core"]["p99_shield_latency_ms"]
        != wcet_ref["p99_ms"]
    )
    assert (
        b1["scenarios"]["dual_operator_tcas"]["sovrelt_core"]["p99_shield_latency_ms"]
        == pytest.approx(float(tcas_coop["solve_ms"]), abs=1e-6)
    )
    assert b1["scenarios"]["dual_operator_tcas"]["sovrelt_core"]["latency_sample_count"] == 1
    assert (
        b1["scenarios"]["orbital_compute_g4_storm"]["ground_pass_baseline"]["data_origin"]
        == "analytical-unmitigated"
    )
    assert (
        b1["scenarios"]["orbital_compute_g4_storm"]["ground_pass_baseline"]["invariant_violations"]
        == 0
    )

    for scen_id in EXPECTED_SCENARIOS:
        row_group_1 = b1["scenarios"][scen_id]
        row_group_2 = b2["scenarios"][scen_id]
        assert list(row_group_1.keys()) == EXPECTED_STACKS
        for stack_id in EXPECTED_STACKS:
            m1 = row_group_1[stack_id]
            m2 = row_group_2[stack_id]
            for num_key in ("usable_yield_pct", "false_positive_abort_rate_pct", "dv_overhead_ms"):
                assert math.isfinite(float(m1[num_key]))
                assert m1[num_key] == m2[num_key]
            assert "usable_captures" in m1 and "attempted_captures" in m1
            assert "display_label" in m1 and len(str(m1["display_label"])) > 0
            assert "num_seeds" in m1 and int(m1["num_seeds"]) >= 1
            assert "latency_sample_count" in m1
            assert "timing_note" in m1
            assert isinstance(m1["invariant_violations"], int)
            assert m1["invariant_violations"] == m2["invariant_violations"]
            assert m1["data_origin"] == m2["data_origin"]
            assert m1["data_origin"] in allowed_origins
            lat = m1["p99_shield_latency_ms"]
            assert lat is None or (math.isfinite(float(lat)) and float(lat) >= 0.0)


def test_bench_submission_schema_draft_2020_12() -> None:
    schema = build_bench_submission_schema()
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    assert schema["type"] == "object"
    assert schema["additionalProperties"] is False
    for key in (
        "schema",
        "submission_id",
        "organization",
        "stack_name",
        "stack_version",
        "seed",
        "target_bench_hash_sha256",
        "num_seeds",
        "provenance",
        "scenarios",
    ):
        assert key in schema["required"]
    scen_schema = schema["properties"]["scenarios"]
    assert scen_schema["required"] == EXPECTED_SCENARIOS
    metrics_def = schema["$defs"]["scenarioMetrics"]
    assert metrics_def["additionalProperties"] is False
    for col in (
        "usable_yield_pct",
        "false_positive_abort_rate_pct",
        "invariant_violations",
        "dv_overhead_ms",
        "p99_shield_latency_ms",
        "data_origin",
        "num_seeds",
        "latency_sample_count",
    ):
        assert col in metrics_def["required"]
    assert "enum" in metrics_def["properties"]["data_origin"]
    assert "uncertainty" in metrics_def["properties"]
    assert "uncertainty" not in metrics_def["required"]
    unc_props = schema["$defs"]["uncertaintyStats"]["properties"]
    assert {"ci95_low", "ci95_high", "std"} == set(unc_props.keys())


def test_moonshot_scenarios_clean_room_imports() -> None:
    tree = ast.parse(MOONSHOT_PATH.read_text(encoding="utf-8"), filename=str(MOONSHOT_PATH))
    imported_roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported_roots.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported_roots.add(node.module.split(".")[0])
    assert imported_roots.isdisjoint(BANNED_IMPORTS), (
        f"Forbidden imports in moonshot_scenarios.py: {imported_roots & BANNED_IMPORTS}"
    )
