from __future__ import annotations

import itertools
import math
import time

import numpy as np
from scipy import sparse
from scipy.optimize import minimize

from sovrelt_twin.models import Vec3

try:
    import qoco as _qoco  # type: ignore[import-untyped]
except ImportError:
    _qoco = None

try:
    import osqp as _osqp  # type: ignore[import-untyped]
except ImportError:
    _osqp = None

SHIELD_BACKEND = "scipy-slsqp+analytical"
QOCO_BACKEND = "qoco-socp"
OSQP_BACKEND = "osqp-qp"

_FEAS_TOL = 1e-6
_EYE3_CSC = sparse.csc_matrix(np.eye(3, dtype=np.float64))
_SOC_ROWS = np.array(
    [
        [0.0, 0.0, 0.0],
        [-1.0, 0.0, 0.0],
        [0.0, -1.0, 0.0],
        [0.0, 0.0, -1.0],
    ],
    dtype=np.float64,
)
_SOC_DIMS = np.array([4], dtype=np.int32)
_SPHERE_DIRS_26 = np.array(
    [
        np.array(v, dtype=np.float64) / math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
        for v in itertools.product((-1.0, 0.0, 1.0), repeat=3)
        if v != (0.0, 0.0, 0.0)
    ],
    dtype=np.float64,
)
_INSCRIBED_FACTOR_26 = 1.0 / math.sqrt(
    1.0 + (math.sqrt(2.0) - 1.0) ** 2 + (math.sqrt(3.0) - math.sqrt(2.0)) ** 2
)


def available_backends() -> tuple[str, ...]:
    names: list[str] = []
    if _qoco is not None and _qoco.algebra_available("builtin"):
        names.append(QOCO_BACKEND)
    if _osqp is not None:
        names.append(OSQP_BACKEND)
    names.append(SHIELD_BACKEND)
    return tuple(names)


def default_backend() -> str:
    backends = available_backends()
    if QOCO_BACKEND in backends:
        return QOCO_BACKEND
    if OSQP_BACKEND in backends:
        return OSQP_BACKEND
    return SHIELD_BACKEND


def _is_feasible(
    sol: np.ndarray,
    max_norm: float,
    avoid_constraints: list[tuple[np.ndarray, float]],
    tol: float = _FEAS_TOL,
) -> bool:
    if sol.shape != (3,) or not np.all(np.isfinite(sol)):
        return False
    if float(np.linalg.norm(sol)) > max_norm + tol:
        return False
    return all(float(np.dot(sol, u)) + tol >= m for u, m in avoid_constraints)


def _clamp_to_ball(sol: np.ndarray, max_norm: float) -> np.ndarray:
    out = np.array(sol, dtype=np.float64, copy=True)
    nrm = float(np.linalg.norm(out))
    if nrm > max_norm and nrm > 0.0:
        out *= max_norm / nrm
    return out


def _project_dv_qoco(
    dv_req: np.ndarray,
    max_norm: float,
    avoid_constraints: list[tuple[np.ndarray, float]],
) -> tuple[Vec3, bool]:
    if _qoco is None:
        raise RuntimeError("qoco backend is not installed.")
    l_dim = len(avoid_constraints)
    if l_dim > 0:
        lin_g = np.vstack([-np.asarray(u, dtype=np.float64) for u, _ in avoid_constraints])
        lin_h = np.array([-float(m) for _, m in avoid_constraints], dtype=np.float64)
        g_mat = sparse.csc_matrix(np.vstack([lin_g, _SOC_ROWS]))
        h_vec = np.concatenate([lin_h, np.array([max_norm, 0.0, 0.0, 0.0], dtype=np.float64)])
    else:
        g_mat = sparse.csc_matrix(_SOC_ROWS)
        h_vec = np.array([max_norm, 0.0, 0.0, 0.0], dtype=np.float64)

    solver = _qoco.QOCO()
    solver.setup(
        3,
        int(h_vec.shape[0]),
        0,
        _EYE3_CSC,
        -np.asarray(dv_req, dtype=np.float64),
        None,
        None,
        g_mat,
        h_vec,
        l_dim,
        1,
        _SOC_DIMS,
        verbose=0,
        abstol=1e-9,
        reltol=1e-9,
    )
    res = solver.solve()
    sol = np.asarray(res.x, dtype=np.float64)
    solved = res.status in ("QOCO_SOLVED", "QOCO_SOLVED_INACCURATE")
    if not np.all(np.isfinite(sol)):
        return (0.0, 0.0, 0.0), False
    if float(np.linalg.norm(sol)) > max_norm:
        sol = _clamp_to_ball(sol, max_norm)
    feasible = solved and _is_feasible(sol, max_norm, avoid_constraints)
    return (float(sol[0]), float(sol[1]), float(sol[2])), feasible


