from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

import numpy as np
from sgp4.api import Satrec, WGS72

from sovrelt_twin.models import SatelliteSpec, Vec3

R_E = 6378.137e3
MU = 3.986004418e14
J2 = 1.08262668e-3
OMEGA_EARTH = 7.2921159e-5
EPOCH_UTC_DEFAULT = "2026-06-01T00:00:00Z"
EPOCH_DT_DEFAULT = datetime(2026, 6, 1, 0, 0, 0, tzinfo=timezone.utc)
_J2000_JD = 2451545.0
_SGP4_EPOCH_JD = 2433281.5


def epoch_iso(t_s: float, base_dt: datetime = EPOCH_DT_DEFAULT) -> str:
    dt = base_dt + timedelta(seconds=float(t_s))
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def julian_date(dt: datetime = EPOCH_DT_DEFAULT) -> float:
    utc = dt.astimezone(timezone.utc)
    unix_s = utc.timestamp()
    return 2440587.5 + unix_s / 86400.0


def gmst_rad(jd: float) -> float:
    d = jd - _J2000_JD
    t = d / 36525.0
    deg = (
        280.46061837
        + 360.98564736629 * d
        + 0.000387933 * t * t
        - (t * t * t) / 38710000.0
    )
    return math.radians(deg % 360.0)


def orbital_period_s(sma_m: float) -> float:
    return 2.0 * math.pi * math.sqrt((sma_m**3) / MU)


def _solve_kepler(mean_anom_rad: float, ecc: float) -> float:
    m = mean_anom_rad % (2.0 * math.pi)
    e = m if ecc < 0.8 else math.pi
    for _ in range(6):
        delta = (e - ecc * math.sin(e) - m) / (1.0 - ecc * math.cos(e))
        e -= delta
        if abs(delta) < 1e-11:
            break
    return e


def _mean_anomaly_from_true(ta_rad: float, ecc: float) -> float:
    sin_e = math.sqrt(max(0.0, 1.0 - ecc * ecc)) * math.sin(ta_rad)
    cos_e = ecc + math.cos(ta_rad)
    ecc_anom = math.atan2(sin_e, cos_e)
    return (ecc_anom - ecc * math.sin(ecc_anom)) % (2.0 * math.pi)


def propagate_j2(spec: SatelliteSpec, t_s: float) -> tuple[Vec3, Vec3]:
    a = spec.sma_km * 1000.0
    e = spec.ecc
    inc = math.radians(spec.inc_deg)
    raan0 = math.radians(spec.raan_deg)
    argp0 = math.radians(spec.argp_deg)
    ta0 = math.radians(spec.ta_deg)

    p = a * (1.0 - e * e)
    n = math.sqrt(MU / (a**3))
    cos_i = math.cos(inc)
    # First-order secular J2 nodal precession and apsidal rotation.
    j2_factor = 1.5 * J2 * ((R_E / p) ** 2) * n
    raan_dot = -j2_factor * cos_i
    argp_dot = 0.5 * j2_factor * (5.0 * cos_i * cos_i - 1.0)
    m_dot = n + 0.5 * j2_factor * math.sqrt(max(0.0, 1.0 - e * e)) * (3.0 * cos_i * cos_i - 1.0)

    raan = raan0 + raan_dot * t_s
    argp = argp0 + argp_dot * t_s
    m0 = _mean_anomaly_from_true(ta0, e)
    ecc_anom = _solve_kepler(m0 + m_dot * t_s, e)

    cos_e = math.cos(ecc_anom)
    sin_e = math.sin(ecc_anom)
    sqrt_1me2 = math.sqrt(max(0.0, 1.0 - e * e))
    r = a * (1.0 - e * cos_e)

    x_pf = a * (cos_e - e)
    y_pf = a * sqrt_1me2 * sin_e
    v_scale = math.sqrt(MU * a) / r
    vx_pf = -v_scale * sin_e
    vy_pf = v_scale * sqrt_1me2 * cos_e

    c_raan = math.cos(raan)
    s_raan = math.sin(raan)
    c_argp = math.cos(argp)
    s_argp = math.sin(argp)
    c_inc = math.cos(inc)
    s_inc = math.sin(inc)

    px = c_raan * c_argp - s_raan * s_argp * c_inc
    py = s_raan * c_argp + c_raan * s_argp * c_inc
    pz = s_argp * s_inc
    qx = -c_raan * s_argp - s_raan * c_argp * c_inc
    qy = -s_raan * s_argp + c_raan * c_argp * c_inc
    qz = c_argp * s_inc

    pos = (px * x_pf + qx * y_pf, py * x_pf + qy * y_pf, pz * x_pf + qz * y_pf)
    vel = (px * vx_pf + qx * vy_pf, py * vx_pf + qy * vy_pf, pz * vx_pf + qz * vy_pf)
    return pos, vel


