export const MU_EARTH_M3_S2 = 3.986004418e14;
export const RE_EARTH_M = 6378137.0;
export const J2_EARTH = 1.08262668e-3;
export const OMEGA_EARTH_RAD_S = 7.2921150e-5;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = 2 * Math.PI;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = WGS84_F * (2 - WGS84_F);
const DEFAULT_EPOCH_MS = Date.UTC(2026, 5, 1, 0, 0, 0);

function assertFiniteNumber(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`${label} must be a finite number`);
  }
  return n;
}

function assertFiniteVec3(vec, label) {
  if (!Array.isArray(vec) || vec.length !== 3) {
    throw new Error(`${label} must be a 3-element array`);
  }
  return [
    assertFiniteNumber(vec[0], `${label}[0]`),
    assertFiniteNumber(vec[1], `${label}[1]`),
    assertFiniteNumber(vec[2], `${label}[2]`),
  ];
}

function assertFiniteMat3(mat, label) {
  if (!Array.isArray(mat) || mat.length !== 3) {
    throw new Error(`${label} must be a 3x3 array`);
  }
  return mat.map((row, i) => assertFiniteVec3(row, `${label}[${i}]`));
}

function wrapTwoPi(angle) {
  const r = angle % TWO_PI;
  return r < 0 ? r + TWO_PI : r;
}

function wrapLonDeg(lonDeg) {
  return ((((lonDeg + 180) % 360) + 360) % 360) - 180;
}

function vecDot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function vecCross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function vecNorm(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function vecUnit(a, fallback = [1, 0, 0]) {
  const m = vecNorm(a);
  if (!Number.isFinite(m) || m < 1e-12) return [...fallback];
  return [a[0] / m, a[1] / m, a[2] / m];
}

function parseEpochMs(epoch, fallbackMs = DEFAULT_EPOCH_MS) {
  if (epoch === undefined || epoch === null || epoch === "") return fallbackMs;
  if (epoch instanceof Date) {
    const ms = epoch.getTime();
    if (!Number.isFinite(ms)) throw new Error("Invalid Date epoch");
    return ms;
  }
  if (typeof epoch === "number") {
    return assertFiniteNumber(epoch, "epoch");
  }
  const s = String(epoch).trim();
  const normalized = /Z$|[+-]\d{2}:\d{2}$/i.test(s) ? s : `${s}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid epoch timestamp: ${epoch}`);
  }
  return ms;
}

/**
 * Compute Greenwich Mean Sidereal Time (radians in [0, 2*pi)) from a Date or UTC timestamp.
 * @param {Date|string|number} date
 * @returns {number}
 */
export function gmstFromDate(date) {
  const ms = parseEpochMs(date);
  const jd = ms / 86400000 + 2440587.5;
  const d = jd - 2451545.0;
  const t = d / 36525.0;
  const gmstDeg =
    280.46061837 +
    360.98564736629 * d +
    0.000387933 * t * t -
    (t * t * t) / 38710000.0;
  return wrapTwoPi(gmstDeg * DEG_TO_RAD);
}

/**
 * Convert an ECI position vector (m) to WGS84 geodetic coordinates.
 * @param {number[]} r
 * @param {number} gmstRad
 * @returns {{ lat_deg: number, lon_deg: number, alt_m: number }}
 */
export function eciToGeodetic(r, gmstRad) {
  const [rx, ry, rz] = assertFiniteVec3(r, "r");
  const theta = assertFiniteNumber(gmstRad, "gmstRad");
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const xE = c * rx + s * ry;
  const yE = -s * rx + c * ry;
  const zE = rz;

  const p = Math.hypot(xE, yE);
  const lonRad = Math.atan2(yE, xE);
  if (p < 1e-6) {
    const latDeg = zE >= 0 ? 90 : -90;
    const b = RE_EARTH_M * (1 - WGS84_F);
    return { lat_deg: latDeg, lon_deg: 0, alt_m: Math.abs(zE) - b };
  }

  let lat = Math.atan2(zE, p * (1 - WGS84_E2));
  let n = RE_EARTH_M;
  for (let i = 0; i < 6; i += 1) {
    const sinLat = Math.sin(lat);
    n = RE_EARTH_M / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
    lat = Math.atan2(zE + WGS84_E2 * n * sinLat, p);
  }
  const cosLat = Math.cos(lat);
  const sinLat = Math.sin(lat);
  n = RE_EARTH_M / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  const alt =
    Math.abs(cosLat) > 1e-6 ? p / cosLat - n : zE / sinLat - n * (1 - WGS84_E2);

  return {
    lat_deg: lat * RAD_TO_DEG,
    lon_deg: wrapLonDeg(lonRad * RAD_TO_DEG),
    alt_m: alt,
  };
}

/**
 * Compute orthonormal right-handed RTN (Radial, Transverse, Normal) unit vectors expressed in ECI.
 * @param {number[]} r
 * @param {number[]} v
 * @returns {{ rHat: number[], tHat: number[], nHat: number[] }}
 */
export function eciToRtnBasis(r, v) {
  const rv = assertFiniteVec3(r, "r");
  const vv = assertFiniteVec3(v, "v");
  const rMag = vecNorm(rv);
  if (rMag < 1e-6) throw new Error("Position vector magnitude must be non-zero for RTN basis");
  const rHat = [rv[0] / rMag, rv[1] / rMag, rv[2] / rMag];
  const h = vecCross(rv, vv);
  let nHat;
  if (vecNorm(h) < 1e-6) {
    const ref = Math.abs(rHat[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    nHat = vecUnit(vecCross(rHat, ref));
  } else {
    nHat = vecUnit(h);
  }
  const tHat = vecUnit(vecCross(nHat, rHat));
  nHat = vecUnit(vecCross(rHat, tHat));
  return { rHat, tHat, nHat };
}

/**
 * Transform a 3x3 RTN covariance matrix (m^2) into the ECI frame using Q * C_rtn * Q^T.
 * @param {number[][]} covRtn3
 * @param {number[]} r
 * @param {number[]} v
 * @returns {number[][]}
 */
export function rtnCovToEci(covRtn3, r, v) {
  const cRtn = assertFiniteMat3(covRtn3, "covRtn3");
  const { rHat, tHat, nHat } = eciToRtnBasis(r, v);
  const q = [
    [rHat[0], tHat[0], nHat[0]],
    [rHat[1], tHat[1], nHat[1]],
    [rHat[2], tHat[2], nHat[2]],
  ];
  const tmp = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      tmp[i][j] = q[i][0] * cRtn[0][j] + q[i][1] * cRtn[1][j] + q[i][2] * cRtn[2][j];
    }
  }
  const out = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      out[i][j] = tmp[i][0] * q[j][0] + tmp[i][1] * q[j][1] + tmp[i][2] * q[j][2];
    }
  }
  return [
    [out[0][0], 0.5 * (out[0][1] + out[1][0]), 0.5 * (out[0][2] + out[2][0])],
    [0.5 * (out[0][1] + out[1][0]), out[1][1], 0.5 * (out[1][2] + out[2][1])],
    [0.5 * (out[0][2] + out[2][0]), 0.5 * (out[1][2] + out[2][1]), out[2][2]],
  ];
}

