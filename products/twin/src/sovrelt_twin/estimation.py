from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.linalg import expm


def skew(v: np.ndarray) -> np.ndarray:
    x, y, z = float(v[0]), float(v[1]), float(v[2])
    return np.array(
        [
            [0.0, -z, y],
            [z, 0.0, -x],
            [-y, x, 0.0],
        ],
        dtype=np.float64,
    )


def quat_normalize(q: np.ndarray) -> np.ndarray:
    """Normalize scalar-last quaternion [qx, qy, qz, qw] with qw >= 0."""
    out = np.asarray(q, dtype=np.float64).copy()
    nrm = float(np.linalg.norm(out))
    if nrm <= 1e-15:
        return np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)
    out /= nrm
    if out[3] < 0.0:
        out = -out
    return out


def quat_conj(q: np.ndarray) -> np.ndarray:
    return np.array([-q[0], -q[1], -q[2], q[3]], dtype=np.float64)


def quat_mul(q1: np.ndarray, q2: np.ndarray) -> np.ndarray:
    """Hamilton product for scalar-last quaternions [qx, qy, qz, qw]."""
    v1 = q1[:3]
    w1 = float(q1[3])
    v2 = q2[:3]
    w2 = float(q2[3])
    v = w1 * v2 + w2 * v1 + np.cross(v1, v2)
    w = w1 * w2 - float(np.dot(v1, v2))
    return np.array([v[0], v[1], v[2], w], dtype=np.float64)


def quat_from_rotvec(rotvec: np.ndarray) -> np.ndarray:
    rv = np.asarray(rotvec, dtype=np.float64)
    angle = float(np.linalg.norm(rv))
    if angle < 1e-10:
        q = np.array([0.5 * rv[0], 0.5 * rv[1], 0.5 * rv[2], 1.0], dtype=np.float64)
        return quat_normalize(q)
    half = 0.5 * angle
    s = math.sin(half) / angle
    return quat_normalize(np.array([rv[0] * s, rv[1] * s, rv[2] * s, math.cos(half)], dtype=np.float64))


def quat_to_rotvec(q: np.ndarray) -> np.ndarray:
    qn = quat_normalize(q)
    v = qn[:3]
    v_norm = float(np.linalg.norm(v))
    if v_norm < 1e-12:
        return 2.0 * v
    angle = 2.0 * math.atan2(v_norm, float(qn[3]))
    return (angle / v_norm) * v


def quat_to_dcm(q: np.ndarray) -> np.ndarray:
    """Rotation matrix mapping body vectors to inertial frame: v_i = R(q) @ v_b."""
    qn = quat_normalize(q)
    qv = qn[:3]
    qw = float(qn[3])
    kx = skew(qv)
    return np.eye(3, dtype=np.float64) + 2.0 * qw * kx + 2.0 * (kx @ kx)


def quat_angle_error_deg(q_est: np.ndarray, q_true: np.ndarray) -> float:
    dq = quat_mul(quat_conj(q_est), q_true)
    return math.degrees(float(np.linalg.norm(quat_to_rotvec(dq))))


def _saturate_rw_torque(
    tau_rw_cmd: np.ndarray,
    h_rw: np.ndarray,
    tau_max_nm: float,
    h_max_nms: float,
) -> np.ndarray:
    tau = np.clip(np.asarray(tau_rw_cmd, dtype=np.float64), -tau_max_nm, tau_max_nm)
    for i in range(3):
        if h_rw[i] >= h_max_nms and tau[i] > 0.0:
            tau[i] = 0.0
        elif h_rw[i] <= -h_max_nms and tau[i] < 0.0:
            tau[i] = 0.0
    return tau


