import {
  MU_EARTH_M3_S2,
  eciToGeodetic,
  eciToRtnBasis,
  gmstFromDate,
  propagateRk4J2,
  rtnCovToEci,
} from "./astro.js";

const TWO_PI = 2 * Math.PI;
const DEFAULT_HBR_M = 20.0;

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

function vecAdd(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function vecNorm(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function vecUnit(a, fallback = [1, 0, 0]) {
  const m = vecNorm(a);
  if (!Number.isFinite(m) || m < 1e-12) return [...fallback];
  return [a[0] / m, a[1] / m, a[2] / m];
}

function eig2x2Sym(cov2) {
  const a = cov2[0][0];
  const b = 0.5 * (cov2[0][1] + cov2[1][0]);
  const d = cov2[1][1];
  const trace = a + d;
  const diff = a - d;
  const disc = Math.sqrt(Math.max(0, diff * diff + 4 * b * b));
  const lam1 = 0.5 * (trace + disc);
  const lam2 = 0.5 * (trace - disc);

  let v1;
  if (Math.abs(b) > 1e-18) {
    const raw = [lam1 - d, b];
    const m = Math.hypot(raw[0], raw[1]);
    v1 = [raw[0] / m, raw[1] / m];
  } else if (a >= d) {
    v1 = [1, 0];
  } else {
    v1 = [0, 1];
  }
  const v2 = [-v1[1], v1[0]];
  return { eigvals: [lam1, lam2], eigvecs: [v1, v2] };
}

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

function gaussLegendreNodesWeights(n) {
  const nodes = new Array(n);
  const weights = new Array(n);
  const m = Math.floor((n + 1) / 2);
  for (let i = 0; i < m; i += 1) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5));
    let pp = 0;
    for (let iter = 0; iter < 50; iter += 1) {
      let p1 = 1;
      let p2 = 0;
      for (let j = 1; j <= n; j += 1) {
        const p3 = p2;
        p2 = p1;
        p1 = ((2 * j - 1) * z * p2 - (j - 1) * p3) / j;
      }
      pp = (n * (z * p1 - p2)) / (z * z - 1);
      const zPrev = z;
      z = zPrev - p1 / pp;
      if (Math.abs(z - zPrev) < 1e-15) break;
    }
    nodes[i] = -z;
    nodes[n - 1 - i] = z;
    const w = 2 / ((1 - z * z) * pp * pp);
    weights[i] = w;
    weights[n - 1 - i] = w;
  }
  return { nodes, weights };
}

const GL32 = gaussLegendreNodesWeights(32);

function logGamma(z) {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  let x = c[0];
  const zm = z - 1;
  for (let i = 1; i < c.length; i += 1) {
    x += c[i] / (zm + i);
  }
  const t = zm + 7.5;
  return 0.5 * Math.log(TWO_PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

function regularizedGammaP(a, x) {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a;
    let del = 1 / a;
    let sum = del;
    for (let n = 1; n <= 200; n += 1) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
    }
    return Math.max(0, Math.min(1, sum * Math.exp(-x + a * Math.log(x) - logGamma(a))));
  }
  let b = x + 1 - a;
  let c = 1 / 1e-30;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 200; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-30) d = 1e-30;
    c = b + an / c;
    if (Math.abs(c) < 1e-30) c = 1e-30;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
  return Math.max(0, Math.min(1, 1 - q));
}

function prob1dChord(xm, zm, sigma1, hbrM) {
  if (Math.abs(zm) > hbrM) return 0;
  const halfChord = Math.sqrt(Math.max(0, hbrM * hbrM - zm * zm));
  const lo = (xm - halfChord) / (sigma1 * Math.SQRT2);
  const hi = (xm + halfChord) / (sigma1 * Math.SQRT2);
  return Math.max(0, Math.min(1, 0.5 * (erf(hi) - erf(lo))));
}

/**
 * Project an encounter into the encounter B-plane.
 * Convention: uS = v_rel / |v_rel| (with v_rel = v2 - v1), uT is r_rel = r2 - r1 projected
 * orthogonal to uS (falling back to (r1 x v1) projected orthogonal to uS if degenerate),
 * and uN = uS x uT completes the right-handed orthonormal encounter triad.
 * @param {object} encounter
 * @returns {object}
 */
