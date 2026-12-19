from __future__ import annotations

import math
import time
from dataclasses import dataclass

import numpy as np
from scipy import sparse

from sovrelt_twin.orbits import MU, R_E

try:
    import qoco as _qoco  # type: ignore[import-untyped]
except ImportError:
    _qoco = None

QOCO_MPC_BACKEND = "qoco-socp-mpc"
_FEAS_TOL = 1e-6
_PSD_FLOOR = 1e-9
_SOC_DIMS_4 = 4


@dataclass(frozen=True, slots=True)
class KozConstraint:
    step_idx: int
    normal_rtn: tuple[float, float, float]
    min_dist_m: float


@dataclass(frozen=True, slots=True)
class MpcProblem:
    x0: np.ndarray
    x_ref: np.ndarray
    mean_motion_rad_s: float
    dt_s: float = 60.0
    horizon: int = 12
    u_max_ms: float = 0.25
    dv_budget_ms: float = 0.50
    w_fuel: float = 10.0
    w_state: tuple[float, ...] = (1.0, 1.0, 1.0, 100.0, 100.0, 100.0)
    w_terminal: float = 10.0
    w_control: float = 1e-2
    koz_constraints: tuple[KozConstraint, ...] = ()


@dataclass(frozen=True, slots=True)
class MpcSolution:
    status: str
    feasible: bool
    states: np.ndarray
    controls: np.ndarray
    sigma: np.ndarray
    total_dv_ms: float
    dynamics_residual: float
    max_koz_violation_m: float
    solve_ms: float
    backend: str


def hcw_matrices(mean_motion_rad_s: float, dt_s: float) -> tuple[np.ndarray, np.ndarray]:
    """Exact discrete Hill / Clohessy-Wiltshire matrices in LVLH/RTN frame.

    State ordering is [r_R, r_T, r_N, v_R, v_T, v_N] in meters and m/s.
    Impulsive delta-v u_k (m/s) is applied at the start of each step:
    x_{k+1} = A_d @ x_k + B_d @ u_k where B_d = A_d[:, 3:6].
    """
    n = float(mean_motion_rad_s)
    dt = float(dt_s)
    if n <= 0.0:
        raise ValueError("mean_motion_rad_s must be positive.")
    if dt < 0.0:
        raise ValueError("dt_s must be non-negative.")

    theta = n * dt
    c = math.cos(theta)
    s = math.sin(theta)
    inv_n = 1.0 / n

    a_d = np.array(
        [
            [4.0 - 3.0 * c, 0.0, 0.0, s * inv_n, 2.0 * (1.0 - c) * inv_n, 0.0],
            [6.0 * (s - theta), 1.0, 0.0, -2.0 * (1.0 - c) * inv_n, (4.0 * s - 3.0 * theta) * inv_n, 0.0],
            [0.0, 0.0, c, 0.0, 0.0, s * inv_n],
            [3.0 * n * s, 0.0, 0.0, c, 2.0 * s, 0.0],
            [6.0 * n * (c - 1.0), 0.0, 0.0, -2.0 * s, 4.0 * c - 3.0, 0.0],
            [0.0, 0.0, -n * s, 0.0, 0.0, c],
        ],
        dtype=np.float64,
    )
    b_d = a_d[:, 3:6].copy()
    return a_d, b_d


def _expand_x_ref(x_ref: np.ndarray, horizon: int) -> np.ndarray:
    arr = np.asarray(x_ref, dtype=np.float64)
    if arr.shape == (6,):
        return np.repeat(arr[None, :], horizon, axis=0)
    if arr.shape == (horizon, 6):
        return arr.copy()
    if arr.shape == (horizon + 1, 6):
        return arr[1:, :].copy()
    raise ValueError(f"x_ref must have shape (6,), ({horizon}, 6), or ({horizon + 1}, 6); got {arr.shape}.")


def _normalize_koz(koz: KozConstraint, horizon: int) -> tuple[int, np.ndarray, float]:
    if not (1 <= koz.step_idx <= horizon):
        raise ValueError(f"KozConstraint step_idx {koz.step_idx} out of range [1, {horizon}].")
    normal = np.asarray(koz.normal_rtn, dtype=np.float64)
    if normal.shape != (3,):
        raise ValueError("KozConstraint normal_rtn must have length 3.")
    norm = float(np.linalg.norm(normal))
    if norm <= 1e-12:
        raise ValueError("KozConstraint normal_rtn must be non-zero.")
    return koz.step_idx, normal / norm, float(koz.min_dist_m) / norm


def _compute_dynamics_residual(
    states: np.ndarray,
    controls: np.ndarray,
    a_d: np.ndarray,
    b_d: np.ndarray,
) -> float:
    max_res = 0.0
    for k in range(controls.shape[0]):
        pred = a_d @ states[k] + b_d @ controls[k]
        err = float(np.linalg.norm(states[k + 1] - pred))
        if err > max_res:
            max_res = err
    return max_res


