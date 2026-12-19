from __future__ import annotations

import ast
import json
import math
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

import brahe
import numpy as np
import pytest
from scipy.linalg import expm

from sovrelt_twin import cli, orbits
from sovrelt_twin.cara import (
    compute_pc_chan,
    compute_pc_foster_alfano,
    project_to_bplane,
    size_pc_avoidance_burn,
)
from sovrelt_twin.estimation import (
    propagate_attitude_rk4,
    quat_to_dcm,
    run_mekf_and_rts,
    simulate_attitude_scenario,
)
from sovrelt_twin.mpc import (
    KozConstraint,
    MpcProblem,
    benchmark_mpc,
    hcw_matrices,
    solve_hcw_socp_mpc,
)

TWIN_ROOT = Path(__file__).resolve().parents[1]
SRC_PKG = TWIN_ROOT / "src" / "sovrelt_twin"
NEW_MODULES = ("mpc.py", "estimation.py", "cara.py")
BANNED_IMPORTS = {"nyx", "yamcs", "poliastro", "acado", "cosmos"}
ALLOWED_TOP_IMPORTS = {
    "__future__",
    "dataclasses",
    "math",
    "time",
    "numpy",
    "scipy",
    "qoco",
    "sovrelt_twin",
}


def test_hcw_matrices_match_matrix_exponential() -> None:
    sma_m = orbits.R_E + 500.0e3
    n = math.sqrt(orbits.MU / (sma_m**3))
    dt_s = 60.0

    a_id, b_id = hcw_matrices(n, 0.0)
    np.testing.assert_allclose(a_id, np.eye(6), atol=1e-14)
    np.testing.assert_allclose(b_id, np.vstack([np.zeros((3, 3)), np.eye(3)]), atol=1e-14)

    a_c = np.array(
        [
            [0.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            [0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0, 0.0, 0.0, 1.0],
            [3.0 * n * n, 0.0, 0.0, 0.0, 2.0 * n, 0.0],
            [0.0, 0.0, 0.0, -2.0 * n, 0.0, 0.0],
            [0.0, 0.0, -n * n, 0.0, 0.0, 0.0],
        ],
        dtype=np.float64,
    )
    a_ref = expm(a_c * dt_s)
    a_d, b_d = hcw_matrices(n, dt_s)
    np.testing.assert_allclose(a_d, a_ref, rtol=1e-11, atol=1e-11)
    np.testing.assert_allclose(b_d, a_d[:, 3:6], atol=1e-15)


def test_mpc_rpo_convergence_and_active_koz_avoidance() -> None:
    sma_m = orbits.R_E + 500.0e3
    n = math.sqrt(orbits.MU / (sma_m**3))
    x0 = np.array([30.0, -50.0, 10.0, 0.0, 0.0, 0.0], dtype=np.float64)
    x_ref = np.array([0.0, 0.0, 0.0, 0.0, 0.0, 0.0], dtype=np.float64)

    base_prob = MpcProblem(
        x0=x0,
        x_ref=x_ref,
        mean_motion_rad_s=n,
        dt_s=60.0,
        horizon=12,
        u_max_ms=0.25,
        dv_budget_ms=0.50,
    )
    sol_free = solve_hcw_socp_mpc(base_prob)
    assert sol_free.feasible
    assert sol_free.dynamics_residual < 1e-6
    assert np.linalg.norm(sol_free.states[-1, :3]) < 5.0
    assert np.linalg.norm(sol_free.states[-1, :3]) < 0.1 * np.linalg.norm(x0[:3])
    u_norms = np.linalg.norm(sol_free.controls, axis=1)
    assert np.all(u_norms <= sol_free.sigma + 1e-6)
    assert sol_free.total_dv_ms <= base_prob.dv_budget_ms + 1e-6

    # Pick a KOZ plane strictly violated by the unconstrained trajectory at step 6.
    koz_step = 6
    unconstrained_r_rad = float(sol_free.states[koz_step, 0])
    min_dist = unconstrained_r_rad + 10.0
    koz_prob = replace(
        base_prob,
        koz_constraints=(KozConstraint(step_idx=koz_step, normal_rtn=(1.0, 0.0, 0.0), min_dist_m=min_dist),),
    )
    sol_koz = solve_hcw_socp_mpc(koz_prob)
    assert sol_koz.feasible
    assert sol_koz.dynamics_residual < 1e-6
    assert sol_koz.max_koz_violation_m <= 1e-4
    assert sol_koz.states[koz_step, 0] >= min_dist - 1e-4


def test_mpc_benchmark_25_seeded_problems() -> None:
    report = benchmark_mpc(iters=25, horizon=12, seed=42)
    assert report["feasible_rate"] == 1.0
    assert float(report["max_dynamics_residual"]) < 1e-6
    assert float(report["max_koz_violation_m"]) <= 1e-4
    assert float(report["p99_ms"]) < 10.0


def test_attitude_rk4_norm_momentum_and_saturation() -> None:
    inertia = (12.0, 15.0, 10.0)
    q = np.array([0.1, -0.2, 0.3, 0.9], dtype=np.float64)
    q /= np.linalg.norm(q)
    omega = np.array([0.05, -0.03, 0.04], dtype=np.float64)
    h_rw = np.array([0.1, -0.05, 0.02], dtype=np.float64)

    # Zero disturbance torque preserves inertial angular momentum norm.
    h_inert_0 = quat_to_dcm(q) @ (np.array(inertia) * omega + h_rw)
    q_cur, w_cur, h_cur = q.copy(), omega.copy(), h_rw.copy()
    for _ in range(100):
        q_cur, w_cur, h_cur = propagate_attitude_rk4(
            q_cur,
            w_cur,
            h_cur,
            tau_rw_cmd=np.array([0.005, -0.004, 0.003]),
            inertia_diag=inertia,
            dt_s=0.1,
            tau_max_nm=0.01,
            h_max_nms=0.5,
            tau_dist=None,
        )
        assert abs(float(np.linalg.norm(q_cur)) - 1.0) < 1e-12
        assert q_cur[3] >= 0.0

    h_inert_f = quat_to_dcm(q_cur) @ (np.array(inertia) * w_cur + h_cur)
    np.testing.assert_allclose(h_inert_f, h_inert_0, atol=1e-9)

    # Torque clipping: commanding 1.0 Nm limits wheel momentum change to tau_max * dt_s.
    _, _, h_tok = propagate_attitude_rk4(
        q,
        np.zeros(3),
        np.zeros(3),
        tau_rw_cmd=np.array([1.0, -1.0, 0.0]),
        inertia_diag=inertia,
        dt_s=0.5,
        tau_max_nm=0.01,
        h_max_nms=0.5,
    )
    np.testing.assert_allclose(h_tok, np.array([0.005, -0.005, 0.0]), atol=1e-12)

    # Momentum saturation: wheel already at +h_max with positive command produces zero torque.
    _, w_sat, h_sat = propagate_attitude_rk4(
        np.array([0.0, 0.0, 0.0, 1.0]),
        np.zeros(3),
        np.array([0.5, -0.5, 0.0]),
        tau_rw_cmd=np.array([0.01, -0.01, 0.0]),
        inertia_diag=inertia,
        dt_s=1.0,
        tau_max_nm=0.01,
        h_max_nms=0.5,
    )
    np.testing.assert_allclose(h_sat, np.array([0.5, -0.5, 0.0]), atol=1e-12)
    np.testing.assert_allclose(w_sat, np.zeros(3), atol=1e-12)


def test_mekf_active_accuracy_and_rts_blackout_improvement() -> None:
    scenario = simulate_attitude_scenario(seed=42)
    report = run_mekf_and_rts(scenario)

    assert report.mekf_active_rms_deg < 0.05
    assert report.rts_active_rms_deg < 0.05
    assert report.rts_blackout_rms_deg < report.mekf_blackout_rms_deg
    assert report.bias_final_err_deg_s < 0.02
    assert np.allclose(np.linalg.norm(report.q_mekf, axis=1), 1.0, atol=1e-12)
    assert np.allclose(np.linalg.norm(report.q_rts, axis=1), 1.0, atol=1e-12)
    assert np.all(report.q_mekf[:, 3] >= 0.0)
    assert np.all(report.q_rts[:, 3] >= 0.0)


def test_cara_centered_isotropic_exact_and_anisotropic_agreement() -> None:
    sigma = 200.0
    hbr_m = 20.0
    rel_pos = np.array([0.0, 0.0, 0.0], dtype=np.float64)
    rel_vel = np.array([0.0, 7500.0, 0.0], dtype=np.float64)
    cov_iso = np.eye(3, dtype=np.float64) * (sigma * sigma)

    exact = 1.0 - math.exp(-(hbr_m * hbr_m) / (2.0 * sigma * sigma))
    pc_f_iso = compute_pc_foster_alfano(rel_pos, rel_vel, cov_iso, hbr_m)
    pc_c_iso = compute_pc_chan(rel_pos, rel_vel, cov_iso, hbr_m)
    assert pc_f_iso == pytest.approx(exact, rel=1e-10, abs=1e-14)
    assert pc_c_iso == pytest.approx(exact, rel=1e-10, abs=1e-14)

    # Non-centered anisotropic encounter with rotated 3D covariance.
    theta = math.radians(32.0)
    rot = np.array(
        [
            [math.cos(theta), 0.0, -math.sin(theta)],
            [0.0, 1.0, 0.0],
            [math.sin(theta), 0.0, math.cos(theta)],
        ],
        dtype=np.float64,
    )
    cov_aniso = rot @ np.diag([250.0**2, 800.0**2, 160.0**2]) @ rot.T
    r_miss = np.array([140.0, 12.0, -60.0], dtype=np.float64)
    geom = project_to_bplane(r_miss, rel_vel, cov_aniso)
    assert abs(float(np.dot(geom.zeta_hat, geom.eta_hat))) < 1e-12
    assert abs(float(np.dot(geom.xi_hat, geom.eta_hat))) < 1e-12
    assert abs(float(np.dot(geom.zeta_hat, geom.xi_hat))) < 1e-12
    assert geom.miss_distance_m == pytest.approx(math.hypot(140.0, -60.0), abs=1e-9)

    pc_f = compute_pc_foster_alfano(r_miss, rel_vel, cov_aniso, hbr_m)
    pc_c = compute_pc_chan(r_miss, rel_vel, cov_aniso, hbr_m, terms=8)
    assert pc_f > 1e-4
    assert abs(pc_f - pc_c) / pc_f < 5e-3


def test_cara_avoidance_burn_reduces_pc_and_meets_miss_floor() -> None:
    rel_pos = np.array([150.0, 0.0, 0.0], dtype=np.float64)
    rel_vel = np.array([0.0, 7500.0, 0.0], dtype=np.float64)
    cov = np.diag([250.0**2, 800.0**2, 180.0**2]).astype(np.float64)
    hbr_m = 20.0

    burn = size_pc_avoidance_burn(
        rel_pos,
        rel_vel,
        cov,
        hbr_m=hbr_m,
        tca_s=3600.0,
        target_pc=1e-7,
        min_miss_m=1000.0,
        max_dv_ms=0.50,
    )
    assert burn.pc_initial > 1e-4
    assert burn.feasible
    assert burn.pc_post <= 1e-7
    assert burn.miss_post_m >= 1000.0
    assert burn.dv_mag_ms <= 0.50 + 1e-6
    assert burn.backend == "qoco-socp"


def test_brahe_mit_cross_check_frames_and_period() -> None:
    brahe.initialize_eop()

    for alt_km in (400.0, 500.0, 700.0, 1200.0):
        a_m = orbits.R_E + alt_km * 1000.0
        assert abs(brahe.orbital_period(a_m) - orbits.orbital_period_s(a_m)) < 1e-3

    # J2000 epoch cross-check against GMST ECI->ECEF rotation.
    dt_j2000 = datetime(2000, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    jd_j2000 = orbits.julian_date(dt_j2000)
    ep_j2000 = brahe.Epoch.from_datetime(2000, 1, 1, 12, 0, 0, 0.0, brahe.TimeSystem.UTC)
    r_eci = np.array([6878137.0, 1200000.0, 500000.0], dtype=np.float64)
    r_ecef_b = brahe.position_eci_to_ecef(ep_j2000, r_eci)
    theta = orbits.gmst_rad(jd_j2000)
    c, s = math.cos(theta), math.sin(theta)
    r_ecef_o = np.array([c * r_eci[0] + s * r_eci[1], -s * r_eci[0] + c * r_eci[1], r_eci[2]])
    # Difference reflects UT1-UTC, polar motion, and nutation omitted in pure GMST.
    assert float(np.linalg.norm(r_ecef_b - r_ecef_o)) < 500.0
    assert abs(float(np.linalg.norm(r_ecef_b)) - float(np.linalg.norm(r_ecef_o))) < 1e-6

    # RTN covariance transformation cross-check.
    state_eci = np.array([7000.0e3, 1000.0e3, 500.0e3, -1000.0, 7400.0, 900.0], dtype=np.float64)
    r_vec = state_eci[:3]
    v_vec = state_eci[3:]
    r_hat = r_vec / np.linalg.norm(r_vec)
    n_vec = np.cross(r_vec, v_vec)
    n_hat = n_vec / np.linalg.norm(n_vec)
    t_hat = np.cross(n_hat, r_hat)
    rot_rtn = np.vstack([r_hat, t_hat, n_hat])

    cov_pos = np.array(
        [
            [40000.0, 3500.0, -1200.0],
            [3500.0, 90000.0, 2100.0],
            [-1200.0, 2100.0, 25000.0],
        ],
        dtype=np.float64,
    )
    cov_6 = np.zeros((6, 6), dtype=np.float64)
    cov_6[:3, :3] = cov_pos
    cov_6[3:, 3:] = np.eye(3) * 0.25

    cov_rtn_b = brahe.covariance_eci_to_rtn(
        state_eci, cov_6, brahe.OrbitRelativeFrameVariant.ROTATING
    )
    expected_pos_rtn = rot_rtn @ cov_pos @ rot_rtn.T
    np.testing.assert_allclose(cov_rtn_b[:3, :3], expected_pos_rtn, rtol=1e-10, atol=1e-8)


def test_clean_room_ast_import_hygiene_on_new_modules() -> None:
    for filename in NEW_MODULES:
        path = SRC_PKG / filename
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    assert top.lower() not in BANNED_IMPORTS
                    assert top in ALLOWED_TOP_IMPORTS, f"Unexpected import {top} in {filename}"
            elif isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                assert top.lower() not in BANNED_IMPORTS
                assert top in ALLOWED_TOP_IMPORTS, f"Unexpected from-import {top} in {filename}"
        assert "\u2014" not in source
        assert "\u2013" not in source
        assert "\u2018" not in source
        assert "\u2019" not in source
        assert "\u201c" not in source
        assert "\u201d" not in source


def test_cli_bench_gnc_writes_json(tmp_path: Path) -> None:
    out_file = tmp_path / "gnc.json"
    rc = cli.main(["bench-gnc", "--iters", "10", "--horizon", "12", "--seed", "42", "--out", str(out_file)])
    assert rc == 0
    payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert payload["mpc"]["feasible_rate"] == 1.0
    assert payload["estimation"]["rts_blackout_rms_deg"] < payload["estimation"]["mekf_blackout_rms_deg"]
    assert payload["cara"]["feasible"] is True
    assert payload["cara"]["pc_post"] <= 1e-7