def _solve_osqp_qp(
    dv_req: np.ndarray,
    a_rows: np.ndarray,
    l_vec: np.ndarray,
    u_vec: np.ndarray,
) -> tuple[np.ndarray, int]:
    solver = _osqp.OSQP()
    solver.setup(
        _EYE3_CSC,
        -np.asarray(dv_req, dtype=np.float64),
        sparse.csc_matrix(a_rows),
        l_vec,
        u_vec,
        verbose=False,
        eps_abs=1e-8,
        eps_rel=1e-8,
        max_iter=10000,
        polishing=False,
    )
    res = solver.solve(raise_error=False)
    status_val = int(res.info.status_val)
    if res.x is None:
        return np.zeros(3, dtype=np.float64), status_val
    return np.asarray(res.x, dtype=np.float64), status_val


def _project_dv_osqp(
    dv_req: np.ndarray,
    max_norm: float,
    avoid_constraints: list[tuple[np.ndarray, float]],
) -> tuple[Vec3, bool]:
    if _osqp is None:
        raise RuntimeError("osqp backend is not installed.")
    k = len(avoid_constraints)
    lin_u = [np.asarray(u, dtype=np.float64) for u, _ in avoid_constraints]
    lin_m = [float(m) for _, m in avoid_constraints]

    if k > 0:
        a_base = np.vstack([np.vstack(lin_u), _SPHERE_DIRS_26])
        l_base = np.concatenate([np.array(lin_m, dtype=np.float64), np.full(26, -np.inf)])
    else:
        a_base = _SPHERE_DIRS_26
        l_base = np.full(26, -np.inf)

    u_inner = np.concatenate(
        [np.full(k, np.inf), np.full(26, max_norm * _INSCRIBED_FACTOR_26)]
    )
    sol, status_val = _solve_osqp_qp(dv_req, a_base, l_base, u_inner)
    if status_val in (1, 2) and _is_feasible(sol, max_norm, avoid_constraints):
        clamped = _clamp_to_ball(sol, max_norm)
        if _is_feasible(clamped, max_norm, avoid_constraints):
            return (float(clamped[0]), float(clamped[1]), float(clamped[2])), True

    a_rows = list(lin_u) + list(_SPHERE_DIRS_26)
    l_list = list(lin_m) + [-np.inf] * 26
    u_list = [np.inf] * k + [max_norm] * 26
    best_sol = np.zeros(3, dtype=np.float64)
    best_solved = False
    for _ in range(8):
        cur_sol, cur_status = _solve_osqp_qp(
            dv_req,
            np.asarray(a_rows, dtype=np.float64),
            np.asarray(l_list, dtype=np.float64),
            np.asarray(u_list, dtype=np.float64),
        )
        if cur_status not in (1, 2) or not np.all(np.isfinite(cur_sol)):
            break
        best_sol = cur_sol
        best_solved = True
        nrm = float(np.linalg.norm(cur_sol))
        if nrm <= max_norm + _FEAS_TOL:
            break
        a_rows.append(cur_sol / nrm)
        l_list.append(-np.inf)
        u_list.append(max_norm)

    if not np.all(np.isfinite(best_sol)):
        return (0.0, 0.0, 0.0), False
    clamped = _clamp_to_ball(best_sol, max_norm)
    feasible = best_solved and _is_feasible(clamped, max_norm, avoid_constraints)
    return (float(clamped[0]), float(clamped[1]), float(clamped[2])), feasible


def _project_dv_slsqp_legacy(
    dv_req: np.ndarray,
    max_norm: float,
    avoid_constraints: list[tuple[np.ndarray, float]],
) -> tuple[Vec3, bool]:
    x0 = np.zeros(3, dtype=np.float64)
    for u, m in avoid_constraints:
        x0 += u * min(m, max_norm)
    x0_norm = float(np.linalg.norm(x0))
    if x0_norm > max_norm:
        x0 *= max_norm / x0_norm
    constraints = [
        {"type": "ineq", "fun": lambda x: max_norm * max_norm - float(np.dot(x, x))},
    ]
    for u, m in avoid_constraints:
        target = min(m, max_norm)
        constraints.append(
            {"type": "ineq", "fun": lambda x, u_vec=u, t_val=target: float(np.dot(x, u_vec)) - t_val}
        )
    res = minimize(
        lambda x: 0.5 * float(np.dot(x - dv_req, x - dv_req)),
        x0,
        jac=lambda x: x - dv_req,
        method="SLSQP",
        constraints=constraints,
        options={"ftol": 1e-10, "maxiter": 40},
    )
    sol = np.asarray(res.x if res.success else x0, dtype=np.float64)
    nrm = float(np.linalg.norm(sol))
    if nrm > max_norm:
        sol *= max_norm / nrm
    feasible = all(float(np.dot(sol, u)) + 1e-6 >= m for u, m in avoid_constraints)
    if not feasible and len(avoid_constraints) == 1:
        u, m = avoid_constraints[0]
        target = min(m, max_norm)
        sol = u * target
        feasible = float(np.dot(sol, u)) + 1e-6 >= m
    return (float(sol[0]), float(sol[1]), float(sol[2])), feasible