def _compute_max_koz_violation(
    states: np.ndarray,
    koz_norm: list[tuple[int, np.ndarray, float]],
) -> float:
    max_viol = 0.0
    for step_idx, n_hat, min_dist in koz_norm:
        margin = float(np.dot(n_hat, states[step_idx, :3])) - min_dist
        if -margin > max_viol:
            max_viol = -margin
    return max_viol


def solve_hcw_socp_mpc(problem: MpcProblem) -> MpcSolution:
    """Solve multi-step receding-horizon HCW lossless-convexification SOCP with qoco.

    Decision vector ordering (10*N variables):
    z = [x_1..x_N (6N), u_0..u_{N-1} (3N), sigma_0..sigma_{N-1} (N)].
    Returned `states` has shape (N + 1, 6) with states[0] = x0 and states[k] = x_k.
    """
    if _qoco is None:
        raise RuntimeError("qoco backend is not installed.")

    n_horizon = int(problem.horizon)
    if n_horizon < 1:
        raise ValueError("horizon must be >= 1.")
    x0 = np.asarray(problem.x0, dtype=np.float64)
    if x0.shape != (6,):
        raise ValueError(f"x0 must have shape (6,); got {x0.shape}.")
    w_state = np.asarray(problem.w_state, dtype=np.float64)
    if w_state.shape != (6,):
        raise ValueError(f"w_state must have length 6; got {w_state.shape}.")
    if problem.u_max_ms < 0.0 or problem.dv_budget_ms < 0.0:
        raise ValueError("u_max_ms and dv_budget_ms must be non-negative.")

    x_ref_seq = _expand_x_ref(problem.x_ref, n_horizon)
    koz_norm = [_normalize_koz(k, n_horizon) for k in problem.koz_constraints]

    a_d, b_d = hcw_matrices(problem.mean_motion_rad_s, problem.dt_s)

    # Scale positions by mean motion so A_tilde = D @ A_d @ D^-1 and B_tilde = D @ B_d are O(1).
    pos_scale = float(problem.mean_motion_rad_s)
    state_scale = np.array([pos_scale, pos_scale, pos_scale, 1.0, 1.0, 1.0], dtype=np.float64)
    inv_state_scale = 1.0 / state_scale

    a_tilde = (state_scale[:, None] * a_d) * inv_state_scale[None, :]
    b_tilde = state_scale[:, None] * b_d
    x0_tilde = state_scale * x0
    x_ref_tilde = x_ref_seq * state_scale[None, :]

    n_x = 6 * n_horizon
    n_u = 3 * n_horizon
    n_vars = n_x + n_u + n_horizon

    p_diag = np.zeros(n_vars, dtype=np.float64)
    c_vec = np.zeros(n_vars, dtype=np.float64)

    w_state_tilde = w_state * (inv_state_scale * inv_state_scale)
    for k in range(n_horizon):
        weight_mult = float(problem.w_terminal) if k == n_horizon - 1 else 1.0
        idx_x = 6 * k
        wk = 2.0 * weight_mult * w_state_tilde
        p_diag[idx_x : idx_x + 6] = wk
        c_vec[idx_x : idx_x + 6] = -wk * x_ref_tilde[k]

        idx_u = n_x + 3 * k
        p_diag[idx_u : idx_u + 3] = 2.0 * float(problem.w_control)

        idx_s = n_x + n_u + k
        c_vec[idx_s] = float(problem.w_fuel)

    # Normalize objective magnitude so diagonal entries stay well-conditioned for qoco.
    obj_scale = float(max(1.0, np.max(np.abs(p_diag)), np.max(np.abs(c_vec))))
    p_diag = np.maximum(p_diag / obj_scale, _PSD_FLOOR)
    c_vec = c_vec / obj_scale
    p_csc = sparse.diags(p_diag, format="csc", dtype=np.float64)

    # Equality constraints: x_k - A_tilde @ x_{k-1} - B_tilde @ u_{k-1} = 0 (with x_0 fixed).
    a_rows: list[int] = []
    a_cols: list[int] = []
    a_vals: list[float] = []
    b_eq = np.zeros(n_x, dtype=np.float64)

    for k in range(n_horizon):
        row_base = 6 * k
        col_x = 6 * k
        for i in range(6):
            a_rows.append(row_base + i)
            a_cols.append(col_x + i)
            a_vals.append(1.0)
        if k == 0:
            b_eq[row_base : row_base + 6] = a_tilde @ x0_tilde
        else:
            col_prev = 6 * (k - 1)
            for i in range(6):
                for j in range(6):
                    val = -a_tilde[i, j]
                    if val != 0.0:
                        a_rows.append(row_base + i)
                        a_cols.append(col_prev + j)
                        a_vals.append(val)
        col_u = n_x + 3 * k
        for i in range(6):
            for j in range(3):
                val = -b_tilde[i, j]
                if val != 0.0:
                    a_rows.append(row_base + i)
                    a_cols.append(col_u + j)
                    a_vals.append(val)

    a_csc = sparse.csc_matrix((a_vals, (a_rows, a_cols)), shape=(n_x, n_vars), dtype=np.float64)

    # Linear inequalities G_lin @ z <= h_lin:
    #   sigma_k <= u_max_ms
    #   -sigma_k <= 0
    #   sum(sigma_k) <= dv_budget_ms
    #   -n_hat^T r_{step_idx} <= -min_dist_m  (in scaled pos: -(n_hat/pos_scale)^T r_tilde <= -min_dist_m)
    l_dim = 2 * n_horizon + 1 + len(koz_norm)
    g_rows: list[int] = []
    g_cols: list[int] = []
    g_vals: list[float] = []
    h_list: list[float] = []

    row = 0
    for k in range(n_horizon):
        col_s = n_x + n_u + k
        g_rows.append(row)
        g_cols.append(col_s)
        g_vals.append(1.0)
        h_list.append(float(problem.u_max_ms))
        row += 1

    for k in range(n_horizon):
        col_s = n_x + n_u + k
        g_rows.append(row)
        g_cols.append(col_s)
        g_vals.append(-1.0)
        h_list.append(0.0)
        row += 1

    for k in range(n_horizon):
        g_rows.append(row)
        g_cols.append(n_x + n_u + k)
        g_vals.append(1.0)
    h_list.append(float(problem.dv_budget_ms))
    row += 1

    for step_idx, n_hat, min_dist in koz_norm:
        col_x = 6 * (step_idx - 1)
        for j in range(3):
            val = -float(n_hat[j])
            if val != 0.0:
                g_rows.append(row)
                g_cols.append(col_x + j)
                g_vals.append(val)
        h_list.append(-min_dist * pos_scale)
        row += 1

    # SOC constraints h - G @ z in Q_4 for each k: (sigma_k, u_k) in Q_4.
    for k in range(n_horizon):
        col_s = n_x + n_u + k
        col_u = n_x + 3 * k
        g_rows.append(row)
        g_cols.append(col_s)
        g_vals.append(-1.0)
        h_list.append(0.0)
        for j in range(3):
            g_rows.append(row + 1 + j)
            g_cols.append(col_u + j)
            g_vals.append(-1.0)
            h_list.append(0.0)
        row += _SOC_DIMS_4

    m_dim = l_dim + _SOC_DIMS_4 * n_horizon
    g_csc = sparse.csc_matrix((g_vals, (g_rows, g_cols)), shape=(m_dim, n_vars), dtype=np.float64)
    h_vec = np.asarray(h_list, dtype=np.float64)
    soc_dims = np.full(n_horizon, _SOC_DIMS_4, dtype=np.int32)

    t0 = time.perf_counter()
    solver = _qoco.QOCO()
    solver.setup(
        n_vars,
        m_dim,
        n_x,
        p_csc,
        c_vec,
        a_csc,
        b_eq,
        g_csc,
        h_vec,
        l_dim,
        n_horizon,
        soc_dims,
        verbose=0,
        abstol=1e-8,
        reltol=1e-8,
    )
    res = solver.solve()
    solve_ms = (time.perf_counter() - t0) * 1000.0

    status = str(res.status)
    z = np.asarray(res.x, dtype=np.float64)
    if z.shape != (n_vars,) or not np.all(np.isfinite(z)):
        empty_states = np.zeros((n_horizon + 1, 6), dtype=np.float64)
        empty_states[0] = x0
        return MpcSolution(
            status=status,
            feasible=False,
            states=empty_states,
            controls=np.zeros((n_horizon, 3), dtype=np.float64),
            sigma=np.zeros(n_horizon, dtype=np.float64),
            total_dv_ms=0.0,
            dynamics_residual=float("inf"),
            max_koz_violation_m=float("inf"),
            solve_ms=solve_ms,
            backend=QOCO_MPC_BACKEND,
        )

    x_tilde_seq = z[:n_x].reshape(n_horizon, 6)
    controls = z[n_x : n_x + n_u].reshape(n_horizon, 3).copy()
    sigma = z[n_x + n_u :].copy()

    states = np.zeros((n_horizon + 1, 6), dtype=np.float64)
    states[0] = x0
    states[1:] = x_tilde_seq * inv_state_scale[None, :]

    u_norms = np.linalg.norm(controls, axis=1)
    total_dv_ms = float(np.sum(u_norms))
    dyn_res = _compute_dynamics_residual(states, controls, a_d, b_d)
    koz_viol = _compute_max_koz_violation(states, koz_norm)

    solved = status in ("QOCO_SOLVED", "QOCO_SOLVED_INACCURATE")
    u_ok = bool(np.all(u_norms <= problem.u_max_ms + _FEAS_TOL))
    soc_ok = bool(np.all(u_norms <= sigma + _FEAS_TOL))
    budget_ok = bool(np.sum(sigma) <= problem.dv_budget_ms + _FEAS_TOL) and (
        total_dv_ms <= problem.dv_budget_ms + _FEAS_TOL
    )
    dyn_ok = dyn_res <= 1e-4
    koz_ok = koz_viol <= 1e-3
    feasible = solved and u_ok and soc_ok and budget_ok and dyn_ok and koz_ok

    return MpcSolution(
        status=status,
        feasible=feasible,
        states=states,
        controls=controls,
        sigma=sigma,
        total_dv_ms=total_dv_ms,
        dynamics_residual=dyn_res,
        max_koz_violation_m=koz_viol,
        solve_ms=solve_ms,
        backend=QOCO_MPC_BACKEND,
    )


