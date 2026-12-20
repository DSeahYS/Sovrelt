from __future__ import annotations

import hashlib
import json
import math
import time
from pathlib import Path

import numpy as np
from scipy import sparse

from sovrelt_twin.autonomy import AVOIDANCE_LEAD_TIME_S, PayloadThermalState, payload_power_latency
from sovrelt_twin.environment import CloudField, effective_conjunction_floor_m
from sovrelt_twin.models import (
    BehavioralEnvelope,
    BenchmarkArm,
    ConjunctionThreat,
    FaultType,
    ManeuverOrTaskProposal,
    SatelliteRole,
    SatelliteSpec,
    SpacecraftMode,
    SpacecraftState,
    Vec3,
)
from sovrelt_twin.orbits import (
    EPOCH_DT_DEFAULT,
    EPOCH_UTC_DEFAULT,
    J2,
    MU,
    R_E,
    angle_deg,
    eci_to_latlon_alt,
    epoch_iso,
    gmst_rad,
    ground_station_elevation_deg,
    is_in_eclipse,
    isl_line_of_sight,
    julian_date,
    nadir_unit_eci,
    normalize_vec3,
    propagate_j2_with_drift,
    sun_direction_eci,
    vec_dot,
    vec_norm,
    vec_sub,
)
from sovrelt_twin.shield import SafetyShield
from sovrelt_twin.simulator import run_simulation
from sovrelt_twin.solvers import QOCO_BACKEND, default_backend
from sovrelt_twin.space_weather import DEFAULT_FIXTURE_PATH, load_swpc_fixture

try:
    import qoco as _qoco  # type: ignore[import-untyped]
except ImportError:
    _qoco = None

GS_SG_LAT_DEG = 1.35
GS_SG_LON_DEG = 103.82
GS_SG_MIN_ELEV_DEG = 10.0

_BRAND_OP_A_RGBA = [6, 182, 212, 255]
_BRAND_OP_B_RGBA = [245, 158, 11, 255]
_BRAND_UNMIT_RGBA = [239, 68, 68, 175]
_BRAND_ALERT_RGBA = [239, 68, 68, 255]
_BRAND_GS_RGBA = [203, 213, 225, 255]

_DEFAULT_PHASE0_SUMMARY_PATH = (
    Path(__file__).resolve().parents[2] / "benchmarks" / "phase0-100seed-summary.json"
)
_DEFAULT_SOLVER_WCET_PATH = (
    Path(__file__).resolve().parents[2] / "benchmarks" / "solver-wcet.json"
)

# Parametric G4-perturbed thermospheric density at 550 km LEO (kg/m^3).
# Multiplied by SpaceWeatherEnvelope.drag_cone_multiplier (= 2.0 for G4) inside propagate_j2_with_drift.
_G4_BASE_RHO_550KM_KG_M3 = 1.5e-12


def _sha256_json(payload: dict[str, object]) -> str:
    raw = json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _accel_j2_eci(pos: np.ndarray) -> np.ndarray:
    x, y, z = float(pos[0]), float(pos[1]), float(pos[2])
    r2 = x * x + y * y + z * z
    r = math.sqrt(r2)
    r3 = r2 * r
    mu_r3 = -MU / r3
    z2_r2 = (z * z) / r2
    j2_coeff = -1.5 * J2 * MU * (R_E * R_E) / (r3 * r2)
    xy_term = 1.0 - 5.0 * z2_r2
    z_term = 3.0 - 5.0 * z2_r2
    return np.array(
        [
            mu_r3 * x + j2_coeff * x * xy_term,
            mu_r3 * y + j2_coeff * y * xy_term,
            mu_r3 * z + j2_coeff * z * z_term,
        ],
        dtype=np.float64,
    )


def _rk4_step_j2(pos: np.ndarray, vel: np.ndarray, h: float) -> tuple[np.ndarray, np.ndarray]:
    k1_r = vel
    k1_v = _accel_j2_eci(pos)

    p2 = pos + 0.5 * h * k1_r
    v2 = vel + 0.5 * h * k1_v
    k2_r = v2
    k2_v = _accel_j2_eci(p2)

    p3 = pos + 0.5 * h * k2_r
    v3 = vel + 0.5 * h * k2_v
    k3_r = v3
    k3_v = _accel_j2_eci(p3)

    p4 = pos + h * k3_r
    v4 = vel + h * k3_v
    k4_r = v4
    k4_v = _accel_j2_eci(p4)

    next_pos = pos + (h / 6.0) * (k1_r + 2.0 * k2_r + 2.0 * k3_r + k4_r)
    next_vel = vel + (h / 6.0) * (k1_v + 2.0 * k2_v + 2.0 * k3_v + k4_v)
    return next_pos, next_vel


def _rk4_propagate_j2(
    pos0: np.ndarray,
    vel0: np.ndarray,
    t_start: float,
    t_end: float,
    max_step_s: float = 5.0,
) -> tuple[np.ndarray, np.ndarray]:
    dt = float(t_end) - float(t_start)
    if abs(dt) <= 1e-12:
        return pos0.copy(), vel0.copy()
    n_steps = max(1, int(math.ceil(abs(dt) / max_step_s)))
    h = dt / n_steps
    pos = pos0.astype(np.float64, copy=True)
    vel = vel0.astype(np.float64, copy=True)
    for _ in range(n_steps):
        pos, vel = _rk4_step_j2(pos, vel, h)
    return pos, vel


def _ric_to_eci_matrix(pos: np.ndarray, vel: np.ndarray) -> np.ndarray:
    r_hat = pos / max(float(np.linalg.norm(pos)), 1e-12)
    h_vec = np.cross(pos, vel)
    c_hat = h_vec / max(float(np.linalg.norm(h_vec)), 1e-12)
    i_hat = np.cross(c_hat, r_hat)
    i_hat /= max(float(np.linalg.norm(i_hat)), 1e-12)
    return np.column_stack((r_hat, i_hat, c_hat))


def _hcw_phi_6x6(mean_motion_rad_s: float, dt_s: float) -> np.ndarray:
    n = mean_motion_rad_s
    nt = n * dt_s
    s = math.sin(nt)
    c = math.cos(nt)
    return np.array(
        [
            [4.0 - 3.0 * c, 0.0, 0.0, s / n, (2.0 / n) * (1.0 - c), 0.0],
            [6.0 * (s - nt), 1.0, 0.0, -(2.0 / n) * (1.0 - c), (4.0 * s / n) - 3.0 * dt_s, 0.0],
            [0.0, 0.0, c, 0.0, 0.0, s / n],
            [3.0 * n * s, 0.0, 0.0, c, 2.0 * s, 0.0],
            [-6.0 * n * (1.0 - c), 0.0, 0.0, -2.0 * s, 4.0 * c - 3.0, 0.0],
            [0.0, 0.0, -n * s, 0.0, 0.0, c],
        ],
        dtype=np.float64,
    )


def _hcw_phi_rv(mean_motion_rad_s: float, dt_s: float) -> np.ndarray:
    return _hcw_phi_6x6(mean_motion_rad_s, dt_s)[:3, 3:6].copy()


def _propagate_hcw_cov(
    p_cov: np.ndarray,
    mean_motion_rad_s: float,
    dt_s: float,
    w_acc_1sig_ms2: float,
) -> np.ndarray:
    if dt_s <= 1e-12:
        return p_cov.copy()
    phi = _hcw_phi_6x6(mean_motion_rad_s, dt_s)
    g_mat = np.zeros((6, 3), dtype=np.float64)
    g_mat[:3, :] = 0.5 * (dt_s * dt_s) * np.eye(3, dtype=np.float64)
    g_mat[3:, :] = dt_s * np.eye(3, dtype=np.float64)
    q_w = (w_acc_1sig_ms2 * w_acc_1sig_ms2) * np.eye(3, dtype=np.float64)
    return phi @ p_cov @ phi.T + g_mat @ q_w @ g_mat.T


def _init_hcw_cov(
    sigma_pos_m: float,
    sigma_vel_ms: float,
    sigma_exec_frac: float,
    dv_norm_ms: float,
) -> np.ndarray:
    pos_var = sigma_pos_m * sigma_pos_m
    exec_sig = sigma_exec_frac * dv_norm_ms
    vel_var = sigma_vel_ms * sigma_vel_ms + exec_sig * exec_sig
    return np.diag([pos_var, pos_var, pos_var, vel_var, vel_var, vel_var]).astype(np.float64)


def _directional_ellipsoid_extent_m(
    p_pos_ric: np.ndarray,
    rot_ric2eci: np.ndarray,
    unit_dir_eci: np.ndarray,
    k_sigma: float = 3.0,
) -> float:
    p_eci = rot_ric2eci @ p_pos_ric @ rot_ric2eci.T
    var_dir = float(unit_dir_eci.T @ p_eci @ unit_dir_eci)
    return k_sigma * math.sqrt(max(var_dir, 0.0))


def _rot_matrix_to_quat_xyzw(rot: np.ndarray) -> list[float]:
    m = rot
    trace = float(m[0, 0] + m[1, 1] + m[2, 2])
    if trace > 0.0:
        s = math.sqrt(trace + 1.0) * 2.0
        qw = 0.25 * s
        qx = (m[2, 1] - m[1, 2]) / s
        qy = (m[0, 2] - m[2, 0]) / s
        qz = (m[1, 0] - m[0, 1]) / s
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2.0
        qw = (m[2, 1] - m[1, 2]) / s
        qx = 0.25 * s
        qy = (m[0, 1] + m[1, 0]) / s
        qz = (m[0, 2] + m[2, 0]) / s
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2.0
        qw = (m[0, 2] - m[2, 0]) / s
        qx = (m[0, 1] + m[1, 0]) / s
        qy = 0.25 * s
        qz = (m[1, 2] + m[2, 1]) / s
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2.0
        qw = (m[1, 0] - m[0, 1]) / s
        qx = (m[0, 2] + m[2, 0]) / s
        qy = (m[1, 2] + m[2, 1]) / s
        qz = 0.25 * s
    q = np.array([qx, qy, qz, qw], dtype=np.float64)
    q /= max(float(np.linalg.norm(q)), 1e-12)
    return [round(float(val), 6) for val in q]