def propagate_j2_with_drift(
    spec: SatelliteSpec,
    t_s: float,
    ballistic_coeff_m2_kg: float = 0.0,
    atmospheric_density_kg_m3: float = 0.0,
    drag_cone_multiplier: float = 1.0,
) -> tuple[Vec3, Vec3]:
    b_eff = max(0.0, float(ballistic_coeff_m2_kg)) * max(0.0, float(drag_cone_multiplier))
    rho = max(0.0, float(atmospheric_density_kg_m3))
    if b_eff == 0.0 or rho == 0.0:
        return propagate_j2(spec, t_s)

    a0 = spec.sma_km * 1000.0
    e = spec.ecc
    inc = math.radians(spec.inc_deg)
    raan0 = math.radians(spec.raan_deg)
    argp0 = math.radians(spec.argp_deg)
    ta0 = math.radians(spec.ta_deg)

    p0 = a0 * (1.0 - e * e)
    n0 = math.sqrt(MU / (a0**3))
    cos_i = math.cos(inc)
    j2_factor = 1.5 * J2 * ((R_E / p0) ** 2) * n0
    raan_dot = -j2_factor * cos_i
    argp_dot = 0.5 * j2_factor * (5.0 * cos_i * cos_i - 1.0)
    m_dot = n0 + 0.5 * j2_factor * math.sqrt(max(0.0, 1.0 - e * e)) * (3.0 * cos_i * cos_i - 1.0)

    # First-order secular drag decay: da/dt = -rho * (Cd*A/m) * sqrt(mu * a).
    da_dt = -rho * b_eff * math.sqrt(MU * a0)
    min_sma_m = R_E + 150.0e3
    t_clamp = max(0.0, (a0 - min_sma_m) / (-da_dt))
    t_drag = min(t_s, t_clamp)
    a_t = max(min_sma_m, a0 + da_dt * t_s)
    delta_m_drag = -0.75 * n0 * (da_dt / a0) * (t_drag * t_drag)

    raan = raan0 + raan_dot * t_s
    argp = argp0 + argp_dot * t_s
    m0 = _mean_anomaly_from_true(ta0, e)
    ecc_anom = _solve_kepler(m0 + m_dot * t_s + delta_m_drag, e)

    cos_e = math.cos(ecc_anom)
    sin_e = math.sin(ecc_anom)
    sqrt_1me2 = math.sqrt(max(0.0, 1.0 - e * e))
    r = a_t * (1.0 - e * cos_e)

    x_pf = a_t * (cos_e - e)
    y_pf = a_t * sqrt_1me2 * sin_e
    v_scale = math.sqrt(MU * a_t) / r
    vx_pf = -v_scale * sin_e
    vy_pf = v_scale * sqrt_1me2 * cos_e

    c_raan = math.cos(raan)
    s_raan = math.sin(raan)
    c_argp = math.cos(argp)
    s_argp = math.sin(argp)
    c_inc = math.cos(inc)
    s_inc = math.sin(inc)

    px = c_raan * c_argp - s_raan * s_argp * c_inc
    py = s_raan * c_argp + c_raan * s_argp * c_inc
    pz = s_argp * s_inc
    qx = -c_raan * s_argp - s_raan * c_argp * c_inc
    qy = -s_raan * s_argp + c_raan * c_argp * c_inc
    qz = c_argp * s_inc

    pos = (px * x_pf + qx * y_pf, py * x_pf + qy * y_pf, pz * x_pf + qz * y_pf)
    vel = (px * vx_pf + qx * vy_pf, py * vx_pf + qy * vy_pf, pz * vx_pf + qz * vy_pf)
    return pos, vel


def oblique_gsd_m(nadir_gsd_m: float, off_nadir_deg: float, alt_km: float = 550.0) -> float:
    if not (math.isfinite(nadir_gsd_m) and math.isfinite(off_nadir_deg) and math.isfinite(alt_km)):
        raise ValueError("oblique_gsd_m inputs must be finite.")
    if nadir_gsd_m < 0.0:
        raise ValueError("nadir_gsd_m must be non-negative.")
    if off_nadir_deg < 0.0 or off_nadir_deg >= 60.0:
        raise ValueError("off_nadir_deg must be in [0, 60).")
    if alt_km <= 0.0:
        raise ValueError("alt_km must be positive.")
    if off_nadir_deg <= 1e-9:
        return float(nadir_gsd_m)

    h_m = alt_km * 1000.0
    theta = math.radians(off_nadir_deg)
    sin_theta = math.sin(theta)
    sin_incidence = ((R_E + h_m) / R_E) * sin_theta
    if sin_incidence >= 1.0:
        raise ValueError("off_nadir_deg exceeds Earth horizon for the given altitude.")
    incidence = math.asin(sin_incidence)
    central_angle = incidence - theta
    slant_m = R_E * math.sin(central_angle) / sin_theta
    return float(nadir_gsd_m) * (slant_m / h_m) / math.cos(incidence)