def generate_mpc_problems(
    iters: int,
    horizon: int = 12,
    seed: int = 42,
) -> list[MpcProblem]:
    """Generate deterministic feasible RPO / station-keeping problems with active KOZ planes."""
    if iters < 1:
        raise ValueError("iters must be >= 1.")
    rng = np.random.Generator(np.random.PCG64(seed))
    sma_m = R_E + 500.0e3
    mean_motion = math.sqrt(MU / (sma_m**3))
    problems: list[MpcProblem] = []

    for _ in range(iters):
        r_r = float(rng.uniform(25.0, 65.0))
        r_t = float(rng.uniform(-90.0, -35.0))
        r_n = float(rng.uniform(-25.0, 25.0))
        v_r = float(rng.uniform(-0.04, 0.04))
        v_t = float(rng.uniform(-0.04, 0.04))
        v_n = float(rng.uniform(-0.03, 0.03))
        x0 = np.array([r_r, r_t, r_n, v_r, v_t, v_n], dtype=np.float64)
        x_ref = np.array([25.0, 0.0, 0.0, 0.0, 0.0, 0.0], dtype=np.float64)

        # Place keep-out plane between target corridor and radial origin so it is active yet feasible.
        mid_step = max(2, min(horizon - 1, int(rng.integers(2, max(3, horizon - 1)))))
        min_dist = float(rng.uniform(18.0, min(28.0, r_r - 2.0)))
        koz = (
            KozConstraint(
                step_idx=mid_step,
                normal_rtn=(1.0, 0.0, 0.0),
                min_dist_m=min_dist,
            ),
        )
        problems.append(
            MpcProblem(
                x0=x0,
                x_ref=x_ref,
                mean_motion_rad_s=mean_motion,
                dt_s=60.0,
                horizon=horizon,
                u_max_ms=0.25,
                dv_budget_ms=0.50,
                koz_constraints=koz,
            )
        )
    return problems