def project_dv(
    backend: str,
    dv_req: np.ndarray,
    max_norm: float,
    avoid_constraints: list[tuple[np.ndarray, float]],
) -> tuple[Vec3, bool]:
    if backend not in available_backends():
        valid = ", ".join(available_backends())
        raise ValueError(f"Unknown or unavailable shield backend '{backend}'. Valid: {valid}")
    if max_norm <= 1e-9:
        return (0.0, 0.0, 0.0), all(m <= 1e-9 for _, m in avoid_constraints)
    if backend == QOCO_BACKEND:
        return _project_dv_qoco(dv_req, max_norm, avoid_constraints)
    if backend == OSQP_BACKEND:
        return _project_dv_osqp(dv_req, max_norm, avoid_constraints)
    return _project_dv_slsqp_legacy(dv_req, max_norm, avoid_constraints)


def _generate_benchmark_problems(
    iters: int,
    seed: int,
) -> list[tuple[np.ndarray, float, list[tuple[np.ndarray, float]]]]:
    rng = np.random.Generator(np.random.PCG64(seed))
    problems: list[tuple[np.ndarray, float, list[tuple[np.ndarray, float]]]] = []
    for _ in range(iters):
        max_norm = float(rng.uniform(0.35, 0.50))
        dv_req = rng.uniform(-0.25, 0.25, size=3).astype(np.float64)
        n_req = float(np.linalg.norm(dv_req))
        if n_req > 0.80 * max_norm:
            dv_req *= (0.80 * max_norm) / n_req
        k = int(rng.integers(1, 4))
        base = rng.normal(size=3)
        base /= max(float(np.linalg.norm(base)), 1e-9)
        cons: list[tuple[np.ndarray, float]] = []
        for _ in range(k):
            u = base + rng.normal(0.0, 0.35, size=3)
            u /= max(float(np.linalg.norm(u)), 1e-9)
            m = float(rng.uniform(0.05, 0.40 * max_norm))
            cons.append((u.astype(np.float64), m))
        problems.append((dv_req, max_norm, cons))
    return problems


def benchmark_solvers(iters: int = 500, seed: int = 42) -> dict[str, object]:
    if iters < 1:
        raise ValueError("iters must be >= 1")
    backends = available_backends()
    problems = _generate_benchmark_problems(iters=iters, seed=seed)
    warmup = problems[: min(10, len(problems))]
    for backend in backends:
        for dv_req, max_norm, cons in warmup:
            project_dv(backend, dv_req, max_norm, cons)

    solutions: dict[str, list[np.ndarray]] = {}
    timings_ms: dict[str, list[float]] = {}
    feasible_counts: dict[str, int] = {}

    for backend in backends:
        sols: list[np.ndarray] = []
        times: list[float] = []
        feas = 0
        for dv_req, max_norm, cons in problems:
            t0 = time.perf_counter()
            sol, ok = project_dv(backend, dv_req, max_norm, cons)
            times.append((time.perf_counter() - t0) * 1000.0)
            sol_arr = np.array(sol, dtype=np.float64)
            sols.append(sol_arr)
            if ok and _is_feasible(sol_arr, max_norm, cons):
                feas += 1
        solutions[backend] = sols
        timings_ms[backend] = times
        feasible_counts[backend] = feas

    ref_name = QOCO_BACKEND if QOCO_BACKEND in backends else backends[0]
    ref_sols = solutions[ref_name]
    results: dict[str, dict[str, float]] = {}
    for backend in backends:
        arr = np.array(timings_ms[backend], dtype=np.float64)
        max_diff = (
            0.0
            if backend == ref_name
            else max(float(np.linalg.norm(s - r)) for s, r in zip(solutions[backend], ref_sols))
        )
        results[backend] = {
            "median_ms": float(np.median(arr)),
            "p95_ms": float(np.percentile(arr, 95)),
            "p99_ms": float(np.percentile(arr, 99)),
            "max_ms": float(np.max(arr)),
            "feasible_rate": feasible_counts[backend] / float(iters),
            "max_diff_vs_socp_ms": max_diff,
        }

    return {
        "iters": iters,
        "seed": seed,
        "reference_backend": ref_name,
        "backends": results,
    }