def eci_to_latlon_alt(pos_eci_m: Vec3, jd: float) -> tuple[float, float, float]:
    theta = gmst_rad(jd)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    x_ecef = cos_t * pos_eci_m[0] + sin_t * pos_eci_m[1]
    y_ecef = -sin_t * pos_eci_m[0] + cos_t * pos_eci_m[1]
    z_ecef = pos_eci_m[2]

    r = math.sqrt(x_ecef * x_ecef + y_ecef * y_ecef + z_ecef * z_ecef)
    lat = math.degrees(math.asin(max(-1.0, min(1.0, z_ecef / max(r, 1.0)))))
    lon = math.degrees(math.atan2(y_ecef, x_ecef))
    alt_km = (r - R_E) / 1000.0
    return lat, lon, alt_km


def latlon_to_eci(lat_deg: float, lon_deg: float, jd: float, alt_m: float = 0.0) -> Vec3:
    lat = math.radians(lat_deg)
    lon = math.radians(lon_deg)
    r = R_E + alt_m
    cos_lat = math.cos(lat)
    x_ecef = r * cos_lat * math.cos(lon)
    y_ecef = r * cos_lat * math.sin(lon)
    z_ecef = r * math.sin(lat)

    theta = gmst_rad(jd)
    cos_t = math.cos(theta)
    sin_t = math.sin(theta)
    return (
        cos_t * x_ecef - sin_t * y_ecef,
        sin_t * x_ecef + cos_t * y_ecef,
        z_ecef,
    )


def normalize_vec3(v: Vec3) -> Vec3:
    norm = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    if norm <= 1e-12:
        return (0.0, 0.0, -1.0)
    inv = 1.0 / norm
    return (v[0] * inv, v[1] * inv, v[2] * inv)


def vec_dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def vec_norm(a: Vec3) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def vec_sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def angle_deg(a: Vec3, b: Vec3) -> float:
    na = normalize_vec3(a)
    nb = normalize_vec3(b)
    return math.degrees(math.acos(max(-1.0, min(1.0, vec_dot(na, nb)))))


def nadir_unit_eci(pos_eci_m: Vec3) -> Vec3:
    return normalize_vec3((-pos_eci_m[0], -pos_eci_m[1], -pos_eci_m[2]))


def ground_target_look_vector_and_angle(
    sat_pos_eci_m: Vec3,
    target_lat_deg: float,
    target_lon_deg: float,
    jd: float,
) -> tuple[Vec3, float, float]:
    target_eci = latlon_to_eci(target_lat_deg, target_lon_deg, jd, alt_m=0.0)
    los = vec_sub(target_eci, sat_pos_eci_m)
    slant_range_m = vec_norm(los)
    los_unit = normalize_vec3(los)
    nadir = nadir_unit_eci(sat_pos_eci_m)
    off_nadir = math.degrees(math.acos(max(-1.0, min(1.0, vec_dot(los_unit, nadir)))))
    # Reject targets beyond the Earth horizon.
    if vec_dot(target_eci, los) > 0.0:
        off_nadir = 180.0
    return los_unit, off_nadir, slant_range_m


def ground_station_elevation_deg(
    sat_pos_eci_m: Vec3,
    gs_lat_deg: float,
    gs_lon_deg: float,
    jd: float,
) -> tuple[float, float]:
    gs_eci = latlon_to_eci(gs_lat_deg, gs_lon_deg, jd, alt_m=0.0)
    rel = vec_sub(sat_pos_eci_m, gs_eci)
    slant_m = vec_norm(rel)
    up = normalize_vec3(gs_eci)
    cos_zenith = max(-1.0, min(1.0, vec_dot(rel, up) / max(slant_m, 1.0)))
    elev_deg = math.degrees(math.asin(cos_zenith))
    return elev_deg, slant_m


def is_ground_station_visible(
    sat_pos_eci_m: Vec3,
    gs_lat_deg: float,
    gs_lon_deg: float,
    jd: float,
    min_elevation_deg: float = 10.0,
) -> bool:
    elev_deg, _ = ground_station_elevation_deg(sat_pos_eci_m, gs_lat_deg, gs_lon_deg, jd)
    return elev_deg >= min_elevation_deg


