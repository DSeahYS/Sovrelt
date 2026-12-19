from __future__ import annotations

import ast
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from sovrelt_twin.era5 import (
    ERA5_ATTRIBUTION,
    ERA5CloudField,
    write_synthetic_era5_netcdf,
)
from sovrelt_twin.models import BenchmarkArm, FaultType
from sovrelt_twin.server import create_app
from sovrelt_twin.simulator import (
    build_mission_bundle,
    run_simulation,
    run_three_arm_comparison,
)
from sovrelt_twin.solvers import (
    OSQP_BACKEND,
    QOCO_BACKEND,
    SHIELD_BACKEND,
    available_backends,
    benchmark_solvers,
    default_backend,
    project_dv,
)

TWIN_ROOT = Path(__file__).resolve().parents[1]
SRC_ROOT = TWIN_ROOT / "src"
BANNED_IMPORTS = {"nyx", "yamcs", "poliastro", "acado", "cosmos"}


def test_compiled_backends_available_and_default() -> None:
    backends = available_backends()
    assert QOCO_BACKEND in backends
    assert OSQP_BACKEND in backends
    assert SHIELD_BACKEND in backends
    assert default_backend() == QOCO_BACKEND


def test_benchmark_solvers_wcet_and_accuracy() -> None:
    report = benchmark_solvers(iters=200, seed=42)
    assert report["iters"] == 200
    assert report["seed"] == 42
    backends = report["backends"]
    assert isinstance(backends, dict)

    qoco_stats = backends[QOCO_BACKEND]
    osqp_stats = backends[OSQP_BACKEND]
    assert qoco_stats["feasible_rate"] == 1.0
    assert osqp_stats["feasible_rate"] == 1.0
    assert qoco_stats["max_diff_vs_socp_ms"] == 0.0
    assert osqp_stats["max_diff_vs_socp_ms"] < 1e-3
    assert qoco_stats["p99_ms"] < 5.0
    assert osqp_stats["p99_ms"] < 5.0


def test_osqp_tight_shell_projection_stays_feasible() -> None:
    u = np.array([1.0, 0.0, 0.0], dtype=np.float64)
    dv_req = np.array([-0.1, 0.2, 0.0], dtype=np.float64)
    sol_q, ok_q = project_dv(QOCO_BACKEND, dv_req, 0.5, [(u, 0.48)])
    sol_o, ok_o = project_dv(OSQP_BACKEND, dv_req, 0.5, [(u, 0.48)])
    assert ok_q
    assert ok_o
    assert np.linalg.norm(sol_o) <= 0.5 + 1e-6
    assert float(np.dot(sol_o, u)) >= 0.48 - 1e-6
    assert np.linalg.norm(np.array(sol_o) - np.array(sol_q)) < 1e-3


@pytest.mark.parametrize("backend", [QOCO_BACKEND, OSQP_BACKEND])
def test_compiled_backends_adversarial_and_seu_zero_violations(backend: str) -> None:
    res = run_simulation(
        seed=7,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        faults=(FaultType.ADVERSARIAL_PROPOSAL, FaultType.SEU_WATCHDOG),
        record_trace=True,
        shield_backend=backend,
    )
    assert res.report.invariant_violations == 0
    assert res.report.watchdog_recoveries >= 1
    assert res.trace is not None
    assert res.trace.backend == backend


def test_era5_netcdf_load_wrap_and_three_arm_run(tmp_path: Path) -> None:
    nc_path = write_synthetic_era5_netcdf(tmp_path / "era5_tropical.nc", seed=42, num_hours=6)
    field = ERA5CloudField.from_path(nc_path)
    assert "Copernicus" in field.attribution
    assert field.attribution == ERA5_ATTRIBUTION

    for lon in (-179.5, 0.0, 179.5, 103.82):
        val = field.sample_scalar(1.35, lon, 1800.0)
        assert 0.0 <= val <= 1.0
    assert field.sample_scalar(1.35, -179.5, 1800.0) == pytest.approx(
        field.sample_scalar(1.35, 180.5, 1800.0), abs=1e-6
    )
    assert field.sample_scalar(1.35, 0.0, 1800.0) == pytest.approx(
        field.sample_scalar(1.35, 360.0, 1800.0), abs=1e-6
    )

    coarse = field.export_coarse_grid(n_lat=16, n_lon=72)
    assert len(coarse["values"]) == 16
    assert len(coarse["values"][0]) == 72
    assert "Copernicus" in str(coarse["attribution"])

    comp = run_three_arm_comparison(seed=11, duration_hours=6.0, cloud_data_path=nc_path)
    for rep in comp.values():
        assert rep.invariant_violations == 0

    traced = run_simulation(
        seed=11,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=2.0,
        record_trace=True,
        cloud_data_path=nc_path,
    )
    bundle = build_mission_bundle(traced)
    assert "Copernicus" in str(bundle["cloud_grid"]["cloud_attribution"])


def test_era5_npz_load_and_lon_wrap(tmp_path: Path) -> None:
    lats = np.linspace(-15.0, 15.0, 13, dtype=np.float64)
    lons = np.linspace(-180.0, 180.0, 36, endpoint=False, dtype=np.float64)
    times = np.array([0.0, 3600.0, 7200.0], dtype=np.float64)
    grid = np.clip(
        0.5 + 0.3 * np.sin(np.deg2rad(lons))[None, None, :] * np.cos(np.deg2rad(lats))[None, :, None],
        0.0,
        1.0,
    )
    data = np.repeat(grid, times.size, axis=0).astype(np.float32)
    npz_path = tmp_path / "era5_sample.npz"
    np.savez(npz_path, total_cloud_cover=data, lat=lats, lon=lons, time=times)

    field = ERA5CloudField.from_path(npz_path)
    assert "Copernicus" in field.attribution
    v_neg = field.sample_scalar(0.0, -179.5, 1800.0)
    v_pos = field.sample_scalar(0.0, 180.5, 1800.0)
    v_zero = field.sample_scalar(0.0, 0.0, 1800.0)
    assert 0.0 <= v_zero <= 1.0
    assert v_neg == pytest.approx(v_pos, abs=1e-6)


def test_server_exposes_backends_and_validates_override() -> None:
    client = TestClient(create_app())
    health = client.get("/api/health").json()
    assert health["backend"] == SHIELD_BACKEND
    assert QOCO_BACKEND in health["available_backends"]
    assert OSQP_BACKEND in health["available_backends"]
    assert health["default_compiled_backend"] == QOCO_BACKEND

    ok_resp = client.post(
        "/api/simulate",
        json={"seed": 42, "arm": "C", "hours": 1.0, "shield_backend": QOCO_BACKEND},
    )
    assert ok_resp.status_code == 200
    assert ok_resp.json()["backend"] == QOCO_BACKEND
    assert ok_resp.json()["report"]["invariant_violations"] == 0

    bad_resp = client.post(
        "/api/simulate",
        json={"seed": 42, "arm": "C", "hours": 1.0, "shield_backend": "unknown-solver"},
    )
    assert bad_resp.status_code == 422


def test_no_banned_imports_across_all_src() -> None:
    py_files = sorted(SRC_ROOT.rglob("*.py"))
    assert py_files
    for py_file in py_files:
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert alias.name.split(".")[0].lower() not in BANNED_IMPORTS
            elif isinstance(node, ast.ImportFrom) and node.module:
                assert node.module.split(".")[0].lower() not in BANNED_IMPORTS