def benchmark_mpc(iters: int = 100, horizon: int = 12, seed: int = 42) -> dict[str, object]:
    """Benchmark multi-step HCW SOCP MPC latency, feasibility, and constraint residuals."""
    problems = generate_mpc_problems(iters=iters, horizon=horizon, seed=seed)
    warmup = problems[: min(5, len(problems))]
    for prob in warmup:
        solve_hcw_socp_mpc(prob)

    solve_times: list[float] = []
    feasible_count = 0
    max_dyn_res = 0.0
    max_koz_viol = 0.0
    dv_values: list[float] = []

    for prob in problems:
        sol = solve_hcw_socp_mpc(prob)
        solve_times.append(sol.solve_ms)
        if sol.feasible:
            feasible_count += 1
        if sol.dynamics_residual > max_dyn_res:
            max_dyn_res = sol.dynamics_residual
        if sol.max_koz_violation_m > max_koz_viol:
            max_koz_viol = sol.max_koz_violation_m
        dv_values.append(sol.total_dv_ms)

    arr = np.asarray(solve_times, dtype=np.float64)
    return {
        "backend": QOCO_MPC_BACKEND,
        "iters": iters,
        "horizon": horizon,
        "seed": seed,
        "median_ms": float(np.median(arr)),
        "p95_ms": float(np.percentile(arr, 95)),
        "p99_ms": float(np.percentile(arr, 99)),
        "max_ms": float(np.max(arr)),
        "feasible_rate": feasible_count / float(iters),
        "max_dynamics_residual": float(max_dyn_res),
        "max_koz_violation_m": float(max_koz_viol),
        "mean_total_dv_ms": float(np.mean(dv_values)),
    }