def sun_direction_eci(jd: float) -> Vec3:
    n = jd - _J2000_JD
    mean_lon = math.radians((280.460 + 0.9856474 * n) % 360.0)
    mean_anom = math.radians((357.528 + 0.9856003 * n) % 360.0)
    ecl_lon = mean_lon + math.radians(1.915 * math.sin(mean_anom) + 0.020 * math.sin(2.0 * mean_anom))
    obliq = math.radians(23.439 - 0.0000004 * n)
    return normalize_vec3(
        (
            math.cos(ecl_lon),
            math.cos(obliq) * math.sin(ecl_lon),
            math.sin(obliq) * math.sin(ecl_lon),
        )
    )


def is_in_eclipse(pos_eci_m: Vec3, sun_dir: Vec3) -> bool:
    proj = vec_dot(pos_eci_m, sun_dir)
    if proj >= 0.0:
        return False
    perp_sq = vec_dot(pos_eci_m, pos_eci_m) - proj * proj
    return perp_sq < (R_E * R_E)


def sun_angle_deg(boresight_eci: Vec3, sun_dir: Vec3) -> float:
    return angle_deg(boresight_eci, sun_dir)


def is_sun_keepout_violated(
    boresight_eci: Vec3,
    sun_dir: Vec3,
    keepout_half_angle_deg: float,
    in_eclipse: bool = False,
) -> bool:
    if in_eclipse:
        return False
    return sun_angle_deg(boresight_eci, sun_dir) < keepout_half_angle_deg


def isl_range_m(pos_a_eci_m: Vec3, pos_b_eci_m: Vec3) -> float:
    return vec_norm(vec_sub(pos_a_eci_m, pos_b_eci_m))


def isl_line_of_sight(pos_a_eci_m: Vec3, pos_b_eci_m: Vec3, max_range_m: float) -> bool:
    dist = isl_range_m(pos_a_eci_m, pos_b_eci_m)
    if dist > max_range_m:
        return False
    ab = vec_sub(pos_b_eci_m, pos_a_eci_m)
    ab_sq = vec_dot(ab, ab)
    if ab_sq <= 1.0:
        return True
    t = max(0.0, min(1.0, -vec_dot(pos_a_eci_m, ab) / ab_sq))
    closest = (
        pos_a_eci_m[0] + t * ab[0],
        pos_a_eci_m[1] + t * ab[1],
        pos_a_eci_m[2] + t * ab[2],
    )
    return vec_norm(closest) > R_E + 50.0e3


def rotate_toward(current_eci: Vec3, target_eci: Vec3, max_angle_deg: float) -> tuple[Vec3, float]:
    c = normalize_vec3(current_eci)
    t = normalize_vec3(target_eci)
    ang = angle_deg(c, t)
    if ang <= max_angle_deg or ang <= 1e-9:
        return t, ang
    rad = math.radians(ang)
    step = math.radians(max_angle_deg)
    sin_rad = math.sin(rad)
    if sin_rad <= 1e-9:
        ortho = np.cross(np.array(c), np.array([0.0, 0.0, 1.0]))
        if float(np.linalg.norm(ortho)) < 1e-6:
            ortho = np.cross(np.array(c), np.array([0.0, 1.0, 0.0]))
        ortho = ortho / float(np.linalg.norm(ortho))
        vec = math.cos(step) * np.array(c) + math.sin(step) * ortho
        return normalize_vec3((float(vec[0]), float(vec[1]), float(vec[2]))), max_angle_deg
    w0 = math.sin(rad - step) / sin_rad
    w1 = math.sin(step) / sin_rad
    blended = (
        w0 * c[0] + w1 * t[0],
        w0 * c[1] + w1 * t[1],
        w0 * c[2] + w1 * t[2],
    )
    return normalize_vec3(blended), max_angle_deg


def build_sgp4_satrec(spec: SatelliteSpec, epoch_jd: float) -> Satrec:
    a_m = spec.sma_km * 1000.0
    no_rad_s = math.sqrt(MU / (a_m**3))
    no_kozai_rad_min = no_rad_s * 60.0
    m0 = _mean_anomaly_from_true(math.radians(spec.ta_deg), spec.ecc)
    sat = Satrec()
    sat.sgp4init(
        WGS72,
        "i",
        99000,
        epoch_jd - _SGP4_EPOCH_JD,
        0.0,
        0.0,
        0.0,
        spec.ecc,
        math.radians(spec.argp_deg),
        math.radians(spec.inc_deg),
        m0,
        no_kozai_rad_min,
        math.radians(spec.raan_deg),
    )
    return sat