function solveKepler(meanAnomalyRad, ecc) {
  const m = wrapTwoPi(meanAnomalyRad);
  if (ecc === 0) return m;
  let eAnom = ecc > 0.8 ? Math.PI : m;
  for (let i = 0; i < 30; i += 1) {
    const f = eAnom - ecc * Math.sin(eAnom) - m;
    const fp = 1 - ecc * Math.cos(eAnom);
    const delta = f / fp;
    eAnom -= delta;
    if (Math.abs(delta) < 1e-13) break;
  }
  return eAnom;
}

/**
 * Convert CCSDS OMM / TLE mean orbital elements to ECI state with secular J2 drift.
 * @param {object} ommObj
 * @param {number} [dtSeconds=0]
 * @returns {{ r_eci_m: number[], v_eci_ms: number[] }}
 */
export function keplerToEci(ommObj, dtSeconds = 0) {
  if (!ommObj || typeof ommObj !== "object") {
    throw new Error("ommObj must be an object");
  }
  const dt = assertFiniteNumber(dtSeconds, "dtSeconds");
  const meanMotionRevDay = assertFiniteNumber(ommObj.MEAN_MOTION, "MEAN_MOTION");
  if (meanMotionRevDay <= 0) {
    throw new Error("MEAN_MOTION must be positive");
  }
  const ecc = assertFiniteNumber(ommObj.ECCENTRICITY, "ECCENTRICITY");
  if (ecc < 0 || ecc >= 1) {
    throw new Error(`ECCENTRICITY must be in [0, 1), got ${ecc}`);
  }
  const incRad = assertFiniteNumber(ommObj.INCLINATION, "INCLINATION") * DEG_TO_RAD;
  const raan0 = assertFiniteNumber(ommObj.RA_OF_ASC_NODE, "RA_OF_ASC_NODE") * DEG_TO_RAD;
  const argp0 = assertFiniteNumber(ommObj.ARG_OF_PERICENTER, "ARG_OF_PERICENTER") * DEG_TO_RAD;
  const m0 = assertFiniteNumber(ommObj.MEAN_ANOMALY, "MEAN_ANOMALY") * DEG_TO_RAD;

  const n0 = (meanMotionRevDay * TWO_PI) / 86400;
  const a = Math.cbrt(MU_EARTH_M3_S2 / (n0 * n0));
  const p = a * (1 - ecc * ecc);
  if (p <= 0) throw new Error("Semi-latus rectum must be positive");

  const reOverP = RE_EARTH_M / p;
  const j2Factor = 1.5 * J2_EARTH * reOverP * reOverP * n0;
  const cosI = Math.cos(incRad);
  const sinI = Math.sin(incRad);
  const sqrtOneMinusE2 = Math.sqrt(1 - ecc * ecc);

  const raanDot = -j2Factor * cosI;
  const argpDot = 0.5 * j2Factor * (5 * cosI * cosI - 1);
  const mDot = n0 + 0.5 * j2Factor * sqrtOneMinusE2 * (3 * cosI * cosI - 1);

  const raan = wrapTwoPi(raan0 + raanDot * dt);
  const argp = wrapTwoPi(argp0 + argpDot * dt);
  const meanAnom = wrapTwoPi(m0 + mDot * dt);

  const eAnom = solveKepler(meanAnom, ecc);
  const cosE = Math.cos(eAnom);
  const sinE = Math.sin(eAnom);
  const oneMinusECosE = 1 - ecc * cosE;
  const rMag = a * oneMinusECosE;

  const rxPqw = a * (cosE - ecc);
  const ryPqw = a * sqrtOneMinusE2 * sinE;
  const vScale = Math.sqrt(MU_EARTH_M3_S2 * a) / rMag;
  const vxPqw = -vScale * sinE;
  const vyPqw = vScale * sqrtOneMinusE2 * cosE;

  const cosO = Math.cos(raan);
  const sinO = Math.sin(raan);
  const cosW = Math.cos(argp);
  const sinW = Math.sin(argp);

  const p1 = cosO * cosW - sinO * sinW * cosI;
  const p2 = -cosO * sinW - sinO * cosW * cosI;
  const q1 = sinO * cosW + cosO * sinW * cosI;
  const q2 = -sinO * sinW + cosO * cosW * cosI;
  const w1 = sinW * sinI;
  const w2 = cosW * sinI;

  return {
    r_eci_m: [
      p1 * rxPqw + p2 * ryPqw,
      q1 * rxPqw + q2 * ryPqw,
      w1 * rxPqw + w2 * ryPqw,
    ],
    v_eci_ms: [
      p1 * vxPqw + p2 * vyPqw,
      q1 * vxPqw + q2 * vyPqw,
      w1 * vxPqw + w2 * vyPqw,
    ],
  };
}

function accelJ2(x, y, z) {
  const r2 = x * x + y * y + z * z;
  const r = Math.sqrt(r2);
  if (r < 1e3) {
    throw new Error("Orbital radius collapsed below 1 km during propagation");
  }
  const r3 = r2 * r;
  const r5 = r3 * r2;
  const muR3 = -MU_EARTH_M3_S2 / r3;
  const j2k = (-1.5 * J2_EARTH * MU_EARTH_M3_S2 * RE_EARTH_M * RE_EARTH_M) / r5;
  const z2OverR2 = (z * z) / r2;
  const xyFactor = j2k * (1 - 5 * z2OverR2);
  const zFactor = j2k * (3 - 5 * z2OverR2);
  return [muR3 * x + xyFactor * x, muR3 * y + xyFactor * y, muR3 * z + zFactor * z];
}

/**
 * Propagate an ECI state (m, m/s) forward or backward using RK4 with Earth J2 gravity.
 * @param {number[]} r0
 * @param {number[]} v0
 * @param {number} dtSeconds
 * @param {number} [stepS=30]
 * @returns {{ r_eci_m: number[], v_eci_ms: number[] }}
 */
export function propagateRk4J2(r0, v0, dtSeconds, stepS = 30) {
  let [x, y, z] = assertFiniteVec3(r0, "r0");
  let [vx, vy, vz] = assertFiniteVec3(v0, "v0");
  const dt = assertFiniteNumber(dtSeconds, "dtSeconds");
  const maxStep = assertFiniteNumber(stepS, "stepS");
  if (maxStep <= 0) throw new Error("stepS must be positive");
  if (dt === 0) return { r_eci_m: [x, y, z], v_eci_ms: [vx, vy, vz] };

  const sign = dt < 0 ? -1 : 1;
  let remaining = Math.abs(dt);
  while (remaining > 1e-12) {
    const hMag = Math.min(maxStep, remaining);
    const h = sign * hMag;
    const h2 = 0.5 * h;

    const a1 = accelJ2(x, y, z);
    const x2 = x + h2 * vx;
    const y2 = y + h2 * vy;
    const z2 = z + h2 * vz;
    const vx2 = vx + h2 * a1[0];
    const vy2 = vy + h2 * a1[1];
    const vz2 = vz + h2 * a1[2];

    const a2 = accelJ2(x2, y2, z2);
    const x3 = x + h2 * vx2;
    const y3 = y + h2 * vy2;
    const z3 = z + h2 * vz2;
    const vx3 = vx + h2 * a2[0];
    const vy3 = vy + h2 * a2[1];
    const vz3 = vz + h2 * a2[2];

    const a3 = accelJ2(x3, y3, z3);
    const x4 = x + h * vx3;
    const y4 = y + h * vy3;
    const z4 = z + h * vz3;
    const vx4 = vx + h * a3[0];
    const vy4 = vy + h * a3[1];
    const vz4 = vz + h * a3[2];

    const a4 = accelJ2(x4, y4, z4);
    const h6 = h / 6;
    x += h6 * (vx + 2 * vx2 + 2 * vx3 + vx4);
    y += h6 * (vy + 2 * vy2 + 2 * vy3 + vy4);
    z += h6 * (vz + 2 * vz2 + 2 * vz3 + vz4);
    vx += h6 * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]);
    vy += h6 * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]);
    vz += h6 * (a1[2] + 2 * a2[2] + 2 * a3[2] + a4[2]);
    remaining -= hMag;
  }

  return { r_eci_m: [x, y, z], v_eci_ms: [vx, vy, vz] };
}

