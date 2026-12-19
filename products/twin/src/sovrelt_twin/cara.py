from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.integrate import quad
from scipy.special import erf, gammainc

from sovrelt_twin.solvers import QOCO_BACKEND, project_dv


@dataclass(frozen=True, slots=True)
class BPlaneGeometry:
    zeta_hat: np.ndarray
    xi_hat: np.ndarray
    eta_hat: np.ndarray
    mu_x: float
    mu_y: float
    miss_distance_m: float
    cov_b: np.ndarray
    mahalanobis_sq: float


@dataclass(frozen=True, slots=True)
class AvoidanceBurnResult:
    dv_eci_ms: tuple[float, float, float]
    dv_mag_ms: float
    pc_initial: float
    pc_post: float
    miss_initial_m: float
    miss_post_m: float
    feasible: bool
    backend: str


def project_to_bplane(
    rel_pos_eci_m: np.ndarray | tuple[float, float, float],
    rel_vel_eci_ms: np.ndarray | tuple[float, float, float],
    cov_pos_combined_m2: np.ndarray,
) -> BPlaneGeometry:
    """Project relative position and combined 3x3 position covariance onto the 2D B-plane."""
    r = np.asarray(rel_pos_eci_m, dtype=np.float64)
    v = np.asarray(rel_vel_eci_ms, dtype=np.float64)
    cov = np.asarray(cov_pos_combined_m2, dtype=np.float64)
    if r.shape != (3,) or v.shape != (3,) or cov.shape != (3, 3):
        raise ValueError("Expected rel_pos (3,), rel_vel (3,), cov_pos_combined (3, 3).")
    cov_sym = 0.5 * (cov + cov.T)

    v_norm = float(np.linalg.norm(v))
    if v_norm <= 1e-12:
        raise ValueError("rel_vel_eci_ms must be non-zero to define the B-plane.")
    eta_hat = v / v_norm

    r_perp = r - float(np.dot(r, eta_hat)) * eta_hat
    perp_norm = float(np.linalg.norm(r_perp))
    if perp_norm > 1e-9:
        zeta_hat = r_perp / perp_norm
    else:
        ref = np.array([1.0, 0.0, 0.0], dtype=np.float64)
        if abs(float(eta_hat[0])) > 0.9:
            ref = np.array([0.0, 1.0, 0.0], dtype=np.float64)
        zeta_hat = np.cross(eta_hat, ref)
        zeta_hat /= float(np.linalg.norm(zeta_hat))
    xi_hat = np.cross(eta_hat, zeta_hat)
    xi_hat /= float(np.linalg.norm(xi_hat))

    basis = np.vstack([zeta_hat, xi_hat])
    mu_b = basis @ r
    cov_b = basis @ cov_sym @ basis.T
    cov_b = 0.5 * (cov_b + cov_b.T)

    eigvals, eigvecs = np.linalg.eigh(cov_b)
    if float(np.min(eigvals)) > 1e-18:
        mu_p = eigvecs.T @ mu_b
        maha_sq = float(np.sum((mu_p * mu_p) / eigvals))
    else:
        maha_sq = float("inf") if float(np.dot(mu_b, mu_b)) > 0.0 else 0.0

    return BPlaneGeometry(
        zeta_hat=zeta_hat,
        xi_hat=xi_hat,
        eta_hat=eta_hat,
        mu_x=float(mu_b[0]),
        mu_y=float(mu_b[1]),
        miss_distance_m=float(np.linalg.norm(mu_b)),
        cov_b=cov_b,
        mahalanobis_sq=maha_sq,
    )


def _pc_foster_from_bplane(mu_b: np.ndarray, cov_b: np.ndarray, hbr_m: float) -> float:
    if hbr_m <= 0.0:
        return 0.0
    eigvals, eigvecs = np.linalg.eigh(0.5 * (cov_b + cov_b.T))
    lam1 = float(eigvals[0])
    lam2 = float(eigvals[1])
    mu_p = eigvecs.T @ mu_b
    x0 = float(mu_p[0])
    y0 = float(mu_p[1])

    if lam1 <= 1e-18 and lam2 <= 1e-18:
        return 1.0 if (x0 * x0 + y0 * y0) <= hbr_m * hbr_m else 0.0
    if lam1 <= 1e-18:
        if abs(x0) > hbr_m:
            return 0.0
        half_y = math.sqrt(max(0.0, hbr_m * hbr_m - x0 * x0))
        sy = math.sqrt(lam2)
        return float(
            0.5 * (erf((half_y - y0) / (math.sqrt(2.0) * sy)) - erf((-half_y - y0) / (math.sqrt(2.0) * sy)))
        )

    sx = math.sqrt(lam1)
    sy = math.sqrt(lam2)

    # Exact reduction to 1D integral in principal axes using analytical Gaussian CDF along y.
    x_lo = max(-hbr_m, x0 - 14.0 * sx)
    x_hi = min(hbr_m, x0 + 14.0 * sx)
    if x_lo >= x_hi:
        return 0.0

    inv_sqrt2_sy = 1.0 / (math.sqrt(2.0) * sy)
    norm_x = 1.0 / (math.sqrt(2.0 * math.pi) * sx)
    hbr_sq = hbr_m * hbr_m

    def integrand(x: float) -> float:
        rem = hbr_sq - x * x
        if rem <= 0.0:
            return 0.0
        half_y = math.sqrt(rem)
        dx = (x - x0) / sx
        pdf_x = norm_x * math.exp(-0.5 * dx * dx)
        cdf_diff = 0.5 * (erf((half_y - y0) * inv_sqrt2_sy) - erf((-half_y - y0) * inv_sqrt2_sy))
        return pdf_x * cdf_diff

    # Split at x0 when inside interval so quad resolves narrow peaks accurately.
    pts = [x0] if (x_lo < x0 < x_hi) else None
    val, _ = quad(integrand, x_lo, x_hi, points=pts, epsabs=1e-15, epsrel=1e-10, limit=200)
    return float(max(0.0, min(1.0, val)))