export function projectToBPlane(encounter) {
  if (!encounter || !encounter.obj1 || !encounter.obj2) {
    throw new Error("Encounter must contain obj1 and obj2");
  }
  const r1 = encounter.obj1.r_eci_m;
  const v1 = encounter.obj1.v_eci_ms;
  const r2 = encounter.obj2.r_eci_m;
  const v2 = encounter.obj2.v_eci_ms;

  const rRel = vecSub(r2, r1);
  const vRel = vecSub(v2, v1);
  const missM = vecNorm(rRel);
  const vRelMag = vecNorm(vRel);
  if (!Number.isFinite(vRelMag) || vRelMag < 1e-6) {
    throw new Error("Relative velocity magnitude must be non-zero to construct the B-plane");
  }

  const uS = [vRel[0] / vRelMag, vRel[1] / vRelMag, vRel[2] / vRelMag];
  const rAlongS = vecDot(rRel, uS);
  const rPerp = [rRel[0] - rAlongS * uS[0], rRel[1] - rAlongS * uS[1], rRel[2] - rAlongS * uS[2]];
  let uT;
  if (vecNorm(rPerp) > 1e-6) {
    uT = vecUnit(rPerp);
  } else {
    const h1 = vecCross(r1, v1);
    const hAlongS = vecDot(h1, uS);
    const hPerp = [h1[0] - hAlongS * uS[0], h1[1] - hAlongS * uS[1], h1[2] - hAlongS * uS[2]];
    if (vecNorm(hPerp) > 1e-6) {
      uT = vecUnit(hPerp);
    } else {
      const ref = Math.abs(uS[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      uT = vecUnit(vecCross(uS, ref));
    }
  }
  const uN = vecUnit(vecCross(uS, uT));

  const c1 = rtnCovToEci(encounter.obj1.cov_rtn_m2, r1, v1);
  const c2 = rtnCovToEci(encounter.obj2.cov_rtn_m2, r2, v2);
  const cComb = [
    [c1[0][0] + c2[0][0], c1[0][1] + c2[0][1], c1[0][2] + c2[0][2]],
    [c1[1][0] + c2[1][0], c1[1][1] + c2[1][1], c1[1][2] + c2[1][2]],
    [c1[2][0] + c2[2][0], c1[2][1] + c2[2][1], c1[2][2] + c2[2][2]],
  ];

  const matVec = (m, x) => [
    m[0][0] * x[0] + m[0][1] * x[1] + m[0][2] * x[2],
    m[1][0] * x[0] + m[1][1] * x[1] + m[1][2] * x[2],
    m[2][0] * x[0] + m[2][1] * x[1] + m[2][2] * x[2],
  ];
  const cuT = matVec(cComb, uT);
  const cuN = matVec(cComb, uN);
  const sxx = vecDot(uT, cuT);
  const sxz = 0.5 * (vecDot(uT, cuN) + vecDot(uN, cuT));
  const szz = vecDot(uN, cuN);
  const covBplane = [
    [sxx, sxz],
    [sxz, szz],
  ];

  const { eigvals, eigvecs } = eig2x2Sym(covBplane);
  const sigma1 = Math.sqrt(Math.max(0, eigvals[0]));
  const sigma2 = Math.sqrt(Math.max(0, eigvals[1]));
  const thetaRad = Math.atan2(eigvecs[0][1], eigvecs[0][0]);
  const hbrM =
    Number.isFinite(Number(encounter.hbr_m)) && Number(encounter.hbr_m) > 0
      ? Number(encounter.hbr_m)
      : DEFAULT_HBR_M;

  return {
    miss_bplane_m: [vecDot(rRel, uT), vecDot(rRel, uN)],
    miss_m: missM,
    cov_bplane_m2: covBplane,
    eigvals_m2: eigvals,
    eigvecs,
    sigma1_m: sigma1,
    sigma2_m: sigma2,
    theta_rad: thetaRad,
    hbr_m: hbrM,
    uS,
    uT,
    uN,
    r_rel_m: rRel,
    v_rel_ms: vRel,
    frame_convention: "uS=unit(v2-v1), uT=unit(perp(r2-r1, uS)), uN=uS x uT",
  };
}

/**
 * Deterministic 2D Foster probability of collision via composite Gauss-Legendre / polar quadrature.
 * @param {number} xi
 * @param {number} zeta
 * @param {number[][]} cov2
 * @param {number} hbrM
 * @returns {number}
 */
export function fosterPc2d(xi, zeta, cov2, hbrM) {
  if (!Number.isFinite(xi) || !Number.isFinite(zeta) || !Number.isFinite(hbrM)) {
    throw new Error("xi, zeta, and hbrM must be finite");
  }
  if (hbrM <= 0) return 0;
  const { eigvals, eigvecs } = eig2x2Sym(cov2);
  const lam1 = Math.max(0, eigvals[0]);
  const lam2 = Math.max(0, eigvals[1]);
  const xm = xi * eigvecs[0][0] + zeta * eigvecs[0][1];
  const zm = xi * eigvecs[1][0] + zeta * eigvecs[1][1];

  if (lam1 <= 1e-18) {
    return xm * xm + zm * zm <= hbrM * hbrM ? 1 : 0;
  }
  const s1 = Math.sqrt(lam1);
  if (lam2 <= 1e-18) {
    return prob1dChord(xm, zm, s1, hbrM);
  }
  const s2 = Math.sqrt(lam2);

  if (hbrM / s2 > 4.0) {
    const xLo = Math.max(-hbrM, -xm - 7 * s1);
    const xHi = Math.min(hbrM, -xm + 7 * s1);
    if (xLo >= xHi) return 0;
    const xMid = 0.5 * (xLo + xHi);
    const xHalf = 0.5 * (xHi - xLo);
    const invS1 = 1 / s1;
    const invS2Sqrt2 = 1 / (s2 * Math.SQRT2);
    const normX = 1 / (Math.sqrt(TWO_PI) * s1);
    let sum = 0;
    for (let i = 0; i < GL32.nodes.length; i += 1) {
      const dx = xMid + xHalf * GL32.nodes[i];
      const ySpan = Math.sqrt(Math.max(0, hbrM * hbrM - dx * dx));
      const pY = 0.5 * (erf((zm + ySpan) * invS2Sqrt2) - erf((zm - ySpan) * invS2Sqrt2));
      const ux = (xm + dx) * invS1;
      sum += GL32.weights[i] * normX * Math.exp(-0.5 * ux * ux) * pY;
    }
    return Math.max(0, Math.min(1, xHalf * sum));
  }

  const inv2Var1 = 0.5 / lam1;
  const inv2Var2 = 0.5 / lam2;
  const prefactor = 1 / (TWO_PI * s1 * s2);
  const nTheta = 96;
  const dTheta = TWO_PI / nTheta;
  const cosT = new Array(nTheta);
  const sinT = new Array(nTheta);
  for (let j = 0; j < nTheta; j += 1) {
    const th = j * dTheta;
    cosT[j] = Math.cos(th);
    sinT[j] = Math.sin(th);
  }

  const rHalf = 0.5 * hbrM;
  let total = 0;
  for (let i = 0; i < GL32.nodes.length; i += 1) {
    const r = rHalf * (GL32.nodes[i] + 1);
    let inner = 0;
    for (let j = 0; j < nTheta; j += 1) {
      const px = xm + r * cosT[j];
      const pz = zm + r * sinT[j];
      const expo = -(px * px * inv2Var1 + pz * pz * inv2Var2);
      if (expo > -700) inner += Math.exp(expo);
    }
    total += GL32.weights[i] * r * inner;
  }
  const pc = rHalf * dTheta * prefactor * total;
  return Math.max(0, Math.min(1, pc));
}

/**
 * Analytical Chan equivalent-area probability of collision using the non-central chi-square series.
 * @param {number} xi
 * @param {number} zeta
 * @param {number[][]} cov2
 * @param {number} hbrM
 * @returns {number}
 */
export function chanPc(xi, zeta, cov2, hbrM) {
  if (!Number.isFinite(xi) || !Number.isFinite(zeta) || !Number.isFinite(hbrM)) {
    throw new Error("xi, zeta, and hbrM must be finite");
  }
  if (hbrM <= 0) return 0;
  const { eigvals, eigvecs } = eig2x2Sym(cov2);
  const lam1 = Math.max(0, eigvals[0]);
  const lam2 = Math.max(0, eigvals[1]);
  const xm = xi * eigvecs[0][0] + zeta * eigvecs[0][1];
  const zm = xi * eigvecs[1][0] + zeta * eigvecs[1][1];

  if (lam1 <= 1e-18) {
    return xm * xm + zm * zm <= hbrM * hbrM ? 1 : 0;
  }
  const s1 = Math.sqrt(lam1);
  if (lam2 <= 1e-18) {
    return prob1dChord(xm, zm, s1, hbrM);
  }
  const s2 = Math.sqrt(lam2);

  const u = (hbrM * hbrM) / (s1 * s2);
  const v = (xm * xm) / lam1 + (zm * zm) / lam2;
  const halfU = 0.5 * u;
  const halfV = 0.5 * v;

  if (halfV === 0) {
    return Math.max(0, Math.min(1, 1 - Math.exp(-halfU)));
  }

  const mCenter = Math.floor(halfV);
  const logHalfV = Math.log(halfV);
  const computePoisson = (m) => Math.exp(m * logHalfV - halfV - logGamma(m + 1));

  if (halfV > 250) {
    const spread = Math.max(40, Math.ceil(9 * Math.sqrt(halfV)));
    const mStart = Math.max(0, mCenter - spread);
    const mEnd = mCenter + spread;
    let total = 0;
    for (let m = mStart; m <= mEnd; m += 1) {
      const w = computePoisson(m);
      if (w < 1e-18) continue;
      total += w * regularizedGammaP(m + 1, halfU);
    }
    return Math.max(0, Math.min(1, total));
  }

  const maxTerms = Math.max(120, Math.ceil(halfV + 12 * Math.sqrt(Math.max(1, halfV)) + 30));
  let pWeight = Math.exp(-halfV);
  let total = 0;
  for (let m = 0; m <= maxTerms; m += 1) {
    if (m > 0) pWeight *= halfV / m;
    if (pWeight > 1e-22) {
      total += pWeight * regularizedGammaP(m + 1, halfU);
    } else if (m > mCenter) {
      break;
    }
  }
  return Math.max(0, Math.min(1, total));
}

function hcwPhiRv(n, tau) {
  const nt = n * tau;
  const s = Math.sin(nt);
  const c = Math.cos(nt);
  return [
    [s / n, (2 * (1 - c)) / n, 0],
    [(-2 * (1 - c)) / n, (4 * s - 3 * nt) / n, 0],
    [0, 0, s / n],
  ];
}

function buildSensitivityMatrix(bplane, obj1, n, tau) {
  const { rHat, tHat, nHat } = eciToRtnBasis(obj1.r_eci_m, obj1.v_eci_ms);
  const phi = hcwPhiRv(n, tau);
  const q = [
    [rHat[0], tHat[0], nHat[0]],
    [rHat[1], tHat[1], nHat[1]],
    [rHat[2], tHat[2], nHat[2]],
  ];
  const b = [
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let col = 0; col < 3; col += 1) {
    const dEci = [
      -(q[0][0] * phi[0][col] + q[0][1] * phi[1][col] + q[0][2] * phi[2][col]),
      -(q[1][0] * phi[0][col] + q[1][1] * phi[1][col] + q[1][2] * phi[2][col]),
      -(q[2][0] * phi[0][col] + q[2][1] * phi[1][col] + q[2][2] * phi[2][col]),
    ];
    b[0][col] = vecDot(bplane.uT, dEci);
    b[1][col] = vecDot(bplane.uN, dEci);
  }
  return b;
}

function minNormDvForShift(b, dXi, dZeta) {
  const a00 = b[0][0] * b[0][0] + b[0][1] * b[0][1] + b[0][2] * b[0][2];
  const a01 = b[0][0] * b[1][0] + b[0][1] * b[1][1] + b[0][2] * b[1][2];
  const a11 = b[1][0] * b[1][0] + b[1][1] * b[1][1] + b[1][2] * b[1][2];
  const det = a00 * a11 - a01 * a01;
  const scale = Math.max(a00, a11, 1e-12);
  if (det <= 1e-10 * scale * scale) {
    return null;
  }
  const y0 = (a11 * dXi - a01 * dZeta) / det;
  const y1 = (-a01 * dXi + a00 * dZeta) / det;
  return [
    b[0][0] * y0 + b[1][0] * y1,
    b[0][1] * y0 + b[1][1] * y1,
    b[0][2] * y0 + b[1][2] * y1,
  ];
}

function findBoundaryRadius(dirX, dirZ, covScaled, hbrM, targetPc, minMissM) {
  let lo = Math.max(0, minMissM);
  if (fosterPc2d(lo * dirX, lo * dirZ, covScaled, hbrM) <= targetPc) {
    return lo;
  }
  const { eigvals } = eig2x2Sym(covScaled);
  let hi = Math.max(lo * 1.5, hbrM + 4 * Math.sqrt(Math.max(1, eigvals[0])));
  for (let i = 0; i < 20; i += 1) {
    if (fosterPc2d(hi * dirX, hi * dirZ, covScaled, hbrM) <= targetPc) break;
    hi *= 1.6;
  }
  for (let i = 0; i < 42; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (fosterPc2d(mid * dirX, mid * dirZ, covScaled, hbrM) <= targetPc) hi = mid;
    else lo = mid;
    if (hi - lo < 0.05) break;
  }
  return hi;
}

function solveRank1Fallback(b, b0, covScaled, hbrM, targetPc, minMissM) {
  const { eigvals, eigvecs } = eig2x2Sym([
    [
      b[0][0] * b[0][0] + b[0][1] * b[0][1] + b[0][2] * b[0][2],
      b[0][0] * b[1][0] + b[0][1] * b[1][1] + b[0][2] * b[1][2],
    ],
    [
      b[0][0] * b[1][0] + b[0][1] * b[1][1] + b[0][2] * b[1][2],
      b[1][0] * b[1][0] + b[1][1] * b[1][1] + b[1][2] * b[1][2],
    ],
  ]);
  const s2 = eigvals[0];
  if (s2 <= 1e-18) return [0, 0, 0];
  const u = eigvecs[0];
  const btU = [
    b[0][0] * u[0] + b[1][0] * u[1],
    b[0][1] * u[0] + b[1][1] * u[1],
    b[0][2] * u[0] + b[1][2] * u[1],
  ];
  const maxSpan = Math.max(minMissM * 3, hbrM + 12 * Math.sqrt(Math.max(1, eig2x2Sym(covScaled).eigvals[0])));
  let bestAlpha = null;
  for (const sign of [1, -1]) {
    let lo = 0;
    let hi = maxSpan;
    let ok = false;
    for (let k = 0; k < 12; k += 1) {
      const xi = b0[0] + sign * hi * u[0];
      const zi = b0[1] + sign * hi * u[1];
      if (Math.hypot(xi, zi) >= minMissM && fosterPc2d(xi, zi, covScaled, hbrM) <= targetPc) {
        ok = true;
        break;
      }
      hi *= 1.8;
    }
    if (!ok) continue;
    for (let i = 0; i < 40; i += 1) {
      const mid = 0.5 * (lo + hi);
      const xi = b0[0] + sign * mid * u[0];
      const zi = b0[1] + sign * mid * u[1];
      if (Math.hypot(xi, zi) >= minMissM && fosterPc2d(xi, zi, covScaled, hbrM) <= targetPc) {
        hi = mid;
      } else {
        lo = mid;
      }
    }
    if (bestAlpha === null || Math.abs(hi) < Math.abs(bestAlpha)) {
      bestAlpha = sign * hi;
    }
  }
  if (bestAlpha === null) return [0, 0, 0];
  const scale = bestAlpha / s2;
  return [btU[0] * scale, btU[1] * scale, btU[2] * scale];
}

function applyB(b, dv) {
  return [
    b[0][0] * dv[0] + b[0][1] * dv[1] + b[0][2] * dv[2],
    b[1][0] * dv[0] + b[1][1] * dv[1] + b[1][2] * dv[2],
  ];
}

/**
 * Solve minimum-delta-V collision avoidance maneuver on the encounter B-plane using CW/HCW sensitivity.
 * @param {object} encounter
 * @param {object} [options]
 * @returns {object}
 */
export function solveAvoidanceBurn(
  encounter,
  {
    leadOrbits = 1.5,
    targetPc = 1e-6,
    minMissM = 1000.0,
    dragScale = 1.0,
    wasmSolveFn = null,
  } = {}
) {
  if (!Number.isFinite(leadOrbits) || leadOrbits <= 0) {
    throw new Error("leadOrbits must be positive");
  }
  if (!Number.isFinite(targetPc) || targetPc <= 0 || targetPc >= 1) {
    throw new Error("targetPc must be within (0, 1)");
  }
  if (!Number.isFinite(minMissM) || minMissM < 0) {
    throw new Error("minMissM must be non-negative");
  }
  if (!Number.isFinite(dragScale) || dragScale <= 0) {
    throw new Error("dragScale must be positive");
  }

  const bplane = projectToBPlane(encounter);
  const scale2 = dragScale * dragScale;
  const covScaled = [
    [bplane.cov_bplane_m2[0][0] * scale2, bplane.cov_bplane_m2[0][1] * scale2],
    [bplane.cov_bplane_m2[1][0] * scale2, bplane.cov_bplane_m2[1][1] * scale2],
  ];
  const [xi0, zeta0] = bplane.miss_bplane_m;
  const hbrM = bplane.hbr_m;
  const preMissM = Math.hypot(xi0, zeta0);
  const prePcFoster = fosterPc2d(xi0, zeta0, covScaled, hbrM);
  const prePcChan = chanPc(xi0, zeta0, covScaled, hbrM);

  const r1Mag = vecNorm(encounter.obj1.r_eci_m);
  const v1Mag = vecNorm(encounter.obj1.v_eci_ms);
  const invA = 2 / r1Mag - (v1Mag * v1Mag) / MU_EARTH_M3_S2;
  const a = invA > 1e-9 ? 1 / invA : r1Mag;
  const n = Math.sqrt(MU_EARTH_M3_S2 / (a * a * a));
  const periodS = TWO_PI / n;
  const leadTimeS = leadOrbits * periodS;

  const b = buildSensitivityMatrix(bplane, encounter.obj1, n, leadTimeS);

  if (prePcFoster <= targetPc && preMissM >= minMissM) {
    return {
      solver_backend: "JS-BPLANE-SOCP (WASM pending CI)",
      dv_rtn_ms: [0, 0, 0],
      dv_mag_ms: 0,
      lead_orbits: leadOrbits,
      lead_time_s: leadTimeS,
      pre_pc_foster: prePcFoster,
      pre_pc_chan: prePcChan,
      post_pc_foster: prePcFoster,
      post_pc_chan: prePcChan,
      pre_miss_m: preMissM,
      post_miss_m: preMissM,
      post_miss_bplane_m: [xi0, zeta0],
      bplane_shift_m: [0, 0],
      hbr_m: hbrM,
      cleared: true,
      drag_scale: dragScale,
    };
  }

  let solverBackend = "JS-BPLANE-SOCP (WASM pending CI)";
  let chosenDv = null;

  if (typeof wasmSolveFn === "function") {
    const res = wasmSolveFn({
      B: b,
      missBplane: [xi0, zeta0],
      covScaled,
      hbrM,
      targetPc,
      minMissM,
      leadTimeS,
      n,
    });
    if (
      Array.isArray(res) &&
      res.length === 3 &&
      res.every((v) => Number.isFinite(v))
    ) {
      chosenDv = [...res];
      solverBackend = "WASM-QOCO-CUSTOM";
    }
  }

  if (!chosenDv) {
    const testRank = minNormDvForShift(b, 1, 0);
    if (!testRank) {
      chosenDv = solveRank1Fallback(b, [xi0, zeta0], covScaled, hbrM, targetPc, minMissM);
    } else {
      const nAngles = 144;
      let best = { dvNorm: Infinity, dv: [0, 0, 0], phi: 0 };
      const evaluatePhi = (phi) => {
        const dx = Math.cos(phi);
        const dz = Math.sin(phi);
        const rho = findBoundaryRadius(dx, dz, covScaled, hbrM, targetPc, minMissM);
        const tx = rho * dx;
        const tz = rho * dz;
        const dv = minNormDvForShift(b, tx - xi0, tz - zeta0);
        if (!dv) return null;
        return { dvNorm: vecNorm(dv), dv, phi };
      };
      for (let i = 0; i < nAngles; i += 1) {
        const cand = evaluatePhi((i * TWO_PI) / nAngles);
        if (cand && cand.dvNorm < best.dvNorm) best = cand;
      }
      const extraAngles = [
        Math.atan2(zeta0, xi0),
        bplane.theta_rad,
        bplane.theta_rad + Math.PI / 2,
        bplane.theta_rad + Math.PI,
        bplane.theta_rad + (3 * Math.PI) / 2,
      ];
      for (const phi of extraAngles) {
        const cand = evaluatePhi(phi);
        if (cand && cand.dvNorm < best.dvNorm) best = cand;
      }
      let span = TWO_PI / nAngles;
      for (let step = 0; step < 8; step += 1) {
        for (const delta of [-span, -0.5 * span, 0.5 * span, span]) {
          const cand = evaluatePhi(best.phi + delta);
          if (cand && cand.dvNorm < best.dvNorm) best = cand;
        }
        span *= 0.45;
      }
      chosenDv = best.dv;
    }
  }

  let shift = applyB(b, chosenDv);
  let postXi = xi0 + shift[0];
  let postZeta = zeta0 + shift[1];
  let postPcFoster = fosterPc2d(postXi, postZeta, covScaled, hbrM);
  let postMissM = Math.hypot(postXi, postZeta);

  if (
    solverBackend.startsWith("JS-") &&
    (postPcFoster > targetPc || postMissM < minMissM) &&
    vecNorm(chosenDv) > 0
  ) {
    let scale = 1.002;
    for (let i = 0; i < 8; i += 1) {
      const trialDv = [chosenDv[0] * scale, chosenDv[1] * scale, chosenDv[2] * scale];
      const trialShift = applyB(b, trialDv);
      const tx = xi0 + trialShift[0];
      const tz = zeta0 + trialShift[1];
      const tPc = fosterPc2d(tx, tz, covScaled, hbrM);
      const tMiss = Math.hypot(tx, tz);
      if (tPc <= targetPc && tMiss >= minMissM) {
        chosenDv = trialDv;
        shift = trialShift;
        postXi = tx;
        postZeta = tz;
        postPcFoster = tPc;
        postMissM = tMiss;
        break;
      }
      scale *= 1.01;
    }
  }

  const postPcChan = chanPc(postXi, postZeta, covScaled, hbrM);
  const dvMag = vecNorm(chosenDv);
  const cleared = postPcFoster <= targetPc && postMissM >= minMissM;

  return {
    solver_backend: solverBackend,
    dv_rtn_ms: chosenDv,
    dv_mag_ms: dvMag,
    lead_orbits: leadOrbits,
    lead_time_s: leadTimeS,
    pre_pc_foster: prePcFoster,
    pre_pc_chan: prePcChan,
    post_pc_foster: postPcFoster,
    post_pc_chan: postPcChan,
    pre_miss_m: preMissM,
    post_miss_m: postMissM,
    post_miss_bplane_m: [postXi, postZeta],
    bplane_shift_m: shift,
    hbr_m: hbrM,
    cleared,
    drag_scale: dragScale,
  };
}

/**
 * Sweep lead-time grid to build maneuver trade space and pick a sweet-spot lead time.
 * @param {object} encounter
 * @param {object} [options]
 * @returns {object}
 */
export function computeTradeSpace(
  encounter,
  {
    targetPc = 1e-6,
    minMissM = 1000.0,
    dragScale = 1.0,
    leadGrid = [0.25, 0.5, 0.75, 1, 1.5, 2, 2.5, 3, 4, 5, 6],
  } = {}
) {
  const points = leadGrid.map((leadOrbits) =>
    solveAvoidanceBurn(encounter, { leadOrbits, targetPc, minMissM, dragScale })
  );
  const clearedPoints = points.filter((p) => p.cleared);
  let recommended = clearedPoints.length ? clearedPoints[0] : points[0];
  if (clearedPoints.length) {
    const minDv = Math.min(...clearedPoints.map((p) => p.dv_mag_ms));
    const maxLead = Math.max(...clearedPoints.map((p) => p.lead_orbits));
    const knee = clearedPoints.find((p) => p.dv_mag_ms <= minDv * 1.25);
    if (knee) {
      recommended = knee;
    } else {
      let bestCost = Infinity;
      for (const p of clearedPoints) {
        const dvRatio = minDv > 0 ? p.dv_mag_ms / minDv : 1;
        const cost = dvRatio + 0.25 * (p.lead_orbits / Math.max(1e-6, maxLead));
        if (cost < bestCost) {
          bestCost = cost;
          recommended = p;
        }
      }
    }
  }
  return {
    target_pc: targetPc,
    min_miss_m: minMissM,
    drag_scale: dragScale,
    points,
    recommended_lead_orbits: recommended.lead_orbits,
    recommended,
  };
}

function rtnToQuaternion(basis) {
  const m00 = basis.rHat[0], m01 = basis.tHat[0], m02 = basis.nHat[0];
  const m10 = basis.rHat[1], m11 = basis.tHat[1], m12 = basis.nHat[1];
  const m20 = basis.rHat[2], m21 = basis.tHat[2], m22 = basis.nHat[2];
  const tr = m00 + m11 + m22;
  let w, x, y, z;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1.0) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

function roundVec(v, d = 2) {
  const f = Math.pow(10, d);
  return v.map((x) => Math.round(x * f) / f);
}

/**
 * Build a /console/-compatible CZML + timeline bundle for an encounter and avoidance solution.
 * @param {object} encounter
 * @param {object} solution
 * @returns {object}
 */
export function buildEncounterBundle(encounter, solution) {
  if (!encounter || !solution) {
    throw new Error("Both encounter and solution are required");
  }
  const tcaMs = Date.parse(encounter.tca_utc);
  if (!Number.isFinite(tcaMs)) throw new Error("encounter.tca_utc must be valid ISO UTC");

  const leadTimeS = Math.max(60, Number(solution.lead_time_s) || 1800);
  const preBurnPadS = 300;
  const postTcaPadS = 600;
  const burnS = preBurnPadS;
  const tcaS = burnS + leadTimeS;
  const durationS = tcaS + postTcaPadS;
  const stepS = Math.max(30, Math.ceil(durationS / 160 / 30) * 30);

  const startMs = tcaMs - tcaS * 1000;
  const startIso = new Date(startMs).toISOString().replace(".000Z", "Z");
  const endIso = new Date(startMs + durationS * 1000).toISOString().replace(".000Z", "Z");
  const interval = `${startIso}/${endIso}`;
  const gmst0 = gmstFromDate(startMs);

  const s1Start = propagateRk4J2(encounter.obj1.r_eci_m, encounter.obj1.v_eci_ms, -tcaS, 30);
  const s2Start = propagateRk4J2(encounter.obj2.r_eci_m, encounter.obj2.v_eci_ms, -tcaS, 30);
  const s1BurnUnmit = propagateRk4J2(s1Start.r_eci_m, s1Start.v_eci_ms, burnS, 30);
  const tcaBasis1 = eciToRtnBasis(encounter.obj1.r_eci_m, encounter.obj1.v_eci_ms);
  const burnBasis1 = eciToRtnBasis(s1BurnUnmit.r_eci_m, s1BurnUnmit.v_eci_ms);
  const dvEci = [
    burnBasis1.rHat[0] * solution.dv_rtn_ms[0] +
      burnBasis1.tHat[0] * solution.dv_rtn_ms[1] +
      burnBasis1.nHat[0] * solution.dv_rtn_ms[2],
    burnBasis1.rHat[1] * solution.dv_rtn_ms[0] +
      burnBasis1.tHat[1] * solution.dv_rtn_ms[1] +
      burnBasis1.nHat[1] * solution.dv_rtn_ms[2],
    burnBasis1.rHat[2] * solution.dv_rtn_ms[0] +
      burnBasis1.tHat[2] * solution.dv_rtn_ms[1] +
      burnBasis1.nHat[2] * solution.dv_rtn_ms[2],
  ];
  const s1BurnPost = {
    r_eci_m: s1BurnUnmit.r_eci_m,
    v_eci_ms: vecAdd(s1BurnUnmit.v_eci_ms, dvEci),
  };

  const s1PostTca = propagateRk4J2(s1BurnPost.r_eci_m, s1BurnPost.v_eci_ms, leadTimeS, 30);
  const rk4PostMissM = vecNorm(vecSub(encounter.obj2.r_eci_m, s1PostTca.r_eci_m));

  const cartA = [];
  const cartB = [];
  const cartAUnmit = [];
  const cartBUnmit = [];
  const timeline = [];
  let cur1Unmit = s1Start;
  let cur1Post = s1Start;
  let cur2 = s2Start;
  let prevT = 0;

  const sampleTimes = [];
  for (let t = 0; t <= durationS; t += stepS) sampleTimes.push(t);
  if (sampleTimes[sampleTimes.length - 1] < durationS) sampleTimes.push(durationS);
  if (!sampleTimes.some((t) => Math.abs(t - burnS) < 1e-6)) sampleTimes.push(burnS);
  if (!sampleTimes.some((t) => Math.abs(t - tcaS) < 1e-6)) sampleTimes.push(tcaS);
  sampleTimes.sort((a, b) => a - b);

  const idA = `OP-A/${encounter.obj1.name || encounter.obj1.id}`;
  const idB = `OP-B/${encounter.obj2.name || encounter.obj2.id}`;

  for (const t of sampleTimes) {
    const dt = t - prevT;
    if (dt > 0) {
      cur1Unmit = propagateRk4J2(cur1Unmit.r_eci_m, cur1Unmit.v_eci_ms, dt, 30);
      cur2 = propagateRk4J2(cur2.r_eci_m, cur2.v_eci_ms, dt, 30);
      if (prevT < burnS && t >= burnS) {
        const pre = propagateRk4J2(cur1Post.r_eci_m, cur1Post.v_eci_ms, burnS - prevT, 30);
        const burned = { r_eci_m: pre.r_eci_m, v_eci_ms: vecAdd(pre.v_eci_ms, dvEci) };
        cur1Post = propagateRk4J2(burned.r_eci_m, burned.v_eci_ms, t - burnS, 30);
      } else {
        cur1Post = propagateRk4J2(cur1Post.r_eci_m, cur1Post.v_eci_ms, dt, 30);
      }
      prevT = t;
    }

    cartA.push(t, ...roundVec(cur1Post.r_eci_m, 2));
    cartB.push(t, ...roundVec(cur2.r_eci_m, 2));
    cartAUnmit.push(t, ...roundVec(cur1Unmit.r_eci_m, 2));
    cartBUnmit.push(t, ...roundVec(cur2.r_eci_m, 2));

    const gmst = gmst0 + (7.2921150e-5 * t);
    const geoA = eciToGeodetic(cur1Post.r_eci_m, gmst);
    const geoB = eciToGeodetic(cur2.r_eci_m, gmst);
    const dist = vecNorm(vecSub(cur2.r_eci_m, cur1Post.r_eci_m));

    timeline.push({
      t_s: Math.round(t),
      epoch_utc: new Date(startMs + t * 1000).toISOString().replace(".000Z", "Z"),
      sats: {
        [idA]: {
          lat_deg: Number(geoA.lat_deg.toFixed(2)),
          lon_deg: Number(geoA.lon_deg.toFixed(2)),
          alt_km: Number((geoA.alt_m / 1000).toFixed(2)),
          mode: t >= burnS && t < burnS + 60 ? "SLEWING" : "NOMINAL",
          soc_pct: 86.0,
          dv_remaining_ms: Number(Math.max(0, 15 - (t >= burnS ? solution.dv_mag_ms : 0)).toFixed(3)),
          off_nadir_deg: 0,
          sun_angle_deg: 120,
          temp_c: 20.0,
          min_conjunction_dist_m: Math.round(dist),
          in_eclipse: false,
          seu_active: false,
        },
        [idB]: {
          lat_deg: Number(geoB.lat_deg.toFixed(2)),
          lon_deg: Number(geoB.lon_deg.toFixed(2)),
          alt_km: Number((geoB.alt_m / 1000).toFixed(2)),
          mode: "NOMINAL",
          soc_pct: 80.0,
          dv_remaining_ms: 0.0,
          off_nadir_deg: 0,
          sun_angle_deg: 118,
          temp_c: 19.0,
          min_conjunction_dist_m: Math.round(dist),
          in_eclipse: false,
          seu_active: false,
        },
      },
      fleet: {
        usable_captures: 0,
        captures_attempted: 0,
        wasted_downlink_mb: 0,
        total_dv_ms: t >= burnS ? Number(solution.dv_mag_ms.toFixed(4)) : 0,
        invariant_violations: 0,
        active_conjunctions: dist < 1000 ? 1 : 0,
        active_faults: [],
      },
    });
  }

  const c1 = encounter.obj1.cov_rtn_m2;
  const c2 = encounter.obj2.cov_rtn_m2;
  const drag = Number(solution.drag_scale) || 1;
  const tubeAxesA = [
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c1[0][0]))),
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c1[1][1]))),
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c1[2][2]))),
  ];
  const tubeAxesB = [
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c2[0][0]))),
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c2[1][1]))),
    Math.max(20, 3 * drag * Math.sqrt(Math.max(0, c2[2][2]))),
  ];
  const q1 = rtnToQuaternion(tcaBasis1);
  const q2 = rtnToQuaternion(eciToRtnBasis(encounter.obj2.r_eci_m, encounter.obj2.v_eci_ms));
  const kozRadius = Math.max(solution.hbr_m || DEFAULT_HBR_M, 1000);

  const czml = [
    {
      id: "document",
      name: `Sovrelt Encounter Replay (${encounter.title})`,
      version: "1.0",
      clock: {
        interval,
        currentTime: startIso,
        multiplier: 30,
        range: "LOOP_STOP",
        step: "SYSTEM_CLOCK_MULTIPLIER",
      },
    },
    {
      id: idA,
      name: `${idA} (Post-Burn Deflected)`,
      availability: interval,
      properties: { role: "OPTICAL_IMAGER", brandColor: "#06B6D4" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        interpolationAlgorithm: "LAGRANGE",
        interpolationDegree: 5,
        cartesian: cartA,
      },
      point: { color: { rgba: [6, 182, 212, 255] }, pixelSize: 8 },
      path: {
        material: { solidColor: { color: { rgba: [6, 182, 212, 220] } } },
        width: 2,
        leadTime: 0,
        trailTime: Math.round(durationS),
      },
      label: {
        text: idA,
        fillColor: { rgba: [6, 182, 212, 255] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    },
    {
      id: idB,
      name: `${idB} (Secondary)`,
      availability: interval,
      properties: { role: "COMPUTE_NODE", brandColor: "#F59E0B" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        interpolationAlgorithm: "LAGRANGE",
        interpolationDegree: 5,
        cartesian: cartB,
      },
      point: { color: { rgba: [245, 158, 11, 255] }, pixelSize: 8 },
      path: {
        material: { solidColor: { color: { rgba: [245, 158, 11, 220] } } },
        width: 2,
        leadTime: 0,
        trailTime: Math.round(durationS),
      },
      label: {
        text: idB,
        fillColor: { rgba: [245, 158, 11, 255] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    },
    {
      id: "OP-A-UNMITIGATED",
      name: "OP-A-UNMITIGATED (Nominal Piercing Arc)",
      availability: interval,
      properties: { role: "UNMITIGATED_REF", brandColor: "#EF4444" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        interpolationAlgorithm: "LAGRANGE",
        interpolationDegree: 5,
        cartesian: cartAUnmit,
      },
      point: { color: { rgba: [239, 68, 68, 175] }, pixelSize: 5 },
      path: {
        material: { polylineDash: { color: { rgba: [239, 68, 68, 175] }, dashLength: 14 } },
        width: 1,
        leadTime: 0,
        trailTime: Math.round(durationS),
      },
      label: {
        text: "OP-A UNMITIGATED",
        fillColor: { rgba: [239, 68, 68, 175] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    },
    {
      id: "OP-B-UNMITIGATED",
      name: "OP-B-UNMITIGATED (Secondary Arc)",
      availability: interval,
      properties: { role: "UNMITIGATED_REF", brandColor: "#EF4444" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        interpolationAlgorithm: "LAGRANGE",
        interpolationDegree: 5,
        cartesian: cartBUnmit,
      },
      point: { color: { rgba: [239, 68, 68, 140] }, pixelSize: 4 },
      path: {
        material: { polylineDash: { color: { rgba: [239, 68, 68, 140] }, dashLength: 14 } },
        width: 1,
        leadTime: 0,
        trailTime: Math.round(durationS),
      },
      label: {
        text: "OP-B UNMITIGATED",
        fillColor: { rgba: [239, 68, 68, 140] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    },
    {
      id: "TUBE-OP-A-TCA",
      name: `${idA} 3-Sigma Covariance Tube (TCA)`,
      availability: interval,
      properties: {
        role: "REACHABILITY_TUBE",
        satId: idA,
        semiAxesRicM: roundVec(tubeAxesA, 2),
        disjointFromKoz: solution.cleared,
        brandColor: "#06B6D4",
      },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        cartesian: [tcaS, ...roundVec(s1PostTca.r_eci_m, 2)],
      },
      orientation: { unitQuaternion: q1 },
      ellipsoid: {
        radii: { cartesian: roundVec(tubeAxesA, 2) },
        material: { solidColor: { color: { rgba: [6, 182, 212, 60] } } },
        outline: true,
        outlineColor: { rgba: [6, 182, 212, 180] },
      },
    },
    {
      id: "TUBE-OP-B-TCA",
      name: `${idB} 3-Sigma Covariance Tube (TCA)`,
      availability: interval,
      properties: {
        role: "REACHABILITY_TUBE",
        satId: idB,
        semiAxesRicM: roundVec(tubeAxesB, 2),
        disjointFromKoz: solution.cleared,
        brandColor: "#F59E0B",
      },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        cartesian: [tcaS, ...roundVec(encounter.obj2.r_eci_m, 2)],
      },
      orientation: { unitQuaternion: q2 },
      ellipsoid: {
        radii: { cartesian: roundVec(tubeAxesB, 2) },
        material: { solidColor: { color: { rgba: [245, 158, 11, 55] } } },
        outline: true,
        outlineColor: { rgba: [245, 158, 11, 180] },
      },
    },
    {
      id: "KOZ-TCA",
      name: "Keep-Out Zone Sphere (TCA)",
      availability: interval,
      properties: { role: "KOZ", radiusM: kozRadius, brandColor: "#EF4444" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        cartesian: [tcaS, ...roundVec(encounter.obj2.r_eci_m, 2)],
      },
      ellipsoid: {
        radii: { cartesian: [kozRadius, kozRadius, kozRadius] },
        material: { solidColor: { color: { rgba: [239, 68, 68, 32] } } },
        outline: true,
        outlineColor: { rgba: [239, 68, 68, 160] },
      },
    },
    {
      id: "CNJ-DUAL-OP-TCA",
      name: "Conjunction TCA Marker",
      availability: interval,
      properties: {
        satId: idA,
        peerSatId: idB,
        brandColor: "#EF4444",
        missDistUnmitigatedM: Number(solution.pre_miss_m.toFixed(2)),
        missDistPostBurnM: Number(solution.post_miss_m.toFixed(2)),
      },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        cartesian: [tcaS, ...roundVec(encounter.obj1.r_eci_m, 2)],
      },
      point: { color: { rgba: [239, 68, 68, 255] }, pixelSize: 11 },
    },
    {
      id: "GS-SG",
      name: "GS-SG (Singapore)",
      availability: interval,
      position: { cartographicDegrees: [103.82, 1.35, 0] },
      point: { color: { rgba: [203, 213, 225, 255] }, pixelSize: 7 },
      label: {
        text: "GS-SG",
        fillColor: { rgba: [203, 213, 225, 255] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    },
  ];

  const alt1Km = Math.round((vecNorm(encounter.obj1.r_eci_m) - 6378137) / 1000);
  const alt2Km = Math.round((vecNorm(encounter.obj2.r_eci_m) - 6378137) / 1000);

  return {
    czml,
    timeline,
    sat_specs: [
      {
        sat_id: idA,
        role: "OPTICAL_IMAGER",
        alt_km: alt1Km,
        inc_deg: 0,
        sensor_fov_deg: 6,
        max_off_nadir_deg: 35,
        max_slew_deg_s: 2.5,
        battery_wh: 120,
        propellant_dv_ms: 15,
        mass_kg: 110,
      },
      {
        sat_id: idB,
        role: "COMPUTE_NODE",
        alt_km: alt2Km,
        inc_deg: 0,
        sensor_fov_deg: 0,
        max_off_nadir_deg: 35,
        max_slew_deg_s: 1.5,
        battery_wh: 120,
        propellant_dv_ms: 0,
        mass_kg: 100,
      },
    ],
    ground_stations: [
      { station_id: "GS-SG", lat_deg: 1.35, lon_deg: 103.82, min_elevation_deg: 10 },
    ],
    envelope: {
      envelope_id: "encounter-bplane-v1",
      min_dv_reserve_ms: 3,
      max_dv_per_orbit_ms: 1.0,
      conjunction_floor_m: kozRadius,
      sun_keepout_half_angle_deg: 25,
      max_slew_deg_s: 2.5,
      min_soc_pct: 20,
      max_temp_c: 55,
      max_off_nadir_deg: 35,
    },
    events: [],
    cues: [],
    verdicts: [],
    cloud_grid: null,
    backend: solution.solver_backend,
    data_origin: encounter.data_origin,
    arm: "CUSTOM",
    seed: 0,
    faults: [],
    report: {
      seed: 0,
      arm_id: "CUSTOM_ENCOUNTER",
      total_captures_attempted: 0,
      usable_captures: 0,
      usable_imagery_ratio: 0,
      unique_events_captured: 0,
      cue_to_capture_median_s: 0,
      cue_to_capture_p95_s: 0,
      wasted_downlink_mb: 0,
      total_dv_ms: solution.dv_mag_ms,
      slew_energy_wh: 0,
      invariant_violations: solution.cleared ? 0 : 1,
      watchdog_recoveries: 0,
      shield_approved: solution.cleared ? 1 : 0,
      shield_clamped: 0,
      shield_rejected: 0,
      shield_p99_ms: 0,
      time_to_isolate_s: null,
      false_positive_abort_rate: 0,
      delta_v_overhead_ms: 0,
      fdir_mode_counts: {},
      bogus_avoidance_burns: 0,
      consensus_enabled: false,
      stale_packets_dropped: 0,
    },
    reachability_tubes: [
      {
        t_s: tcaS,
        sat_id: idA,
        center_ric_m: [0, 0, 0],
        semi_axes_ric_m: roundVec(tubeAxesA, 2),
        min_caz_clearance_m: Number((solution.post_miss_m - kozRadius).toFixed(2)),
        disjoint_from_koz: solution.cleared,
        is_tca: true,
      },
      {
        t_s: tcaS,
        sat_id: idB,
        center_ric_m: [0, 0, 0],
        semi_axes_ric_m: roundVec(tubeAxesB, 2),
        min_caz_clearance_m: Number((solution.post_miss_m - kozRadius).toFixed(2)),
        disjoint_from_koz: solution.cleared,
        is_tca: true,
      },
    ],
    tcas_meta: {
      scenario_id: "CUSTOM_ENCOUNTER",
      peer_mode: "unilateral",
      fdir_mode: "NOMINAL",
      tca_s: tcaS,
      post_burn_tca_s: tcaS,
      burn_s: burnS,
      lead_time_s: leadTimeS,
      pre_miss_m: Number(solution.pre_miss_m.toFixed(2)),
      post_miss_m: Number(solution.post_miss_m.toFixed(2)),
      rk4_post_miss_m: Number(rk4PostMissM.toFixed(2)),
      koz_floor_m: kozRadius,
      dv_a_ric_ms: roundVec(solution.dv_rtn_ms, 6),
      dv_b_ric_ms: [0, 0, 0],
      dv_a_norm_ms: Number(solution.dv_mag_ms.toFixed(6)),
      dv_b_norm_ms: 0,
      total_dv_ms: Number(solution.dv_mag_ms.toFixed(6)),
      solver_backend: solution.solver_backend,
      data_origin: encounter.data_origin,
      cleared: solution.cleared,
    },
  };
}

function canonicalStringify(value) {
  if (value === undefined || value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}

/**
 * Compute a deterministic canonical SHA-256 receipt via WebCrypto for an encounter and maneuver solution.
 * @param {object} encounter
 * @param {object} solution
 * @returns {Promise<object>}
 */
export async function buildEncounterReceipt(encounter, solution) {
  if (!globalThis.crypto || !globalThis.crypto.subtle || typeof TextEncoder === "undefined") {
    throw new Error("WebCrypto subtle.digest is required to compute canonical SHA-256 receipts");
  }
  const canonicalPayload = {
    data_origin: encounter.data_origin,
    encounter: {
      consistency_score: encounter.consistency ? encounter.consistency.score : null,
      creation_utc: encounter.creation_utc,
      hbr_m: encounter.hbr_m,
      miss_distance_m: encounter.miss_distance_m,
      obj1: {
        cov_rtn_m2: encounter.obj1.cov_rtn_m2,
        id: encounter.obj1.id,
        name: encounter.obj1.name,
        r_eci_m: encounter.obj1.r_eci_m,
        v_eci_ms: encounter.obj1.v_eci_ms,
      },
      obj2: {
        cov_rtn_m2: encounter.obj2.cov_rtn_m2,
        id: encounter.obj2.id,
        name: encounter.obj2.name,
        r_eci_m: encounter.obj2.r_eci_m,
        v_eci_ms: encounter.obj2.v_eci_ms,
      },
      source_format: encounter.source_format,
      tca_utc: encounter.tca_utc,
    },
    protocol: "SOVRELT-ENCOUNTER-RECEIPT-V1",
    schema_version: 1,
    solution: {
      bplane_shift_m: solution.bplane_shift_m,
      cleared: solution.cleared,
      drag_scale: solution.drag_scale,
      dv_mag_ms: solution.dv_mag_ms,
      dv_rtn_ms: solution.dv_rtn_ms,
      hbr_m: solution.hbr_m,
      lead_orbits: solution.lead_orbits,
      lead_time_s: solution.lead_time_s,
      post_miss_bplane_m: solution.post_miss_bplane_m,
      post_miss_m: solution.post_miss_m,
      post_pc_chan: solution.post_pc_chan,
      post_pc_foster: solution.post_pc_foster,
      pre_miss_m: solution.pre_miss_m,
      pre_pc_chan: solution.pre_pc_chan,
      pre_pc_foster: solution.pre_pc_foster,
      solver_backend: solution.solver_backend,
    },
    solver_backend: solution.solver_backend,
  };

  const canonicalJson = canonicalStringify(canonicalPayload);
  const bytes = new TextEncoder().encode(canonicalJson);
  const digestBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const digestHex = Array.from(new Uint8Array(digestBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    protocol: "SOVRELT-ENCOUNTER-RECEIPT-V1",
    schema_version: 1,
    data_origin: encounter.data_origin,
    solver_backend: solution.solver_backend,
    digest_sha256_hex: digestHex,
    canonical_payload: canonicalPayload,
    canonical_json: canonicalJson,
  };
}