function defaultOmmCovRtn(ommObj, dtSeconds) {
  const bstar = Number.isFinite(Number(ommObj.BSTAR)) ? Math.abs(Number(ommObj.BSTAR)) : 0;
  const ageDays = Math.max(0, Math.abs(dtSeconds) / 86400);
  const scale = 1 + 0.5 * ageDays + Math.min(8, bstar * 5000);
  const sr = 40 * scale;
  const st = 220 * scale;
  const sn = 60 * scale;
  const cRT = 0.15 * sr * st;
  const cRN = 0.05 * sr * sn;
  const cTN = 0.08 * st * sn;
  return [
    [sr * sr, cRT, cRN],
    [cRT, st * st, cTN],
    [cRN, cTN, sn * sn],
  ];
}

function goldenSectionMin(fn, lo, hi, tol = 1e-4) {
  const invPhi = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - invPhi * (b - a);
  let d = a + invPhi * (b - a);
  let fc = fn(c);
  let fd = fn(d);
  for (let i = 0; i < 64 && b - a > tol; i += 1) {
    if (fc <= fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - invPhi * (b - a);
      fc = fn(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + invPhi * (b - a);
      fd = fn(d);
    }
  }
  const t = 0.5 * (a + b);
  return { t, val: fn(t) };
}

/**
 * Scan two OMM/TLE objects over a horizon to find their closest approach and build an encounter object.
 * @param {object} objA
 * @param {object} objB
 * @param {number} [horizonS=86400]
 * @param {number} [coarseStepS=60]
 * @returns {object}
 */
export function findClosestApproach(objA, objB, horizonS = 86400, coarseStepS = 60) {
  const horizon = assertFiniteNumber(horizonS, "horizonS");
  const step = assertFiniteNumber(coarseStepS, "coarseStepS");
  if (horizon <= 0 || step <= 0) {
    throw new Error("horizonS and coarseStepS must be positive");
  }

  const epochAMs = parseEpochMs(objA.EPOCH);
  const epochBMs = parseEpochMs(objB.EPOCH);
  const refMs = Math.max(epochAMs, epochBMs);
  const offsetA = (refMs - epochAMs) / 1000;
  const offsetB = (refMs - epochBMs) / 1000;

  const distAt = (t) => {
    const a = keplerToEci(objA, offsetA + t);
    const b = keplerToEci(objB, offsetB + t);
    return vecNorm(vecSub(b.r_eci_m, a.r_eci_m));
  };

  const samples = [];
  for (let t = 0; t <= horizon; t += step) {
    samples.push({ t, d: distAt(t) });
  }
  if (samples[samples.length - 1].t < horizon) {
    samples.push({ t: horizon, d: distAt(horizon) });
  }

  const candidates = [];
  for (let i = 0; i < samples.length; i += 1) {
    const prev = i > 0 ? samples[i - 1].d : Infinity;
    const next = i < samples.length - 1 ? samples[i + 1].d : Infinity;
    if (samples[i].d <= prev && samples[i].d <= next) {
      candidates.push(samples[i]);
    }
  }
  candidates.sort((x, y) => x.d - y.d);

  let best = { t: samples[0].t, val: samples[0].d };
  const refineCount = Math.min(5, candidates.length);
  for (let i = 0; i < refineCount; i += 1) {
    const tCenter = candidates[i].t;
    const lo = Math.max(0, tCenter - step);
    const hi = Math.min(horizon, tCenter + step);
    const refined = goldenSectionMin(distAt, lo, hi, 1e-4);
    if (refined.val < best.val) {
      best = refined;
    }
  }

  const sA = keplerToEci(objA, offsetA + best.t);
  const sB = keplerToEci(objB, offsetB + best.t);
  const miss = vecNorm(vecSub(sB.r_eci_m, sA.r_eci_m));
  const tcaIso = new Date(refMs + best.t * 1000).toISOString();
  const creationIso = new Date(refMs).toISOString();

  const id1 = String(objA.NORAD_CAT_ID ?? objA.id ?? "OBJ-1");
  const id2 = String(objB.NORAD_CAT_ID ?? objB.id ?? "OBJ-2");
  const name1 = String(objA.OBJECT_NAME ?? objA.name ?? id1);
  const name2 = String(objB.OBJECT_NAME ?? objB.name ?? id2);

  return {
    kind: "encounter",
    source_format: "OMM_PAIR_SCREENING",
    data_origin: objA.data_origin || objB.data_origin || "USER_OMM_CATALOG",
    title: `${name1} vs ${name2}`,
    tca_utc: tcaIso,
    creation_utc: creationIso,
    tca_offset_s: best.t,
    miss_distance_m: miss,
    hbr_m: 20.0,
    obj1: {
      name: name1,
      id: id1,
      catalog_name: String(objA.CATALOG_NAME || "SATCAT"),
      r_eci_m: sA.r_eci_m,
      v_eci_ms: sA.v_eci_ms,
      cov_rtn_m2: objA.cov_rtn_m2 ? assertFiniteMat3(objA.cov_rtn_m2, "obj1.cov_rtn_m2") : defaultOmmCovRtn(objA, offsetA + best.t),
      cov_method: objA.cov_rtn_m2 ? String(objA.cov_method || "PROVIDED") : "ESTIMATED_OMM_DEFAULT",
      maneuverable: String(objA.maneuverable || "YES"),
      bstar: Number.isFinite(Number(objA.BSTAR)) ? Number(objA.BSTAR) : 0,
      cd_a_m: Number.isFinite(Number(objA.cd_a_m)) ? Number(objA.cd_a_m) : 0.02,
      cov_missing_off_diag: false,
    },
    obj2: {
      name: name2,
      id: id2,
      catalog_name: String(objB.CATALOG_NAME || "SATCAT"),
      r_eci_m: sB.r_eci_m,
      v_eci_ms: sB.v_eci_ms,
      cov_rtn_m2: objB.cov_rtn_m2 ? assertFiniteMat3(objB.cov_rtn_m2, "obj2.cov_rtn_m2") : defaultOmmCovRtn(objB, offsetB + best.t),
      cov_method: objB.cov_rtn_m2 ? String(objB.cov_method || "PROVIDED") : "ESTIMATED_OMM_DEFAULT",
      maneuverable: String(objB.maneuverable || "NO"),
      bstar: Number.isFinite(Number(objB.BSTAR)) ? Number(objB.BSTAR) : 0,
      cd_a_m: Number.isFinite(Number(objB.cd_a_m)) ? Number(objB.cd_a_m) : 0.02,
      cov_missing_off_diag: false,
    },
    consistency: null,
  };
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sphericalMinDistToArcRad(p, a, b) {
  const axb = vecCross(a, b);
  const normAxb = vecNorm(axb);
  if (normAxb < 1e-12) {
    return Math.acos(Math.max(-1, Math.min(1, vecDot(p, a))));
  }
  const nHat = [axb[0] / normAxb, axb[1] / normAxb, axb[2] / normAxb];
  const dPlane = vecDot(p, nHat);
  const proj = vecUnit([p[0] - dPlane * nHat[0], p[1] - dPlane * nHat[1], p[2] - dPlane * nHat[2]]);
  const segAngle = Math.acos(Math.max(-1, Math.min(1, vecDot(a, b))));
  const aProj = Math.acos(Math.max(-1, Math.min(1, vecDot(a, proj))));
  const bProj = Math.acos(Math.max(-1, Math.min(1, vecDot(b, proj))));
  if (aProj + bProj <= segAngle + 1e-7) {
    return Math.abs(Math.asin(Math.max(-1, Math.min(1, dPlane))));
  }
  const da = Math.acos(Math.max(-1, Math.min(1, vecDot(p, a))));
  const db = Math.acos(Math.max(-1, Math.min(1, vecDot(p, b))));
  return Math.min(da, db);
}

function latLonToUnit(latDeg, lonDeg) {
  const lat = latDeg * DEG_TO_RAD;
  const lon = lonDeg * DEG_TO_RAD;
  const cl = Math.cos(lat);
  return [cl * Math.cos(lon), cl * Math.sin(lon), Math.sin(lat)];
}

function elevationDeg(satEcef, gsEcef, gsUp) {
  const rel = vecSub(satEcef, gsEcef);
  const dist = vecNorm(rel);
  if (dist < 1e-6) return 90;
  const sinEl = Math.max(-1, Math.min(1, vecDot(rel, gsUp) / dist));
  return Math.asin(sinEl) * RAD_TO_DEG;
}

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
}

function buildWalkerPlaneCounts(numSats) {
  if (numSats <= 3) return { planes: 1, perPlane: [numSats] };
  const targetP = Math.max(2, Math.round(Math.sqrt(numSats)));
  let bestP = targetP;
  for (let p = targetP; p >= 2; p -= 1) {
    if (numSats % p === 0) {
      bestP = p;
      break;
    }
  }
  const base = Math.floor(numSats / bestP);
  const rem = numSats % bestP;
  const perPlane = [];
  for (let i = 0; i < bestP; i += 1) {
    perPlane.push(base + (i < rem ? 1 : 0));
  }
  return { planes: bestP, perPlane };
}

/**
 * Simulate a deterministic Walker-delta custom LEO swarm with J2 secular propagation,
 * spherical revisit coverage, ground-station contact visibility, and console-ready timeline.
 * @param {object} config
 * @returns {{ sat_specs: object[], timeline: object[], ground_station: object, metrics: object }}
 */
export function simulateCustomSwarm({
  altitudeKm = 550,
  inclinationDeg = 53,
  numSats = 6,
  fovDeg = 20,
  gsLatDeg = 1.35,
  gsLonDeg = 103.82,
  durationHours = 24,
  stepS = 120,
  seed = 42,
} = {}) {
  const altKm = assertFiniteNumber(altitudeKm, "altitudeKm");
  const incDeg = assertFiniteNumber(inclinationDeg, "inclinationDeg");
  const totalSats = Math.round(assertFiniteNumber(numSats, "numSats"));
  const fov = assertFiniteNumber(fovDeg, "fovDeg");
  const gsLat = assertFiniteNumber(gsLatDeg, "gsLatDeg");
  const gsLon = assertFiniteNumber(gsLonDeg, "gsLonDeg");
  const durHours = assertFiniteNumber(durationHours, "durationHours");
  const dtStep = assertFiniteNumber(stepS, "stepS");
  const rngSeed = Math.round(assertFiniteNumber(seed, "seed"));

  if (altKm < 160 || altKm > 36000) throw new Error("altitudeKm must be within [160, 36000]");
  if (incDeg < 0 || incDeg > 180) throw new Error("inclinationDeg must be within [0, 180]");
  if (totalSats < 1 || totalSats > 120) throw new Error("numSats must be within [1, 120]");
  if (fov <= 0 || fov > 150) throw new Error("fovDeg must be within (0, 150]");
  if (gsLat < -90 || gsLat > 90) throw new Error("gsLatDeg must be within [-90, 90]");
  if (gsLon < -180 || gsLon > 180) throw new Error("gsLonDeg must be within [-180, 180]");
  if (durHours <= 0 || durHours > 168) throw new Error("durationHours must be within (0, 168]");
  if (dtStep <= 0) throw new Error("stepS must be positive");

  const rng = mulberry32(rngSeed);
  const aM = RE_EARTH_M + altKm * 1000;
  const nRadS = Math.sqrt(MU_EARTH_M3_S2 / (aM * aM * aM));
  const meanMotionRevDay = (nRadS * 86400) / TWO_PI;
  const periodMin = TWO_PI / nRadS / 60;

  const eta = (fov * 0.5) * DEG_TO_RAD;
  const sinGamma = (aM / RE_EARTH_M) * Math.sin(eta);
  const halfSwathRad =
    sinGamma >= 1
      ? Math.PI / 2 - Math.asin(RE_EARTH_M / aM)
      : Math.asin(sinGamma) - eta;
  const swathKm = (2 * RE_EARTH_M * Math.max(0, halfSwathRad)) / 1000;

  const { planes, perPlane } = buildWalkerPlaneCounts(totalSats);
  const satOmms = [];
  const satSpecs = [];
  let satIdx = 0;
  for (let p = 0; p < planes; p += 1) {
    const count = perPlane[p];
    const raanDeg = (360 * p) / planes;
    for (let s = 0; s < count; s += 1) {
      const mDeg = (((360 * s) / count) + (360 * p) / totalSats) % 360;
      const satId = `SAT-${String(satIdx + 1).padStart(2, "0")}`;
      const isScout = fov >= 25 && satIdx % 3 === 0;
      satOmms.push({
        sat_id: satId,
        MEAN_MOTION: meanMotionRevDay,
        ECCENTRICITY: 0,
        INCLINATION: incDeg,
        RA_OF_ASC_NODE: raanDeg,
        ARG_OF_PERICENTER: 0,
        MEAN_ANOMALY: mDeg,
      });
      satSpecs.push({
        sat_id: satId,
        role: isScout ? "SAR_SCOUT" : "OPTICAL_IMAGER",
        alt_km: Number(altKm.toFixed(1)),
        inc_deg: Number(incDeg.toFixed(1)),
        sensor_fov_deg: Number(fov.toFixed(1)),
        max_off_nadir_deg: Math.min(45, Math.max(20, Number((fov * 0.75).toFixed(1)))),
        max_slew_deg_s: 2.5,
        battery_wh: 120,
        propellant_dv_ms: 15,
        mass_kg: isScout ? 115 : 95,
      });
      satIdx += 1;
    }
  }

  const maxTargetLat = Math.max(5, Math.min(Math.abs(incDeg <= 90 ? incDeg : 180 - incDeg), 45));
  const targetLats = [-maxTargetLat * 0.65, 0, maxTargetLat * 0.65];
  const targets = [];
  for (const lat of targetLats) {
    for (let j = 0; j < 8; j += 1) {
      const lon = -180 + j * 45 + (lat === 0 ? 0 : 11.25);
      const baseCloud = Math.abs(lat) <= 10 ? 0.62 : 0.42;
      const pCloud = Math.max(0.15, Math.min(0.88, baseCloud + (rng() - 0.5) * 0.24));
      targets.push({
        lat,
        lon,
        unit: latLonToUnit(lat, lon),
        pCloud,
        visits: [],
        lastVisitS: -Infinity,
      });
    }
  }

  const groundStation = {
    station_id: "GS-USER",
    name: "User Ground Station",
    lat_deg: gsLat,
    lon_deg: gsLon,
    min_el_deg: 10,
  };
  const gsUp = latLonToUnit(gsLat, gsLon);
  const gsEcef = [gsUp[0] * RE_EARTH_M, gsUp[1] * RE_EARTH_M, gsUp[2] * RE_EARTH_M];

  const durationS = durHours * 3600;
  const epoch0Ms = DEFAULT_EPOCH_MS;
  const gmst0 = gmstFromDate(epoch0Ms);
  const timeline = [];
  const prevUnit = new Array(totalSats).fill(null);

  let gsContactSteps = 0;
  let totalSteps = 0;
  let cumulativeCaptures = 0;
  let usableCaptures = 0;
  let activeConjunctionsTotal = 0;

  const sunDir = vecUnit([Math.cos(0.4), Math.sin(0.4), 0.2]);
  const hitThreshRad = Math.max(halfSwathRad, 0.008);

  for (let t = 0; t <= durationS + 1e-6; t += dtStep) {
    const tClamped = Math.min(durationS, t);
    const gmst = gmst0 + OMEGA_EARTH_RAD_S * tClamped;
    const cosG = Math.cos(gmst);
    const sinG = Math.sin(gmst);

    const frameSats = {};
    const positionsEci = new Array(totalSats);
    const unitsEcef = new Array(totalSats);
    let anyGsContact = false;

    for (let i = 0; i < totalSats; i += 1) {
      const { r_eci_m: r } = keplerToEci(satOmms[i], tClamped);
      positionsEci[i] = r;
      const geo = eciToGeodetic(r, gmst);
      const u = latLonToUnit(geo.lat_deg, geo.lon_deg);
      unitsEcef[i] = u;

      const xE = cosG * r[0] + sinG * r[1];
      const yE = -sinG * r[0] + cosG * r[1];
      const zE = r[2];
      const el = elevationDeg([xE, yE, zE], gsEcef, gsUp);
      if (el >= groundStation.min_el_deg) {
        anyGsContact = true;
      }

      if (prevUnit[i]) {
        for (const tgt of targets) {
          if (tClamped - tgt.lastVisitS < 300) continue;
          const dRad = sphericalMinDistToArcRad(tgt.unit, prevUnit[i], u);
          if (dRad <= hitThreshRad) {
            tgt.visits.push(tClamped);
            tgt.lastVisitS = tClamped;
            cumulativeCaptures += 1;
            if (rng() > tgt.pCloud) usableCaptures += 1;
          }
        }
      }
      prevUnit[i] = u;

      const rNorm = vecNorm(r);
      const rDotSun = vecDot(r, sunDir);
      const perp = Math.sqrt(Math.max(0, rNorm * rNorm - rDotSun * rDotSun));
      const inEclipse = rDotSun < 0 && perp < RE_EARTH_M;
      const sunAngleDeg = Math.acos(Math.max(-1, Math.min(1, rDotSun / rNorm))) * RAD_TO_DEG;

      frameSats[satOmms[i].sat_id] = {
        lat_deg: Number(geo.lat_deg.toFixed(2)),
        lon_deg: Number(geo.lon_deg.toFixed(2)),
        alt_km: Number((geo.alt_m / 1000).toFixed(2)),
        mode: inEclipse ? "NOMINAL" : el >= groundStation.min_el_deg ? "SLEWING" : "NOMINAL",
        soc_pct: Number((inEclipse ? 62 + 12 * Math.sin(tClamped / 1800 + i) : 84 + 8 * Math.cos(tClamped / 1800 + i)).toFixed(1)),
        dv_remaining_ms: 15.0,
        off_nadir_deg: el >= groundStation.min_el_deg ? Number((fov * 0.25).toFixed(1)) : 0,
        sun_angle_deg: Number(sunAngleDeg.toFixed(1)),
        temp_c: Number((inEclipse ? 8.5 : 22.0 + 3.0 * Math.sin(tClamped / 2400 + i)).toFixed(1)),
        min_conjunction_dist_m: 1e9,
        in_eclipse: inEclipse,
        seu_active: false,
      };
    }

    let stepConj = 0;
    for (let i = 0; i < totalSats; i += 1) {
      let minD = 1e9;
      for (let j = 0; j < totalSats; j += 1) {
        if (i === j) continue;
        const d = vecNorm(vecSub(positionsEci[j], positionsEci[i]));
        if (d < minD) minD = d;
      }
      frameSats[satOmms[i].sat_id].min_conjunction_dist_m = Math.round(minD);
      if (minD < 1000) stepConj += 1;
    }
    activeConjunctionsTotal += Math.floor(stepConj / 2);
    if (anyGsContact) gsContactSteps += 1;
    totalSteps += 1;

    timeline.push({
      t_s: Math.round(tClamped),
      epoch_utc: new Date(epoch0Ms + tClamped * 1000).toISOString().replace(".000Z", "Z"),
      sats: frameSats,
      fleet: {
        usable_captures: usableCaptures,
        captures_attempted: cumulativeCaptures,
        wasted_downlink_mb: Math.max(0, cumulativeCaptures - usableCaptures) * 18,
        total_dv_ms: 0,
        invariant_violations: 0,
        active_conjunctions: Math.floor(stepConj / 2),
        active_faults: [],
      },
    });
  }

  const allGapsMin = [];
  let maxGapMin = 0;
  let clearProbSum = 0;
  for (const tgt of targets) {
    const times = [0, ...tgt.visits, durationS];
    for (let i = 1; i < times.length; i += 1) {
      const gapMin = (times[i] - times[i - 1]) / 60;
      allGapsMin.push(gapMin);
      if (gapMin > maxGapMin) maxGapMin = gapMin;
    }
    const attempts = Math.max(1, tgt.visits.length);
    clearProbSum += 1 - Math.pow(tgt.pCloud, Math.min(attempts, 6));
  }

  const gsContactPct = totalSteps > 0 ? (100 * gsContactSteps) / totalSteps : 0;
  const estCloudYieldPct = targets.length > 0 ? (100 * clearProbSum) / targets.length : 0;

  const captureLoad = totalSats * Math.max(0.25, fov / 20);
  const contactRatio = gsContactPct / Math.max(0.5, captureLoad * 3.0);
  let downlinkBottleneck = "LOW";
  if (contactRatio < 0.45 || gsContactPct < 4) downlinkBottleneck = "CRITICAL";
  else if (contactRatio < 0.85 || gsContactPct < 10) downlinkBottleneck = "HIGH";
  else if (contactRatio < 1.5 || gsContactPct < 20) downlinkBottleneck = "MODERATE";

  const shellPeakFactor =
    Math.exp(-Math.pow((altKm - 550) / 140, 2)) +
    0.7 * Math.exp(-Math.pow((altKm - 800) / 160, 2)) +
    0.25;
  const incCrossFactor = 0.25 + 0.75 * Math.sin(incDeg * DEG_TO_RAD);
  const densityFactor = Math.log1p(totalSats * planes * 0.5);
  const conjunctionExposureIdx = Math.min(
    100,
    Number((14 * shellPeakFactor * incCrossFactor * densityFactor + activeConjunctionsTotal * 2).toFixed(2))
  );

  return {
    sat_specs: satSpecs,
    timeline,
    ground_station: groundStation,
    metrics: {
      max_revisit_gap_min: Number(maxGapMin.toFixed(1)),
      median_revisit_min: Number(median(allGapsMin).toFixed(1)),
      gs_contact_pct: Number(gsContactPct.toFixed(2)),
      est_cloud_yield_pct: Number(estCloudYieldPct.toFixed(1)),
      downlink_bottleneck: downlinkBottleneck,
      conjunction_exposure_idx: conjunctionExposureIdx,
      orbital_period_min: Number(periodMin.toFixed(2)),
      swath_km: Number(swathKm.toFixed(1)),
      total_sats: totalSats,
    },
  };
}

const AU_M = 149597870700;
const R_SUN_M = 695700e3;
const C_LIGHT_MS = 299792458;
const RE_EARTH_KM = RE_EARTH_M / 1000;

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function geoAltKm(geo) {
  if (Number.isFinite(Number(geo?.alt_km))) return Number(geo.alt_km);
  if (Number.isFinite(Number(geo?.alt_m))) return Number(geo.alt_m) / 1000;
  return 0;
}

/**
 * Frozen catalog of public reference partner ground stations.
 */
export const REFERENCE_GROUND_STATIONS = Object.freeze([
  Object.freeze({
    station_id: "REF-SVB",
    name: "Svalbard",
    lat_deg: 78.23,
    lon_deg: 15.39,
    min_elevation_deg: 10,
    is_reference: true,
    source: "PARTNER REF",
  }),
  Object.freeze({
    station_id: "REF-PA",
    name: "Punta Arenas",
    lat_deg: -53.04,
    lon_deg: -70.85,
    min_elevation_deg: 10,
    is_reference: true,
    source: "PARTNER REF",
  }),
  Object.freeze({
    station_id: "REF-AWA",
    name: "Awarua",
    lat_deg: -46.53,
    lon_deg: 168.38,
    min_elevation_deg: 10,
    is_reference: true,
    source: "PARTNER REF",
  }),
  Object.freeze({
    station_id: "REF-ASP",
    name: "Alice Springs",
    lat_deg: -23.76,
    lon_deg: 133.88,
    min_elevation_deg: 10,
    is_reference: true,
    source: "PARTNER REF",
  }),
]);

/**
 * Compute low-precision solar ECI unit vector (~0.01 deg accuracy, Meeus).
 * @param {Date|string|number} dateInput
 * @returns {{ x: number, y: number, z: number, ra_rad: number, dec_rad: number, distance_m: number }}
 */
export function sunVectorEci(dateInput) {
  const ms = parseEpochMs(dateInput);
  const jd = ms / 86400000 + 2440587.5;
  const t = (jd - 2451545.0) / 36525.0;

  const meanLonDeg = 280.46646 + 36000.76983 * t + 0.0003032 * t * t;
  const meanAnomRad = (357.52911 + 35999.05029 * t - 0.0001537 * t * t) * DEG_TO_RAD;
  const ecc = 0.016708634 - 0.000042037 * t - 0.0000001267 * t * t;

  const eqCenterDeg =
    (1.914602 - 0.004817 * t - 0.000014 * t * t) * Math.sin(meanAnomRad) +
    (0.019993 - 0.000101 * t) * Math.sin(2 * meanAnomRad) +
    0.000289 * Math.sin(3 * meanAnomRad);

  const trueLonDeg = meanLonDeg + eqCenterDeg;
  const trueAnomRad = meanAnomRad + eqCenterDeg * DEG_TO_RAD;
  const rAu = (1.000001018 * (1 - ecc * ecc)) / (1 + ecc * Math.cos(trueAnomRad));

  const omegaDeg = 125.04 - 1934.136 * t;
  const lambdaRad = (trueLonDeg - 0.00569 - 0.00478 * Math.sin(omegaDeg * DEG_TO_RAD)) * DEG_TO_RAD;
  const obliquityRad =
    (23.43929111 - (46.815 * t + 0.00059 * t * t - 0.001813 * t * t * t) / 3600) * DEG_TO_RAD;

  const sinLam = Math.sin(lambdaRad);
  const [x, y, z] = vecUnit([
    Math.cos(lambdaRad),
    Math.cos(obliquityRad) * sinLam,
    Math.sin(obliquityRad) * sinLam,
  ]);

  return {
    x,
    y,
    z,
    ra_rad: wrapTwoPi(Math.atan2(y, x)),
    dec_rad: Math.asin(clamp(z, -1, 1)),
    distance_m: rAu * AU_M,
  };
}

/**
 * Compute the subsolar geocentric point at the given UTC timestamp.
 * @param {Date|string|number} dateInput
 * @returns {{ lat_deg: number, lon_deg: number, sun_eci: { x: number, y: number, z: number, ra_rad: number, dec_rad: number, distance_m: number } }}
 */
export function subsolarPoint(dateInput) {
  const sunEci = sunVectorEci(dateInput);
  const gmstRad = gmstFromDate(dateInput);
  return {
    lat_deg: sunEci.dec_rad * RAD_TO_DEG,
    lon_deg: wrapLonDeg((sunEci.ra_rad - gmstRad) * RAD_TO_DEG),
    sun_eci: sunEci,
  };
}

/**
 * Compute [lon_deg, lat_deg] pairs tracing the solar terminator great circle.
 * @param {Date|string|number} dateInput
 * @param {number} [numPoints=180]
 * @returns {Array<[number, number]>}
 */
export function computeTerminatorRing(dateInput, numPoints = 180) {
  const count = Math.max(3, Math.round(assertFiniteNumber(numPoints, "numPoints")));
  const sunEci = sunVectorEci(dateInput);
  const gmst = gmstFromDate(dateInput);
  const cosG = Math.cos(gmst);
  const sinG = Math.sin(gmst);

  const sunEcef = vecUnit([
    cosG * sunEci.x + sinG * sunEci.y,
    -sinG * sunEci.x + cosG * sunEci.y,
    sunEci.z,
  ]);

  const ref = Math.abs(sunEcef[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = vecUnit(vecCross(ref, sunEcef));
  const v = vecUnit(vecCross(sunEcef, u));

  const ring = [];
  for (let i = 0; i < count; i += 1) {
    const theta = (i / count) * TWO_PI;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    const px = u[0] * ct + v[0] * st;
    const py = u[1] * ct + v[1] * st;
    const pz = u[2] * ct + v[2] * st;
    const latDeg = Math.asin(clamp(pz, -1, 1)) * RAD_TO_DEG;
    const lonDeg = wrapLonDeg(Math.atan2(py, px) * RAD_TO_DEG);
    ring.push([lonDeg, latDeg]);
  }
  return ring;
}

/**
 * Conical Earth umbra/penumbra shadow test for a spacecraft position in ECI (m).
 * @param {number[]} rEciM
 * @param {{ x: number, y: number, z: number, distance_m?: number }|number[]} sunVecEci
 * @returns {{ state: "LIT"|"PENUMBRA"|"UMBRA", factor: number, angle_deg: number }}
 */
export function earthShadowFactor(rEciM, sunVecEci) {
  const r = assertFiniteVec3(rEciM, "rEciM");
  const sArr = Array.isArray(sunVecEci)
    ? assertFiniteVec3(sunVecEci, "sunVecEci")
    : assertFiniteVec3([sunVecEci?.x, sunVecEci?.y, sunVecEci?.z], "sunVecEci");
  const sUnit = vecUnit(sArr);
  const dSun = Number.isFinite(Number(sunVecEci?.distance_m)) && Number(sunVecEci.distance_m) > 0
    ? Number(sunVecEci.distance_m)
    : AU_M;

  const rMag = vecNorm(r);
  if (rMag < 1e-6) {
    return { state: "UMBRA", factor: 0, angle_deg: 180 };
  }

  const rDotS = vecDot(r, sUnit);
  const angleDeg = Math.acos(clamp(rDotS / rMag, -1, 1)) * RAD_TO_DEG;

  const satToSun = [
    dSun * sUnit[0] - r[0],
    dSun * sUnit[1] - r[1],
    dSun * sUnit[2] - r[2],
  ];
  const dSatSun = vecNorm(satToSun);
  const sunAppRad = Math.asin(clamp(R_SUN_M / dSatSun, 0, 1));
  const earthAppRad = Math.asin(clamp(RE_EARTH_M / rMag, 0, 1));

  const satToEarthUnit = [-r[0] / rMag, -r[1] / rMag, -r[2] / rMag];
  const satToSunUnit = vecUnit(satToSun);
  const sep = Math.acos(clamp(vecDot(satToEarthUnit, satToSunUnit), -1, 1));

  if (sunAppRad + earthAppRad <= sep) {
    return { state: "LIT", factor: 1, angle_deg: angleDeg };
  }
  if (earthAppRad > sunAppRad && sep <= earthAppRad - sunAppRad) {
    return { state: "UMBRA", factor: 0, angle_deg: angleDeg };
  }

  let occArea;
  if (sep <= Math.abs(sunAppRad - earthAppRad)) {
    occArea = Math.PI * earthAppRad * earthAppRad;
  } else {
    const x = (sep * sep + sunAppRad * sunAppRad - earthAppRad * earthAppRad) / (2 * sep);
    const y = Math.sqrt(Math.max(0, sunAppRad * sunAppRad - x * x));
    occArea =
      sunAppRad * sunAppRad * Math.acos(clamp(x / sunAppRad, -1, 1)) +
      earthAppRad * earthAppRad * Math.acos(clamp((sep - x) / earthAppRad, -1, 1)) -
      sep * y;
  }

  const factor = clamp(1 - occArea / (Math.PI * sunAppRad * sunAppRad), 0, 1);
  return { state: "PENUMBRA", factor, angle_deg: angleDeg };
}

/**
 * Estimate solar array electrical input power (W) from satellite state and shadow factor.
 * @param {object} satState
 * @param {{ state?: string, factor?: number }|null} [shadowState]
 * @param {number} [maxSolarW=180]
 * @returns {number}
 */
export function estSolarInputW(satState, shadowState = null, maxSolarW = 180) {
  if (satState?.in_eclipse || shadowState?.state === "UMBRA") {
    return 0;
  }
  const maxW = Number.isFinite(Number(maxSolarW)) ? Math.max(0, Number(maxSolarW)) : 180;
  const rawFactor = Number(shadowState?.factor);
  const shadowFactor = Number.isFinite(rawFactor) ? clamp(rawFactor, 0, 1) : 1;
  if (shadowFactor <= 0 || maxW <= 0) return 0;

  const sunAngle = Number(satState?.sun_angle_deg);
  const cosFactor = Number.isFinite(sunAngle)
    ? 0.65 + 0.35 * Math.cos(sunAngle * DEG_TO_RAD)
    : 1;

  return Math.max(0, Math.round(maxW * shadowFactor * cosFactor));
}

/**
 * Estimate optical nadir Ground Sample Distance (m) from altitude and FOV or IFOV.
 * @param {number} altKm
 * @param {number|null} [fovDeg=null]
 * @param {number} [pixelsAcross=4096]
 * @param {number} [ifovRad=1.545e-6]
 * @returns {number}
 */
export function estOpticalGsdM(altKm, fovDeg = null, pixelsAcross = 4096, ifovRad = 1.545e-6) {
  const alt = Math.max(0, assertFiniteNumber(altKm, "altKm"));
  if (fovDeg !== null && fovDeg !== undefined) {
    const fov = assertFiniteNumber(fovDeg, "fovDeg");
    const px = assertFiniteNumber(pixelsAcross, "pixelsAcross");
    if (fov <= 0 || px <= 0) throw new Error("fovDeg and pixelsAcross must be positive");
    const gsd = (2 * alt * 1000 * Math.tan((fov * 0.5) * DEG_TO_RAD)) / px;
    return Number(gsd.toFixed(2));
  }
  const ifov = assertFiniteNumber(ifovRad, "ifovRad");
  if (ifov <= 0) throw new Error("ifovRad must be positive");
  return Number((alt * 1000 * ifov).toFixed(2));
}

/**
 * Convert WGS84 geodetic coordinates to ECEF position vector (m).
 * @param {number} latDeg
 * @param {number} lonDeg
 * @param {number} [altKm=0]
 * @returns {number[]}
 */
export function geodeticToEcefM(latDeg, lonDeg, altKm = 0) {
  const lat = assertFiniteNumber(latDeg, "latDeg") * DEG_TO_RAD;
  const lon = assertFiniteNumber(lonDeg, "lonDeg") * DEG_TO_RAD;
  const altM = assertFiniteNumber(altKm, "altKm") * 1000;
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const n = RE_EARTH_M / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat);
  return [
    (n + altM) * cosLat * Math.cos(lon),
    (n + altM) * cosLat * Math.sin(lon),
    (n * (1 - WGS84_E2) + altM) * sinLat,
  ];
}

/**
 * Compute ground-station RF link geometry, Doppler shift, and modeled X-band downlink rate.
 * @param {{ lat_deg: number, lon_deg: number, alt_km?: number, alt_m?: number }} satGeo
 * @param {{ lat_deg: number, lon_deg: number, alt_km?: number, alt_m?: number, min_elevation_deg?: number, min_el_deg?: number }} gsGeo
 * @param {{ freqGhz?: number, satVelEcefMs?: number[]|null, prevSatGeo?: object|null, dtS?: number }} [options]
 * @returns {{ slant_range_km: number, elevation_deg: number, azimuth_deg: number, in_view: boolean, range_rate_ms: number, doppler_khz: number, downlink_mbps: number }}
 */
export function linkGeometry(
  satGeo,
  gsGeo,
  { freqGhz = 8.2, satVelEcefMs = null, prevSatGeo = null, dtS = 1 } = {}
) {
  const freq = assertFiniteNumber(freqGhz, "freqGhz");
  const satEcef = geodeticToEcefM(satGeo.lat_deg, satGeo.lon_deg, geoAltKm(satGeo));
  const gsLatDeg = assertFiniteNumber(gsGeo.lat_deg, "gsGeo.lat_deg");
  const gsLonDeg = assertFiniteNumber(gsGeo.lon_deg, "gsGeo.lon_deg");
  const gsEcef = geodeticToEcefM(gsLatDeg, gsLonDeg, geoAltKm(gsGeo));

  const rel = vecSub(satEcef, gsEcef);
  const slantM = vecNorm(rel);
  const slantRangeKm = slantM / 1000;

  const gsLat = gsLatDeg * DEG_TO_RAD;
  const gsLon = gsLonDeg * DEG_TO_RAD;
  const sinLat = Math.sin(gsLat);
  const cosLat = Math.cos(gsLat);
  const sinLon = Math.sin(gsLon);
  const cosLon = Math.cos(gsLon);

  const east = [-sinLon, cosLon, 0];
  const north = [-sinLat * cosLon, -sinLat * sinLon, cosLat];
  const up = [cosLat * cosLon, cosLat * sinLon, sinLat];

  const e = vecDot(rel, east);
  const n = vecDot(rel, north);
  const u = vecDot(rel, up);

  const elDeg = slantM > 1e-6 ? Math.asin(clamp(u / slantM, -1, 1)) * RAD_TO_DEG : 90;
  const azDeg = (Math.atan2(e, n) * RAD_TO_DEG + 360) % 360;

  const minEl = Number.isFinite(Number(gsGeo?.min_elevation_deg))
    ? Number(gsGeo.min_elevation_deg)
    : Number.isFinite(Number(gsGeo?.min_el_deg))
      ? Number(gsGeo.min_el_deg)
      : 10;
  const inView = elDeg >= minEl;

  let rangeRateMs = 0;
  if (Array.isArray(satVelEcefMs)) {
    const vEcef = assertFiniteVec3(satVelEcefMs, "satVelEcefMs");
    rangeRateMs = slantM > 1e-6 ? vecDot(rel, vEcef) / slantM : 0;
  } else if (prevSatGeo && Number.isFinite(Number(dtS)) && Number(dtS) > 0) {
    const prevEcef = geodeticToEcefM(
      prevSatGeo.lat_deg,
      prevSatGeo.lon_deg,
      geoAltKm(prevSatGeo)
    );
    const prevSlantM = vecNorm(vecSub(prevEcef, gsEcef));
    rangeRateMs = (slantM - prevSlantM) / Number(dtS);
  }

  const dopplerKhz = -(rangeRateMs / C_LIGHT_MS) * freq * 1e6 + 0;

  let downlinkMbps = 0;
  if (inView) {
    const elRad = clamp(elDeg, 0, 90) * DEG_TO_RAD;
    const sinEl = Math.sin(elRad);
    const cosEl = Math.cos(elRad);
    const refAltKm = 550;
    const refSlantKm =
      Math.sqrt(
        Math.max(
          0,
          (RE_EARTH_KM + refAltKm) * (RE_EARTH_KM + refAltKm) -
            RE_EARTH_KM * RE_EARTH_KM * cosEl * cosEl
        )
      ) -
      RE_EARTH_KM * sinEl;
    const rangeFactor = Math.pow(refSlantKm / Math.max(1, slantRangeKm), 2);
    const baseRate =
      elDeg < 10
        ? 45 * Math.max(0, elDeg / 10)
        : 45 + 275 * ((Math.min(90, elDeg) - 10) / 80);
    downlinkMbps = clamp(Number((baseRate * rangeFactor).toFixed(2)), 0, 350);
  }

  return {
    slant_range_km: slantRangeKm,
    elevation_deg: elDeg,
    azimuth_deg: azDeg,
    in_view: inView,
    range_rate_ms: rangeRateMs,
    doppler_khz: dopplerKhz,
    downlink_mbps: downlinkMbps,
  };
}

/**
 * Derive sorted AOS, ECLIPSE, and CUE timeline windows from a mission bundle.
 * @param {object} bundle
 * @param {object[]} [referenceStations=[]]
 * @returns {Array<object>}
 */
export function computeTimelineWindows(bundle, referenceStations = []) {
  if (!bundle || typeof bundle !== "object") return [];

  const stations = [];
  const seenStations = new Set();
  const bundleStations = Array.isArray(bundle.ground_stations)
    ? bundle.ground_stations
    : bundle.ground_station
      ? [bundle.ground_station]
      : [];
  for (const gs of [...bundleStations, ...(Array.isArray(referenceStations) ? referenceStations : [])]) {
    if (!gs || typeof gs !== "object") continue;
    const stationId = String(gs.station_id ?? gs.name ?? "GS");
    if (seenStations.has(stationId)) continue;
    seenStations.add(stationId);
    stations.push({ ...gs, station_id: stationId });
  }

  const timeline = Array.isArray(bundle.timeline)
    ? [...bundle.timeline].sort((a, b) => Number(a?.t_s ?? 0) - Number(b?.t_s ?? 0))
    : [];

  const windows = [];
  const activeAos = new Map();
  const activeEclipse = new Map();

  for (const frame of timeline) {
    const tS = Number(frame?.t_s);
    if (!Number.isFinite(tS) || !frame?.sats || typeof frame.sats !== "object") continue;

    for (const [satId, st] of Object.entries(frame.sats)) {
      if (!st || typeof st !== "object") continue;

      if (st.in_eclipse === true) {
        const cur = activeEclipse.get(satId);
        if (cur) {
          cur.end_s = tS;
        } else {
          activeEclipse.set(satId, {
            kind: "ECLIPSE",
            sat_id: satId,
            label: "ECLIPSE",
            start_s: tS,
            end_s: tS,
          });
        }
      } else if (activeEclipse.has(satId)) {
        windows.push(activeEclipse.get(satId));
        activeEclipse.delete(satId);
      }

      if (Number.isFinite(Number(st.lat_deg)) && Number.isFinite(Number(st.lon_deg))) {
        for (const gs of stations) {
          const key = `${satId}::${gs.station_id}`;
          const link = linkGeometry(st, gs);
          if (link.in_view) {
            const elev = Number(link.elevation_deg.toFixed(2));
            const cur = activeAos.get(key);
            if (cur) {
              cur.end_s = tS;
              if (elev > cur.max_elev_deg) cur.max_elev_deg = elev;
            } else {
              activeAos.set(key, {
                kind: "AOS",
                sat_id: satId,
                station_id: gs.station_id,
                label: `${gs.name || gs.station_id} AOS`,
                start_s: tS,
                end_s: tS,
                is_reference: Boolean(gs.is_reference),
                max_elev_deg: elev,
              });
            }
          } else if (activeAos.has(key)) {
            windows.push(activeAos.get(key));
            activeAos.delete(key);
          }
        }
      }
    }
  }

  for (const win of activeEclipse.values()) windows.push(win);
  for (const win of activeAos.values()) windows.push(win);

  const cues = Array.isArray(bundle.cues) ? bundle.cues : [];
  for (const cue of cues) {
    const tS = Number(cue?.t_s);
    if (!Number.isFinite(tS)) continue;
    windows.push({
      kind: "CUE",
      sat_id: cue.source_sat_id ?? null,
      label: "256B CUE",
      start_s: tS,
      end_s: tS + 60,
      cue_id: cue.cue_id ?? null,
      targets: Array.isArray(cue.target_sat_ids) ? [...cue.target_sat_ids] : [],
    });
  }

  windows.sort((a, b) => {
    if (a.start_s !== b.start_s) return a.start_s - b.start_s;
    if (a.end_s !== b.end_s) return a.end_s - b.end_s;
    if (a.kind !== b.kind) return String(a.kind).localeCompare(String(b.kind));
    return String(a.sat_id ?? "").localeCompare(String(b.sat_id ?? ""));
  });

  return windows;
}