def compute_pc_foster_alfano(
    rel_pos_eci_m: np.ndarray | tuple[float, float, float],
    rel_vel_eci_ms: np.ndarray | tuple[float, float, float],
    cov_pos_combined_m2: np.ndarray,
    hbr_m: float,
) -> float:
    """Compute 2D B-plane collision probability via exact reduced Foster/Alfano integration."""
    if hbr_m <= 0.0:
        return 0.0
    geom = project_to_bplane(rel_pos_eci_m, rel_vel_eci_ms, cov_pos_combined_m2)
    return _pc_foster_from_bplane(np.array([geom.mu_x, geom.mu_y], dtype=np.float64), geom.cov_b, hbr_m)


def _pc_chan_from_bplane(mu_b: np.ndarray, cov_b: np.ndarray, hbr_m: float, terms: int = 8) -> float:
    if hbr_m <= 0.0:
        return 0.0
    if terms < 1:
        raise ValueError("terms must be >= 1.")
    eigvals, eigvecs = np.linalg.eigh(0.5 * (cov_b + cov_b.T))
    lam1 = float(eigvals[0])
    lam2 = float(eigvals[1])
    if lam1 <= 1e-18 or lam2 <= 1e-18:
        return _pc_foster_from_bplane(mu_b, cov_b, hbr_m)

    mu_p = eigvecs.T @ mu_b
    sx = math.sqrt(lam1)
    sy = math.sqrt(lam2)

    u = (hbr_m * hbr_m) / (sx * sy)
    v = (float(mu_p[0]) ** 2) / lam1 + (float(mu_p[1]) ** 2) / lam2

    half_u = 0.5 * u
    half_v = 0.5 * v
    total = 0.0
    for m in range(terms):
        if half_v == 0.0:
            weight = 1.0 if m == 0 else 0.0
        else:
            log_w = -half_v + m * math.log(half_v) - math.lgamma(m + 1.0)
            weight = math.exp(log_w) if log_w > -745.0 else 0.0
        if weight == 0.0 and m > 0:
            continue
        total += weight * float(gammainc(m + 1.0, half_u))
    return float(max(0.0, min(1.0, total)))


def compute_pc_chan(
    rel_pos_eci_m: np.ndarray | tuple[float, float, float],
    rel_vel_eci_ms: np.ndarray | tuple[float, float, float],
    cov_pos_combined_m2: np.ndarray,
    hbr_m: float,
    terms: int = 8,
) -> float:
    """Compute B-plane collision probability using Chan's analytical series expansion."""
    if hbr_m <= 0.0:
        return 0.0
    geom = project_to_bplane(rel_pos_eci_m, rel_vel_eci_ms, cov_pos_combined_m2)
    return _pc_chan_from_bplane(
        np.array([geom.mu_x, geom.mu_y], dtype=np.float64),
        geom.cov_b,
        hbr_m,
        terms=terms,
    )


def _min_displacement_along_dir(
    mu_b: np.ndarray,
    cov_b: np.ndarray,
    d_hat: np.ndarray,
    hbr_m: float,
    target_pc: float,
    min_miss_m: float,
) -> float | None:
    def satisfies(s: float) -> bool:
        mu_new = mu_b + s * d_hat
        if float(np.linalg.norm(mu_new)) < min_miss_m:
            return False
        return _pc_foster_from_bplane(mu_new, cov_b, hbr_m) <= target_pc

    if satisfies(0.0):
        return 0.0

    hi = max(100.0, min_miss_m)
    while not satisfies(hi):
        hi *= 2.0
        if hi > 1e8:
            return None

    lo = 0.0
    for _ in range(48):
        mid = 0.5 * (lo + hi)
        if satisfies(mid):
            hi = mid
        else:
            lo = mid
    return hi