def propagate_attitude_rk4(
    q: np.ndarray,
    omega: np.ndarray,
    h_rw: np.ndarray,
    tau_rw_cmd: np.ndarray,
    inertia_diag: np.ndarray | tuple[float, float, float],
    dt_s: float,
    tau_max_nm: float = 0.01,
    h_max_nms: float = 0.5,
    tau_dist: np.ndarray | tuple[float, float, float] | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Propagate 6-DOF rigid-body attitude and 3-axis reaction wheels using RK4.

    Dynamics:
        q_dot    = 0.5 * q (x) [omega, 0]
        J*w_dot  = -omega x (J*omega + h_rw) - tau_rw + tau_dist
        h_rw_dot = tau_rw
    """
    j_vec = np.asarray(inertia_diag, dtype=np.float64)
    if j_vec.shape != (3,) or np.any(j_vec <= 0.0):
        raise ValueError("inertia_diag must be 3 positive floats.")
    inv_j = 1.0 / j_vec
    dist = np.zeros(3, dtype=np.float64) if tau_dist is None else np.asarray(tau_dist, dtype=np.float64)
    cmd = np.asarray(tau_rw_cmd, dtype=np.float64)

    def deriv(
        q_s: np.ndarray,
        w_s: np.ndarray,
        h_s: np.ndarray,
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        tau_rw = _saturate_rw_torque(cmd, h_s, tau_max_nm, h_max_nms)
        omega_q = np.array([w_s[0], w_s[1], w_s[2], 0.0], dtype=np.float64)
        dq = 0.5 * quat_mul(q_s, omega_q)
        total_h = j_vec * w_s + h_s
        dw = inv_j * (-np.cross(w_s, total_h) - tau_rw + dist)
        dh = tau_rw
        return dq, dw, dh

    q0 = quat_normalize(q)
    w0 = np.asarray(omega, dtype=np.float64)
    h0 = np.clip(np.asarray(h_rw, dtype=np.float64), -h_max_nms, h_max_nms)

    dq1, dw1, dh1 = deriv(q0, w0, h0)
    dq2, dw2, dh2 = deriv(q0 + 0.5 * dt_s * dq1, w0 + 0.5 * dt_s * dw1, h0 + 0.5 * dt_s * dh1)
    dq3, dw3, dh3 = deriv(q0 + 0.5 * dt_s * dq2, w0 + 0.5 * dt_s * dw2, h0 + 0.5 * dt_s * dh2)
    dq4, dw4, dh4 = deriv(q0 + dt_s * dq3, w0 + dt_s * dw3, h0 + dt_s * dh3)

    q_next = quat_normalize(q0 + (dt_s / 6.0) * (dq1 + 2.0 * dq2 + 2.0 * dq3 + dq4))
    w_next = w0 + (dt_s / 6.0) * (dw1 + 2.0 * dw2 + 2.0 * dw3 + dw4)
    h_next = np.clip(h0 + (dt_s / 6.0) * (dh1 + 2.0 * dh2 + 2.0 * dh3 + dh4), -h_max_nms, h_max_nms)
    return q_next, w_next, h_next


@dataclass(frozen=True, slots=True)
class AttitudeScenario:
    times_s: np.ndarray
    dt_s: float
    q_true: np.ndarray
    omega_true: np.ndarray
    bias_true: np.ndarray
    h_rw_true: np.ndarray
    gyro_meas: np.ndarray
    st_meas: np.ndarray
    st_available: np.ndarray
    q_init_est: np.ndarray
    bias_init_est: np.ndarray
    blackout_windows: tuple[tuple[float, float], ...]
    sigma_arw: float
    sigma_rrw: float
    sigma_st_rad: float


@dataclass(frozen=True, slots=True)
class EstimationReport:
    q_true: np.ndarray
    q_mekf: np.ndarray
    q_rts: np.ndarray
    bias_true: np.ndarray
    bias_mekf: np.ndarray
    bias_rts: np.ndarray
    mekf_errors_deg: np.ndarray
    rts_errors_deg: np.ndarray
    mekf_rms_deg: float
    rts_rms_deg: float
    mekf_active_rms_deg: float
    rts_active_rms_deg: float
    mekf_blackout_rms_deg: float
    rts_blackout_rms_deg: float
    bias_final_err_deg_s: float
    bias_rts_final_err_deg_s: float


def simulate_attitude_scenario(
    duration_s: float = 300.0,
    dt_s: float = 0.2,
    seed: int = 42,
    blackout_windows: tuple[tuple[float, float], ...] = ((100.0, 190.0),),
    sigma_arw: float = 8e-5,
    sigma_rrw: float = 2e-5,
    sigma_st_deg: float = 0.015,
    inertia_diag: tuple[float, float, float] = (12.0, 15.0, 10.0),
    tau_max_nm: float = 0.01,
    h_max_nms: float = 0.5,
) -> AttitudeScenario:
    """Generate 6-DOF attitude truth with noisy gyro, bias random walk, and star-tracker dropouts."""
    if duration_s <= 0.0 or dt_s <= 0.0:
        raise ValueError("duration_s and dt_s must be positive.")
    rng = np.random.Generator(np.random.PCG64(seed))
    n_steps = int(round(duration_s / dt_s)) + 1
    times = np.linspace(0.0, dt_s * (n_steps - 1), n_steps, dtype=np.float64)

    sigma_st_rad = math.radians(sigma_st_deg)
    q_true = np.zeros((n_steps, 4), dtype=np.float64)
    omega_true = np.zeros((n_steps, 3), dtype=np.float64)
    bias_true = np.zeros((n_steps, 3), dtype=np.float64)
    h_rw_true = np.zeros((n_steps, 3), dtype=np.float64)
    gyro_meas = np.zeros((n_steps, 3), dtype=np.float64)
    st_meas = np.zeros((n_steps, 4), dtype=np.float64)
    st_available = np.ones(n_steps, dtype=bool)

    q_true[0] = quat_normalize(np.array([0.08, -0.05, 0.12, 0.988], dtype=np.float64))
    omega_true[0] = np.array([0.002, -0.0015, 0.001], dtype=np.float64)
    bias_true[0] = np.deg2rad(np.array([0.03, -0.025, 0.02], dtype=np.float64))

    arw_std = sigma_arw / math.sqrt(dt_s)
    rrw_std = sigma_rrw * math.sqrt(dt_s)

    for k in range(n_steps):
        t = float(times[k])
        in_blackout = any(t0 <= t <= t1 for t0, t1 in blackout_windows)
        st_available[k] = not in_blackout

        gyro_meas[k] = omega_true[k] + bias_true[k] + rng.normal(0.0, arw_std, size=3)
        if st_available[k]:
            st_noise = rng.normal(0.0, sigma_st_rad, size=3)
            st_meas[k] = quat_normalize(quat_mul(q_true[k], quat_from_rotvec(st_noise)))
        else:
            st_meas[k] = np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)

        if k + 1 < n_steps:
            tau_cmd = np.array(
                [
                    0.004 * math.sin(0.04 * t),
                    0.003 * math.cos(0.03 * t),
                    0.0025 * math.sin(0.025 * t + 0.7),
                ],
                dtype=np.float64,
            )
            tau_dist = np.array([2e-5, -1.5e-5, 1e-5], dtype=np.float64)
            q_next, w_next, h_next = propagate_attitude_rk4(
                q_true[k],
                omega_true[k],
                h_rw_true[k],
                tau_cmd,
                inertia_diag=inertia_diag,
                dt_s=dt_s,
                tau_max_nm=tau_max_nm,
                h_max_nms=h_max_nms,
                tau_dist=tau_dist,
            )
            q_true[k + 1] = q_next
            omega_true[k + 1] = w_next
            h_rw_true[k + 1] = h_next
            bias_true[k + 1] = bias_true[k] + rng.normal(0.0, rrw_std, size=3)

    init_err = np.deg2rad(np.array([0.25, -0.20, 0.15], dtype=np.float64))
    q_init_est = quat_normalize(quat_mul(q_true[0], quat_from_rotvec(-init_err)))
    bias_init_est = np.zeros(3, dtype=np.float64)

    return AttitudeScenario(
        times_s=times,
        dt_s=dt_s,
        q_true=q_true,
        omega_true=omega_true,
        bias_true=bias_true,
        h_rw_true=h_rw_true,
        gyro_meas=gyro_meas,
        st_meas=st_meas,
        st_available=st_available,
        q_init_est=q_init_est,
        bias_init_est=bias_init_est,
        blackout_windows=blackout_windows,
        sigma_arw=sigma_arw,
        sigma_rrw=sigma_rrw,
        sigma_st_rad=sigma_st_rad,
    )


def _discrete_process_noise(dt_s: float, sigma_arw: float, sigma_rrw: float) -> np.ndarray:
    q_d = np.zeros((6, 6), dtype=np.float64)
    eye3 = np.eye(3, dtype=np.float64)
    sa2 = sigma_arw * sigma_arw
    sr2 = sigma_rrw * sigma_rrw
    q_d[:3, :3] = (sa2 * dt_s + (1.0 / 3.0) * sr2 * (dt_s**3)) * eye3
    q_12 = -0.5 * sr2 * (dt_s**2) * eye3
    q_d[:3, 3:] = q_12
    q_d[3:, :3] = q_12
    q_d[3:, 3:] = (sr2 * dt_s) * eye3
    return q_d


def _transition_matrix(omega_hat: np.ndarray, dt_s: float) -> np.ndarray:
    f_mat = np.zeros((6, 6), dtype=np.float64)
    f_mat[:3, :3] = -skew(omega_hat)
    f_mat[:3, 3:] = -np.eye(3, dtype=np.float64)
    return expm(f_mat * dt_s)


def run_mekf_and_rts(
    scenario: AttitudeScenario,
    sigma_arw: float | None = None,
    sigma_rrw: float | None = None,
    sigma_st_rad: float | None = None,
    init_att_std_deg: float = 0.5,
    init_bias_std_deg_s: float = 0.05,
) -> EstimationReport:
    """Run 6-state Multiplicative EKF (Joseph form) and offline RTS backward smoother."""
    arw = scenario.sigma_arw if sigma_arw is None else float(sigma_arw)
    rrw = scenario.sigma_rrw if sigma_rrw is None else float(sigma_rrw)
    st_rad = scenario.sigma_st_rad if sigma_st_rad is None else float(sigma_st_rad)

    n_steps = scenario.times_s.shape[0]
    dt_s = scenario.dt_s
    eye3 = np.eye(3, dtype=np.float64)
    eye6 = np.eye(6, dtype=np.float64)
    h_mat = np.hstack([eye3, np.zeros((3, 3), dtype=np.float64)])
    r_mat = (st_rad * st_rad) * eye3
    q_d = _discrete_process_noise(dt_s, arw, rrw)

    q_filt = np.zeros((n_steps, 4), dtype=np.float64)
    b_filt = np.zeros((n_steps, 3), dtype=np.float64)
    p_filt = np.zeros((n_steps, 6, 6), dtype=np.float64)

    q_pred = np.zeros((n_steps, 4), dtype=np.float64)
    b_pred = np.zeros((n_steps, 3), dtype=np.float64)
    p_pred = np.zeros((n_steps, 6, 6), dtype=np.float64)
    phi_hist = np.zeros((n_steps - 1, 6, 6), dtype=np.float64)

    p0_att = math.radians(init_att_std_deg) ** 2
    p0_bias = math.radians(init_bias_std_deg_s) ** 2
    p_curr = np.diag([p0_att, p0_att, p0_att, p0_bias, p0_bias, p0_bias])
    q_curr = quat_normalize(scenario.q_init_est)
    b_curr = scenario.bias_init_est.copy()

    # Step 0 measurement update if star tracker is available.
    q_pred[0] = q_curr
    b_pred[0] = b_curr
    p_pred[0] = p_curr
    if scenario.st_available[0]:
        innov = quat_to_rotvec(quat_mul(quat_conj(q_curr), scenario.st_meas[0]))
        s_mat = h_mat @ p_curr @ h_mat.T + r_mat
        k_gain = np.linalg.solve(s_mat, h_mat @ p_curr).T
        dx = k_gain @ innov
        q_curr = quat_normalize(quat_mul(q_curr, quat_from_rotvec(dx[:3])))
        b_curr = b_curr + dx[3:]
        i_kh = eye6 - k_gain @ h_mat
        p_curr = i_kh @ p_curr @ i_kh.T + k_gain @ r_mat @ k_gain.T
        p_curr = 0.5 * (p_curr + p_curr.T)

    q_filt[0] = q_curr
    b_filt[0] = b_curr
    p_filt[0] = p_curr

    # Forward MEKF pass.
    for k in range(n_steps - 1):
        omega_hat = 0.5 * (scenario.gyro_meas[k] + scenario.gyro_meas[k + 1]) - b_curr
        q_next = quat_normalize(quat_mul(q_curr, quat_from_rotvec(omega_hat * dt_s)))
        b_next = b_curr.copy()
        phi = _transition_matrix(omega_hat, dt_s)
        p_next = phi @ p_curr @ phi.T + q_d
        p_next = 0.5 * (p_next + p_next.T)

        q_pred[k + 1] = q_next
        b_pred[k + 1] = b_next
        p_pred[k + 1] = p_next
        phi_hist[k] = phi

        if scenario.st_available[k + 1]:
            innov = quat_to_rotvec(quat_mul(quat_conj(q_next), scenario.st_meas[k + 1]))
            s_mat = h_mat @ p_next @ h_mat.T + r_mat
            k_gain = np.linalg.solve(s_mat, h_mat @ p_next).T
            dx = k_gain @ innov
            q_curr = quat_normalize(quat_mul(q_next, quat_from_rotvec(dx[:3])))
            b_curr = b_next + dx[3:]
            i_kh = eye6 - k_gain @ h_mat
            p_curr = i_kh @ p_next @ i_kh.T + k_gain @ r_mat @ k_gain.T
            p_curr = 0.5 * (p_curr + p_curr.T)
        else:
            q_curr = q_next
            b_curr = b_next
            p_curr = p_next

        q_filt[k + 1] = q_curr
        b_filt[k + 1] = b_curr
        p_filt[k + 1] = p_curr

    # Backward error-state RTS smoother pass.
    q_rts = np.zeros_like(q_filt)
    b_rts = np.zeros_like(b_filt)
    p_rts = np.zeros_like(p_filt)
    q_rts[-1] = q_filt[-1]
    b_rts[-1] = b_filt[-1]
    p_rts[-1] = p_filt[-1]

    for k in range(n_steps - 2, -1, -1):
        p_pred_next = p_pred[k + 1] + 1e-15 * eye6
        c_gain = np.linalg.solve(p_pred_next, phi_hist[k] @ p_filt[k]).T
        dtheta_next = quat_to_rotvec(quat_mul(quat_conj(q_pred[k + 1]), q_rts[k + 1]))
        db_next = b_rts[k + 1] - b_pred[k + 1]
        dx_next = np.concatenate([dtheta_next, db_next])
        dx_k = c_gain @ dx_next

        q_rts[k] = quat_normalize(quat_mul(q_filt[k], quat_from_rotvec(dx_k[:3])))
        b_rts[k] = b_filt[k] + dx_k[3:]
        p_k = p_filt[k] + c_gain @ (p_rts[k + 1] - p_pred[k + 1]) @ c_gain.T
        p_rts[k] = 0.5 * (p_k + p_k.T)

    mekf_err = np.array(
        [quat_angle_error_deg(q_filt[k], scenario.q_true[k]) for k in range(n_steps)],
        dtype=np.float64,
    )
    rts_err = np.array(
        [quat_angle_error_deg(q_rts[k], scenario.q_true[k]) for k in range(n_steps)],
        dtype=np.float64,
    )

    active_mask = scenario.st_available
    blackout_mask = ~active_mask

    def _rms(vals: np.ndarray) -> float:
        if vals.size == 0:
            return 0.0
        return float(math.sqrt(float(np.mean(vals * vals))))

    bias_final_err = math.degrees(float(np.linalg.norm(b_filt[-1] - scenario.bias_true[-1])))
    bias_rts_final_err = math.degrees(float(np.linalg.norm(b_rts[-1] - scenario.bias_true[-1])))

    return EstimationReport(
        q_true=scenario.q_true,
        q_mekf=q_filt,
        q_rts=q_rts,
        bias_true=scenario.bias_true,
        bias_mekf=b_filt,
        bias_rts=b_rts,
        mekf_errors_deg=mekf_err,
        rts_errors_deg=rts_err,
        mekf_rms_deg=_rms(mekf_err),
        rts_rms_deg=_rms(rts_err),
        mekf_active_rms_deg=_rms(mekf_err[active_mask]),
        rts_active_rms_deg=_rms(rts_err[active_mask]),
        mekf_blackout_rms_deg=_rms(mekf_err[blackout_mask]),
        rts_blackout_rms_deg=_rms(rts_err[blackout_mask]),
        bias_final_err_deg_s=bias_final_err,
        bias_rts_final_err_deg_s=bias_rts_final_err,
    )