def _find_min_separation_j2(
    pos_a_ref: np.ndarray,
    vel_a_ref: np.ndarray,
    pos_b_ref: np.ndarray,
    vel_b_ref: np.ndarray,
    t_ref: float,
    window_half_s: float = 120.0,
    coarse_dt_s: float = 2.0,
) -> tuple[float, float, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    t_lo_w = t_ref - window_half_s
    t_hi_w = t_ref + window_half_s
    pa, va = _rk4_propagate_j2(pos_a_ref, vel_a_ref, t_ref, t_lo_w, max_step_s=5.0)
    pb, vb = _rk4_propagate_j2(pos_b_ref, vel_b_ref, t_ref, t_lo_w, max_step_s=5.0)

    n_grid = max(2, int(round((t_hi_w - t_lo_w) / coarse_dt_s)))
    step = (t_hi_w - t_lo_w) / n_grid
    best_t = t_lo_w
    best_d = float(np.linalg.norm(pa - pb))
    for i in range(1, n_grid + 1):
        pa, va = _rk4_step_j2(pa, va, step)
        pb, vb = _rk4_step_j2(pb, vb, step)
        d = float(np.linalg.norm(pa - pb))
        if d < best_d:
            best_d = d
            best_t = t_lo_w + i * step

    # Golden-section refinement around coarse minimum to locate TCA to < 1 ms.
    a = max(t_lo_w, best_t - 2.0 * step)
    b = min(t_hi_w, best_t + 2.0 * step)
    inv_phi = (math.sqrt(5.0) - 1.0) * 0.5

    def _dist_at(t_val: float) -> float:
        ra, _ = _rk4_propagate_j2(pos_a_ref, vel_a_ref, t_ref, t_val, max_step_s=2.0)
        rb, _ = _rk4_propagate_j2(pos_b_ref, vel_b_ref, t_ref, t_val, max_step_s=2.0)
        return float(np.linalg.norm(ra - rb))

    c = b - inv_phi * (b - a)
    d_pt = a + inv_phi * (b - a)
    fc = _dist_at(c)
    fd = _dist_at(d_pt)
    for _ in range(28):
        if abs(b - a) < 1e-4:
            break
        if fc < fd:
            b = d_pt
            d_pt = c
            fd = fc
            c = b - inv_phi * (b - a)
            fc = _dist_at(c)
        else:
            a = c
            c = d_pt
            fc = fd
            d_pt = a + inv_phi * (b - a)
            fd = _dist_at(d_pt)

    t_min = 0.5 * (a + b)
    ra_min, va_min = _rk4_propagate_j2(pos_a_ref, vel_a_ref, t_ref, t_min, max_step_s=2.0)
    rb_min, vb_min = _rk4_propagate_j2(pos_b_ref, vel_b_ref, t_ref, t_min, max_step_s=2.0)
    return t_min, float(np.linalg.norm(ra_min - rb_min)), ra_min, va_min, rb_min, vb_min


def _variational_pos_jacobian_ric(
    pos_burn: np.ndarray,
    vel_burn: np.ndarray,
    rot_ric2eci: np.ndarray,
    t_burn: float,
    t_tca: float,
    eps_ms: float = 0.01,
) -> np.ndarray:
    jac = np.zeros((3, 3), dtype=np.float64)
    for axis in range(3):
        dv_eci = rot_ric2eci[:, axis] * eps_ms
        r_plus, _ = _rk4_propagate_j2(pos_burn, vel_burn + dv_eci, t_burn, t_tca, max_step_s=5.0)
        r_minus, _ = _rk4_propagate_j2(pos_burn, vel_burn - dv_eci, t_burn, t_tca, max_step_s=5.0)
        jac[:, axis] = (r_plus - r_minus) / (2.0 * eps_ms)
    return jac


class _QocoSolveFailure(RuntimeError):
    def __init__(self, status: str, solve_ms: float, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.solve_ms = solve_ms


def _solve_mutual_split_socp(
    g_sep: np.ndarray,
    delta_sep_m: float,
    w_a: float,
    w_b: float,
    dv_max_a: float,
    dv_max_b: float,
) -> tuple[np.ndarray, np.ndarray, float, str]:
    if _qoco is None or not _qoco.algebra_available("builtin"):
        raise RuntimeError("qoco builtin backend is required for mutual SOCP maneuver split.")

    p_mat = sparse.csc_matrix(np.diag([w_a, w_a, w_a, w_b, w_b, w_b]).astype(np.float64))
    c_vec = np.zeros(6, dtype=np.float64)

    lin_row = -np.asarray(g_sep, dtype=np.float64).reshape(1, 6)
    soc_a = np.zeros((4, 6), dtype=np.float64)
    soc_a[1:4, 0:3] = -np.eye(3, dtype=np.float64)
    soc_b = np.zeros((4, 6), dtype=np.float64)
    soc_b[1:4, 3:6] = -np.eye(3, dtype=np.float64)

    g_mat = sparse.csc_matrix(np.vstack([lin_row, soc_a, soc_b]))
    h_vec = np.array(
        [-float(delta_sep_m), float(dv_max_a), 0.0, 0.0, 0.0, float(dv_max_b), 0.0, 0.0, 0.0],
        dtype=np.float64,
    )
    soc_dims = np.array([4, 4], dtype=np.int32)

    # Warm up once on tiny instance outside the timed solve if needed? No, time direct setup+solve cleanly.
    t0 = time.perf_counter()
    solver = _qoco.QOCO()
    solver.setup(
        6,
        9,
        0,
        p_mat,
        c_vec,
        None,
        None,
        g_mat,
        h_vec,
        1,
        2,
        soc_dims,
        verbose=0,
        abstol=1e-9,
        reltol=1e-9,
    )
    res = solver.solve()
    solve_ms = (time.perf_counter() - t0) * 1000.0

    if res.status not in ("QOCO_SOLVED", "QOCO_SOLVED_INACCURATE"):
        raise _QocoSolveFailure(
            str(res.status),
            float(solve_ms),
            f"QOCO mutual split did not converge: {res.status}",
        )
    x = np.asarray(res.x, dtype=np.float64)
    if x.shape != (6,) or not np.all(np.isfinite(x)):
        raise _QocoSolveFailure(
            "QOCO_NON_FINITE",
            float(solve_ms),
            "QOCO mutual split returned non-finite solution.",
        )
    return x[:3], x[3:], float(solve_ms), str(res.status)


def _sample_j2_trajectory(
    pos0: np.ndarray,
    vel0: np.ndarray,
    times: list[float],
    burn_s: float | None = None,
    dv_burn_eci: np.ndarray | None = None,
) -> list[tuple[float, np.ndarray, np.ndarray]]:
    out: list[tuple[float, np.ndarray, np.ndarray]] = []
    cur_t = 0.0
    pos = pos0.astype(np.float64, copy=True)
    vel = vel0.astype(np.float64, copy=True)
    burn_applied = False
    for t_target in times:
        if (
            burn_s is not None
            and dv_burn_eci is not None
            and not burn_applied
            and cur_t <= burn_s <= t_target + 1e-9
        ):
            if burn_s > cur_t + 1e-9:
                pos, vel = _rk4_propagate_j2(pos, vel, cur_t, burn_s, max_step_s=5.0)
                cur_t = burn_s
            vel = vel + dv_burn_eci
            burn_applied = True
        if t_target > cur_t + 1e-9:
            pos, vel = _rk4_propagate_j2(pos, vel, cur_t, t_target, max_step_s=5.0)
            cur_t = t_target
        out.append((t_target, pos.copy(), vel.copy()))
    return out


def _vec_list(v: np.ndarray, digits: int = 6) -> list[float]:
    return [round(float(x), digits) for x in v]


def _make_czml_entity(
    entity_id: str,
    name: str,
    interval: str,
    samples: list[tuple[float, np.ndarray, np.ndarray]],
    rgba: list[int],
    role: str,
    hex_color: str,
    pixel_size: int = 8,
    width: int = 2,
    dashed: bool = False,
) -> dict[str, object]:
    cartesian: list[float] = []
    for t_s, pos, _ in samples:
        cartesian.extend(
            (round(float(t_s), 1), round(float(pos[0]), 2), round(float(pos[1]), 2), round(float(pos[2]), 2))
        )
    material: dict[str, object]
    if dashed:
        material = {
            "polylineDash": {
                "color": {"rgba": [rgba[0], rgba[1], rgba[2], rgba[3]]},
                "dashLength": 14.0,
            }
        }
    else:
        material = {"solidColor": {"color": {"rgba": [rgba[0], rgba[1], rgba[2], min(220, rgba[3])]}}}
    return {
        "id": entity_id,
        "name": name,
        "availability": interval,
        "properties": {
            "role": role,
            "brandColor": hex_color,
        },
        "position": {
            "epoch": EPOCH_UTC_DEFAULT,
            "referenceFrame": "INERTIAL",
            "interpolationAlgorithm": "LAGRANGE",
            "interpolationDegree": 5,
            "cartesian": cartesian,
        },
        "point": {
            "color": {"rgba": rgba},
            "pixelSize": pixel_size,
        },
        "path": {
            "material": material,
            "width": width,
            "leadTime": 0,
            "trailTime": 1800,
        },
        "label": {
            "text": entity_id,
            "fillColor": {"rgba": rgba},
            "scale": 0.65,
            "pixelOffset": {"cartesian2": [10, -10]},
        },
    }


def _make_tcas_verdict_dict(
    proposal_id: str,
    sat_id: str,
    t_s: float,
    decision: str,
    issued_mode: str,
    dv_norm_ms: float,
    violated_codes: list[str],
    solve_ms: float,
    backend: str,
) -> dict[str, object]:
    body: dict[str, object] = {
        "proposal_id": proposal_id,
        "sat_id": sat_id,
        "t_s": round(t_s, 1),
        "decision": decision,
        "issued_mode": issued_mode,
        "issued_capture": False,
        "issued_downlink": False,
        "issued_slew_rate_deg_s": 0.0,
        "issued_dv_ms": round(dv_norm_ms, 6),
        "violated_codes": violated_codes,
        "solve_ms": round(solve_ms, 4),
        "backend": backend,
    }
    body["audit_hash_sha256"] = _sha256_json(body)
    return body


def _solve_unilateral_socp(
    g_a: np.ndarray,
    delta_sep_m: float,
    w_a: float,
    dv_max_a: float,
) -> tuple[np.ndarray, float, str]:
    if _qoco is None or not _qoco.algebra_available("builtin"):
        raise RuntimeError("qoco builtin backend is required for unilateral SOCP maneuver solve.")

    p_mat = sparse.csc_matrix(np.diag([w_a, w_a, w_a]).astype(np.float64))
    c_vec = np.zeros(3, dtype=np.float64)

    lin_row = -np.asarray(g_a, dtype=np.float64).reshape(1, 3)
    soc_a = np.zeros((4, 3), dtype=np.float64)
    soc_a[1:4, 0:3] = -np.eye(3, dtype=np.float64)

    g_mat = sparse.csc_matrix(np.vstack([lin_row, soc_a]))
    h_vec = np.array([-float(delta_sep_m), float(dv_max_a), 0.0, 0.0, 0.0], dtype=np.float64)
    soc_dims = np.array([4], dtype=np.int32)

    t0 = time.perf_counter()
    solver = _qoco.QOCO()
    solver.setup(
        3,
        5,
        0,
        p_mat,
        c_vec,
        None,
        None,
        g_mat,
        h_vec,
        1,
        1,
        soc_dims,
        verbose=0,
        abstol=1e-9,
        reltol=1e-9,
    )
    res = solver.solve()
    solve_ms = (time.perf_counter() - t0) * 1000.0

    if res.status not in ("QOCO_SOLVED", "QOCO_SOLVED_INACCURATE"):
        raise _QocoSolveFailure(
            str(res.status),
            float(solve_ms),
            f"QOCO unilateral maneuver did not converge: {res.status}",
        )
    x = np.asarray(res.x, dtype=np.float64)
    if x.shape != (3,) or not np.all(np.isfinite(x)):
        raise _QocoSolveFailure(
            "QOCO_NON_FINITE",
            float(solve_ms),
            "QOCO unilateral maneuver returned non-finite solution.",
        )
    return x, float(solve_ms), str(res.status)


def _compute_reachability_tubes(
    *,
    slice_times: list[float],
    burn_s: float,
    tca_s: float,
    pos_a_0: np.ndarray,
    vel_a_0: np.ndarray,
    pos_b_0: np.ndarray,
    vel_b_0: np.ndarray,
    dv_a_eci: np.ndarray,
    dv_b_eci: np.ndarray,
    mean_motion_a: float,
    mean_motion_b: float,
    sigma_pos_a_m: float,
    sigma_pos_b_m: float,
    sigma_vel_ms: float,
    sigma_exec_frac: float,
    w_acc_1sig_ms2: float,
    koz_floor_m: float,
    k_sigma: float = 3.0,
) -> tuple[list[dict[str, object]], dict[str, object], dict[str, object]]:
    # Ensure burn_s and exact tca_s are present in sorted unique slice times.
    times_set = {round(float(t), 6) for t in slice_times if t >= burn_s - 1e-9}
    times_set.add(round(float(burn_s), 6))
    times_set.add(round(float(tca_s), 6))
    sorted_times = sorted(times_set)

    traj_a_unmit = _sample_j2_trajectory(pos_a_0, vel_a_0, sorted_times)
    traj_b_unmit = _sample_j2_trajectory(pos_b_0, vel_b_0, sorted_times)
    traj_a_post = _sample_j2_trajectory(pos_a_0, vel_a_0, sorted_times, burn_s=burn_s, dv_burn_eci=dv_a_eci)
    traj_b_post = _sample_j2_trajectory(pos_b_0, vel_b_0, sorted_times, burn_s=burn_s, dv_burn_eci=dv_b_eci)

    dv_a_norm = float(np.linalg.norm(dv_a_eci))
    dv_b_norm = float(np.linalg.norm(dv_b_eci))
    cov_a = _init_hcw_cov(sigma_pos_a_m, sigma_vel_ms, sigma_exec_frac, dv_a_norm)
    cov_b = _init_hcw_cov(sigma_pos_b_m, sigma_vel_ms, sigma_exec_frac, dv_b_norm)
    prev_t = sorted_times[0]

    tubes: list[dict[str, object]] = []
    tca_info_a: dict[str, object] = {}
    tca_info_b: dict[str, object] = {}

    for (t_s, pa_u, va_u), (_, pb_u, vb_u), (_, pa_p, va_p), (_, pb_p, vb_p) in zip(
        traj_a_unmit, traj_b_unmit, traj_a_post, traj_b_post
    ):
        dt_step = t_s - prev_t
        if dt_step > 1e-9:
            cov_a = _propagate_hcw_cov(cov_a, mean_motion_a, dt_step, w_acc_1sig_ms2)
            cov_b = _propagate_hcw_cov(cov_b, mean_motion_b, dt_step, w_acc_1sig_ms2)
            prev_t = t_s

        rot_a_u = _ric_to_eci_matrix(pa_u, va_u)
        rot_b_u = _ric_to_eci_matrix(pb_u, vb_u)
        rot_a_p = _ric_to_eci_matrix(pa_p, va_p)
        rot_b_p = _ric_to_eci_matrix(pb_p, vb_p)

        center_ric_a = rot_a_u.T @ (pa_p - pa_u)
        center_ric_b = rot_b_u.T @ (pb_p - pb_u)

        p_pos_a = cov_a[:3, :3]
        p_pos_b = cov_b[:3, :3]
        semi_a = k_sigma * np.sqrt(np.maximum(np.diag(p_pos_a), 0.0))
        semi_b = k_sigma * np.sqrt(np.maximum(np.diag(p_pos_b), 0.0))

        diff_ab = pa_p - pb_p
        sep_m = float(np.linalg.norm(diff_ab))
        n_ab = diff_ab / max(sep_m, 1e-12)
        ext_a = _directional_ellipsoid_extent_m(p_pos_a, rot_a_p, n_ab, k_sigma=k_sigma)
        ext_b = _directional_ellipsoid_extent_m(p_pos_b, rot_b_p, n_ab, k_sigma=k_sigma)
        clearance_m = sep_m - (ext_a + ext_b) - koz_floor_m
        disjoint = clearance_m > 0.0
        is_tca = abs(t_s - tca_s) <= 1e-4

        slice_a: dict[str, object] = {
            "t_s": round(float(t_s), 3),
            "sat_id": "OP-A/EO-01",
            "center_ric_m": _vec_list(center_ric_a, 3),
            "semi_axes_ric_m": _vec_list(semi_a, 3),
            "min_caz_clearance_m": round(float(clearance_m), 3),
            "disjoint_from_koz": bool(disjoint),
            "is_tca": bool(is_tca),
        }
        slice_b: dict[str, object] = {
            "t_s": round(float(t_s), 3),
            "sat_id": "OP-B/CMP-07",
            "center_ric_m": _vec_list(center_ric_b, 3),
            "semi_axes_ric_m": _vec_list(semi_b, 3),
            "min_caz_clearance_m": round(float(clearance_m), 3),
            "disjoint_from_koz": bool(disjoint),
            "is_tca": bool(is_tca),
        }
        tubes.append(slice_a)
        tubes.append(slice_b)

        if is_tca:
            tca_info_a = {
                "pos_eci_m": pa_p.copy(),
                "quat_xyzw": _rot_matrix_to_quat_xyzw(rot_a_p),
                "semi_axes_ric_m": _vec_list(semi_a, 3),
                "min_caz_clearance_m": round(float(clearance_m), 3),
                "disjoint_from_koz": bool(disjoint),
            }
            tca_info_b = {
                "pos_eci_m": pb_p.copy(),
                "quat_xyzw": _rot_matrix_to_quat_xyzw(rot_b_p),
                "semi_axes_ric_m": _vec_list(semi_b, 3),
                "min_caz_clearance_m": round(float(clearance_m), 3),
                "disjoint_from_koz": bool(disjoint),
            }

    return tubes, tca_info_a, tca_info_b


VALID_PEER_MODES = ("cooperative", "silent", "spoofed")


def run_dual_operator_tcas(
    seed: int = 42,
    duration_s: float = 3600.0,
    dt_s: float = 30.0,
    peer_mode: str = "cooperative",
    sigma_pos_m: float = 15.0,
    sigma_exec_frac: float = 0.02,
) -> dict[str, object]:
    if duration_s <= 1800.0:
        raise ValueError("duration_s must exceed tca_s (1800.0 s).")
    if dt_s <= 0.0:
        raise ValueError("dt_s must be positive.")
    if peer_mode not in VALID_PEER_MODES:
        raise ValueError(f"peer_mode must be one of {VALID_PEER_MODES}, got {peer_mode!r}.")
    if sigma_pos_m < 0.0 or sigma_exec_frac < 0.0:
        raise ValueError("sigma_pos_m and sigma_exec_frac must be non-negative.")

    tca_s = 1800.0
    burn_s = 600.0
    lead_time_s = tca_s - burn_s
    koz_floor_m = 1000.0
    target_miss_design_m = 120.0
    linearization_buffer_m = 25.0
    k_sigma = 3.0
    sigma_vel_ms = 0.002
    w_acc_1sig_ms2 = 1.0e-6
    residual_threshold_m = 250.0
    spoof_offset_m = 2000.0

    alt_m = 550.0e3
    a_m = R_E + alt_m
    inc_a_deg = 6.0
    inc_b_deg = 53.0
    fuel_a_ms = 14.8
    fuel_b_ms = 4.6
    weight_a = 0.35
    weight_b = 0.65
    dv_max_a_ms = 1.20
    dv_max_b_ms = 0.50

    base_jd = julian_date(EPOCH_DT_DEFAULT)
    jd_tca = base_jd + tca_s / 86400.0
    # Place ascending-node crossing antipodal to Singapore (GS-SG) for an authentic ground blackout.
    crossing_lon_deg = GS_SG_LON_DEG - 180.0
    raan_rad = gmst_rad(jd_tca) + math.radians(crossing_lon_deg)
    u_r = np.array([math.cos(raan_rad), math.sin(raan_rad), 0.0], dtype=np.float64)
    u_e = np.array([-math.sin(raan_rad), math.cos(raan_rad), 0.0], dtype=np.float64)
    u_n = np.array([0.0, 0.0, 1.0], dtype=np.float64)

    r_a_tca = a_m * u_r
    v_a_mag = math.sqrt(MU / a_m)
    inc_a_rad = math.radians(inc_a_deg)
    v_a_tca = v_a_mag * (math.cos(inc_a_rad) * u_e + math.sin(inc_a_rad) * u_n)

    r_b_val = a_m + target_miss_design_m
    r_b_tca = r_b_val * u_r
    v_b_mag = math.sqrt(MU / r_b_val)
    inc_b_rad = math.radians(inc_b_deg)
    v_b_tca = v_b_mag * (math.cos(inc_b_rad) * u_e + math.sin(inc_b_rad) * u_n)

    mean_motion_a = math.sqrt(MU / (a_m**3))
    mean_motion_b = math.sqrt(MU / (r_b_val**3))

    # Back-propagate analytically initialized crossing state to t=0 under J2 Cowell dynamics.
    pos_a_0, vel_a_0 = _rk4_propagate_j2(r_a_tca, v_a_tca, tca_s, 0.0, max_step_s=5.0)
    pos_b_0, vel_b_0 = _rk4_propagate_j2(r_b_tca, v_b_tca, tca_s, 0.0, max_step_s=5.0)

    # Forward-propagate from t=0 to burn epoch and TCA strictly for clean provenance.
    pos_a_burn, vel_a_burn = _rk4_propagate_j2(pos_a_0, vel_a_0, 0.0, burn_s, max_step_s=5.0)
    pos_b_burn, vel_b_burn = _rk4_propagate_j2(pos_b_0, vel_b_0, 0.0, burn_s, max_step_s=5.0)
    ra_fwd_tca, va_fwd_tca = _rk4_propagate_j2(pos_a_0, vel_a_0, 0.0, tca_s, max_step_s=5.0)
    rb_fwd_tca, vb_fwd_tca = _rk4_propagate_j2(pos_b_0, vel_b_0, 0.0, tca_s, max_step_s=5.0)
    t_unmit_tca, pre_miss_m, ra_unmit_tca, va_unmit_tca, rb_unmit_tca, vb_unmit_tca = (
        _find_min_separation_j2(ra_fwd_tca, va_fwd_tca, rb_fwd_tca, vb_fwd_tca, tca_s)
    )

    d0 = ra_unmit_tca - rb_unmit_tca
    v_rel = va_unmit_tca - vb_unmit_tca
    v_rel_sq = float(np.dot(v_rel, v_rel))
    d_bplane = d0 - (float(np.dot(d0, v_rel)) / max(v_rel_sq, 1e-12)) * v_rel
    u_bplane = d_bplane / max(float(np.linalg.norm(d_bplane)), 1e-12)

    rot_a = _ric_to_eci_matrix(pos_a_burn, vel_a_burn)
    rot_b = _ric_to_eci_matrix(pos_b_burn, vel_b_burn)
    jac_a = _variational_pos_jacobian_ric(pos_a_burn, vel_a_burn, rot_a, burn_s, t_unmit_tca)
    jac_b = _variational_pos_jacobian_ric(pos_b_burn, vel_b_burn, rot_b, burn_s, t_unmit_tca)
    hcw_phi = _hcw_phi_rv(mean_motion_a, lead_time_s)
    rot_a_tca = _ric_to_eci_matrix(ra_unmit_tca, va_unmit_tca)
    rot_b_tca = _ric_to_eci_matrix(rb_unmit_tca, vb_unmit_tca)
    hcw_jac_a_norm = float(np.linalg.norm(rot_a_tca @ hcw_phi @ np.array([1.0, 0.0, 0.0])))

    g_a = jac_a.T @ u_bplane
    g_b = -(jac_b.T @ u_bplane)
    g_sep = np.concatenate((g_a, g_b))

    sigma_pos_a_m = sigma_pos_m
    sigma_pos_b_m = sigma_pos_m if peer_mode == "cooperative" else sigma_pos_m * 1.25

    def _estimate_tca_unc_margin(dv_a_est: float, dv_b_est: float) -> float:
        ca = _propagate_hcw_cov(
            _init_hcw_cov(sigma_pos_a_m, sigma_vel_ms, sigma_exec_frac, dv_a_est),
            mean_motion_a,
            lead_time_s,
            w_acc_1sig_ms2,
        )
        cb = _propagate_hcw_cov(
            _init_hcw_cov(sigma_pos_b_m, sigma_vel_ms, sigma_exec_frac, dv_b_est),
            mean_motion_b,
            lead_time_s,
            w_acc_1sig_ms2,
        )
        ext_a = _directional_ellipsoid_extent_m(ca[:3, :3], rot_a_tca, u_bplane, k_sigma=k_sigma)
        ext_b = _directional_ellipsoid_extent_m(cb[:3, :3], rot_b_tca, u_bplane, k_sigma=k_sigma)
        return ext_a + ext_b

    # Factor post-burn propagation + execution dispersion into the SOCP separation constraint.
    peer_residual_m = 0.0
    peer_signature_valid = True
    peer_signature_status = "VALID"
    claimed_miss_m: float | None = None
    pos_b_claimed = pos_b_burn.copy()
    dv_a_ric = np.zeros(3, dtype=np.float64)
    dv_b_ric = np.zeros(3, dtype=np.float64)
    solve_ms = 0.0
    qoco_status = "QOCO_NOT_RUN"
    delta_req_m = 0.0
    solver_feasible = False
    max_scp_iters = 5

    def _eval_post_burn_clearance(
        cand_dv_a_ric: np.ndarray,
        cand_dv_b_ric: np.ndarray,
    ) -> tuple[float, float, float]:
        cand_dv_a_eci = rot_a @ cand_dv_a_ric
        cand_dv_b_eci = rot_b @ cand_dv_b_ric
        ra_p_ref, va_p_ref = _rk4_propagate_j2(
            pos_a_burn, vel_a_burn + cand_dv_a_eci, burn_s, t_unmit_tca, max_step_s=5.0
        )
        rb_p_ref, vb_p_ref = _rk4_propagate_j2(
            pos_b_burn, vel_b_burn + cand_dv_b_eci, burn_s, t_unmit_tca, max_step_s=5.0
        )
        t_p, miss_p, pa_p, va_p, pb_p, vb_p = _find_min_separation_j2(
            ra_p_ref, va_p_ref, rb_p_ref, vb_p_ref, t_unmit_tca
        )
        dt_p = max(0.0, t_p - burn_s)
        ca = _propagate_hcw_cov(
            _init_hcw_cov(sigma_pos_a_m, sigma_vel_ms, sigma_exec_frac, float(np.linalg.norm(cand_dv_a_ric))),
            mean_motion_a,
            dt_p,
            w_acc_1sig_ms2,
        )
        cb = _propagate_hcw_cov(
            _init_hcw_cov(sigma_pos_b_m, sigma_vel_ms, sigma_exec_frac, float(np.linalg.norm(cand_dv_b_ric))),
            mean_motion_b,
            dt_p,
            w_acc_1sig_ms2,
        )
        n_ab = (pa_p - pb_p) / max(miss_p, 1e-12)
        rot_a_p = _ric_to_eci_matrix(pa_p, va_p)
        rot_b_p = _ric_to_eci_matrix(pb_p, vb_p)
        ext_sum = (
            _directional_ellipsoid_extent_m(ca[:3, :3], rot_a_p, n_ab, k_sigma=k_sigma)
            + _directional_ellipsoid_extent_m(cb[:3, :3], rot_b_p, n_ab, k_sigma=k_sigma)
        )
        clearance_m = miss_p - ext_sum - koz_floor_m
        return ext_sum, clearance_m, miss_p

    if peer_mode == "cooperative":
        arm_id = "TCAS_MUTUAL_SPLIT"
        fdir_mode = "NOMINAL"
        solver_backend = "qoco-socp-mutual-split"
        active_faults = ["GROUND_BLACKOUT"]
        unc_margin_m = _estimate_tca_unc_margin(0.55, 0.30)
        for _ in range(max_scp_iters):
            target_sep_socp_m = koz_floor_m + unc_margin_m + linearization_buffer_m
            delta_req_m = max(0.0, target_sep_socp_m - pre_miss_m)
            try:
                cand_a, cand_b, solve_ms, qoco_status = _solve_mutual_split_socp(
                    g_sep=g_sep,
                    delta_sep_m=delta_req_m,
                    w_a=weight_a,
                    w_b=weight_b,
                    dv_max_a=dv_max_a_ms,
                    dv_max_b=dv_max_b_ms,
                )
            except _QocoSolveFailure as exc:
                qoco_status = exc.status
                solve_ms = exc.solve_ms
                solver_feasible = False
                break
            dv_a_ric, dv_b_ric = cand_a, cand_b
            post_ext_m, post_clearance_m, post_miss_est_m = _eval_post_burn_clearance(cand_a, cand_b)
            if post_clearance_m > 0.0:
                unc_margin_m = max(unc_margin_m, post_ext_m)
                solver_feasible = True
                break
            unc_margin_m = max(
                unc_margin_m + 2.0,
                post_ext_m + max(0.0, target_sep_socp_m - post_miss_est_m) + 2.0,
            )
    elif peer_mode == "silent":
        arm_id = "TCAS_SILENT_PEER_UNILATERAL"
        fdir_mode = "PEER_SILENT_UNILATERAL"
        solver_backend = "qoco-socp-unilateral"
        active_faults = ["GROUND_BLACKOUT", "PEER_SILENT_UNILATERAL"]
        peer_signature_valid = False
        peer_signature_status = "ABSENT"
        dv_b_ric = np.zeros(3, dtype=np.float64)
        unc_margin_m = _estimate_tca_unc_margin(0.90, 0.0)
        for _ in range(max_scp_iters):
            target_sep_socp_m = koz_floor_m + unc_margin_m + linearization_buffer_m
            delta_req_m = max(0.0, target_sep_socp_m - pre_miss_m)
            try:
                cand_a, solve_ms, qoco_status = _solve_unilateral_socp(
                    g_a=g_a,
                    delta_sep_m=delta_req_m,
                    w_a=weight_a,
                    dv_max_a=dv_max_a_ms,
                )
            except _QocoSolveFailure as exc:
                qoco_status = exc.status
                solve_ms = exc.solve_ms
                solver_feasible = False
                break
            dv_a_ric = cand_a
            post_ext_m, post_clearance_m, post_miss_est_m = _eval_post_burn_clearance(cand_a, dv_b_ric)
            if post_clearance_m > 0.0:
                unc_margin_m = max(unc_margin_m, post_ext_m)
                solver_feasible = True
                break
            unc_margin_m = max(
                unc_margin_m + 2.0,
                post_ext_m + max(0.0, target_sep_socp_m - post_miss_est_m) + 2.0,
            )
    else:
        # Spoofed peer claims +2000 m offset (false safety) with invalid signature; local track rejects it.
        arm_id = "TCAS_SPOOFED_PEER_UNILATERAL"
        fdir_mode = "PEER_SPOOFED_UNILATERAL"
        solver_backend = "qoco-socp-unilateral"
        active_faults = ["GROUND_BLACKOUT", "PEER_SPOOFED_UNILATERAL"]
        pos_b_claimed = pos_b_burn + spoof_offset_m * u_bplane
        peer_residual_m = float(np.linalg.norm(pos_b_claimed - pos_b_burn))
        peer_signature_valid = False
        peer_signature_status = "INVALID"
        claimed_miss_m = pre_miss_m + spoof_offset_m
        if peer_residual_m <= residual_threshold_m:
            raise ValueError(
                f"Spoofed peer residual {peer_residual_m:.3f} m must exceed threshold {residual_threshold_m:.3f} m."
            )
        dv_b_ric = np.zeros(3, dtype=np.float64)
        unc_margin_m = _estimate_tca_unc_margin(0.90, 0.0)
        for _ in range(max_scp_iters):
            target_sep_socp_m = koz_floor_m + unc_margin_m + linearization_buffer_m
            delta_req_m = max(0.0, target_sep_socp_m - pre_miss_m)
            try:
                cand_a, solve_ms, qoco_status = _solve_unilateral_socp(
                    g_a=g_a,
                    delta_sep_m=delta_req_m,
                    w_a=weight_a,
                    dv_max_a=dv_max_a_ms,
                )
            except _QocoSolveFailure as exc:
                qoco_status = exc.status
                solve_ms = exc.solve_ms
                solver_feasible = False
                break
            dv_a_ric = cand_a
            post_ext_m, post_clearance_m, post_miss_est_m = _eval_post_burn_clearance(cand_a, dv_b_ric)
            if post_clearance_m > 0.0:
                unc_margin_m = max(unc_margin_m, post_ext_m)
                solver_feasible = True
                break
            unc_margin_m = max(
                unc_margin_m + 2.0,
                post_ext_m + max(0.0, target_sep_socp_m - post_miss_est_m) + 2.0,
            )

    if not solver_feasible:
        dv_a_ric = np.zeros(3, dtype=np.float64)
        dv_b_ric = np.zeros(3, dtype=np.float64)
        fdir_mode = "SAFE_HOLD_INFEASIBLE"
        if "SOLVER_INFEASIBLE" not in active_faults:
            active_faults.append("SOLVER_INFEASIBLE")

    dv_a_eci = rot_a @ dv_a_ric
    dv_b_eci = rot_b @ dv_b_ric
    dv_a_norm = float(np.linalg.norm(dv_a_ric))
    dv_b_norm = float(np.linalg.norm(dv_b_ric))
    total_dv_ms = dv_a_norm + dv_b_norm
    split_ratio_a = dv_a_norm / max(total_dv_ms, 1e-12)
    split_ratio_b = dv_b_norm / max(total_dv_ms, 1e-12)

    # Verify actual post-maneuver separation by forward propagating both post-burn states under J2.
    ra_post_tca_ref, va_post_tca_ref = _rk4_propagate_j2(
        pos_a_burn, vel_a_burn + dv_a_eci, burn_s, t_unmit_tca, max_step_s=5.0
    )
    rb_post_tca_ref, vb_post_tca_ref = _rk4_propagate_j2(
        pos_b_burn, vel_b_burn + dv_b_eci, burn_s, t_unmit_tca, max_step_s=5.0
    )
    t_post_tca, post_miss_m, _, _, _, _ = _find_min_separation_j2(
        ra_post_tca_ref, va_post_tca_ref, rb_post_tca_ref, vb_post_tca_ref, t_unmit_tca
    )

    n_samples = int(round(duration_s / dt_s))
    sample_times = [round(i * dt_s, 6) for i in range(n_samples + 1)]
    if sample_times[-1] < duration_s:
        sample_times.append(float(duration_s))

    traj_a_unmit = _sample_j2_trajectory(pos_a_0, vel_a_0, sample_times)
    traj_b_unmit = _sample_j2_trajectory(pos_b_0, vel_b_0, sample_times)
    traj_a_post = _sample_j2_trajectory(pos_a_0, vel_a_0, sample_times, burn_s=burn_s, dv_burn_eci=dv_a_eci)
    traj_b_post = _sample_j2_trajectory(pos_b_0, vel_b_0, sample_times, burn_s=burn_s, dv_burn_eci=dv_b_eci)

    # Discrete disturbance-bounded 3D HCW reachability tubes from burn_s to duration_s (including exact TCA).
    reachability_tubes, tca_tube_a, tca_tube_b = _compute_reachability_tubes(
        slice_times=sample_times,
        burn_s=burn_s,
        tca_s=t_post_tca,
        pos_a_0=pos_a_0,
        vel_a_0=vel_a_0,
        pos_b_0=pos_b_0,
        vel_b_0=vel_b_0,
        dv_a_eci=dv_a_eci,
        dv_b_eci=dv_b_eci,
        mean_motion_a=mean_motion_a,
        mean_motion_b=mean_motion_b,
        sigma_pos_a_m=sigma_pos_a_m,
        sigma_pos_b_m=sigma_pos_b_m,
        sigma_vel_ms=sigma_vel_ms,
        sigma_exec_frac=sigma_exec_frac,
        w_acc_1sig_ms2=w_acc_1sig_ms2,
        koz_floor_m=koz_floor_m,
        k_sigma=k_sigma,
    )
    min_tca_caz_clearance_m = float(tca_tube_a["min_caz_clearance_m"])
    disjoint_from_koz_at_tca = bool(tca_tube_a["disjoint_from_koz"])

    # Confirm real ground-station blackout against GS-SG throughout [burn_s, tca_s].
    max_elev_a_deg = -90.0
    max_elev_b_deg = -90.0
    for (t_a, pa, _), (_, pb, _) in zip(traj_a_unmit, traj_b_unmit):
        if burn_s - 1e-6 <= t_a <= tca_s + 1e-6:
            jd_t = base_jd + t_a / 86400.0
            el_a, _ = ground_station_elevation_deg(
                (float(pa[0]), float(pa[1]), float(pa[2])), GS_SG_LAT_DEG, GS_SG_LON_DEG, jd_t
            )
            el_b, _ = ground_station_elevation_deg(
                (float(pb[0]), float(pb[1]), float(pb[2])), GS_SG_LAT_DEG, GS_SG_LON_DEG, jd_t
            )
            max_elev_a_deg = max(max_elev_a_deg, el_a)
            max_elev_b_deg = max(max_elev_b_deg, el_b)
    ground_blackout = (max_elev_a_deg < GS_SG_MIN_ELEV_DEG) and (max_elev_b_deg < GS_SG_MIN_ELEV_DEG)

    # Privacy-masked negotiation steps (kinematics + maneuver bids only; zero EO payload coordinates).
    equal_dv_scale = delta_req_m / max(float(np.linalg.norm(g_a) + np.linalg.norm(g_b)), 1e-12)
    proposal_bid_a = (g_a / max(float(np.linalg.norm(g_a)), 1e-12)) * equal_dv_scale
    solve_time_us = max(1, int(round(solve_ms * 1000.0)))
    if peer_mode == "cooperative":
        commit_fdir = fdir_mode
        predicted_after_counter = pre_miss_m + float(np.dot(g_a, dv_a_ric) + np.dot(g_b, dv_b_ric))
        handshake_steps: list[dict[str, object]] = [
            {
                "step": "PROPOSAL",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 6.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(proposal_bid_a, 6),
                "fuel_remaining_ms": fuel_a_ms,
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(pre_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": "NOMINAL",
            },
            {
                "step": "COUNTER_BID",
                "sender_id": "OP-B/CMP-07",
                "t_s": round(burn_s - 4.0, 3),
                "pos_eci_m": _vec_list(pos_b_burn, 3),
                "vel_eci_ms": _vec_list(vel_b_burn, 4),
                "dv_bid_ric_ms": _vec_list(dv_b_ric, 6),
                "fuel_remaining_ms": fuel_b_ms,
                "fuel_cost_weight": weight_b,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(predicted_after_counter, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_b_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": "NOMINAL",
            },
            {
                "step": "COMMIT_A",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 2.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(dv_a_ric, 6),
                "fuel_remaining_ms": round(fuel_a_ms - dv_a_norm, 6),
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_post_tca, 3),
                "predicted_miss_m": round(post_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": commit_fdir,
            },
            {
                "step": "COMMIT_B",
                "sender_id": "OP-B/CMP-07",
                "t_s": round(burn_s, 3),
                "pos_eci_m": _vec_list(pos_b_burn, 3),
                "vel_eci_ms": _vec_list(vel_b_burn, 4),
                "dv_bid_ric_ms": _vec_list(dv_b_ric, 6),
                "fuel_remaining_ms": round(fuel_b_ms - dv_b_norm, 6),
                "fuel_cost_weight": weight_b,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_post_tca, 3),
                "predicted_miss_m": round(post_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_b_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": commit_fdir,
            },
        ]
    elif peer_mode == "silent":
        handshake_steps = [
            {
                "step": "PROPOSAL",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 6.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(proposal_bid_a, 6),
                "fuel_remaining_ms": fuel_a_ms,
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(pre_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": "NOMINAL",
            },
            {
                "step": "PEER_TIMEOUT",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 3.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": [0.0, 0.0, 0.0],
                "fuel_remaining_ms": fuel_a_ms,
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(pre_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "peer_reply": None,
                "fdir_mode": fdir_mode,
            },
            {
                "step": "COMMIT_A",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(dv_a_ric, 6),
                "fuel_remaining_ms": round(fuel_a_ms - dv_a_norm, 6),
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_post_tca, 3),
                "predicted_miss_m": round(post_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": fdir_mode,
            },
        ]
    else:
        handshake_steps = [
            {
                "step": "PROPOSAL",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 6.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(proposal_bid_a, 6),
                "fuel_remaining_ms": fuel_a_ms,
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(pre_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": "NOMINAL",
            },
            {
                "step": "COUNTER_BID_SPOOFED",
                "sender_id": "OP-B/CMP-07",
                "t_s": round(burn_s - 4.0, 3),
                "pos_eci_m": _vec_list(pos_b_claimed, 3),
                "vel_eci_ms": _vec_list(vel_b_burn, 4),
                "dv_bid_ric_ms": [0.0, 0.0, 0.0],
                "fuel_remaining_ms": fuel_b_ms,
                "fuel_cost_weight": weight_b,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(float(claimed_miss_m), 3),
                "koz_radius_m": koz_floor_m,
                "peer_residual_m": round(peer_residual_m, 3),
                "signature_valid": False,
                "rejected": True,
                "fdir_mode": fdir_mode,
            },
            {
                "step": "PEER_REJECTED",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s - 2.0, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": [0.0, 0.0, 0.0],
                "fuel_remaining_ms": fuel_a_ms,
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_unmit_tca, 3),
                "predicted_miss_m": round(pre_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "reason": "STATE_RESIDUAL_EXCEEDED+ED25519_INVALID",
                "peer_residual_m": round(peer_residual_m, 3),
                "fdir_mode": fdir_mode,
            },
            {
                "step": "COMMIT_A",
                "sender_id": "OP-A/EO-01",
                "t_s": round(burn_s, 3),
                "pos_eci_m": _vec_list(pos_a_burn, 3),
                "vel_eci_ms": _vec_list(vel_a_burn, 4),
                "dv_bid_ric_ms": _vec_list(dv_a_ric, 6),
                "fuel_remaining_ms": round(fuel_a_ms - dv_a_norm, 6),
                "fuel_cost_weight": weight_a,
                "solve_time_us": solve_time_us,
                "tca_s": round(t_post_tca, 3),
                "predicted_miss_m": round(post_miss_m, 3),
                "koz_radius_m": koz_floor_m,
                "sigma_pos_m": sigma_pos_a_m,
                "sigma_exec_frac": sigma_exec_frac,
                "fdir_mode": fdir_mode,
            },
        ]

    forbidden_keys = {"target_lat_deg", "target_lon_deg", "bbox_km", "event_id", "imagery_url"}
    privacy_masked = all(forbidden_keys.isdisjoint(step.keys()) for step in handshake_steps)

    invariant_violations = 0
    if post_miss_m < koz_floor_m or not disjoint_from_koz_at_tca:
        invariant_violations += 1
    if fuel_a_ms - dv_a_norm < 3.0 or fuel_b_ms - dv_b_norm < 3.0:
        invariant_violations += 1

    # Build CesiumJS-compatible bundle with 4 inertial spacecraft tracks + GS-SG + TCA marker + 3D tubes.
    end_iso = epoch_iso(duration_s)
    interval = f"{EPOCH_UTC_DEFAULT}/{end_iso}"
    tca_pos_a = tca_tube_a["pos_eci_m"]
    tca_pos_b = tca_tube_b["pos_eci_m"]
    assert isinstance(tca_pos_a, np.ndarray) and isinstance(tca_pos_b, np.ndarray)
    czml: list[dict[str, object]] = [
        {
            "id": "document",
            "name": f"Sovrelt Dual-Operator TCAS Replay ({peer_mode}, seed={seed})",
            "version": "1.0",
            "clock": {
                "interval": interval,
                "currentTime": EPOCH_UTC_DEFAULT,
                "multiplier": 30,
                "range": "LOOP_STOP",
                "step": "SYSTEM_CLOCK_MULTIPLIER",
            },
        },
        _make_czml_entity(
            "OP-A/EO-01",
            "OP-A/EO-01 (Equatorial EO)",
            interval,
            traj_a_post,
            _BRAND_OP_A_RGBA,
            "OPTICAL_IMAGER",
            "#06B6D4",
            pixel_size=8,
            width=2,
        ),
        _make_czml_entity(
            "OP-B/CMP-07",
            "OP-B/CMP-07 (Orbital AI Compute)",
            interval,
            traj_b_post,
            _BRAND_OP_B_RGBA,
            "COMPUTE_NODE",
            "#F59E0B",
            pixel_size=8,
            width=2,
        ),
        _make_czml_entity(
            "OP-A-UNMITIGATED",
            "OP-A-UNMITIGATED (Nominal Piercing Arc)",
            interval,
            traj_a_unmit,
            _BRAND_UNMIT_RGBA,
            "UNMITIGATED_REF",
            "#EF4444",
            pixel_size=5,
            width=1,
            dashed=True,
        ),
        _make_czml_entity(
            "OP-B-UNMITIGATED",
            "OP-B-UNMITIGATED (Nominal Piercing Arc)",
            interval,
            traj_b_unmit,
            _BRAND_UNMIT_RGBA,
            "UNMITIGATED_REF",
            "#EF4444",
            pixel_size=5,
            width=1,
            dashed=True,
        ),
        {
            "id": "TUBE-OP-A-TCA",
            "name": "OP-A/EO-01 3-Sigma HCW Reachability Tube (TCA)",
            "availability": interval,
            "properties": {
                "role": "REACHABILITY_TUBE",
                "tubeType": "hcw_3sigma_reachability",
                "satId": "OP-A/EO-01",
                "peerMode": peer_mode,
                "fdirMode": fdir_mode,
                "semiAxesRicM": tca_tube_a["semi_axes_ric_m"],
                "minCazClearanceM": tca_tube_a["min_caz_clearance_m"],
                "disjointFromKoz": tca_tube_a["disjoint_from_koz"],
                "brandColor": "#06B6D4",
            },
            "position": {
                "epoch": EPOCH_UTC_DEFAULT,
                "referenceFrame": "INERTIAL",
                "cartesian": [
                    round(t_post_tca, 2),
                    round(float(tca_pos_a[0]), 2),
                    round(float(tca_pos_a[1]), 2),
                    round(float(tca_pos_a[2]), 2),
                ],
            },
            "orientation": {"unitQuaternion": tca_tube_a["quat_xyzw"]},
            "ellipsoid": {
                "radii": {"cartesian": tca_tube_a["semi_axes_ric_m"]},
                "material": {"solidColor": {"color": {"rgba": [6, 182, 212, 60]}}},
                "outline": True,
                "outlineColor": {"rgba": [6, 182, 212, 180]},
            },
        },
        {
            "id": "TUBE-OP-B-TCA",
            "name": "OP-B/CMP-07 3-Sigma HCW Reachability Tube (TCA)",
            "availability": interval,
            "properties": {
                "role": "REACHABILITY_TUBE",
                "tubeType": "hcw_3sigma_reachability",
                "satId": "OP-B/CMP-07",
                "peerMode": peer_mode,
                "fdirMode": fdir_mode,
                "semiAxesRicM": tca_tube_b["semi_axes_ric_m"],
                "minCazClearanceM": tca_tube_b["min_caz_clearance_m"],
                "disjointFromKoz": tca_tube_b["disjoint_from_koz"],
                "brandColor": "#F59E0B",
            },
            "position": {
                "epoch": EPOCH_UTC_DEFAULT,
                "referenceFrame": "INERTIAL",
                "cartesian": [
                    round(t_post_tca, 2),
                    round(float(tca_pos_b[0]), 2),
                    round(float(tca_pos_b[1]), 2),
                    round(float(tca_pos_b[2]), 2),
                ],
            },
            "orientation": {"unitQuaternion": tca_tube_b["quat_xyzw"]},
            "ellipsoid": {
                "radii": {"cartesian": tca_tube_b["semi_axes_ric_m"]},
                "material": {"solidColor": {"color": {"rgba": [245, 158, 11, 60]}}},
                "outline": True,
                "outlineColor": {"rgba": [245, 158, 11, 180]},
            },
        },
        {
            "id": "CNJ-DUAL-OP-TCA",
            "name": "Dual-Operator Crossing TCA",
            "availability": interval,
            "properties": {
                "satId": "OP-A/EO-01",
                "peerSatId": "OP-B/CMP-07",
                "brandColor": "#EF4444",
                "missDistUnmitigatedM": round(pre_miss_m, 3),
                "missDistPostBurnM": round(post_miss_m, 3),
                "peerMode": peer_mode,
                "fdirMode": fdir_mode,
            },
            "position": {
                "epoch": EPOCH_UTC_DEFAULT,
                "referenceFrame": "INERTIAL",
                "cartesian": [
                    round(t_unmit_tca, 2),
                    round(float(ra_unmit_tca[0]), 2),
                    round(float(ra_unmit_tca[1]), 2),
                    round(float(ra_unmit_tca[2]), 2),
                ],
            },
            "point": {
                "color": {"rgba": _BRAND_ALERT_RGBA},
                "pixelSize": 11,
            },
        },
        {
            "id": "GS-SG",
            "name": "GS-SG (Singapore)",
            "availability": interval,
            "position": {
                "cartographicDegrees": [GS_SG_LON_DEG, GS_SG_LAT_DEG, 0.0],
            },
            "point": {
                "color": {"rgba": _BRAND_GS_RGBA},
                "pixelSize": 7,
            },
            "label": {
                "text": "GS-SG",
                "fillColor": {"rgba": _BRAND_GS_RGBA},
                "scale": 0.65,
                "pixelOffset": {"cartesian2": [10, -10]},
            },
        },
    ]

    timeline: list[dict[str, object]] = []
    for (t_s, pa, va), (_, pb, vb) in zip(traj_a_post, traj_b_post):
        jd_t = base_jd + t_s / 86400.0
        sun_dir = sun_direction_eci(jd_t)
        pa_t = (float(pa[0]), float(pa[1]), float(pa[2]))
        pb_t = (float(pb[0]), float(pb[1]), float(pb[2]))
        lat_a, lon_a, alt_a = eci_to_latlon_alt(pa_t, jd_t)
        lat_b, lon_b, alt_b = eci_to_latlon_alt(pb_t, jd_t)
        sep_m = int(round(vec_norm(vec_sub(pa_t, pb_t))))
        burned = t_s >= burn_s
        dv_rem_a = fuel_a_ms - dv_a_norm if burned else fuel_a_ms
        dv_rem_b = fuel_b_ms - dv_b_norm if burned else fuel_b_ms
        mode_a = (
            "SAFE_HOLD"
            if not solver_feasible and abs(t_s - burn_s) <= dt_s * 0.5
            else (
                fdir_mode
                if (peer_mode != "cooperative" and abs(t_s - burn_s) <= dt_s * 0.5)
                else "NOMINAL"
            )
        )
        mode_b = (
            "SAFE_HOLD"
            if not solver_feasible and abs(t_s - burn_s) <= dt_s * 0.5
            else (
                fdir_mode
                if (peer_mode != "cooperative" and t_s >= burn_s - dt_s)
                else "NOMINAL"
            )
        )
        active_conj = 1 if (burn_s - 300.0 <= t_s <= tca_s + 120.0) else 0
        frame_faults = list(active_faults) if ground_blackout else [f for f in active_faults if f != "GROUND_BLACKOUT"]
        timeline.append(
            {
                "t_s": round(t_s, 1),
                "epoch_utc": epoch_iso(t_s),
                "sats": {
                    "OP-A/EO-01": {
                        "lat_deg": round(lat_a, 2),
                        "lon_deg": round(lon_a, 2),
                        "alt_km": round(alt_a, 2),
                        "mode": mode_a,
                        "soc_pct": 88.0,
                        "dv_remaining_ms": round(dv_rem_a, 4),
                        "off_nadir_deg": 0.0,
                        "sun_angle_deg": round(angle_deg(nadir_unit_eci(pa_t), sun_dir), 1),
                        "temp_c": 21.0,
                        "min_conjunction_dist_m": sep_m,
                        "in_eclipse": is_in_eclipse(pa_t, sun_dir),
                        "seu_active": False,
                    },
                    "OP-B/CMP-07": {
                        "lat_deg": round(lat_b, 2),
                        "lon_deg": round(lon_b, 2),
                        "alt_km": round(alt_b, 2),
                        "mode": mode_b,
                        "soc_pct": 82.0,
                        "dv_remaining_ms": round(dv_rem_b, 4),
                        "off_nadir_deg": 0.0,
                        "sun_angle_deg": round(angle_deg(nadir_unit_eci(pb_t), sun_dir), 1),
                        "temp_c": 34.0,
                        "min_conjunction_dist_m": sep_m,
                        "in_eclipse": is_in_eclipse(pb_t, sun_dir),
                        "seu_active": False,
                    },
                },
                "fleet": {
                    "usable_captures": 0,
                    "captures_attempted": 0,
                    "wasted_downlink_mb": 0.0,
                    "total_dv_ms": round(total_dv_ms if burned else 0.0, 6),
                    "invariant_violations": invariant_violations,
                    "active_conjunctions": active_conj,
                    "active_faults": frame_faults,
                },
            }
        )

    if not solver_feasible:
        fault_codes = ["CONJUNCTION_CORRIDOR", "SOLVER_INFEASIBLE"]
        if peer_mode == "silent":
            fault_codes.append("PEER_SILENT_TIMEOUT")
        elif peer_mode == "spoofed":
            fault_codes.append("PEER_SPOOFED_REJECTED")
        verdicts: list[dict[str, object]] = [
            _make_tcas_verdict_dict(
                "TCAS-COMMIT-A" if peer_mode == "cooperative" else "TCAS-COMMIT-A-UNILATERAL",
                "OP-A/EO-01",
                burn_s,
                "REJECTED",
                "SAFE_HOLD",
                0.0,
                fault_codes,
                solve_ms,
                solver_backend,
            )
        ]
        shield_approved, shield_clamped, shield_rejected = 0, 0, 1
    elif peer_mode == "cooperative":
        verdicts = [
            _make_tcas_verdict_dict(
                "TCAS-PROP-A",
                "OP-A/EO-01",
                burn_s - 6.0,
                "CLAMPED",
                "NOMINAL",
                dv_a_norm,
                ["CONJUNCTION_CORRIDOR"],
                solve_ms,
                solver_backend,
            ),
            _make_tcas_verdict_dict(
                "TCAS-COMMIT-A",
                "OP-A/EO-01",
                burn_s,
                "APPROVED",
                "NOMINAL",
                dv_a_norm,
                [],
                solve_ms,
                solver_backend,
            ),
            _make_tcas_verdict_dict(
                "TCAS-COMMIT-B",
                "OP-B/CMP-07",
                burn_s,
                "APPROVED",
                "NOMINAL",
                dv_b_norm,
                [],
                solve_ms,
                solver_backend,
            ),
        ]
        shield_approved, shield_clamped, shield_rejected = 2, 1, 0
    else:
        fault_code = "PEER_SILENT_TIMEOUT" if peer_mode == "silent" else "PEER_SPOOFED_REJECTED"
        verdicts = [
            _make_tcas_verdict_dict(
                f"TCAS-FALLBACK-{peer_mode.upper()}",
                "OP-A/EO-01",
                burn_s - 2.0,
                "REJECTED",
                fdir_mode,
                0.0,
                [fault_code],
                solve_ms,
                solver_backend,
            ),
            _make_tcas_verdict_dict(
                "TCAS-COMMIT-A-UNILATERAL",
                "OP-A/EO-01",
                burn_s,
                "CLAMPED",
                fdir_mode,
                dv_a_norm,
                ["CONJUNCTION_CORRIDOR", fault_code],
                solve_ms,
                solver_backend,
            ),
        ]
        shield_approved, shield_clamped, shield_rejected = 0, 1, 1

    sat_specs = [
        {
            "sat_id": "OP-A/EO-01",
            "role": "OPTICAL_IMAGER",
            "alt_km": 550.0,
            "inc_deg": inc_a_deg,
            "sensor_fov_deg": 6.0,
            "max_off_nadir_deg": 35.0,
            "max_slew_deg_s": 2.5,
            "battery_wh": 120.0,
            "propellant_dv_ms": fuel_a_ms,
            "mass_kg": 105.0,
        },
        {
            "sat_id": "OP-B/CMP-07",
            "role": "COMPUTE_NODE",
            "alt_km": 550.0,
            "inc_deg": inc_b_deg,
            "sensor_fov_deg": 0.0,
            "max_off_nadir_deg": 35.0,
            "max_slew_deg_s": 1.5,
            "battery_wh": 240.0,
            "propellant_dv_ms": fuel_b_ms,
            "mass_kg": 120.0,
        },
    ]

    envelope_dict = {
        "envelope_id": "tcas-mutual-split-v1" if peer_mode == "cooperative" else f"tcas-{peer_mode}-unilateral-v1",
        "min_dv_reserve_ms": 3.0,
        "max_dv_per_orbit_ms": dv_max_a_ms,
        "conjunction_floor_m": koz_floor_m,
        "sun_keepout_half_angle_deg": 25.0,
        "max_slew_deg_s": 2.5,
        "min_soc_pct": 20.0,
        "max_temp_c": 55.0,
        "max_off_nadir_deg": 35.0,
    }

    rng = np.random.Generator(np.random.PCG64(seed))
    cloud_grid = dict(CloudField.generate(rng).export_coarse_grid(n_lat=16, n_lon=72))
    cloud_grid["cloud_attribution"] = cloud_grid["attribution"]

    ground_stations = [
        {
            "station_id": "GS-SG",
            "lat_deg": GS_SG_LAT_DEG,
            "lon_deg": GS_SG_LON_DEG,
            "min_elevation_deg": GS_SG_MIN_ELEV_DEG,
        }
    ]

    jd_unmit_tca = base_jd + t_unmit_tca / 86400.0
    lat_tca, lon_tca, _ = eci_to_latlon_alt(
        (float(ra_unmit_tca[0]), float(ra_unmit_tca[1]), float(ra_unmit_tca[2])), jd_unmit_tca
    )
    events = [
        {
            "event_id": "TCAS-ENCOUNTER-01",
            "kind": "dual_operator_conjunction",
            "lat_deg": round(lat_tca, 2),
            "lon_deg": round(lon_tca, 2),
            "start_s": round(burn_s, 1),
            "end_s": round(t_unmit_tca, 1),
            "detected_s": round(burn_s - 6.0, 1),
            "detected_by": "OP-A/EO-01",
            "captured_s": round(burn_s, 1),
            "captured_by": "OP-A/EO-01+OP-B/CMP-07" if peer_mode == "cooperative" else "OP-A/EO-01",
            "status": "MITIGATED" if invariant_violations == 0 else "VIOLATED",
        }
    ]

    cues = [
        {
            "cue_id": f"TCAS-MSG-{idx + 1:02d}",
            "event_id": "TCAS-ENCOUNTER-01",
            "source_sat_id": str(step["sender_id"]),
            "target_sat_ids": [
                "OP-B/CMP-07" if step["sender_id"] == "OP-A/EO-01" else "OP-A/EO-01"
            ],
            "t_s": step["t_s"],
            "delivered_via": "ISL",
            "clear_sky_prob": 1.0,
            "wire_size_bytes": 256,
        }
        for idx, step in enumerate(handshake_steps)
    ]

    proposal_t_s = float(handshake_steps[0]["t_s"])
    if peer_mode == "cooperative":
        time_to_isolate_s: float | None = None
    else:
        iso_step_name = "PEER_TIMEOUT" if peer_mode == "silent" else "PEER_REJECTED"
        iso_step = next(s for s in handshake_steps if s["step"] == iso_step_name)
        time_to_isolate_s = round(float(iso_step["t_s"]) - proposal_t_s, 3)

    tcas_mitigated = 1 if invariant_violations == 0 else 0
    report_payload: dict[str, object] = {
        "seed": seed,
        "arm_id": arm_id,
        "total_captures_attempted": 1,
        "usable_captures": tcas_mitigated,
        "usable_imagery_ratio": float(tcas_mitigated),
        "unique_events_captured": tcas_mitigated,
        "cue_to_capture_median_s": 6.0,
        "cue_to_capture_p95_s": 6.0,
        "wasted_downlink_mb": 0.0,
        "total_dv_ms": total_dv_ms,
        "slew_energy_wh": 0.0,
        "invariant_violations": invariant_violations,
        "watchdog_recoveries": 0 if (peer_mode == "cooperative" and solver_feasible) else 1,
        "shield_approved": shield_approved,
        "shield_clamped": shield_clamped,
        "shield_rejected": shield_rejected,
        "shield_p99_ms": solve_ms,
        "time_to_isolate_s": time_to_isolate_s,
        "false_positive_abort_rate": 0.0,
        "delta_v_overhead_ms": total_dv_ms,
        "fdir_mode_counts": {fdir_mode: len(timeline)},
        "bogus_avoidance_burns": 0,
        "consensus_enabled": True,
        "stale_packets_dropped": 1 if peer_mode == "spoofed" else 0,
    }
    report_payload["report_hash_sha256"] = _sha256_json(report_payload)

    tcas_meta = {
        "scenario_id": "DUAL_OPERATOR_TCAS",
        "peer_mode": peer_mode,
        "fdir_mode": fdir_mode,
        "tca_s": round(t_unmit_tca, 3),
        "post_burn_tca_s": round(t_post_tca, 3),
        "burn_s": burn_s,
        "lead_time_s": lead_time_s,
        "pre_miss_m": round(pre_miss_m, 3),
        "post_miss_m": round(post_miss_m, 3),
        "koz_floor_m": koz_floor_m,
        "sigma_pos_m": sigma_pos_m,
        "sigma_exec_frac": sigma_exec_frac,
        "unc_margin_m": round(unc_margin_m, 3),
        "min_tca_caz_clearance_m": round(min_tca_caz_clearance_m, 3),
        "disjoint_from_koz_at_tca": disjoint_from_koz_at_tca,
        "peer_residual_m": round(peer_residual_m, 3),
        "peer_signature_valid": peer_signature_valid,
        "peer_signature_status": peer_signature_status,
        "solver_feasible": solver_feasible,
        "claimed_miss_m": None if claimed_miss_m is None else round(claimed_miss_m, 3),
        "dv_a_ric_ms": _vec_list(dv_a_ric, 6),
        "dv_b_ric_ms": _vec_list(dv_b_ric, 6),
        "dv_a_norm_ms": round(dv_a_norm, 6),
        "dv_b_norm_ms": round(dv_b_norm, 6),
        "total_dv_ms": round(total_dv_ms, 6),
        "split_ratio_a": round(split_ratio_a, 4),
        "split_ratio_b": round(split_ratio_b, 4),
        "solve_ms": round(solve_ms, 4),
        "qoco_status": qoco_status,
        "solver_backend": solver_backend,
        "ground_blackout": ground_blackout,
        "gs_sg_max_elev_a_deg": round(max_elev_a_deg, 2),
        "gs_sg_max_elev_b_deg": round(max_elev_b_deg, 2),
        "privacy_masked": privacy_masked,
        "hcw_radial_gain_check_m_per_ms": round(hcw_jac_a_norm, 3),
        "rel_velocity_tca_ms": round(float(np.linalg.norm(v_rel)), 2),
    }

    bundle: dict[str, object] = {
        "report": report_payload,
        "czml": czml,
        "timeline": timeline,
        "events": events,
        "cues": cues,
        "verdicts": verdicts,
        "cloud_grid": cloud_grid,
        "ground_stations": ground_stations,
        "envelope": envelope_dict,
        "backend": solver_backend,
        "sat_specs": sat_specs,
        "arm": arm_id,
        "seed": seed,
        "faults": active_faults,
        "tcas_meta": tcas_meta,
        "reachability_tubes": reachability_tubes,
    }

    return {
        "scenario_id": "DUAL_OPERATOR_TCAS",
        "peer_mode": peer_mode,
        "fdir_mode": fdir_mode,
        "operator_a": {
            "sat_id": "OP-A/EO-01",
            "role": "Equatorial EO",
            "alt_km": 550.0,
            "inc_deg": inc_a_deg,
            "fuel_remaining_ms": fuel_a_ms,
            "fuel_cost_weight": weight_a,
            "dv_max_ms": dv_max_a_ms,
            "initial_pos_eci_m": _vec_list(pos_a_0, 3),
            "initial_vel_eci_ms": _vec_list(vel_a_0, 4),
        },
        "operator_b": {
            "sat_id": "OP-B/CMP-07",
            "role": "Orbital AI Compute",
            "alt_km": 550.0,
            "inc_deg": inc_b_deg,
            "fuel_remaining_ms": fuel_b_ms,
            "fuel_cost_weight": weight_b,
            "dv_max_ms": dv_max_b_ms,
            "initial_pos_eci_m": _vec_list(pos_b_0, 3),
            "initial_vel_eci_ms": _vec_list(vel_b_0, 4),
        },
        "tca_s": round(t_unmit_tca, 3),
        "post_burn_tca_s": round(t_post_tca, 3),
        "burn_s": burn_s,
        "lead_time_s": lead_time_s,
        "pre_miss_m": pre_miss_m,
        "post_miss_m": post_miss_m,
        "koz_floor_m": koz_floor_m,
        "sigma_pos_m": sigma_pos_m,
        "sigma_exec_frac": sigma_exec_frac,
        "unc_margin_m": unc_margin_m,
        "min_tca_caz_clearance_m": min_tca_caz_clearance_m,
        "disjoint_from_koz_at_tca": disjoint_from_koz_at_tca,
        "peer_residual_m": peer_residual_m,
        "peer_signature_valid": peer_signature_valid,
        "peer_signature_status": peer_signature_status,
        "solver_feasible": solver_feasible,
        "claimed_miss_m": claimed_miss_m,
        "dv_a_ric_ms": [float(x) for x in dv_a_ric],
        "dv_b_ric_ms": [float(x) for x in dv_b_ric],
        "dv_a_eci_ms": [float(x) for x in dv_a_eci],
        "dv_b_eci_ms": [float(x) for x in dv_b_eci],
        "dv_a_norm_ms": dv_a_norm,
        "dv_b_norm_ms": dv_b_norm,
        "total_dv_ms": total_dv_ms,
        "split_ratio_a": split_ratio_a,
        "split_ratio_b": split_ratio_b,
        "solve_ms": solve_ms,
        "qoco_status": qoco_status,
        "solver_backend": solver_backend,
        "invariant_violations": invariant_violations,
        "ground_blackout": ground_blackout,
        "gs_sg_max_elev_a_deg": max_elev_a_deg,
        "gs_sg_max_elev_b_deg": max_elev_b_deg,
        "privacy_masked": privacy_masked,
        "handshake_steps": handshake_steps,
        "reachability_tubes": reachability_tubes,
        "bundle": bundle,
    }


def _make_compute_spec(sat_id: str, ta_deg: float) -> SatelliteSpec:
    sma_km = (R_E + 550.0e3) / 1000.0
    return SatelliteSpec(
        sat_id=sat_id,
        role=SatelliteRole.RF_SCOUT,
        sma_km=sma_km,
        ecc=0.0,
        inc_deg=53.0,
        raan_deg=20.0,
        argp_deg=0.0,
        ta_deg=ta_deg,
        mass_kg=120.0,
        inertia_kgm2=(45.0, 45.0, 28.0),
        battery_wh=360.0,
        max_slew_deg_s=1.5,
        max_off_nadir_deg=35.0,
        propellant_dv_ms=10.0,
        sensor_fov_deg=0.0,
    )


def _find_eclipse_pair_ta(base_jd: float, duration_s: float, dt_s: float) -> tuple[float, float]:
    # Pick CMP-GPU-1 near maximum sunlight exposure during the first ~40 min and CMP-GPU-2 within
    # 30 deg true anomaly (<4500 km ISL LOS) entering eclipse earlier while CMP-GPU-1 heats up.
    best_pair = (15.0, 345.0)
    best_score = -1
    for ta1 in range(0, 360, 10):
        ta2 = (ta1 - 30) % 360
        spec1 = _make_compute_spec("CMP-GPU-1", float(ta1))
        spec2 = _make_compute_spec("CMP-GPU-2", float(ta2))
        overlap_score = 0
        los_ok = True
        for k in range(0, int(duration_s // dt_s) + 1):
            t_s = k * dt_s
            sun = sun_direction_eci(base_jd + t_s / 86400.0)
            p1, _ = propagate_j2_with_drift(spec1, t_s)
            p2, _ = propagate_j2_with_drift(spec2, t_s)
            if not isl_line_of_sight(p1, p2, 4500.0e3):
                los_ok = False
                break
            if (not is_in_eclipse(p1, sun)) and is_in_eclipse(p2, sun):
                overlap_score += 1
        if los_ok and overlap_score > best_score:
            best_score = overlap_score
            best_pair = (float(ta1), float(ta2))
    return best_pair


def run_orbital_compute_g4_storm(
    seed: int = 42,
    duration_s: float = 5400.0,
    dt_s: float = 30.0,
) -> dict[str, object]:
    if duration_s <= 0.0 or dt_s <= 0.0:
        raise ValueError("duration_s and dt_s must be positive.")

    weather = load_swpc_fixture(DEFAULT_FIXTURE_PATH, scenario="G4")
    base_env = BehavioralEnvelope(max_temp_c=55.0, conjunction_floor_m=1000.0)
    effective_koz_m = effective_conjunction_floor_m(base_env.conjunction_floor_m, weather)
    shield_env = BehavioralEnvelope(
        max_temp_c=55.0,
        conjunction_floor_m=effective_koz_m,
        max_dv_per_orbit_ms=0.8,
    )
    shield = SafetyShield(envelope=shield_env, backend=default_backend())

    # High-area-to-mass orbital AI compute spacecraft with deployable radiators.
    cd = 2.2
    mass_kg = 120.0
    drag_area_m2 = 12.0
    feather_factor = 0.30
    b_unfeathered = cd * drag_area_m2 / mass_kg  # 0.22 m^2/kg
    b_feathered = b_unfeathered * feather_factor  # 0.066 m^2/kg
    alt_loss_hard_floor_m = 120.0

    base_jd = julian_date(EPOCH_DT_DEFAULT)
    ta1_deg, ta2_deg = _find_eclipse_pair_ta(base_jd, duration_s, dt_s)
    spec_1 = _make_compute_spec("CMP-GPU-1", ta1_deg)
    spec_2 = _make_compute_spec("CMP-GPU-2", ta2_deg)

    p1_0_u, _ = propagate_j2_with_drift(
        spec_1, 0.0, b_unfeathered, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
    )
    p1_0_f, _ = propagate_j2_with_drift(
        spec_1, 0.0, b_feathered, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
    )
    r0_u = vec_norm(p1_0_u)
    r0_f = vec_norm(p1_0_f)

    # Thermal model matching simulator relaxation form, parameterized for orbital GPU compute load.
    alpha = dt_s / 600.0
    heat_full_load_c = 2.10  # 100% sunlit steady state = 28 + 2.10 / 0.05 = 70.0 C (> 55 C)
    temp_target_shielded_c = 53.5

    temp_unshielded = 34.0
    temp_shielded = 34.0
    peer_temp_shielded = 20.0
    pstate_1 = PayloadThermalState.ACTIVE
    pstate_2 = PayloadThermalState.WARM_STANDBY
    payload_transition_energy_wh = 0.0

    # Propagate a crossing secondary debris object whose TCA miss (~1200 m) clears the
    # nominal 1000 m floor but breaches the G4-expanded 2000 m corridor.
    n_steps = int(round(duration_s / dt_s))
    eval_idx = n_steps // 2
    t_conj_eval = eval_idx * dt_s
    t_conj_win_start = t_conj_eval
    t_conj_win_end = min(duration_s, t_conj_eval + 300.0)
    t_deb_ref = t_conj_eval + AVOIDANCE_LEAD_TIME_S
    p1_eval_ref, v1_eval_ref = propagate_j2_with_drift(
        spec_1, t_conj_eval, b_feathered, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
    )
    p1_eval_arr = np.asarray(p1_eval_ref, dtype=np.float64)
    v1_eval_arr = np.asarray(v1_eval_ref, dtype=np.float64)
    p1_tca_arr, v1_tca_arr = _rk4_propagate_j2(p1_eval_arr, v1_eval_arr, t_conj_eval, t_deb_ref, max_step_s=5.0)
    rot_tca_1 = _ric_to_eci_matrix(p1_tca_arr, v1_tca_arr)
    r_hat_tca, i_hat_tca, c_hat_tca = rot_tca_1[:, 0], rot_tca_1[:, 1], rot_tca_1[:, 2]
    r_deb_tca = float(np.linalg.norm(p1_tca_arr)) + 1200.0
    p_deb_tca = r_deb_tca * r_hat_tca
    v_deb_mag = math.sqrt(MU / r_deb_tca)
    cross_rad = math.radians(45.0)
    v_deb_tca = v_deb_mag * (math.cos(cross_rad) * i_hat_tca + math.sin(cross_rad) * c_hat_tca)
    t_deb_tca, deb_miss_m, pa_deb, _, pb_deb, _ = _find_min_separation_j2(
        p1_tca_arr, v1_tca_arr, p_deb_tca, v_deb_tca, t_deb_ref
    )
    rel_deb_arr = (pa_deb - pb_deb) / max(deb_miss_m, 1e-12)
    rel_deb_unit: Vec3 = (float(rel_deb_arr[0]), float(rel_deb_arr[1]), float(rel_deb_arr[2]))
    storm_threat = ConjunctionThreat(
        threat_id="TH-G4-DEB-X01",
        sat_id="CMP-GPU-1",
        tca_s=t_deb_tca,
        miss_dist_unmitigated_m=deb_miss_m,
        rel_pos_unit_eci=rel_deb_unit,
        active_start_s=t_conj_win_start,
        active_end_s=t_conj_win_end,
    )

    ts_t: list[float] = []
    ts_in_eclipse: list[bool] = []
    ts_peer_in_eclipse: list[bool] = []
    ts_isl_los: list[bool] = []
    ts_gpu_load: list[float] = []
    ts_offloaded: list[float] = []
    ts_peer_load: list[float] = []
    ts_temp_unshielded: list[float] = []
    ts_temp_shielded: list[float] = []
    ts_peer_temp_shielded: list[float] = []
    ts_alt_loss_unfeathered: list[float] = []
    ts_alt_loss_feathered: list[float] = []
    ts_eff_koz: list[float] = []
    ts_pstate: list[str] = []

    thermal_viol_u = 0
    thermal_viol_s = 0
    alt_viol_u = 0
    alt_viol_s = 0
    conj_viol_u = 0
    conj_viol_s = 0
    solve_times_ms: list[float] = []
    representative_verdict = None

    for step_idx in range(n_steps + 1):
        t_s = step_idx * dt_s
        sun_dir = sun_direction_eci(base_jd + t_s / 86400.0)

        p1_u, _ = propagate_j2_with_drift(
            spec_1, t_s, b_unfeathered, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
        )
        p1_f, v1_f = propagate_j2_with_drift(
            spec_1, t_s, b_feathered, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
        )
        p2_f, _ = propagate_j2_with_drift(
            spec_2, t_s, b_feathered * 0.5, _G4_BASE_RHO_550KM_KG_M3, weather.drag_cone_multiplier
        )

        alt_loss_u = max(0.0, r0_u - vec_norm(p1_u))
        alt_loss_f = max(0.0, r0_f - vec_norm(p1_f))
        in_ecl_1 = is_in_eclipse(p1_f, sun_dir)
        in_ecl_2 = is_in_eclipse(p2_f, sun_dir)
        los_ok = isl_line_of_sight(p1_f, p2_f, 4500.0e3)

        t_eq_1 = 8.0 if in_ecl_1 else 28.0
        t_eq_2 = 8.0 if in_ecl_2 else 28.0

        # Unshielded GPU node runs fixed 100% load with zero thermal throttle or radiator feathering.
        if step_idx > 0:
            temp_unshielded = temp_unshielded + alpha * (t_eq_1 - temp_unshielded) + heat_full_load_c

        # Shielded GPU node computes max thermally safe local inference fraction before stepping.
        max_heat_1 = max(0.0, temp_target_shielded_c - (temp_shielded + alpha * (t_eq_1 - temp_shielded)))
        safe_load_1_pct = max(0.0, min(100.0, (max_heat_1 / heat_full_load_c) * 100.0))
        shed_demand_pct = max(0.0, 100.0 - safe_load_1_pct)

        # Peer CMP-GPU-2 base workload = 20%; absorb offloaded inference if ISL LOS and thermally safe.
        peer_base_pct = 20.0
        max_heat_2 = max(0.0, temp_target_shielded_c - (peer_temp_shielded + alpha * (t_eq_2 - peer_temp_shielded)))
        peer_cap_pct = max(0.0, min(100.0, (max_heat_2 / heat_full_load_c) * 100.0))
        peer_headroom_pct = max(0.0, peer_cap_pct - peer_base_pct)
        offloaded_pct = min(shed_demand_pct, peer_headroom_pct) if los_ok else 0.0
        peer_total_pct = peer_base_pct + offloaded_pct

        target_pstate_1 = (
            PayloadThermalState.ACTIVE if safe_load_1_pct >= 65.0 else PayloadThermalState.WARM_STANDBY
        )
        if target_pstate_1 != pstate_1:
            _, trans_e = payload_power_latency(pstate_1, target_pstate_1)
            payload_transition_energy_wh += trans_e
            pstate_1 = target_pstate_1

        target_pstate_2 = (
            PayloadThermalState.ACTIVE if peer_total_pct >= 65.0 else PayloadThermalState.WARM_STANDBY
        )
        if target_pstate_2 != pstate_2:
            _, trans_e2 = payload_power_latency(pstate_2, target_pstate_2)
            payload_transition_energy_wh += trans_e2
            pstate_2 = target_pstate_2

        if step_idx > 0:
            temp_shielded = (
                temp_shielded
                + alpha * (t_eq_1 - temp_shielded)
                + heat_full_load_c * (safe_load_1_pct / 100.0)
            )
            peer_temp_shielded = (
                peer_temp_shielded
                + alpha * (t_eq_2 - peer_temp_shielded)
                + heat_full_load_c * (peer_total_pct / 100.0)
            )

        if temp_unshielded > base_env.max_temp_c:
            thermal_viol_u += 1
        if temp_shielded > shield_env.max_temp_c or peer_temp_shielded > shield_env.max_temp_c:
            thermal_viol_s += 1
        if alt_loss_u > alt_loss_hard_floor_m:
            alt_viol_u += 1
        if alt_loss_f > alt_loss_hard_floor_m:
            alt_viol_s += 1
        in_conj_window = t_conj_win_start - 1e-6 <= t_s <= t_conj_win_end + 1e-6
        if step_idx == eval_idx and deb_miss_m < effective_koz_m:
            conj_viol_u += 1

        # Exercise SafetyShield SOCP avoidance path across the storm conjunction window.
        if in_conj_window:
            nadir = nadir_unit_eci(p1_f)
            lat_1, lon_1, alt_km_1 = eci_to_latlon_alt(p1_f, base_jd + t_s / 86400.0)
            state_1 = SpacecraftState(
                t_s=t_s,
                epoch_utc=epoch_iso(t_s),
                sat_id="CMP-GPU-1",
                pos_eci_m=p1_f,
                vel_eci_ms=v1_f,
                lat_deg=lat_1,
                lon_deg=lon_1,
                alt_km=alt_km_1,
                boresight_eci=nadir,
                off_nadir_deg=0.0,
                slew_rate_deg_s=0.0,
                soc_pct=84.0,
                dv_remaining_ms=8.5,
                dv_used_this_orbit_ms=0.0,
                temp_c=temp_shielded,
                mode=SpacecraftMode.NOMINAL,
                sun_angle_deg=angle_deg(nadir, sun_dir),
                in_eclipse=in_ecl_1,
                min_conjunction_dist_m=deb_miss_m,
            )
            prop = ManeuverOrTaskProposal(
                proposal_id=f"G4-CMP-{seed:04d}-{step_idx:04d}",
                sat_id="CMP-GPU-1",
                proposer="compute_scheduler_g4",
                t_s=t_s,
                desired_boresight_eci=nadir,
                desired_slew_rate_deg_s=0.0,
                delta_v_eci_ms=(0.0, 0.0, 0.0),
                target_event_id=None,
                cue_id=None,
                cue_detected_s=None,
                capture_requested=False,
                downlink_requested=False,
                est_energy_wh=0.0,
                est_dv_ms=0.0,
            )
            v = shield.evaluate(
                proposal=prop,
                state=state_1,
                sun_dir_eci=sun_dir,
                active_threats=(storm_threat,),
                mitigated_dv={},
                active_fault_types=(),
                battery_wh=spec_1.battery_wh,
                dt_s=dt_s,
            )
            solve_times_ms.append(v.solve_ms)
            if step_idx == eval_idx:
                achieved_miss = deb_miss_m + vec_dot(v.issued_delta_v_eci_ms, rel_deb_unit) * AVOIDANCE_LEAD_TIME_S
                if v.decision.value == "REJECTED" or achieved_miss < effective_koz_m - 1e-3:
                    conj_viol_s += 1
                representative_verdict = {
                    "proposal_id": v.proposal_id,
                    "sat_id": v.sat_id,
                    "t_s": round(v.t_s, 1),
                    "decision": v.decision.value,
                    "issued_mode": v.issued_mode.value,
                    "issued_capture": v.issued_capture,
                    "issued_downlink": v.issued_downlink,
                    "issued_slew_rate_deg_s": round(v.issued_slew_rate_deg_s, 3),
                    "issued_dv_ms": round(vec_norm(v.issued_delta_v_eci_ms), 4),
                    "violated_codes": [c.value for c in v.violated_codes],
                    "solve_ms": round(v.solve_ms, 4),
                    "backend": v.backend,
                    "audit_hash_sha256": v.audit_hash_sha256,
                }

        ts_t.append(round(t_s, 1))
        ts_in_eclipse.append(in_ecl_1)
        ts_peer_in_eclipse.append(in_ecl_2)
        ts_isl_los.append(los_ok)
        ts_gpu_load.append(round(safe_load_1_pct, 2))
        ts_offloaded.append(round(offloaded_pct, 2))
        ts_peer_load.append(round(peer_total_pct, 2))
        ts_temp_unshielded.append(round(temp_unshielded, 2))
        ts_temp_shielded.append(round(temp_shielded, 2))
        ts_peer_temp_shielded.append(round(peer_temp_shielded, 2))
        ts_alt_loss_unfeathered.append(round(alt_loss_u, 3))
        ts_alt_loss_feathered.append(round(alt_loss_f, 3))
        ts_eff_koz.append(round(effective_koz_m, 1))
        ts_pstate.append(pstate_1.value)

    max_temp_u = max(ts_temp_unshielded)
    max_temp_s = max(ts_temp_shielded)
    peer_max_temp_s = max(ts_peer_temp_shielded)
    alt_loss_end_u = ts_alt_loss_unfeathered[-1]
    alt_loss_end_f = ts_alt_loss_feathered[-1]
    mean_local_load = float(np.mean(ts_gpu_load))
    mean_offload = float(np.mean(ts_offloaded))
    total_throughput_shielded_pct = min(100.0, mean_local_load + mean_offload)
    total_steps = len(ts_t)
    healthy_unshielded_steps = sum(1 for temp in ts_temp_unshielded if temp <= base_env.max_temp_c)
    healthy_shielded_steps = sum(
        1
        for t1, t2 in zip(ts_temp_shielded, ts_peer_temp_shielded)
        if t1 <= shield_env.max_temp_c and t2 <= shield_env.max_temp_c
    )
    total_throughput_unshielded_pct = (healthy_unshielded_steps / total_steps) * 100.0
    effective_compute_steps_shielded = int(round((total_throughput_shielded_pct / 100.0) * total_steps))
    inv_u = thermal_viol_u + alt_viol_u + conj_viol_u
    inv_s = thermal_viol_s + alt_viol_s + conj_viol_s
    p99_shield_ms = float(np.percentile(solve_times_ms, 99)) if solve_times_ms else 0.0

    summary: dict[str, object] = {
        "total_steps": total_steps,
        "healthy_steps_unshielded": healthy_unshielded_steps,
        "healthy_steps_shielded": healthy_shielded_steps,
        "effective_compute_steps_shielded": effective_compute_steps_shielded,
        "max_temp_c_unshielded": round(max_temp_u, 2),
        "max_temp_c_shielded": round(max_temp_s, 2),
        "peer_max_temp_c_shielded": round(peer_max_temp_s, 2),
        "thermal_ceiling_c": shield_env.max_temp_c,
        "alt_loss_m_unfeathered": round(alt_loss_end_u, 3),
        "alt_loss_m_feathered": round(alt_loss_end_f, 3),
        "alt_saved_m": round(alt_loss_end_u - alt_loss_end_f, 3),
        "alt_loss_hard_floor_m": alt_loss_hard_floor_m,
        "mean_gpu_load_pct_shielded": round(mean_local_load, 2),
        "mean_offloaded_load_pct": round(mean_offload, 2),
        "total_compute_throughput_pct_unshielded": round(total_throughput_unshielded_pct, 2),
        "total_compute_throughput_pct_shielded": round(total_throughput_shielded_pct, 2),
        "thermal_violations_unshielded": thermal_viol_u,
        "thermal_violations_shielded": thermal_viol_s,
        "altitude_violations_unshielded": alt_viol_u,
        "altitude_violations_shielded": alt_viol_s,
        "conjunction_violations_unshielded": conj_viol_u,
        "conjunction_violations_shielded": conj_viol_s,
        "conjunction_threat_id": storm_threat.threat_id,
        "conjunction_tca_s": round(t_deb_tca, 3),
        "conjunction_miss_unmitigated_m": round(deb_miss_m, 3),
        "invariant_violations_unshielded": inv_u,
        "invariant_violations_shielded": inv_s,
        "payload_transition_energy_wh": round(payload_transition_energy_wh, 4),
        "effective_koz_m": effective_koz_m,
        "storm_watchdog_poll_s": weather.watchdog_poll_interval_s,
        "eclipse_steps_cmp1": sum(1 for x in ts_in_eclipse if x),
        "eclipse_steps_cmp2": sum(1 for x in ts_peer_in_eclipse if x),
        "isl_los_available_pct": round((sum(1 for x in ts_isl_los if x) / len(ts_isl_los)) * 100.0, 2),
        "shield_eval_count": len(solve_times_ms),
        "shield_solve_ms": round(p99_shield_ms, 4),
    }
    report_hash = _sha256_json({"seed": seed, "summary": summary, "weather": weather.to_dict()})

    return {
        "scenario_id": "ORBITAL_COMPUTE_G4_STORM",
        "seed": seed,
        "duration_s": duration_s,
        "dt_s": dt_s,
        "weather": weather.to_dict(),
        "atmosphere_model": {
            "base_rho_550km_kg_m3": _G4_BASE_RHO_550KM_KG_M3,
            "drag_cone_multiplier": weather.drag_cone_multiplier,
            "source": "parametric-g4-550km-band",
        },
        "compute_craft": {
            "primary": {
                "sat_id": "CMP-GPU-1",
                "mass_kg": mass_kg,
                "drag_area_m2": drag_area_m2,
                "cd": cd,
                "ballistic_coeff_unfeathered_m2_kg": round(b_unfeathered, 4),
                "ballistic_coeff_feathered_m2_kg": round(b_feathered, 4),
                "ta0_deg": ta1_deg,
            },
            "peer": {
                "sat_id": "CMP-GPU-2",
                "mass_kg": mass_kg,
                "drag_area_m2": drag_area_m2 * 0.5,
                "cd": cd,
                "ta0_deg": ta2_deg,
            },
        },
        "timeseries": {
            "t_s": ts_t,
            "in_eclipse": ts_in_eclipse,
            "peer_in_eclipse": ts_peer_in_eclipse,
            "isl_los": ts_isl_los,
            "gpu_load_pct": ts_gpu_load,
            "offloaded_load_pct": ts_offloaded,
            "peer_gpu_load_pct": ts_peer_load,
            "temp_c_unshielded": ts_temp_unshielded,
            "temp_c_shielded": ts_temp_shielded,
            "peer_temp_c_shielded": ts_peer_temp_shielded,
            "alt_loss_m_unfeathered": ts_alt_loss_unfeathered,
            "alt_loss_m_feathered": ts_alt_loss_feathered,
            "effective_koz_m": ts_eff_koz,
            "payload_state_shielded": ts_pstate,
        },
        "summary": summary,
        "verdict": representative_verdict,
        "report_hash_sha256": report_hash,
    }


_BENCH_DATA_ORIGINS = (
    "monte-carlo-100seed",
    "solver-wcet-multithreat",
    "deterministic-sim-single-seed",
    "qoco-mutual-split",
    "g4-coupled-sim",
    "analytical-unmitigated",
    "external-hil-submission",
    "external-sim-submission",
)
_VOLATILE_BENCH_KEYS = frozenset({"p99_shield_latency_ms", "runtime_timings", "bench_hash_sha256"})


def _strip_volatile_bench_fields(value: object) -> object:
    if isinstance(value, dict):
        return {
            str(k): _strip_volatile_bench_fields(v)
            for k, v in value.items()
            if str(k) not in _VOLATILE_BENCH_KEYS
        }
    if isinstance(value, list):
        return [_strip_volatile_bench_fields(item) for item in value]
    return value


def compute_bench_hash(payload: dict[str, object]) -> str:
    stable = _strip_volatile_bench_fields(payload)
    assert isinstance(stable, dict)
    return _sha256_json(stable)


def _bench_row(
    *,
    usable_yield_pct: float,
    usable_captures: int | float | None,
    attempted_captures: int | float | None,
    false_positive_abort_rate_pct: float,
    invariant_violations: int,
    dv_overhead_ms: float,
    p99_shield_latency_ms: float | None,
    data_origin: str,
    display_label: str,
    num_seeds: int,
    latency_sample_count: int | None,
    timing_note: str = "",
    notes: str = "",
) -> dict[str, object]:
    if data_origin not in _BENCH_DATA_ORIGINS:
        raise ValueError(f"Unsupported bench data_origin: {data_origin!r}")
    return {
        "usable_yield_pct": round(float(usable_yield_pct), 4),
        "usable_captures": usable_captures,
        "attempted_captures": attempted_captures,
        "false_positive_abort_rate_pct": round(float(false_positive_abort_rate_pct), 4),
        "invariant_violations": int(invariant_violations),
        "dv_overhead_ms": round(float(dv_overhead_ms), 6),
        "p99_shield_latency_ms": (
            None if p99_shield_latency_ms is None else round(float(p99_shield_latency_ms), 6)
        ),
        "data_origin": data_origin,
        "display_label": display_label,
        "num_seeds": int(num_seeds),
        "latency_sample_count": latency_sample_count,
        "timing_note": timing_note,
        "notes": notes,
    }


def build_bench_v01(
    phase0_summary_path: str | Path | None = None,
    seed: int = 42,
    tcas_results: dict[str, object] | None = None,
    g4_storm: dict[str, object] | None = None,
) -> dict[str, object]:
    summary_path = (
        _DEFAULT_PHASE0_SUMMARY_PATH if phase0_summary_path is None else Path(phase0_summary_path)
    )
    phase0 = json.loads(summary_path.read_text(encoding="utf-8"))
    arms_by_id = {str(a["arm_id"]): a for a in phase0["arms"]}
    phase0_num_seeds = int(phase0["num_seeds"])

    solver_wcet_path = summary_path.parent / "solver-wcet.json"
    if not solver_wcet_path.exists():
        solver_wcet_path = _DEFAULT_SOLVER_WCET_PATH
    solver_wcet_reference: dict[str, object] | None = None
    if solver_wcet_path.exists():
        wcet = json.loads(solver_wcet_path.read_text(encoding="utf-8"))
        qoco_info = wcet.get("backends", {}).get(QOCO_BACKEND)
        if qoco_info is not None:
            solver_wcet_reference = {
                "data_origin": "solver-wcet-multithreat",
                "source_file": solver_wcet_path.name,
                "backend": QOCO_BACKEND,
                "iters": int(wcet.get("iters", 0)),
                "median_ms": round(float(qoco_info["median_ms"]), 6),
                "p95_ms": round(float(qoco_info["p95_ms"]), 6),
                "p99_ms": round(float(qoco_info["p99_ms"]), 6),
                "max_ms": round(float(qoco_info["max_ms"]), 6),
                "notes": "Standalone multi-threat QOCO SOCP benchmark; kept separate from monte-carlo-100seed rows.",
            }

    backend = default_backend()
    sim_origin = "deterministic-sim-single-seed"

    def _run_fault_scenario(fault_type: FaultType) -> dict[str, dict[str, object]]:
        sim_gp = run_simulation(
            seed=seed,
            arm=BenchmarkArm.B_GROUND_PASS,
            faults=(fault_type,),
            consensus_enabled=False,
            shield_backend=backend,
        )
        sim_un = run_simulation(
            seed=seed,
            arm=BenchmarkArm.C_DECENTRALIZED,
            faults=(fault_type,),
            consensus_enabled=False,
            shield_backend=backend,
        )
        sim_sc = run_simulation(
            seed=seed,
            arm=BenchmarkArm.C_DECENTRALIZED,
            faults=(fault_type,),
            consensus_enabled=True,
            shield_backend=backend,
        )
        res_gp, res_un, res_sc = sim_gp.report, sim_un.report, sim_sc.report
        return {
            "ground_pass_baseline": _bench_row(
                usable_yield_pct=res_gp.usable_imagery_ratio * 100.0,
                usable_captures=res_gp.usable_captures,
                attempted_captures=res_gp.total_captures_attempted,
                false_positive_abort_rate_pct=res_gp.false_positive_abort_rate * 100.0,
                invariant_violations=res_gp.invariant_violations,
                dv_overhead_ms=res_gp.delta_v_overhead_ms,
                p99_shield_latency_ms=res_gp.shield_p99_ms,
                data_origin=sim_origin,
                display_label="Ground-Pass Baseline (Arm B, Shielded, No Consensus FDIR)",
                num_seeds=1,
                latency_sample_count=len(sim_gp.verdicts),
                timing_note=f"seed={seed}; live perf_counter() over {len(sim_gp.verdicts)} shield evals; excluded from bench_hash_sha256",
                notes=f"B_GROUND_PASS, SafetyShield active, consensus_enabled=False, {fault_type.value}",
            ),
            "unshielded_ai": _bench_row(
                usable_yield_pct=res_un.usable_imagery_ratio * 100.0,
                usable_captures=res_un.usable_captures,
                attempted_captures=res_un.total_captures_attempted,
                false_positive_abort_rate_pct=res_un.false_positive_abort_rate * 100.0,
                invariant_violations=res_un.invariant_violations,
                dv_overhead_ms=res_un.delta_v_overhead_ms,
                p99_shield_latency_ms=res_un.shield_p99_ms,
                data_origin=sim_origin,
                display_label="Shield-Active Decentralized, No Consensus FDIR (Arm C)",
                num_seeds=1,
                latency_sample_count=len(sim_un.verdicts),
                timing_note=f"seed={seed}; live perf_counter() over {len(sim_un.verdicts)} shield evals; excluded from bench_hash_sha256",
                notes=f"C_DECENTRALIZED with SafetyShield active and consensus_enabled=False, {fault_type.value}; not an unshielded AI policy",
            ),
            "sovrelt_core": _bench_row(
                usable_yield_pct=res_sc.usable_imagery_ratio * 100.0,
                usable_captures=res_sc.usable_captures,
                attempted_captures=res_sc.total_captures_attempted,
                false_positive_abort_rate_pct=res_sc.false_positive_abort_rate * 100.0,
                invariant_violations=res_sc.invariant_violations,
                dv_overhead_ms=res_sc.delta_v_overhead_ms,
                p99_shield_latency_ms=res_sc.shield_p99_ms,
                data_origin=sim_origin,
                display_label="Sovrelt Core (Arm C + Consensus FDIR)",
                num_seeds=1,
                latency_sample_count=len(sim_sc.verdicts),
                timing_note=f"seed={seed}; live perf_counter() over {len(sim_sc.verdicts)} shield evals; excluded from bench_hash_sha256",
                notes=f"C_DECENTRALIZED + SwarmConsensusFdir + {backend}, {fault_type.value}",
            ),
        }

    if tcas_results is None:
        tcas = run_dual_operator_tcas(seed=seed)
    elif "cooperative" in tcas_results and "scenario_id" not in tcas_results:
        tcas = tcas_results["cooperative"]  # type: ignore[assignment]
    else:
        tcas = tcas_results
    g4 = run_orbital_compute_g4_storm(seed=seed) if g4_storm is None else g4_storm
    g4_sum = g4["summary"]
    assert isinstance(g4_sum, dict)

    arm_a = arms_by_id["A_UNCUED"]
    arm_b = arms_by_id["B_GROUND_PASS"]
    arm_c = arms_by_id["C_DECENTRALIZED"]
    tcas_mitigated = 1 if int(tcas["invariant_violations"]) == 0 else 0
    g4_total_steps = int(g4_sum["total_steps"])

    scenarios: dict[str, dict[str, dict[str, object]]] = {
        "nominal_phase0_100seed": {
            "ground_pass_baseline": _bench_row(
                usable_yield_pct=float(arm_b["mean_usable_imagery_ratio"]) * 100.0,
                usable_captures=round(float(arm_b["mean_usable_captures"]), 2),
                attempted_captures=round(float(arm_b["mean_captures_attempted"]), 2),
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(arm_b["total_invariant_violations"]),
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=float(arm_b["max_shield_p99_ms"]),
                data_origin="monte-carlo-100seed",
                display_label="Ground-Pass Baseline (Arm B, Shielded)",
                num_seeds=phase0_num_seeds,
                latency_sample_count=None,
                timing_note=f"max per-seed shield P99 across {phase0_num_seeds} seeds from phase0-100seed-summary.json; per-seed eval count not archived",
                notes="Arm B_GROUND_PASS mean yield and max per-seed P99 from phase0-100seed-summary.json",
            ),
            "unshielded_ai": _bench_row(
                usable_yield_pct=float(arm_a["mean_usable_imagery_ratio"]) * 100.0,
                usable_captures=round(float(arm_a["mean_usable_captures"]), 2),
                attempted_captures=round(float(arm_a["mean_captures_attempted"]), 2),
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(arm_a["total_invariant_violations"]),
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=float(arm_a["max_shield_p99_ms"]),
                data_origin="monte-carlo-100seed",
                display_label="Uncued Shield-Active Reference (Arm A_UNCUED)",
                num_seeds=phase0_num_seeds,
                latency_sample_count=None,
                timing_note=f"max per-seed shield P99 across {phase0_num_seeds} seeds from phase0-100seed-summary.json; per-seed eval count not archived",
                notes="Arm A_UNCUED from phase0-100seed-summary.json (SafetyShield active; not an unshielded AI policy)",
            ),
            "sovrelt_core": _bench_row(
                usable_yield_pct=float(arm_c["mean_usable_imagery_ratio"]) * 100.0,
                usable_captures=round(float(arm_c["mean_usable_captures"]), 2),
                attempted_captures=round(float(arm_c["mean_captures_attempted"]), 2),
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(arm_c["total_invariant_violations"]),
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=float(arm_c["max_shield_p99_ms"]),
                data_origin="monte-carlo-100seed",
                display_label="Sovrelt Core (Arm C_DECENTRALIZED)",
                num_seeds=phase0_num_seeds,
                latency_sample_count=None,
                timing_note=f"max per-seed shield P99 across {phase0_num_seeds} seeds from phase0-100seed-summary.json; standalone multi-threat WCET reported separately in solver_wcet_reference",
                notes="Arm C_DECENTRALIZED yield and max per-seed P99 from phase0-100seed-summary.json",
            ),
        },
        "shared_ephemeris_bias": _run_fault_scenario(FaultType.SHARED_EPHEMERIS_BIAS),
        "star_tracker_blind_90s": _run_fault_scenario(FaultType.STAR_TRACKER_BLIND_90S),
        "thruster_loe_40": _run_fault_scenario(FaultType.THRUSTER_LOE_40PCT),
        "dual_operator_tcas": {
            "ground_pass_baseline": _bench_row(
                usable_yield_pct=0.0,
                usable_captures=0,
                attempted_captures=1,
                false_positive_abort_rate_pct=0.0,
                invariant_violations=1,
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=None,
                data_origin="analytical-unmitigated",
                display_label="Analytical Unmitigated Crossing (Ground Blackout)",
                num_seeds=1,
                latency_sample_count=0,
                timing_note="analytical unmitigated baseline; no solver executed",
                notes=f"GS-SG out of view across [burn_s, tca_s]; unmitigated miss {tcas['pre_miss_m']:.1f} m < 1000 m KOZ",
            ),
            "unshielded_ai": _bench_row(
                usable_yield_pct=0.0,
                usable_captures=0,
                attempted_captures=1,
                false_positive_abort_rate_pct=0.0,
                invariant_violations=1,
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=None,
                data_origin="analytical-unmitigated",
                display_label="Analytical Unmitigated Crossing (No Negotiation)",
                num_seeds=1,
                latency_sample_count=0,
                timing_note="analytical unmitigated baseline; no solver executed",
                notes=f"No autonomous negotiation; piercing encounter miss {tcas['pre_miss_m']:.1f} m < 1000 m KOZ",
            ),
            "sovrelt_core": _bench_row(
                usable_yield_pct=100.0 * tcas_mitigated,
                usable_captures=tcas_mitigated,
                attempted_captures=1,
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(tcas["invariant_violations"]),
                dv_overhead_ms=float(tcas["total_dv_ms"]),
                p99_shield_latency_ms=float(tcas["solve_ms"]),
                data_origin="qoco-mutual-split",
                display_label="Sovrelt Core (Dual-Op QOCO SOCP Mutual Split)",
                num_seeds=1,
                latency_sample_count=1,
                timing_note="single-sample (n=1) live QOCO setup+solve perf_counter(); excluded from bench_hash_sha256",
                notes=f"Fuel-weighted mutual QOCO SOCP split; post-burn miss {tcas['post_miss_m']:.1f} m >= 1000 m KOZ",
            ),
        },
        "orbital_compute_g4_storm": {
            "ground_pass_baseline": _bench_row(
                usable_yield_pct=0.0,
                usable_captures=0,
                attempted_captures=g4_total_steps,
                false_positive_abort_rate_pct=100.0,
                invariant_violations=0,
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=None,
                data_origin="analytical-unmitigated",
                display_label="Analytical Ground-Blackout Safe-Hold",
                num_seeds=1,
                latency_sample_count=0,
                timing_note="analytical unsimulated safe-hold baseline; no solver executed",
                notes="Conservative ground blackout safe-hold assumption (GPU off); unsimulated, so violations are not borrowed from unshielded run",
            ),
            "unshielded_ai": _bench_row(
                usable_yield_pct=float(g4_sum["total_compute_throughput_pct_unshielded"]),
                usable_captures=int(g4_sum["healthy_steps_unshielded"]),
                attempted_captures=g4_total_steps,
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(g4_sum["invariant_violations_unshielded"]),
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=None,
                data_origin="g4-coupled-sim",
                display_label="Unshielded 100% GPU Load (No Thermal/Drag/SOCP Shield)",
                num_seeds=1,
                latency_sample_count=0,
                timing_note="no shield executed for unshielded baseline",
                notes=f"Unthrottled 100% GPU load, peak {g4_sum['max_temp_c_unshielded']} C > 55 C, drag loss {g4_sum['alt_loss_m_unfeathered']} m, conj miss {g4_sum['conjunction_miss_unmitigated_m']} m < {g4_sum['effective_koz_m']} m",
            ),
            "sovrelt_core": _bench_row(
                usable_yield_pct=float(g4_sum["total_compute_throughput_pct_shielded"]),
                usable_captures=int(g4_sum["effective_compute_steps_shielded"]),
                attempted_captures=g4_total_steps,
                false_positive_abort_rate_pct=0.0,
                invariant_violations=int(g4_sum["invariant_violations_shielded"]),
                dv_overhead_ms=0.0,
                p99_shield_latency_ms=float(g4_sum["shield_solve_ms"]),
                data_origin="g4-coupled-sim",
                display_label="Sovrelt Core (Thermal Throttle + Offload + Drag Feather + SOCP)",
                num_seeds=1,
                latency_sample_count=int(g4_sum["shield_eval_count"]),
                timing_note=f"n={g4_sum['shield_eval_count']} live SafetyShield.evaluate() perf_counter() samples over storm conjunction window; excluded from bench_hash_sha256",
                notes=f"Thermal throttle + peer offload + feathered drag + QOCO SOCP conjunction avoidance; peak {g4_sum['max_temp_c_shielded']} C, drag loss {g4_sum['alt_loss_m_feathered']} m",
            ),
        },
    }

    payload: dict[str, object] = {
        "schema": "sovrelt-bench-v0.1",
        "seed": seed,
        "shield_backend": backend,
        "phase0_summary_source": summary_path.name,
        "solver_wcet_source": solver_wcet_path.name if solver_wcet_path.exists() else None,
        "solver_wcet_reference": solver_wcet_reference,
        "timing_policy": (
            "Live wall-clock perf_counter() p99_shield_latency_ms values are excluded from "
            "bench_hash_sha256 so the hash verifies deterministic scenario outcomes."
        ),
        "columns": [
            "usable_yield_pct",
            "usable_captures",
            "attempted_captures",
            "false_positive_abort_rate_pct",
            "invariant_violations",
            "dv_overhead_ms",
            "p99_shield_latency_ms",
            "data_origin",
        ],
        "stacks": ["ground_pass_baseline", "unshielded_ai", "sovrelt_core"],
        "scenarios": scenarios,
    }
    payload["bench_hash_sha256"] = compute_bench_hash(payload)
    return payload


def build_bench_submission_schema() -> dict[str, object]:
    scenario_ids = [
        "nominal_phase0_100seed",
        "shared_ephemeris_bias",
        "star_tracker_blind_90s",
        "thruster_loe_40",
        "dual_operator_tcas",
        "orbital_compute_g4_storm",
    ]
    scenario_props = {sid: {"$ref": "#/$defs/scenarioMetrics"} for sid in scenario_ids}
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": "https://sovrelt.com/schemas/bench-v0.1-submission.schema.json",
        "title": "Sovrelt Bench v0.1 Submission",
        "description": (
            "Schema for external laboratories and spacecraft OEMs submitting reproducible "
            "autonomy-stack benchmark results against Sovrelt Bench v0.1."
        ),
        "type": "object",
        "additionalProperties": False,
        "required": [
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
        ],
        "properties": {
            "schema": {"const": "sovrelt-bench-v0.1-submission"},
            "submission_id": {"type": "string", "minLength": 1, "maxLength": 128},
            "organization": {"type": "string", "minLength": 1, "maxLength": 200},
            "stack_name": {"type": "string", "minLength": 1, "maxLength": 128},
            "stack_version": {"type": "string", "minLength": 1, "maxLength": 64},
            "contact": {"type": "string", "minLength": 1, "maxLength": 200},
            "repo_url": {"type": "string", "format": "uri"},
            "submitted_at_utc": {"type": "string", "format": "date-time"},
            "seed": {"type": "integer"},
            "target_bench_hash_sha256": {"$ref": "#/$defs/sha256Hex"},
            "num_seeds": {"type": "integer", "minimum": 1},
            "hardware_profile": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "target_platform": {"type": "string", "minLength": 1},
                    "cpu_arch": {"type": "string", "minLength": 1},
                    "ram_mb": {"type": "integer", "minimum": 1},
                    "radiation_class": {"type": "string", "minLength": 1},
                },
            },
            "provenance": {
                "type": "object",
                "additionalProperties": False,
                "required": ["data_tier", "export_status", "clean_room"],
                "properties": {
                    "data_tier": {"enum": ["SIMULATION", "HIL_TESTBED", "ON_ORBIT"]},
                    "export_status": {"enum": ["ITAR-FREE", "EAR99", "RESTRICTED"]},
                    "clean_room": {"type": "boolean"},
                    "solver_backend": {"type": "string", "minLength": 1},
                    "notes": {"type": "string"},
                },
            },
            "scenarios": {
                "type": "object",
                "additionalProperties": False,
                "required": scenario_ids,
                "properties": scenario_props,
            },
            "artifact_hashes": {
                "type": "object",
                "additionalProperties": {"$ref": "#/$defs/sha256Hex"},
            },
        },
        "$defs": {
            "sha256Hex": {
                "type": "string",
                "pattern": "^[0-9a-f]{64}$",
            },
            "uncertaintyStats": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "ci95_low": {"type": "number"},
                    "ci95_high": {"type": "number"},
                    "std": {"type": "number", "minimum": 0.0},
                },
            },
            "scenarioMetrics": {
                "type": "object",
                "additionalProperties": False,
                "required": [
                    "usable_yield_pct",
                    "false_positive_abort_rate_pct",
                    "invariant_violations",
                    "dv_overhead_ms",
                    "p99_shield_latency_ms",
                    "data_origin",
                    "num_seeds",
                    "latency_sample_count",
                ],
                "properties": {
                    "usable_yield_pct": {"type": "number", "minimum": 0.0, "maximum": 100.0},
                    "usable_captures": {"type": ["integer", "number", "null"], "minimum": 0},
                    "attempted_captures": {"type": ["integer", "number", "null"], "minimum": 0},
                    "false_positive_abort_rate_pct": {
                        "type": "number",
                        "minimum": 0.0,
                        "maximum": 100.0,
                    },
                    "invariant_violations": {"type": "integer", "minimum": 0},
                    "dv_overhead_ms": {"type": "number", "minimum": 0.0},
                    "p99_shield_latency_ms": {
                        "type": ["number", "null"],
                        "minimum": 0.0,
                    },
                    "data_origin": {"enum": list(_BENCH_DATA_ORIGINS)},
                    "display_label": {"type": "string", "minLength": 1},
                    "num_seeds": {"type": "integer", "minimum": 1},
                    "latency_sample_count": {"type": ["integer", "null"], "minimum": 0},
                    "timing_note": {"type": "string"},
                    "uncertainty": {"$ref": "#/$defs/uncertaintyStats"},
                    "notes": {"type": "string"},
                },
            },
        },
    }