def size_pc_avoidance_burn(
    rel_pos_eci_m: np.ndarray | tuple[float, float, float],
    rel_vel_eci_ms: np.ndarray | tuple[float, float, float],
    cov_pos_combined_m2: np.ndarray,
    hbr_m: float,
    tca_s: float,
    target_pc: float = 1e-7,
    min_miss_m: float = 1000.0,
    max_dv_ms: float = 0.50,
) -> AvoidanceBurnResult:
    """Size a minimum-fuel qoco-projected avoidance delta-v reducing Pc below target_pc."""
    if tca_s <= 0.0:
        raise ValueError("tca_s must be positive.")
    if target_pc <= 0.0 or target_pc >= 1.0:
        raise ValueError("target_pc must be strictly between 0 and 1.")

    r0 = np.asarray(rel_pos_eci_m, dtype=np.float64)
    v0 = np.asarray(rel_vel_eci_ms, dtype=np.float64)
    cov = np.asarray(cov_pos_combined_m2, dtype=np.float64)
    geom0 = project_to_bplane(r0, v0, cov)
    mu0 = np.array([geom0.mu_x, geom0.mu_y], dtype=np.float64)
    pc_initial = _pc_foster_from_bplane(mu0, geom0.cov_b, hbr_m)
    miss_initial = geom0.miss_distance_m

    if pc_initial <= target_pc and miss_initial >= min_miss_m:
        return AvoidanceBurnResult(
            dv_eci_ms=(0.0, 0.0, 0.0),
            dv_mag_ms=0.0,
            pc_initial=pc_initial,
            pc_post=pc_initial,
            miss_initial_m=miss_initial,
            miss_post_m=miss_initial,
            feasible=True,
            backend=QOCO_BACKEND,
        )

    # Search B-plane directions (including principal covariance axes and current miss axis).
    _, eigvecs = np.linalg.eigh(geom0.cov_b)
    cand_dirs: list[np.ndarray] = [
        eigvecs[:, 0],
        -eigvecs[:, 0],
        eigvecs[:, 1],
        -eigvecs[:, 1],
        np.array([1.0, 0.0], dtype=np.float64),
        np.array([-1.0, 0.0], dtype=np.float64),
    ]
    for idx in range(36):
        ang = (2.0 * math.pi * idx) / 36.0
        cand_dirs.append(np.array([math.cos(ang), math.sin(ang)], dtype=np.float64))

    best_disp: float | None = None
    best_dir = np.array([1.0, 0.0], dtype=np.float64)
    for d in cand_dirs:
        d_hat = d / float(np.linalg.norm(d))
        disp = _min_displacement_along_dir(mu0, geom0.cov_b, d_hat, hbr_m, target_pc, min_miss_m)
        if disp is not None and (best_disp is None or disp < best_disp):
            best_disp = disp
            best_dir = d_hat

    if best_disp is None:
        return AvoidanceBurnResult(
            dv_eci_ms=(0.0, 0.0, 0.0),
            dv_mag_ms=0.0,
            pc_initial=pc_initial,
            pc_post=pc_initial,
            miss_initial_m=miss_initial,
            miss_post_m=miss_initial,
            feasible=False,
            backend=QOCO_BACKEND,
        )

    u_eci = best_dir[0] * geom0.zeta_hat + best_dir[1] * geom0.xi_hat
    u_eci = u_eci / float(np.linalg.norm(u_eci))
    req_mag = best_disp / float(tca_s)
    # Tiny margin keeps projected SOCP solution strictly below target_pc under 1e-8 tolerances.
    dv_req = u_eci * (req_mag * 1.001)

    dv_proj, proj_ok = project_dv(QOCO_BACKEND, dv_req, max_dv_ms, [(u_eci, min(req_mag * 1.001, max_dv_ms))])
    dv_vec = np.asarray(dv_proj, dtype=np.float64)
    dv_mag = float(np.linalg.norm(dv_vec))

    r_post = r0 + dv_vec * float(tca_s)
    geom_post = project_to_bplane(r_post, v0, cov)
    pc_post = _pc_foster_from_bplane(
        np.array([geom_post.mu_x, geom_post.mu_y], dtype=np.float64),
        geom_post.cov_b,
        hbr_m,
    )
    miss_post = geom_post.miss_distance_m
    feasible = bool(
        proj_ok
        and dv_mag <= max_dv_ms + 1e-6
        and pc_post <= target_pc
        and miss_post >= min_miss_m - 1e-6
    )

    return AvoidanceBurnResult(
        dv_eci_ms=dv_proj,
        dv_mag_ms=dv_mag,
        pc_initial=pc_initial,
        pc_post=pc_post,
        miss_initial_m=miss_initial,
        miss_post_m=miss_post,
        feasible=feasible,
        backend=QOCO_BACKEND,
    )
