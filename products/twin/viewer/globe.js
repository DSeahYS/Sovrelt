import { WORLD_POLYGONS } from "./earth-data.js";
import {
  Layers3DManager,
  LAYER_REGISTRY,
  createDefaultLayerState,
} from "./layers3d.js";
import { computeTerminatorRing, subsolarPoint } from "./astro.js";

const R_E_KM = 6378.137;

const CITY_LIGHT_HUBS = [
  [103.82, 1.35, 1.25],
  [101.69, 3.14, 1.05],
  [106.85, -6.21, 1.2],
  [112.75, -7.25, 0.9],
  [100.5, 13.76, 1.15],
  [106.63, 10.82, 1.0],
  [120.98, 14.6, 1.1],
  [121.56, 25.03, 1.05],
  [114.17, 22.32, 1.2],
  [114.06, 22.54, 1.15],
  [121.47, 31.23, 1.3],
  [116.41, 39.9, 1.25],
  [139.69, 35.69, 1.35],
  [135.5, 34.69, 1.15],
  [126.98, 37.57, 1.25],
  [72.88, 19.08, 1.2],
  [77.21, 28.61, 1.25],
  [77.59, 12.97, 1.05],
  [80.27, 13.08, 0.95],
  [78.49, 17.39, 0.95],
  [151.21, -33.87, 1.05],
  [144.96, -37.81, 0.95],
  [115.86, -31.95, 0.8],
  [55.27, 25.2, 1.1],
  [46.68, 24.71, 0.95],
  [31.24, 30.04, 1.15],
  [28.98, 41.01, 1.15],
  [-0.13, 51.51, 1.25],
  [2.35, 48.86, 1.2],
  [13.4, 52.52, 1.05],
  [-3.7, 40.42, 1.0],
  [12.5, 41.9, 1.0],
  [37.62, 55.76, 1.2],
  [-74.01, 40.71, 1.35],
  [-77.04, 38.91, 1.05],
  [-80.19, 25.76, 1.0],
  [-87.63, 41.88, 1.1],
  [-118.24, 34.05, 1.25],
  [-122.42, 37.77, 1.05],
  [-99.13, 19.43, 1.15],
  [-74.07, 4.71, 0.9],
  [-77.04, -12.05, 0.9],
  [-46.63, -23.55, 1.2],
  [-58.38, -34.6, 1.05],
  [28.05, -26.2, 1.0],
  [3.38, 6.52, 1.05],
  [36.82, -1.29, 0.85],
];

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function traceWorldRing(ctx, ring, toX, toY) {
  ctx.beginPath();
  for (let idx = 0; idx < ring.length; idx += 1) {
    const [lon, lat] = ring[idx];
    const x = toX(lon);
    const y = toY(lat);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function createVantablackEarthCanvas(width = 3072, height = 1536) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  const scale = width / 3072;

  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  const oceanGrad = ctx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0.0, "#03060B");
  oceanGrad.addColorStop(0.28, "#040911");
  oceanGrad.addColorStop(0.5, "#060D16");
  oceanGrad.addColorStop(0.72, "#040911");
  oceanGrad.addColorStop(1.0, "#03060B");
  ctx.fillStyle = oceanGrad;
  ctx.fillRect(0, 0, width, height);

  const eqTopY = toY(10);
  const eqBotY = toY(-10);
  ctx.fillStyle = "rgba(6, 182, 212, 0.035)";
  ctx.fillRect(0, eqTopY, width, eqBotY - eqTopY);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
  ctx.lineWidth = 0.9 * scale;
  ctx.beginPath();
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = Math.round(toX(lon)) + 0.5;
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = Math.round(toY(lat)) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();

  const landGrad = ctx.createLinearGradient(0, 0, 0, height);
  landGrad.addColorStop(0.0, "#0E141D");
  landGrad.addColorStop(0.24, "#121A25");
  landGrad.addColorStop(0.5, "#111822");
  landGrad.addColorStop(0.76, "#121A25");
  landGrad.addColorStop(1.0, "#0E141D");

  ctx.fillStyle = landGrad;
  for (const ring of WORLD_POLYGONS) {
    traceWorldRing(ctx, ring, toX, toY);
    ctx.fill();
  }

  ctx.save();
  ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(6, 182, 212, 0.16)";
  ctx.lineWidth = 3.2 * scale;
  for (const ring of WORLD_POLYGONS) {
    traceWorldRing(ctx, ring, toX, toY);
    ctx.stroke();
  }
  ctx.strokeStyle = "#38536B";
  ctx.lineWidth = 1.15 * scale;
  for (const ring of WORLD_POLYGONS) {
    traceWorldRing(ctx, ring, toX, toY);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const rng = mulberry32(0x4c17a901);
  for (const [lon, lat, weight] of CITY_LIGHT_HUBS) {
    const cxBase = toX(lon);
    const cy = toY(lat);
    const cosLat = Math.max(0.32, Math.cos((lat * Math.PI) / 180));
    const haloRy = (7.2 + weight * 5.2) * scale;
    const haloRx = haloRy / cosLat;
    const coreRy = (2.1 + weight * 1.15) * scale;
    const coreRx = coreRy / cosLat;

    for (const shiftX of [0, -width, width]) {
      const cx = cxBase + shiftX;
      if (cx + haloRx < 0 || cx - haloRx > width) continue;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(haloRx / haloRy, 1);
      const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, haloRy);
      halo.addColorStop(0, `rgba(255, 200, 108, ${(0.22 * weight).toFixed(3)})`);
      halo.addColorStop(0.45, `rgba(245, 158, 11, ${(0.085 * weight).toFixed(3)})`);
      halo.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, haloRy, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(coreRx / coreRy, 1);
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, coreRy);
      core.addColorStop(0, "rgba(255, 245, 218, 0.82)");
      core.addColorStop(0.45, "rgba(251, 191, 36, 0.34)");
      core.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(0, 0, coreRy, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const microCount = Math.round(7 + weight * 6);
    for (let j = 0; j < microCount; j += 1) {
      const angle = rng() * Math.PI * 2;
      const distDeg = (0.16 + Math.pow(rng(), 1.65) * 1.18) * weight;
      const mLon = wrapLon(lon + (Math.cos(angle) * distDeg) / cosLat);
      const mLat = Math.max(-84, Math.min(84, lat + Math.sin(angle) * distDeg));
      const mx = toX(mLon);
      const my = toY(mLat);
      const dotR = (0.95 + rng() * 1.35) * scale;
      const lum = 0.34 + rng() * 0.44;
      const dotGrad = ctx.createRadialGradient(mx, my, 0, mx, my, dotR * 2.1);
      dotGrad.addColorStop(0, `rgba(255, 238, 196, ${lum.toFixed(3)})`);
      dotGrad.addColorStop(0.55, `rgba(245, 158, 11, ${(lum * 0.36).toFixed(3)})`);
      dotGrad.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = dotGrad;
      ctx.beginPath();
      ctx.arc(mx, my, dotR * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1 * scale;
  ctx.beginPath();
  const eqY = Math.round(toY(0)) + 0.5;
  ctx.moveTo(0, eqY);
  ctx.lineTo(width, eqY);
  ctx.stroke();

  ctx.strokeStyle = "rgba(6, 182, 212, 0.24)";
  ctx.lineWidth = 1.05 * scale;
  ctx.setLineDash([10 * scale, 10 * scale]);
  ctx.beginPath();
  for (const lat of [-10, 10]) {
    const y = Math.round(toY(lat)) + 0.5;
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
  }
  ctx.stroke();
  ctx.restore();

  return canvas;
}

function cloudLatWeight(u) {
  const d = Math.abs(u - 0.5) * 2; // 0 at equator, 1 at band edge
  if (d >= 0.8) return 0;
  const gauss = Math.exp(-Math.pow(d / 0.42, 2) * 2.1);
  const taper = 0.5 * (1 + Math.cos((Math.PI * d) / 0.8));
  return gauss * taper;
}

function proceduralCloudCell(lonDeg, latNorm) {
  const a = (lonDeg * Math.PI) / 180;
  const b = (latNorm - 0.5) * Math.PI * 2.6;
  const w1 = 0.5 + 0.5 * Math.sin(a * 5.0 + Math.cos(b * 2.1) * 1.6);
  const w2 = 0.5 + 0.5 * Math.cos(a * 11.0 - b * 3.4 + Math.sin(a * 3.0) * 1.2);
  const w3 = 0.5 + 0.5 * Math.sin(a * 23.0 + b * 6.2 + w1 * 1.4);
  const fbm = 0.48 * w1 + 0.34 * w2 + 0.18 * w3;
  return Math.max(0, Math.min(1, (fbm - 0.32) / 0.56));
}

function createFeatheredCloudCanvas(cloudGrid, offsetDeg = 0) {
  if (!cloudGrid || !Array.isArray(cloudGrid.values) || !cloudGrid.values.length) {
    return null;
  }
  const rows = cloudGrid.rows || cloudGrid.values.length;
  const cols = cloudGrid.cols || cloudGrid.values[0].length;
  const outW = 1024;
  const outH = 256;

  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const octx = out.getContext("2d");
  const img = octx.createImageData(outW, outH);
  const data = img.data;

  const shiftCols = (offsetDeg / 360) * cols;
  const sampleGrid = (rFloat, cFloat) => {
    const r0 = Math.max(0, Math.min(rows - 1, Math.floor(rFloat)));
    const r1 = Math.max(0, Math.min(rows - 1, r0 + 1));
    const fr = Math.max(0, Math.min(1, rFloat - r0));
    const cWrap0 = ((Math.floor(cFloat) % cols) + cols) % cols;
    const cWrap1 = (cWrap0 + 1) % cols;
    const fc = cFloat - Math.floor(cFloat);
    const v00 = Number(cloudGrid.values[r0][cWrap0]) || 0;
    const v01 = Number(cloudGrid.values[r0][cWrap1]) || 0;
    const v10 = Number(cloudGrid.values[r1][cWrap0]) || 0;
    const v11 = Number(cloudGrid.values[r1][cWrap1]) || 0;
    const top = v00 + (v01 - v00) * fc;
    const bot = v10 + (v11 - v10) * fc;
    return top + (bot - top) * fr;
  };

  for (let y = 0; y < outH; y += 1) {
    const u = (y + 0.5) / outH;
    const latEnv = cloudLatWeight(u);
    if (latEnv <= 0.002) continue;
    // Flip latitude row so north (lat_max) is at canvas y=0.
    const rFloat = (1 - u) * (rows - 1);
    for (let x = 0; x < outW; x += 1) {
      const lonNorm = (x + 0.5) / outW;
      const cFloat = lonNorm * cols - shiftCols;
      const v = sampleGrid(rFloat, cFloat);
      const cell = proceduralCloudCell(lonNorm * 360 - offsetDeg, u);
      const density = Math.max(0, Math.min(1, (v - 0.34) / 0.62)) * (0.45 + 0.55 * cell);
      const alpha = Math.min(0.14, density * latEnv * 0.14);
      if (alpha < 0.004) continue;
      const idx = (y * outW + x) * 4;
      data[idx] = 218;
      data[idx + 1] = 222;
      data[idx + 2] = 228;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

function visibilityRadiusKm(altKm, minElevDeg) {
  const el = (minElevDeg * Math.PI) / 180;
  const sinRho = (R_E_KM / (R_E_KM + altKm)) * Math.cos(el);
  const rho = Math.asin(Math.max(-1, Math.min(1, sinRho)));
  const central = Math.PI / 2 - el - rho;
  return R_E_KM * Math.max(0, central);
}

function visibilityRingDegrees(latDeg, lonDeg, radiusKm, stepDeg = 5) {
  const lat1 = (latDeg * Math.PI) / 180;
  const lon1 = (lonDeg * Math.PI) / 180;
  const ang = radiusKm / R_E_KM;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(ang);
  const cosAng = Math.cos(ang);
  const coords = [];
  for (let azDeg = 0; azDeg <= 360; azDeg += stepDeg) {
    const brng = (azDeg * Math.PI) / 180;
    const lat2 = Math.asin(
      Math.max(-1, Math.min(1, sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(brng)))
    );
    const lon2 =
      lon1 + Math.atan2(Math.sin(brng) * sinAng * cosLat1, cosAng - sinLat1 * Math.sin(lat2));
    coords.push((lon2 * 180) / Math.PI, (lat2 * 180) / Math.PI, 1500);
  }
  return coords;
}

function circularMeanLonLat(positions) {
  if (!positions.length) return null;
  let sinSum = 0;
  let cosSum = 0;
  let latSum = 0;
  for (const p of positions) {
    const rad = (p.lon_deg * Math.PI) / 180;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
    latSum += p.lat_deg;
  }
  return {
    lonDeg: (Math.atan2(sinSum, cosSum) * 180) / Math.PI,
    latDeg: latSum / positions.length,
  };
}

function wrapLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  return x;
}

function interpolateCzmlCartesian(cartesian, t_s) {
  if (!cartesian || cartesian.length < 4) return null;
  const n = Math.floor(cartesian.length / 4);
  if (t_s <= cartesian[0]) return [cartesian[1], cartesian[2], cartesian[3]];
  const lastBase = (n - 1) * 4;
  if (t_s >= cartesian[lastBase]) {
    return [cartesian[lastBase + 1], cartesian[lastBase + 2], cartesian[lastBase + 3]];
  }
  let lo = 0;
  let hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cartesian[mid * 4] <= t_s) lo = mid;
    else hi = mid;
  }
  const b0 = lo * 4;
  const b1 = hi * 4;
  const t0 = cartesian[b0];
  const t1 = cartesian[b1];
  const a = Math.max(0, Math.min(1, (t_s - t0) / Math.max(1e-6, t1 - t0)));
  return [
    cartesian[b0 + 1] + (cartesian[b1 + 1] - cartesian[b0 + 1]) * a,
    cartesian[b0 + 2] + (cartesian[b1 + 2] - cartesian[b0 + 2]) * a,
    cartesian[b0 + 3] + (cartesian[b1 + 3] - cartesian[b0 + 3]) * a,
  ];
}

function vecSub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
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

function vecNorm(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function vecUnit(a) {
  const m = vecNorm(a);
  if (m < 1e-12) return [1, 0, 0];
  return [a[0] / m, a[1] / m, a[2] / m];
}

function computeRicBasis(cartesian, t_s) {
  if (!cartesian || cartesian.length < 8) return null;
  const p = interpolateCzmlCartesian(cartesian, t_s);
  if (!p) return null;
  const tFirst = cartesian[0];
  const tLast = cartesian[(Math.floor(cartesian.length / 4) - 1) * 4];
  const dt = 5.0;
  const tClamped = Math.max(tFirst, Math.min(tLast, t_s));
  let t0;
  let t1;
  if (tClamped + dt > tLast) {
    t1 = tLast;
    t0 = Math.max(tFirst, tLast - dt);
  } else if (tClamped - dt < tFirst) {
    t0 = tFirst;
    t1 = Math.min(tLast, tFirst + dt);
  } else {
    t0 = tClamped - dt;
    t1 = tClamped + dt;
  }
  const pPrev = interpolateCzmlCartesian(cartesian, t0);
  const pNext = interpolateCzmlCartesian(cartesian, t1);
  if (!pPrev || !pNext) return null;
  const v = vecSub(pNext, pPrev);
  const rHat = vecUnit(p);
  const cHat = vecUnit(vecCross(p, v));
  const iHat = vecUnit(vecCross(cHat, rHat));
  return { p, rHat, iHat, cHat };
}

function interpolateSatAt(timeline, satId, t_s) {
  if (!timeline || !timeline.length) return null;
  if (t_s <= timeline[0].t_s) return timeline[0].sats[satId] || null;
  const last = timeline[timeline.length - 1];
  if (t_s >= last.t_s) return last.sats[satId] || null;
  let lo = 0;
  let hi = timeline.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t_s <= t_s) lo = mid;
    else hi = mid;
  }
  const f0 = timeline[lo];
  const f1 = timeline[hi];
  const s0 = f0.sats[satId];
  const s1 = f1.sats[satId];
  if (!s0 || !s1) return s0 || s1 || null;
  const alpha = Math.max(0, Math.min(1, (t_s - f0.t_s) / Math.max(1e-6, f1.t_s - f0.t_s)));
  let dLon = s1.lon_deg - s0.lon_deg;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  return {
    ...s0,
    lat_deg: s0.lat_deg + (s1.lat_deg - s0.lat_deg) * alpha,
    lon_deg: wrapLon(s0.lon_deg + dLon * alpha),
    alt_km: s0.alt_km + (s1.alt_km - s0.alt_km) * alpha,
    mode: alpha < 0.5 ? s0.mode : s1.mode,
    seu_active: alpha < 0.5 ? s0.seu_active : s1.seu_active,
  };
}

function createAuroraCanvas(auroraPoints, width = 1024, height = 512) {
  if (!Array.isArray(auroraPoints) || !auroraPoints.length) {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = "lighter";

  for (const pt of auroraPoints) {
    const lon = Number(pt.lon_deg);
    const lat = Number(pt.lat_deg);
    const intensity = Math.max(0, Math.min(1, Number(pt.intensity) || 0));
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || intensity <= 0.01) continue;
    const xBase = ((wrapLon(lon) + 180) / 360) * width;
    const y = ((90 - lat) / 180) * height;
    const cosLat = Math.max(0.28, Math.cos((lat * Math.PI) / 180));
    const rBase = 10 + intensity * 14;
    const rx = Math.min(68, rBase / cosLat);
    const ry = rBase * 0.72;
    const alpha = Math.min(0.26, 0.05 + intensity * 0.21);

    for (const shiftX of [0, -width, width]) {
      const x = xBase + shiftX;
      if (x + rx < 0 || x - rx > width) continue;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(rx / ry, 1);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, ry);
      grad.addColorStop(0, `rgba(16, 185, 129, ${alpha.toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(6, 182, 212, ${(alpha * 0.55).toFixed(3)})`);
      grad.addColorStop(1, "rgba(6, 182, 212, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, ry, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.globalCompositeOperation = "source-over";
  return canvas;
}

function canUseWebGL() {
  try {
    const probe = document.createElement("canvas");
    const gl =
      probe.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      probe.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ||
      probe.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

export class GlobeController {
  constructor(container, { onSelectSatellite, onEngineReady, onSelectEonet } = {}) {
    this.container = container;
    this.onSelectSatellite = onSelectSatellite || (() => {});
    this.onEngineReady = onEngineReady || (() => {});
    this.onSelectEonet = onSelectEonet || (() => {});
    this.layers3d = new Layers3DManager();
    this.dataMode = "replay";
    this.mode = "init";
    this.viewer = null;
    this.cesium = null;
    this.bundle = null;
    this.t_s = 0;
    this.cloudsVisible = true;
    this.selectedSatId = null;
    this.viewMode = "2d";
    this.viewCenterLon = 103.8;
    this.viewCenterLat = 1.35;
    this.viewZoom = 1.0;
    this.canvas = null;
    this.ctx = null;
    this.earthCanvas = createVantablackEarthCanvas(3072, 1536);
    this.starfield = null;
    this.cloudCanvas = null;
    this.cloudBucket = -1;
    this.satScreenPts = [];
    this.dragState = null;
    this.czmlSource = null;
    this.extraEntities = [];
    this._labelEntries = [];
    this._lastDeclutterMs = 0;
    this.cloudLayer = null;
    this.cloudLayerBucket = -1;
    this.auroraPoints = [];
    this.auroraCanvas = null;
    this.auroraLayer = null;
    this._auroraVersion = 0;
    this.referenceFrame = "FIXED";
    this.relativeTargetId = "OPT-1";
    this.ricKeepoutEntity = null;
    this.originalPathRelativeTo = new Map();
    this.originalPathTiming = new Map();
    this.czmlCartesians = new Map();
    this.readyPromise = this._init();
  }

  async _init() {
    if (window.Cesium && canUseWebGL()) {
      try {
        await this._initCesium();
        this.mode = "cesium";
        this.viewMode = "3d";
        window.__SOVRELT_RENDERER__ = "cesium";
        this.onEngineReady("cesium", this.viewMode);
        return;
      } catch (err) {
        console.warn("Cesium WebGL init fell back to tactical canvas:", err);
        this.container.innerHTML = "";
        this.viewer = null;
      }
    }
    this._initCanvasFallback();
    this.mode = "canvas-fallback";
    this.viewMode = "2d";
    window.__SOVRELT_RENDERER__ = "canvas-fallback";
    this.onEngineReady("canvas-fallback", this.viewMode);
  }

  async _initCesium() {
    const Cesium = window.Cesium;
    // Suppress Cesium Ion authentication and default remote asset requests.
    Cesium.Ion.defaultAccessToken = "";

    const viewer = new Cesium.Viewer(this.container, {
      animation: false,
      timeline: false,
      baseLayerPicker: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      fullscreenButton: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: false,
      baseLayer: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      skyBox: false,
      contextOptions: {
        webgl: { alpha: false, antialias: true },
      },
    });

    viewer.scene.backgroundColor = Cesium.Color.BLACK;
    viewer.scene.highDynamicRange = false;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#03060B");
    viewer.scene.globe.showGroundAtmosphere = true;
    viewer.scene.globe.enableLighting = false;
    if (viewer.scene.skyAtmosphere) {
      try {
        viewer.scene.skyAtmosphere.show = true;
        viewer.scene.skyAtmosphere.hueShift = -0.02;
        viewer.scene.skyAtmosphere.saturationShift = -0.10;
        viewer.scene.skyAtmosphere.brightnessShift = -0.06;
        if ("perFragmentAtmosphere" in viewer.scene.skyAtmosphere) {
          viewer.scene.skyAtmosphere.perFragmentAtmosphere = true;
        }
      } catch {
        viewer.scene.skyAtmosphere.show = false;
      }
    }

    this.starfield = this._addProceduralStarfield(viewer, Cesium);

    const earthDataUrl = this.earthCanvas.toDataURL("image/png");
    const imageryProvider = Cesium.SingleTileImageryProvider.fromUrl
      ? await Cesium.SingleTileImageryProvider.fromUrl(earthDataUrl, {
          rectangle: Cesium.Rectangle.MAX_VALUE,
        })
      : new Cesium.SingleTileImageryProvider({
          url: earthDataUrl,
          rectangle: Cesium.Rectangle.MAX_VALUE,
          tileWidth: this.earthCanvas.width,
          tileHeight: this.earthCanvas.height,
        });
    viewer.imageryLayers.addImageryProvider(imageryProvider);

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((click) => {
      const picked = viewer.scene.pick(click.position);
      if (picked && picked.id) {
        const pickedId = String(picked.id.id || "");
        if (pickedId.startsWith("w3-eonet-")) {
          const suffix = pickedId.slice("w3-eonet-".length);
          const match = this.layers3d.eonetEvents.find(
            (ev) => ev.id.replace(/[^A-Za-z0-9_-]/g, "_") === suffix
          );
          this.onSelectEonet(match ? match.id : suffix);
          return;
        }
        if (this.bundle && (this.bundle.sat_specs || []).some((s) => s.sat_id === pickedId)) {
          this.selectedSatId = pickedId;
          this._lastDeclutterMs = 0;
          this.onSelectSatellite(pickedId);
        }
      }
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    viewer.scene.preRender.addEventListener(() => this._declutterCesiumLabels());

    this.cesium = Cesium;
    this.viewer = viewer;
    this.layers3d.attachCesium(viewer, Cesium);
    this.setViewPreset("equatorial", { instant: true });
  }

  _addProceduralStarfield(viewer, Cesium) {
    if (typeof Cesium.PointPrimitiveCollection !== "function") return null;
    const stars = viewer.scene.primitives.add(new Cesium.PointPrimitiveCollection());
    const rng = mulberry32(0x5072e17);
    const palette = [
      Cesium.Color.fromCssColorString("#FFFFFF"),
      Cesium.Color.fromCssColorString("#E8F1FF"),
      Cesium.Color.fromCssColorString("#BAE6FD"),
      Cesium.Color.fromCssColorString("#FEF3C7"),
    ];
    const radiusM = 1.8e8;
    for (let i = 0; i < 450; i += 1) {
      const u = rng() * 2 - 1;
      const theta = rng() * Math.PI * 2;
      const cosPhi = Math.sqrt(Math.max(0, 1 - u * u));
      const x = radiusM * cosPhi * Math.cos(theta);
      const y = radiusM * cosPhi * Math.sin(theta);
      const z = radiusM * u;
      const tint = palette[Math.floor(rng() * palette.length)];
      const alpha = 0.28 + Math.pow(rng(), 1.7) * 0.62;
      const pixelSize = 1.0 + Math.pow(rng(), 2.2) * 1.2;
      stars.add({
        position: new Cesium.Cartesian3(x, y, z),
        color: tint.withAlpha(alpha),
        pixelSize,
      });
    }
    return stars;
  }

  _initCanvasFallback() {
    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.cursor = "grab";
    this.container.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");

    canvas.addEventListener("pointerdown", (e) => {
      this.dragState = {
        x: e.clientX,
        y: e.clientY,
        lon: this.viewCenterLon,
        lat: this.viewCenterLat,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = "grabbing";
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this.dragState) return;
      const dx = e.clientX - this.dragState.x;
      const dy = e.clientY - this.dragState.y;
      if (Math.hypot(dx, dy) > 4) this.dragState.moved = true;
      const scale = this.viewMode === "3d" ? 0.35 / this.viewZoom : 0.28 / this.viewZoom;
      this.viewCenterLon = wrapLon(this.dragState.lon - dx * scale);
      this.viewCenterLat = Math.max(-65, Math.min(65, this.dragState.lat + dy * scale));
      this._renderCanvas();
    });

    canvas.addEventListener("pointerup", (e) => {
      const ds = this.dragState;
      this.dragState = null;
      canvas.style.cursor = "grab";
      if (ds && !ds.moved) {
        const rect = canvas.getBoundingClientRect();
        const px = e.clientX - rect.left;
        const py = e.clientY - rect.top;
        let hit = null;
        let bestDist = 18;
        for (const item of this.satScreenPts) {
          const d = Math.hypot(item.x - px, item.y - py);
          if (d < bestDist) {
            bestDist = d;
            hit = item.satId;
          }
        }
        if (hit) {
          this.selectedSatId = hit;
          this.onSelectSatellite(hit);
          this._renderCanvas();
        }
      }
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.viewZoom = Math.max(0.85, Math.min(6.0, this.viewZoom * factor));
        this._renderCanvas();
      },
      { passive: false }
    );

    this.resize();
  }

  resize() {
    if (this.mode === "cesium" && this.viewer) {
      this.viewer.resize();
      return;
    }
    if (!this.canvas) return;
    const rect = this.container.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    this._renderCanvas();
  }

  async loadBundle(bundle) {
    await this.readyPromise;
    this.bundle = bundle;
    this.cloudBucket = -1;
    this.cloudLayerBucket = -1;
    this.cloudCanvas = createFeatheredCloudCanvas(bundle.cloud_grid, 0);
    this.czmlCartesians.clear();
    for (const pkt of bundle.czml || []) {
      if (pkt && pkt.id && pkt.position && Array.isArray(pkt.position.cartesian)) {
        this.czmlCartesians.set(pkt.id, pkt.position.cartesian);
      }
    }
    if (
      bundle.sat_specs &&
      bundle.sat_specs.length &&
      !bundle.sat_specs.some((s) => s.sat_id === this.relativeTargetId)
    ) {
      this.relativeTargetId = bundle.sat_specs[0].sat_id;
    }

    this.layers3d.setBundle(bundle);

    if (this.mode === "cesium" && this.viewer) {
      await this._loadBundleCesium(bundle);
      if (this.referenceFrame === "RIC") {
        this._applyCesiumReferenceFrame();
      } else {
        this._updateWave3Overlays();
      }
    } else {
      this._renderCanvas();
    }
  }

  async _loadBundleCesium(bundle) {
    const Cesium = this.cesium;
    const viewer = this.viewer;

    if (this.czmlSource) {
      viewer.dataSources.remove(this.czmlSource, true);
      this.czmlSource = null;
    }
    for (const ent of this.extraEntities) {
      viewer.entities.remove(ent);
    }
    this.extraEntities = [];
    this._labelEntries = [];

    if (this.ricKeepoutEntity) {
      this._labelEntries = this._labelEntries.filter((le) => le.entity !== this.ricKeepoutEntity);
      viewer.entities.remove(this.ricKeepoutEntity);
      this.ricKeepoutEntity = null;
    }
    viewer.trackedEntity = undefined;
    this.originalPathRelativeTo.clear();
    this.originalPathTiming.clear();

    const ds = await Cesium.CzmlDataSource.load(bundle.czml);
    await viewer.dataSources.add(ds);
    this.czmlSource = ds;

    const needsIcrf = (bundle.czml || []).some(
      (pkt) =>
        pkt &&
        (String(pkt.id).startsWith("TUBE-") || (pkt.properties && pkt.properties.role === "REACHABILITY_TUBE")) &&
        pkt.position &&
        pkt.position.referenceFrame === "INERTIAL" &&
        pkt.orientation &&
        Array.isArray(pkt.orientation.unitQuaternion) &&
        pkt.orientation.unitQuaternion.length === 4
    );
    if (needsIcrf && Cesium.Transforms.preloadIcrfFixed) {
      const intervalStr = (bundle.czml[0] && bundle.czml[0].clock && bundle.czml[0].clock.interval) || "";
      const parts = intervalStr.split("/");
      if (parts.length === 2) {
        try {
          await Cesium.Transforms.preloadIcrfFixed(
            new Cesium.TimeInterval({
              start: Cesium.JulianDate.fromIso8601(parts[0]),
              stop: Cesium.JulianDate.fromIso8601(parts[1]),
            })
          );
        } catch (err) {
          console.warn("ICRF preload unavailable; falling back for tube orientation:", err);
        }
      }
    }

    const labelBg = Cesium.Color.fromCssColorString("#050507").withAlpha(0.88);
    let cnjIdx = 0;
    for (const pkt of bundle.czml || []) {
      if (!pkt || !pkt.id || pkt.id === "document") continue;
      const ent = ds.entities.getById(pkt.id);
      if (!ent) continue;
      if (ent.path) {
        this.originalPathRelativeTo.set(pkt.id, ent.path.relativeTo);
        this.originalPathTiming.set(pkt.id, {
          leadTime: ent.path.leadTime,
          trailTime: ent.path.trailTime,
        });
      }
      const isTube =
        String(pkt.id).startsWith("TUBE-") ||
        (pkt.properties && pkt.properties.role === "REACHABILITY_TUBE");
      if (isTube) {
        const cart = pkt.position && Array.isArray(pkt.position.cartesian) ? pkt.position.cartesian : null;
        if (cart && cart.length >= 4) {
          const refFrame =
            pkt.position.referenceFrame === "INERTIAL"
              ? Cesium.ReferenceFrame.INERTIAL
              : Cesium.ReferenceFrame.FIXED;
          ent.position = new Cesium.ConstantPositionProperty(
            new Cesium.Cartesian3(cart[1], cart[2], cart[3]),
            refFrame
          );
          const uq = pkt.orientation && Array.isArray(pkt.orientation.unitQuaternion)
            ? pkt.orientation.unitQuaternion
            : null;
          // Cesium Entity.orientation expects FIXED frame, so rotate ICRF tube quaternions at the TCA epoch.
          if (pkt.position.referenceFrame === "INERTIAL" && uq && uq.length === 4) {
            const epochIso =
              pkt.position.epoch ||
              ((bundle.czml[0] && bundle.czml[0].clock && bundle.czml[0].clock.interval) || "").split("/")[0];
            if (epochIso) {
              const tcaDate = Cesium.JulianDate.addSeconds(
                Cesium.JulianDate.fromIso8601(epochIso),
                cart[0],
                new Cesium.JulianDate()
              );
              const icrfToFixed =
                Cesium.Transforms.computeIcrfToFixedMatrix(tcaDate) ||
                (Cesium.Transforms.computeTemeToPseudoFixedMatrix
                  ? Cesium.Transforms.computeTemeToPseudoFixedMatrix(tcaDate)
                  : undefined);
              if (icrfToFixed) {
                const qIcrf = new Cesium.Quaternion(uq[0], uq[1], uq[2], uq[3]);
                const qRot = Cesium.Quaternion.fromRotationMatrix(icrfToFixed, new Cesium.Quaternion());
                const qFixed = Cesium.Quaternion.multiply(qRot, qIcrf, new Cesium.Quaternion());
                Cesium.Quaternion.normalize(qFixed, qFixed);
                ent.orientation = new Cesium.ConstantProperty(qFixed);
              }
            }
          }
        }
        const isOpB = String(pkt.id).includes("OP-B");
        const colorHex = (pkt.properties && pkt.properties.brandColor) || (isOpB ? "#F59E0B" : "#06B6D4");
        const tubeColor = Cesium.Color.fromCssColorString(colorHex);
        if (ent.ellipsoid) {
          ent.ellipsoid.material = tubeColor.withAlpha(0.2);
          ent.ellipsoid.outline = true;
          ent.ellipsoid.outlineColor = tubeColor.withAlpha(0.84);
          ent.ellipsoid.outlineWidth = 1.4;
          ent.ellipsoid.slicePartitions = 16;
          ent.ellipsoid.stackPartitions = 12;
        }
        const axes = (pkt.properties && pkt.properties.semiAxesRicM) || null;
        const shortSat = isOpB ? "OP-B" : "OP-A";
        const dimText = axes ? ` ${Math.round(axes[0])}x${Math.round(axes[1])}m` : "";
        const tubeText = `${shortSat} 3-SIGMA${dimText}`;
        const baseY = isOpB ? 30 : -30;
        ent.label = new Cesium.LabelGraphics({
          text: tubeText,
          font: '600 9.5px "JetBrains Mono", ui-monospace, monospace',
          fillColor: tubeColor,
          pixelOffset: new Cesium.Cartesian2(0, baseY),
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          showBackground: true,
          backgroundColor: labelBg,
          backgroundPadding: new Cesium.Cartesian2(4, 2),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        this._labelEntries.push({
          entity: ent,
          kind: "tube",
          baseX: 0,
          baseY,
          priority: 4,
          width: Math.max(88, tubeText.length * 6.2 + 8),
          height: 16,
          hOrigin: "CENTER",
          lastX: 0,
          lastY: baseY,
        });
      }
      if (String(pkt.id).endsWith("-UNMITIGATED") && ent.label) {
        const isOpBUnmit = String(pkt.id).includes("OP-B");
        const unmitText = isOpBUnmit ? "OP-B UNMITIGATED" : "OP-A UNMITIGATED";
        const baseX = isOpBUnmit ? 14 : -14;
        const baseY = isOpBUnmit ? -42 : -22;
        ent.label = new Cesium.LabelGraphics({
          text: unmitText,
          font: '600 9px "JetBrains Mono", ui-monospace, monospace',
          fillColor: Cesium.Color.fromCssColorString("#EF4444").withAlpha(0.92),
          pixelOffset: new Cesium.Cartesian2(baseX, baseY),
          horizontalOrigin: isOpBUnmit ? Cesium.HorizontalOrigin.LEFT : Cesium.HorizontalOrigin.RIGHT,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          showBackground: true,
          backgroundColor: labelBg,
          backgroundPadding: new Cesium.Cartesian2(4, 2),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        this._labelEntries.push({
          entity: ent,
          kind: "unmit",
          baseX,
          baseY,
          priority: 4,
          width: unmitText.length * 5.8 + 8,
          height: 15,
          hOrigin: isOpBUnmit ? "LEFT" : "RIGHT",
          lastX: baseX,
          lastY: baseY,
        });
      }
      if (String(pkt.id).startsWith("CNJ-")) {
        const cart = pkt.position && Array.isArray(pkt.position.cartesian) ? pkt.position.cartesian : null;
        if (cart && cart.length >= 4) {
          const refFrame =
            pkt.position.referenceFrame === "INERTIAL"
              ? Cesium.ReferenceFrame.INERTIAL
              : Cesium.ReferenceFrame.FIXED;
          ent.position = new Cesium.ConstantPositionProperty(
            new Cesium.Cartesian3(cart[1], cart[2], cart[3]),
            refFrame
          );
        }
        const missUnmit = pkt.properties && pkt.properties.missDistUnmitigatedM;
        const cnjText =
          missUnmit !== undefined
            ? `UNMITIGATED TCA ${Math.round(missUnmit)} m`
            : "UNMITIGATED TCA";
        const cnjBaseY = 16 + cnjIdx * 20;
        cnjIdx += 1;
        ent.label = new Cesium.LabelGraphics({
          text: cnjText,
          font: '600 9px "JetBrains Mono", ui-monospace, monospace',
          fillColor: Cesium.Color.fromCssColorString("#EF4444"),
          pixelOffset: new Cesium.Cartesian2(12, cnjBaseY),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          showBackground: true,
          backgroundColor: labelBg,
          backgroundPadding: new Cesium.Cartesian2(4, 2),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        this._labelEntries.push({
          entity: ent,
          kind: "cnj",
          baseX: 12,
          baseY: cnjBaseY,
          priority: 1,
          width: Math.max(106, cnjText.length * 5.9 + 8),
          height: 15,
          hOrigin: "LEFT",
          lastX: 12,
          lastY: cnjBaseY,
        });
      }
    }

    const isTcasBundle = Boolean(bundle.tcas_meta);
    const satLabelStyles = {
      "SAR-1": { offset: [12, -18], hOrigin: Cesium.HorizontalOrigin.LEFT, align: "LEFT" },
      "RF-2": { offset: [12, 18], hOrigin: Cesium.HorizontalOrigin.LEFT, align: "LEFT" },
      "OPT-1": { offset: [0, -34], hOrigin: Cesium.HorizontalOrigin.CENTER, align: "CENTER" },
      "OPT-2": { offset: [-10, 18], hOrigin: Cesium.HorizontalOrigin.RIGHT, align: "RIGHT" },
      "OPT-3": { offset: [-14, -14], hOrigin: Cesium.HorizontalOrigin.RIGHT, align: "RIGHT" },
    };
    const fallbackOffsets = [
      [12, -20],
      [12, 20],
      [0, -34],
      [-10, 18],
      [-14, -14],
    ];
    (bundle.sat_specs || []).forEach((spec, idx) => {
      const ent = ds.entities.getById(spec.sat_id);
      if (!ent) return;
      const isScout = spec.role !== "OPTICAL_IMAGER";
      if (ent.path && !isTcasBundle) {
        ent.path.width = new Cesium.ConstantProperty(isScout ? 1.65 : 1.25);
      }
      if (ent.point) {
        ent.point.pixelSize = new Cesium.ConstantProperty(isScout ? 8.5 : 7.5);
        ent.point.outlineWidth = new Cesium.ConstantProperty(1.5);
      }
      if (!ent.label) return;
      const style = satLabelStyles[spec.sat_id];
      const [ox, oy] = style ? style.offset : fallbackOffsets[idx % fallbackOffsets.length];
      const align = style ? style.align : ox < 0 ? "RIGHT" : ox > 0 ? "LEFT" : "CENTER";
      ent.label.pixelOffset = new Cesium.Cartesian2(ox, oy);
      ent.label.scale = 0.55;
      ent.label.font = '600 18px "JetBrains Mono", ui-monospace, monospace';
      ent.label.horizontalOrigin = style
        ? style.hOrigin
        : ox < 0
          ? Cesium.HorizontalOrigin.RIGHT
          : ox > 0
            ? Cesium.HorizontalOrigin.LEFT
            : Cesium.HorizontalOrigin.CENTER;
      ent.label.verticalOrigin = Cesium.VerticalOrigin.CENTER;
      ent.label.showBackground = true;
      ent.label.backgroundColor = labelBg;
      ent.label.backgroundPadding = new Cesium.Cartesian2(5, 3);
      ent.label.disableDepthTestDistance = Number.POSITIVE_INFINITY;
      this._labelEntries.push({
        entity: ent,
        kind: "sat",
        satId: spec.sat_id,
        baseX: ox,
        baseY: oy,
        priority: 3,
        width: Math.max(46, String(spec.sat_id).length * 6.4 + 10),
        height: 15,
        hOrigin: align,
        lastX: ox,
        lastY: oy,
      });
    });

    await this._updateCesiumCloudLayer(0);

    for (const ev of bundle.events || []) {
      const colorHex =
        ev.status === "CAPTURED" ? "#10B981" : ev.status === "DETECTED" ? "#F59E0B" : "#52525B";
      this.extraEntities.push(
        viewer.entities.add({
          id: `evt-${ev.event_id}`,
          position: Cesium.Cartesian3.fromDegrees(ev.lon_deg, ev.lat_deg, 2000),
          point: {
            pixelSize: ev.status === "CAPTURED" ? 6.5 : ev.status === "DETECTED" ? 5.5 : 3,
            color: Cesium.Color.fromCssColorString(colorHex),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 1,
          },
        })
      );
    }

    this._syncCesiumCues(this.t_s);
  }

  _declutterCesiumLabels() {
    if (!this.viewer || !this.cesium || !this._labelEntries.length) return;
    const now = performance.now();
    if (now - this._lastDeclutterMs < 60) return;
    this._lastDeclutterMs = now;

    const Cesium = this.cesium;
    const scene = this.viewer.scene;
    const time = this.viewer.clock.currentTime;
    const toWindow = Cesium.SceneTransforms.worldToWindowCoordinates || Cesium.SceneTransforms.wgs84ToWindowCoordinates;
    if (!toWindow) return;

    const placed = [];
    const conjFloor = (this.bundle && this.bundle.envelope && this.bundle.envelope.conjunction_floor_m) || 1000;
    const fIdx = this._frameIndexAt(this.t_s);
    const frameSats = fIdx >= 0 && this.bundle?.timeline?.[fIdx]?.sats ? this.bundle.timeline[fIdx].sats : null;
    const effectivePriority = (entry) => {
      if (entry.satId && entry.satId === this.selectedSatId) return 0;
      if (entry.kind === "cnj" || entry.kind === "koz") return 1;
      if (entry.satId && frameSats && frameSats[entry.satId]) {
        const st = frameSats[entry.satId];
        if (st.seu_active || st.mode === "SAFE_HOLD" || Number(st.min_conjunction_dist_m) < conjFloor * 2.2) {
          return 2;
        }
      }
      return entry.priority;
    };
    const ordered = [...this._labelEntries].sort((a, b) => effectivePriority(a) - effectivePriority(b));
    const staggerOffsets = [
      [0, 0],
      [0, -18],
      [0, 18],
      [0, -36],
      [0, 36],
      [22, -18],
      [-22, -18],
      [22, 18],
      [-22, 18],
      [0, -54],
      [0, 54],
      [0, -72],
      [0, 72],
      [0, -90],
      [0, 90],
    ];
    const pad = 4;

    const makeBox = (sx, sy, ox, oy, entry) => {
      const x = sx + ox;
      const y = sy + oy;
      let x0 = x;
      if (entry.hOrigin === "CENTER") x0 = x - entry.width / 2;
      else if (entry.hOrigin === "RIGHT") x0 = x - entry.width;
      const y0 = y - entry.height / 2;
      return [x0 - pad, y0 - pad, x0 + entry.width + pad, y0 + entry.height + pad];
    };

    const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

    const canvasW = scene.canvas ? scene.canvas.clientWidth || scene.canvas.width : 0;
    const canvasH = scene.canvas ? scene.canvas.clientHeight || scene.canvas.height : 0;
    const edgeMargin = 8;

    const clampOffset = (sx, sy, ox, oy, entry) => {
      let adjX = ox;
      let adjY = oy;
      if (canvasW > entry.width + edgeMargin * 2) {
        let x0 = sx + adjX;
        if (entry.hOrigin === "CENTER") x0 -= entry.width / 2;
        else if (entry.hOrigin === "RIGHT") x0 -= entry.width;
        if (x0 < edgeMargin) adjX += edgeMargin - x0;
        else if (x0 + entry.width > canvasW - edgeMargin) adjX -= x0 + entry.width - (canvasW - edgeMargin);
      }
      if (canvasH > entry.height + edgeMargin * 2) {
        const y0 = sy + adjY - entry.height / 2;
        if (y0 < edgeMargin) adjY += edgeMargin - y0;
        else if (y0 + entry.height > canvasH - edgeMargin) adjY -= y0 + entry.height - (canvasH - edgeMargin);
      }
      return [adjX, adjY];
    };

    for (const entry of ordered) {
      const ent = entry.entity;
      if (!ent || !ent.label || !ent.position) continue;
      const pos = ent.position.getValue ? ent.position.getValue(time) : null;
      if (!pos) continue;
      const win = toWindow(scene, pos);
      if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) continue;

      let [chosenX, chosenY] = clampOffset(win.x, win.y, entry.baseX, entry.baseY, entry);
      let chosenBox = makeBox(win.x, win.y, chosenX, chosenY, entry);
      for (const [dx, dy] of staggerOffsets) {
        const [candX, candY] = clampOffset(win.x, win.y, entry.baseX + dx, entry.baseY + dy, entry);
        const candBox = makeBox(win.x, win.y, candX, candY, entry);
        if (!placed.some((p) => overlaps(candBox, p))) {
          chosenX = candX;
          chosenY = candY;
          chosenBox = candBox;
          break;
        }
      }
      placed.push(chosenBox);
      if (Math.abs(chosenY - entry.lastY) > 1 || Math.abs(chosenX - entry.lastX) > 1) {
        entry.lastX = chosenX;
        entry.lastY = chosenY;
        ent.label.pixelOffset = new Cesium.Cartesian2(chosenX, chosenY);
      }
    }
  }

  async _updateCesiumCloudLayer(bucket) {
    if (!this.bundle || !this.bundle.cloud_grid || !this.viewer) return;
    if (this.cloudLayerBucket === bucket && this.cloudLayer) {
      this.cloudLayer.show = this.cloudsVisible;
      return;
    }
    this.cloudLayerBucket = bucket;
    const cg = this.bundle.cloud_grid;
    const driftDeg = (cg.drift_deg_per_s || 0) * (bucket * 1200);
    const canvas = createFeatheredCloudCanvas(cg, driftDeg);
    if (!canvas) return;
    const Cesium = this.cesium;
    const url = canvas.toDataURL("image/png");
    const rect = Cesium.Rectangle.fromDegrees(cg.lon_min, cg.lat_min, cg.lon_max, cg.lat_max);
    const provider = Cesium.SingleTileImageryProvider.fromUrl
      ? await Cesium.SingleTileImageryProvider.fromUrl(url, { rectangle: rect })
      : new Cesium.SingleTileImageryProvider({
          url,
          rectangle: rect,
          tileWidth: canvas.width,
          tileHeight: canvas.height,
        });
    if (this.cloudLayer) {
      this.viewer.imageryLayers.remove(this.cloudLayer, true);
    }
    this.cloudLayer = this.viewer.imageryLayers.addImageryProvider(provider);
    this.cloudLayer.show = this.cloudsVisible;
  }

  _syncCesiumCues(t_s) {
    if (!this.viewer || !this.bundle) return;
    const Cesium = this.cesium;
    this.extraEntities = this.extraEntities.filter((ent) => {
      if (String(ent.id).startsWith("cue-arc-")) {
        this.viewer.entities.remove(ent);
        return false;
      }
      return true;
    });
    const activeCues = (this.bundle.cues || []).filter((c) => t_s >= c.t_s - 60 && t_s <= c.t_s + 240);
    for (const cue of activeCues) {
      const src = interpolateSatAt(this.bundle.timeline, cue.source_sat_id, t_s);
      if (!src) continue;
      if (cue.delivered_via === "GS" && (this.bundle.ground_stations || []).length) {
        const gs = this.bundle.ground_stations[0];
        this.extraEntities.push(
          this.viewer.entities.add({
            id: `cue-arc-${cue.cue_id}-GS`,
            polyline: {
              positions: Cesium.Cartesian3.fromDegreesArrayHeights([
                src.lon_deg,
                src.lat_deg,
                src.alt_km * 1000,
                gs.lon_deg,
                gs.lat_deg,
                0,
              ]),
              width: 1.5,
              material: new Cesium.PolylineDashMaterialProperty({
                color: Cesium.Color.fromCssColorString("#F59E0B"),
              }),
            },
          })
        );
      }
    }
  }

  _bundleEpochIso() {
    const interval = this.bundle?.czml?.[0]?.clock?.interval;
    if (interval && typeof interval === "string") {
      const start = interval.split("/")[0];
      if (start && Number.isFinite(Date.parse(start))) return start;
    }
    const firstUtc = this.bundle?.timeline?.[0]?.epoch_utc;
    if (firstUtc && Number.isFinite(Date.parse(firstUtc))) return firstUtc;
    return "2026-06-01T00:00:00Z";
  }

  _frameIndexAt(t_s) {
    const tl = this.bundle?.timeline;
    if (!Array.isArray(tl) || !tl.length) return -1;
    let idx = 0;
    for (let i = 1; i < tl.length; i += 1) {
      if (tl[i].t_s <= t_s) idx = i;
      else break;
    }
    return idx;
  }

  _sampleCloudFraction(latDeg, lonDeg, tS) {
    const cg = this.bundle?.cloud_grid;
    if (!cg || !Array.isArray(cg.values) || !cg.values.length) return null;
    const rows = cg.rows || cg.values.length;
    const cols = cg.cols || cg.values[0]?.length || 0;
    if (!rows || !cols) return null;
    const latMin = Number.isFinite(Number(cg.lat_min)) ? Number(cg.lat_min) : -90;
    const latMax = Number.isFinite(Number(cg.lat_max)) ? Number(cg.lat_max) : 90;
    const lonMin = Number.isFinite(Number(cg.lon_min)) ? Number(cg.lon_min) : -180;
    if (latDeg < latMin || latDeg > latMax) return 0;
    const latSpan = Math.max(1e-6, latMax - latMin);
    const driftDeg = (Number(cg.drift_deg_per_s) || 0) * (Number(tS) || 0);
    const rFloat = Math.max(0, Math.min(rows - 1, ((latDeg - latMin) / latSpan) * (rows - 1)));
    const shiftedLon = wrapLon(lonDeg - driftDeg);
    const cFloat = (((shiftedLon - lonMin) % 360) + 360) % 360 / 360 * cols;
    const r0 = Math.floor(rFloat);
    const r1 = Math.min(rows - 1, r0 + 1);
    const fr = rFloat - r0;
    const c0 = ((Math.floor(cFloat) % cols) + cols) % cols;
    const c1 = (c0 + 1) % cols;
    const fc = cFloat - Math.floor(cFloat);
    const v00 = Number(cg.values[r0]?.[c0]) || 0;
    const v01 = Number(cg.values[r0]?.[c1]) || 0;
    const v10 = Number(cg.values[r1]?.[c0]) || 0;
    const v11 = Number(cg.values[r1]?.[c1]) || 0;
    const top = v00 + (v01 - v00) * fc;
    const bot = v10 + (v11 - v10) * fc;
    return Math.max(0, Math.min(1, top + (bot - top) * fr));
  }

  _getSatWorldCartesian(satId, tS) {
    if (this.cesium && this.czmlSource && this.bundle) {
      const ent = this.czmlSource.entities.getById(satId);
      if (ent && ent.position && typeof ent.position.getValue === "function") {
        const epoch = this.cesium.JulianDate.fromIso8601(this._bundleEpochIso());
        const jd = this.cesium.JulianDate.addSeconds(epoch, tS, new this.cesium.JulianDate());
        const val = ent.position.getValue(jd);
        if (val && Number.isFinite(val.x) && Number.isFinite(val.y) && Number.isFinite(val.z)) {
          return val;
        }
      }
    }
    const cart = this.czmlCartesians.get(satId);
    const interp = interpolateCzmlCartesian(cart, tS);
    return interp && this.cesium?.Cartesian3
      ? new this.cesium.Cartesian3(interp[0], interp[1], interp[2])
      : interp;
  }

  _computeWorldRicBasis(satId, tS) {
    const toArr = (v) => {
      if (!v) return null;
      if (Array.isArray(v) && v.length >= 3) return [v[0], v[1], v[2]];
      if (Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) return [v.x, v.y, v.z];
      return null;
    };
    if (this.cesium && this.czmlSource && this.bundle) {
      const ent = this.czmlSource.entities.getById(satId);
      if (ent && ent.position && typeof ent.position.getValue === "function") {
        const tl = this.bundle.timeline;
        const maxT = Array.isArray(tl) && tl.length ? Number(tl[tl.length - 1].t_s) || 0 : tS + 10;
        const tC = Math.max(0, Math.min(maxT, tS));
        const dt = 5;
        const t0 = Math.max(0, tC - dt);
        const t1 = Math.min(maxT, tC + dt);
        const p = toArr(this._getSatWorldCartesian(satId, tC));
        const pPrev = toArr(this._getSatWorldCartesian(satId, t0));
        const pNext = toArr(this._getSatWorldCartesian(satId, t1));
        if (p && pPrev && pNext && t1 > t0) {
          const v = vecSub(pNext, pPrev);
          const rHat = vecUnit(p);
          const cHat = vecUnit(vecCross(p, v));
          const iHat = vecUnit(vecCross(cHat, rHat));
          return { p, rHat, iHat, cHat };
        }
      }
    }
    return computeRicBasis(this.czmlCartesians.get(satId), tS);
  }

  _updateWave3Overlays() {
    if (!this.layers3d || this.mode !== "cesium" || !this.viewer) return;
    const fIdx = this._frameIndexAt(this.t_s);
    const frameState = fIdx >= 0 ? this.bundle.timeline[fIdx] : null;
    this.layers3d.updateCesium(this.t_s, {
      frame: this.referenceFrame,
      targetSatId: this.relativeTargetId,
      satPositionFn: (satId, tS) => this._getSatWorldCartesian(satId, tS),
      ricBasisFn: (satId, tS) => this._computeWorldRicBasis(satId, tS),
      frameState,
      cloudFractionFn: (latDeg, lonDeg, tS) => this._sampleCloudFraction(latDeg, lonDeg, tS),
    });
  }

  setLayerState(key, enabled) {
    if (!Object.prototype.hasOwnProperty.call(LAYER_REGISTRY, key)) return false;
    const result = this.layers3d.setLayerState(key, enabled);
    if (this.mode === "cesium" && this.viewer) {
      this._updateWave3Overlays();
      this.viewer.scene?.requestRender?.();
    } else {
      this._renderCanvas();
    }
    return result;
  }

  getLayerState() {
    return { ...this.layers3d.state };
  }

  setDataMode(mode) {
    this.dataMode = mode === "live" ? "live" : "replay";
    this.layers3d.setDataMode(this.dataMode);
    if (this.mode === "cesium" && this.viewer) {
      this._updateWave3Overlays();
      this.viewer.scene?.requestRender?.();
    } else {
      this._renderCanvas();
    }
    return this.dataMode;
  }

  setEonetEvents(events) {
    const sanitized = this.layers3d.setEonetEvents(events);
    if (this.mode === "cesium" && this.viewer) {
      this.viewer.scene?.requestRender?.();
    } else {
      this._renderCanvas();
    }
    return sanitized;
  }

  getOverlaySummary() {
    return this.layers3d.getOverlaySummary();
  }

  flyToLatLon(latDeg, lonDeg, altM = 3_200_000, { instant = false } = {}) {
    const lat = Number(latDeg);
    const lon = Number(lonDeg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const clampedLat = Math.max(-89, Math.min(89, lat));
    const wrappedLon = wrapLon(lon);
    const alt = Number.isFinite(Number(altM)) && Number(altM) > 1000 ? Number(altM) : 3_200_000;
    if (this.layers3d.state.boresight) {
      this.layers3d.setLayerState("boresight", false);
    }
    this.viewCenterLat = Math.max(-65, Math.min(65, clampedLat));
    this.viewCenterLon = wrappedLon;
    this.viewZoom = Math.max(1.0, Math.min(4.5, 11_000_000 / alt));
    if (this.mode === "cesium" && this.viewer && this.cesium) {
      this.viewer.trackedEntity = undefined;
      const destination = this.cesium.Cartesian3.fromDegrees(wrappedLon, clampedLat, alt);
      if (instant) this.viewer.camera.setView({ destination });
      else this.viewer.camera.flyTo({ destination, duration: 0.65 });
      return;
    }
    this._renderCanvas();
  }

  applyCameraHotkey(hotkeyId) {
    if (hotkeyId === "global") {
      this.layers3d.setLayerState("boresight", false);
      if (this.referenceFrame === "RIC") {
        this.setReferenceFrame("FIXED", this.relativeTargetId);
      }
      this.setViewPreset("equatorial");
      return true;
    }
    if (hotkeyId === "asean") {
      this.layers3d.setLayerState("boresight", false);
      if (this.referenceFrame === "RIC") {
        this.setReferenceFrame("FIXED", this.relativeTargetId);
      }
      this.flyToLatLon(1.35, 103.82, 3_600_000);
      return true;
    }
    if (hotkeyId === "boresight") {
      if (this.referenceFrame === "RIC") {
        this.setReferenceFrame("FIXED", this.relativeTargetId);
      }
      if (!this.layers3d.state.boresight) {
        this.setLayerState("boresight", true);
      } else if (this.mode === "cesium" && this.viewer) {
        this._updateWave3Overlays();
        this.viewer.scene?.requestRender?.();
      } else {
        this._renderCanvas();
      }
      return this.layers3d.state.boresight;
    }
    if (hotkeyId === "ric") {
      this.layers3d.setLayerState("boresight", false);
      this.setReferenceFrame("RIC", this.relativeTargetId);
      return true;
    }
    if (hotkeyId === "terminator") {
      this.layers3d.setLayerState("boresight", false);
      if (this.referenceFrame === "RIC") {
        this.setReferenceFrame("FIXED", this.relativeTargetId);
      }
      const baseMs = Date.parse(this._bundleEpochIso()) || Date.UTC(2026, 5, 1, 0, 0, 0);
      const epochDate = new Date(baseMs + (Number(this.t_s) || 0) * 1000);
      const sub = subsolarPoint(epochDate);
      const ring = computeTerminatorRing(epochDate, 72);
      let targetLon = wrapLon(sub.lon_deg + 90);
      let targetLat = 0;
      let bestAbsLat = Infinity;
      for (const [lon, lat] of ring) {
        if (Math.abs(lat) < bestAbsLat) {
          bestAbsLat = Math.abs(lat);
          targetLon = lon;
          targetLat = lat;
        }
      }
      this.flyToLatLon(targetLat, targetLon, 13_500_000);
      return true;
    }
    return false;
  }

  setTime(t_s) {
    this.t_s = t_s;
    if (!this.bundle) return;
    if (this.mode === "cesium" && this.viewer) {
      const Cesium = this.cesium;
      const epoch = Cesium.JulianDate.fromIso8601(this._bundleEpochIso());
      this.viewer.clock.currentTime = Cesium.JulianDate.addSeconds(epoch, t_s, new Cesium.JulianDate());
      const bucket = Math.floor(t_s / 1200);
      if (bucket !== this.cloudLayerBucket && this.bundle.cloud_grid) {
        this._updateCesiumCloudLayer(bucket);
      }
      this._syncCesiumCues(t_s);
      this._updateWave3Overlays();
      return;
    }
    const bucket = Math.floor(t_s / 1200);
    if (bucket !== this.cloudBucket && this.bundle.cloud_grid) {
      this.cloudBucket = bucket;
      const driftDeg = (this.bundle.cloud_grid.drift_deg_per_s || 0) * (bucket * 1200);
      this.cloudCanvas = createFeatheredCloudCanvas(this.bundle.cloud_grid, driftDeg);
    }
    this._renderCanvas();
  }

  setCloudsVisible(visible) {
    this.cloudsVisible = Boolean(visible);
    if (this.mode === "cesium" && this.cloudLayer) {
      this.cloudLayer.show = this.cloudsVisible;
      return;
    }
    this._renderCanvas();
  }

  getCanvas() {
    if (this.mode === "cesium" && this.viewer && this.viewer.scene) {
      return this.viewer.scene.canvas;
    }
    return this.canvas;
  }

  forceRender() {
    if (this.mode === "cesium" && this.viewer && this.viewer.scene) {
      this.viewer.scene.render();
      return;
    }
    this._renderCanvas();
  }

  async setAuroraPoints(points) {
    this.auroraPoints = Array.isArray(points) ? points : [];
    const version = ++this._auroraVersion;
    this.auroraCanvas = createAuroraCanvas(this.auroraPoints, 1024, 512);
    await this.readyPromise;
    if (version !== this._auroraVersion) return;

    if (this.mode === "cesium" && this.viewer) {
      if (this.auroraLayer) {
        this.viewer.imageryLayers.remove(this.auroraLayer, true);
        this.auroraLayer = null;
      }
      if (!this.auroraCanvas) return;
      const Cesium = this.cesium;
      const url = this.auroraCanvas.toDataURL("image/png");
      const provider = Cesium.SingleTileImageryProvider.fromUrl
        ? await Cesium.SingleTileImageryProvider.fromUrl(url, {
            rectangle: Cesium.Rectangle.MAX_VALUE,
          })
        : new Cesium.SingleTileImageryProvider({
            url,
            rectangle: Cesium.Rectangle.MAX_VALUE,
            tileWidth: this.auroraCanvas.width,
            tileHeight: this.auroraCanvas.height,
          });
      if (version !== this._auroraVersion) return;
      const layer = this.viewer.imageryLayers.addImageryProvider(provider);
      layer.alpha = 0.72;
      layer.brightness = 1.15;
      this.auroraLayer = layer;
      return;
    }
    this._renderCanvas();
  }

  setViewPreset(preset, { instant = false } = {}) {
    if (preset === "3d" || preset === "2d") {
      this.viewMode = preset;
      if (this.mode === "cesium" && this.viewer) {
        if (preset === "3d") this.viewer.scene.morphTo3D(0);
        else this.viewer.scene.morphTo2D(0);
        if (this.starfield) this.starfield.show = preset === "3d";
      } else {
        this.viewZoom = preset === "3d" ? 1.05 : 1.0;
        this._renderCanvas();
      }
      this.onEngineReady(this.mode, this.viewMode);
      return;
    }

    if (preset === "singapore") {
      this.viewCenterLon = 103.82;
      this.viewCenterLat = 1.35;
      this.viewZoom = this.viewMode === "3d" ? 1.85 : 2.65;
      if (this.mode === "cesium" && this.viewer) {
        this.viewer.trackedEntity = undefined;
        const destination = this.cesium.Cartesian3.fromDegrees(103.82, 1.35, 3600000);
        if (instant) this.viewer.camera.setView({ destination });
        else this.viewer.camera.flyTo({ destination, duration: 0.6 });
        return;
      }
    } else {
      this.viewCenterLon = 103.8;
      this.viewCenterLat = 1.35;
      this.viewZoom = 1.0;
      if (this.mode === "cesium" && this.viewer) {
        this.viewer.trackedEntity = undefined;
        const eqHeight = this.container.clientWidth && this.container.clientWidth < 520 ? 18000000 : 12200000;
        const destination = this.cesium.Cartesian3.fromDegrees(103.8, 1.35, eqHeight);
        if (instant) this.viewer.camera.setView({ destination });
        else this.viewer.camera.flyTo({ destination, duration: 0.6 });
        return;
      }
    }
    this._renderCanvas();
  }

  centerOnConstellation(t_s, { instant = true } = {}) {
    if (!this.bundle || !this.bundle.sat_specs || !this.bundle.timeline) {
      this.setViewPreset("equatorial", { instant });
      return;
    }
    const positions = [];
    for (const spec of this.bundle.sat_specs) {
      const st = interpolateSatAt(this.bundle.timeline, spec.sat_id, t_s);
      if (st) positions.push(st);
    }
    const center = circularMeanLonLat(positions);
    if (!center) {
      this.setViewPreset("equatorial", { instant });
      return;
    }
    this.viewCenterLon = center.lonDeg;
    this.viewCenterLat = Math.max(-25, Math.min(25, center.latDeg));
    this.viewZoom = 1.0;
    if (this.mode === "cesium" && this.viewer) {
      const eqHeight = this.container.clientWidth && this.container.clientWidth < 520 ? 18000000 : 12200000;
      const destination = this.cesium.Cartesian3.fromDegrees(center.lonDeg, center.latDeg, eqHeight);
      if (instant) this.viewer.camera.setView({ destination });
      else this.viewer.camera.flyTo({ destination, duration: 0.6 });
      return;
    }
    this._renderCanvas();
  }

  setReferenceFrame(frame, targetSatId) {
    this.referenceFrame = frame === "RIC" ? "RIC" : "FIXED";
    if (targetSatId) {
      this.relativeTargetId = targetSatId;
    }
    if (this.mode === "cesium" && this.viewer) {
      this._applyCesiumReferenceFrame();
      return;
    }
    this._renderCanvas();
  }

  _applyCesiumReferenceFrame() {
    if (!this.viewer || !this.czmlSource || !this.bundle) return;
    const Cesium = this.cesium;
    const viewer = this.viewer;

    if (this.ricKeepoutEntity) {
      this._labelEntries = this._labelEntries.filter((le) => le.entity !== this.ricKeepoutEntity);
      viewer.entities.remove(this.ricKeepoutEntity);
      this.ricKeepoutEntity = null;
    }

    const satSpecs = this.bundle.sat_specs || [];
    const isTcas = Boolean(this.bundle.tcas_meta);
    if (this.referenceFrame === "RIC") {
      const targetId = this.relativeTargetId;
      const targetEnt = this.czmlSource.entities.getById(targetId);
      for (const pkt of this.bundle.czml || []) {
        if (!pkt || !pkt.id || pkt.id === "document") continue;
        const ent = this.czmlSource.entities.getById(pkt.id);
        if (!ent || !ent.path) continue;
        ent.path.relativeTo =
          pkt.id === targetId ? undefined : new Cesium.ConstantProperty(targetId);
        if (isTcas) {
          ent.path.leadTime = new Cesium.ConstantProperty(1800);
          ent.path.trailTime = new Cesium.ConstantProperty(1800);
        }
      }
      if (targetEnt) {
        const floorM = (this.bundle.envelope && this.bundle.envelope.conjunction_floor_m) || 1000;
        const ringColor = Cesium.Color.fromCssColorString(isTcas ? "#EF4444" : "#06B6D4");
        this.ricKeepoutEntity = viewer.entities.add({
          id: "ric-keepout-ring",
          position: targetEnt.position,
          ellipsoid: {
            radii: new Cesium.Cartesian3(floorM, floorM, floorM),
            material: ringColor.withAlpha(isTcas ? 0.11 : 0.14),
            outline: true,
            outlineColor: ringColor.withAlpha(0.85),
            outlineWidth: 1.5,
            slicePartitions: 20,
            stackPartitions: 16,
          },
          point: {
            pixelSize: 22,
            color: Cesium.Color.TRANSPARENT,
            outlineColor: ringColor,
            outlineWidth: 2,
          },
          label: {
            text: `KOZ ${Math.round(floorM)} m`,
            font: '600 9.5px "JetBrains Mono", ui-monospace, monospace',
            fillColor: ringColor,
            pixelOffset: new Cesium.Cartesian2(20, -24),
            horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("#050507").withAlpha(0.88),
            backgroundPadding: new Cesium.Cartesian2(4, 2),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
        });
        this._labelEntries.push({
          entity: this.ricKeepoutEntity,
          kind: "koz",
          baseX: 20,
          baseY: -24,
          priority: 1,
          width: `KOZ ${Math.round(floorM)} m`.length * 6.0 + 8,
          height: 15,
          hOrigin: "LEFT",
          lastX: 20,
          lastY: -24,
        });
        const viewRange = isTcas ? Math.max(4800, Math.min(6200, floorM * 5.2)) : 216000;
        targetEnt.viewFrom = new Cesium.ConstantProperty(
          new Cesium.Cartesian3(-viewRange * 0.62, -viewRange * 0.58, viewRange * 0.52)
        );
        viewer.trackedEntity = targetEnt;
      }
      this._updateWave3Overlays();
      return;
    }

    for (const pkt of this.bundle.czml || []) {
      if (!pkt || !pkt.id || pkt.id === "document") continue;
      const ent = this.czmlSource.entities.getById(pkt.id);
      if (!ent) continue;
      if (ent.path) {
        ent.path.relativeTo = this.originalPathRelativeTo.get(pkt.id);
        const origTiming = this.originalPathTiming.get(pkt.id);
        if (origTiming) {
          ent.path.leadTime = origTiming.leadTime;
          ent.path.trailTime = origTiming.trailTime;
        }
      }
      if (satSpecs.some((s) => s.sat_id === pkt.id)) {
        ent.viewFrom = undefined;
      }
    }
    viewer.trackedEntity = undefined;
    this.setViewPreset("equatorial");
    this._updateWave3Overlays();
  }

  focusSatellite(satId) {
    this.selectedSatId = satId;
    this._lastDeclutterMs = 0;
    if (!this.bundle) return;
    if (this.referenceFrame === "RIC") {
      if (this.mode !== "cesium") this._renderCanvas();
      return;
    }
    const st = interpolateSatAt(this.bundle.timeline, satId, this.t_s);
    if (!st) return;
    if (this.mode === "cesium" && this.viewer) {
      this.viewer.camera.flyTo({
        destination: this.cesium.Cartesian3.fromDegrees(st.lon_deg, st.lat_deg, 5500000),
        duration: 0.6,
      });
      return;
    }
    this.viewCenterLon = st.lon_deg;
    this.viewCenterLat = Math.max(-25, Math.min(25, st.lat_deg));
    this.viewZoom = Math.max(this.viewZoom, 1.65);
    this._renderCanvas();
  }

  _project(lonDeg, latDeg, w, h) {
    if (this.viewMode === "3d") {
      const r = Math.min(w, h) * 0.43 * this.viewZoom;
      const cx = w / 2;
      const cy = h / 2;
      const lam = (lonDeg * Math.PI) / 180;
      const phi = (latDeg * Math.PI) / 180;
      const lam0 = (this.viewCenterLon * Math.PI) / 180;
      const phi0 = (this.viewCenterLat * Math.PI) / 180;
      const cosC = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam - lam0);
      const x = cx + r * Math.cos(phi) * Math.sin(lam - lam0);
      const y = cy - r * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam - lam0));
      return { x, y, visible: cosC >= 0, cosC };
    }
    const spanLon = 360 / this.viewZoom;
    const pxPerDeg = w / spanLon;
    let dLon = wrapLon(lonDeg - this.viewCenterLon);
    const x = w / 2 + dLon * pxPerDeg;
    const y = h / 2 - (latDeg - this.viewCenterLat) * pxPerDeg;
    return { x, y, visible: x >= -30 && x <= w + 30 && y >= -30 && y <= h + 30, dLon };
  }

  _renderCanvas() {
    if (!this.canvas || !this.ctx) return;
    const ctx = this.ctx;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);

    if (this.referenceFrame === "RIC" && this.bundle) {
      this._renderRicFrame(ctx, w, h);
      ctx.restore();
      return;
    }

    if (this.viewMode === "3d") {
      this._renderOrtho3D(ctx, w, h);
    } else {
      this._renderEquirect2D(ctx, w, h);
    }

    if (this.bundle) {
      this._renderOverlays(ctx, w, h);
      const fIdx = this._frameIndexAt(this.t_s);
      const frameState = fIdx >= 0 ? this.bundle.timeline[fIdx] : null;
      this.layers3d.render2D(ctx, {
        project: (lon, lat, pw, ph) => this._project(lon, lat, pw, ph),
        w,
        h,
        t_s: this.t_s,
        frame: this.referenceFrame,
        frameState,
      });
    }

    ctx.restore();
  }

  _renderRicFrame(ctx, w, h) {
    const targetId = this.relativeTargetId;
    const targetCart = this.czmlCartesians.get(targetId);
    const basis = computeRicBasis(targetCart, this.t_s);
    const cx = w / 2;
    const cy = h / 2;
    const radiusPx = Math.min(w, h) * 0.39;

    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 1;
    for (let x = cx % 60; x < w; x += 60) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = cy % 60; y < h; y += 60) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    if (!basis) {
      ctx.fillStyle = "#8A8A94";
      ctx.font = '11px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(`RIC frame awaiting CZML cartesian samples for ${targetId}`, 20, cy);
      return;
    }

    const specs = this.bundle.sat_specs || [];
    const isTcas = Boolean(this.bundle.tcas_meta);
    const tcasMeta = this.bundle.tcas_meta || {};
    const floorM = (this.bundle.envelope && this.bundle.envelope.conjunction_floor_m) || 1000;
    const tcaS = isTcas ? Number(tcasMeta.post_burn_tca_s || tcasMeta.tca_s || 1800) : 0;
    const burnS = isTcas ? Number(tcasMeta.burn_s || 600) : 0;
    const relStates = [];
    let maxSpanKm = isTcas ? (floorM / 1000) * 1.15 : 50;
    for (const spec of specs) {
      const cart = this.czmlCartesians.get(spec.sat_id);
      const pos = interpolateCzmlCartesian(cart, this.t_s);
      if (!pos) continue;
      const d = vecSub(pos, basis.p);
      const rKm = vecDot(d, basis.rHat) / 1000;
      const iKm = vecDot(d, basis.iHat) / 1000;
      const cKm = vecDot(d, basis.cHat) / 1000;
      maxSpanKm = Math.max(maxSpanKm, Math.abs(rKm), Math.abs(iKm));
      relStates.push({ spec, rKm, iKm, cKm });
    }
    if (isTcas) {
      const cnjCart = this.czmlCartesians.get("CNJ-DUAL-OP-TCA");
      const tcaBasis = computeRicBasis(targetCart, tcaS) || basis;
      if (cnjCart && cnjCart.length >= 4) {
        const dCnj = vecSub([cnjCart[1], cnjCart[2], cnjCart[3]], tcaBasis.p);
        maxSpanKm = Math.max(
          maxSpanKm,
          Math.abs(vecDot(dCnj, tcaBasis.rHat) / 1000),
          Math.abs(vecDot(dCnj, tcaBasis.iHat) / 1000)
        );
      }
      if (Math.abs(this.t_s - tcaS) <= 900) {
        maxSpanKm = Math.min(maxSpanKm, 5.0);
      }
    }
    const baseScaleKm = isTcas
      ? Math.max(2.1, (maxSpanKm * 1.32) / Math.max(0.4, this.viewZoom))
      : Math.max(25, (maxSpanKm * 1.18) / Math.max(0.6, this.viewZoom));
    const scaleKm = baseScaleKm;
    const pxPerKm = radiusPx / scaleKm;

    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - radiusPx * 1.1, cy);
    ctx.lineTo(cx + radiusPx * 1.1, cy);
    ctx.moveTo(cx, cy - radiusPx * 1.05);
    ctx.lineTo(cx, cy + radiusPx * 1.05);
    ctx.stroke();

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
    [0.33, 0.66, 1.0].forEach((frac) => {
      const rr = radiusPx * frac;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = "#8A8A94";
      ctx.font = '9px "JetBrains Mono", ui-monospace, monospace';
      const ringDist = scaleKm * frac;
      const ringLbl = scaleKm < 10 ? `${Math.round(ringDist * 1000)} m` : `${ringDist.toFixed(0)} km`;
      ctx.fillText(ringLbl, cx + rr + 4, cy - 4);
    });
    ctx.setLineDash([]);

    const trueKozPx = (floorM / 1000) * pxPerKm;
    const kozClamped = trueKozPx < 12;
    const kozPx = kozClamped ? 12 : trueKozPx;
    ctx.save();
    ctx.strokeStyle = "#EF4444";
    ctx.fillStyle = "rgba(239, 68, 68, 0.10)";
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(cx, cy, kozPx, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = "#EF4444";
    ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(
      kozClamped ? `KOZ ${Math.round(floorM)} m (NOT TO SCALE)` : `KOZ ${Math.round(floorM)} m`,
      cx + kozPx + 6,
      cy + 12
    );

    ctx.fillStyle = "#D4D4D8";
    ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("+R (RADIAL)", cx + 6, cy - radiusPx * 1.02 + 10);
    ctx.fillText("+I (IN-TRACK)", cx + radiusPx * 0.72, cy + 14);
    const spanLbl = scaleKm < 10 ? `±${Math.round(scaleKm * 1000)} m` : `±${scaleKm.toFixed(0)} km`;
    const tcasSuffix = isTcas
      ? `  |  TCAS ${String(tcasMeta.peer_mode || "").toUpperCase()}  |  POST-MISS ${Math.round(Number(tcasMeta.post_miss_m || 0))} m`
      : "";
    ctx.fillStyle = "#A1A1AA";
    ctx.fillText(`RIC / LVLH RELATIVE TO ${targetId}  |  SPAN ${spanLbl}${tcasSuffix}`, 14, h - 42);

    if (isTcas) {
      const tcaBasis = computeRicBasis(targetCart, tcaS) || basis;
      const drawArc = (cartId, startT, endT, stepT, stroke, dash, width) => {
        const cart = this.czmlCartesians.get(cartId);
        if (!cart) return;
        ctx.save();
        ctx.strokeStyle = stroke;
        ctx.lineWidth = width;
        if (dash.length) ctx.setLineDash(dash);
        ctx.beginPath();
        let started = false;
        for (let ts = startT; ts <= endT; ts += stepT) {
          const b = computeRicBasis(targetCart, ts);
          const pos = interpolateCzmlCartesian(cart, ts);
          if (!b || !pos) continue;
          const d = vecSub(pos, b.p);
          const px = cx + (vecDot(d, b.iHat) / 1000) * pxPerKm;
          const py = cy - (vecDot(d, b.rHat) / 1000) * pxPerKm;
          if (!started) {
            ctx.moveTo(px, py);
            started = true;
          } else {
            ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        ctx.restore();
      };

      const maxT = (this.bundle.timeline && this.bundle.timeline.length)
        ? this.bundle.timeline[this.bundle.timeline.length - 1].t_s
        : 3600;
      const winStart = Math.max(burnS, tcaS - 900);
      const winEnd = Math.min(maxT, tcaS + 600);
      drawArc("OP-A-UNMITIGATED", winStart, winEnd, 30, "rgba(239, 68, 68, 0.85)", [5, 4], 1.4);
      drawArc("OP-B-UNMITIGATED", winStart, winEnd, 30, "rgba(239, 68, 68, 0.7)", [5, 4], 1.4);
      for (const spec of specs) {
        if (spec.sat_id === targetId) continue;
        const peerColor = spec.sat_id.includes("OP-B") ? "rgba(245, 158, 11, 0.85)" : "rgba(6, 182, 212, 0.85)";
        drawArc(spec.sat_id, Math.max(0, burnS - 60), Math.min(maxT, Math.max(this.t_s, tcaS + 240)), 30, peerColor, [], 1.8);
      }

      const cnjCart = this.czmlCartesians.get("CNJ-DUAL-OP-TCA");
      if (cnjCart && cnjCart.length >= 4) {
        const dCnj = vecSub([cnjCart[1], cnjCart[2], cnjCart[3]], tcaBasis.p);
        const cpx = cx + (vecDot(dCnj, tcaBasis.iHat) / 1000) * pxPerKm;
        const cpy = cy - (vecDot(dCnj, tcaBasis.rHat) / 1000) * pxPerKm;
        ctx.save();
        ctx.strokeStyle = "#EF4444";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(cpx - 5, cpy - 5);
        ctx.lineTo(cpx + 5, cpy + 5);
        ctx.moveTo(cpx + 5, cpy - 5);
        ctx.lineTo(cpx - 5, cpy + 5);
        ctx.stroke();
        ctx.font = '600 8.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillStyle = "rgba(5, 5, 7, 0.9)";
        const cnjLbl = `PIERCING TCA ${Math.round(Number(tcasMeta.pre_miss_m || 120))} m`;
        const cw = ctx.measureText(cnjLbl).width;
        ctx.fillRect(cpx + 7, cpy - 7, cw + 6, 12);
        ctx.fillStyle = "#EF4444";
        ctx.fillText(cnjLbl, cpx + 10, cpy + 2);
        ctx.restore();
      }

      const tcaTubes = (this.bundle.reachability_tubes || []).filter((tb) => tb && tb.is_tca);
      for (const tube of tcaTubes) {
        const isOpB = String(tube.sat_id).includes("OP-B");
        const pktId = isOpB ? "TUBE-OP-B-TCA" : "TUBE-OP-A-TCA";
        const tubeCart = this.czmlCartesians.get(pktId);
        let rKm = 0;
        let iKm = 0;
        if (tubeCart && tubeCart.length >= 4) {
          const dTube = vecSub([tubeCart[1], tubeCart[2], tubeCart[3]], tcaBasis.p);
          rKm = vecDot(dTube, tcaBasis.rHat) / 1000;
          iKm = vecDot(dTube, tcaBasis.iHat) / 1000;
        } else if (Array.isArray(tube.center_ric_m)) {
          rKm = tube.center_ric_m[0] / 1000;
          iKm = tube.center_ric_m[1] / 1000;
        }
        const tx = cx + iKm * pxPerKm;
        const ty = cy - rKm * pxPerKm;
        const axes = Array.isArray(tube.semi_axes_ric_m) ? tube.semi_axes_ric_m : [150, 110, 30];
        const rx = Math.max(8, (axes[1] / 1000) * pxPerKm);
        const ry = Math.max(8, (axes[0] / 1000) * pxPerKm);
        const stroke = isOpB ? "#F59E0B" : "#06B6D4";
        const fill = isOpB ? "rgba(245, 158, 11, 0.16)" : "rgba(6, 182, 212, 0.16)";

        ctx.save();
        ctx.fillStyle = fill;
        ctx.strokeStyle = stroke;
        ctx.lineWidth = 1.4;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.ellipse(tx, ty, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.font = '600 8.5px "JetBrains Mono", ui-monospace, monospace';
        const lbl = `${isOpB ? "OP-B" : "OP-A"} 3-SIGMA TUBE`;
        const lw = ctx.measureText(lbl).width;
        const ly = isOpB ? ty - ry - 15 : ty + ry + 5;
        ctx.fillStyle = "rgba(5, 5, 7, 0.9)";
        ctx.fillRect(tx - lw / 2 - 3, ly, lw + 6, 12);
        ctx.fillStyle = stroke;
        ctx.fillText(lbl, tx - lw / 2, ly + 9);
        ctx.restore();
      }
    } else {
      const trailStart = Math.max(0, this.t_s - 1800);
      for (const spec of specs) {
        if (spec.sat_id === targetId) continue;
        const cart = this.czmlCartesians.get(spec.sat_id);
        if (!cart) continue;
        const isScout = spec.role !== "OPTICAL_IMAGER";
        ctx.save();
        ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.62)" : "rgba(212, 212, 216, 0.36)";
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        let started = false;
        let lastTs = -1;
        for (let ts = trailStart; ts <= this.t_s; ts += 60) {
          const b = computeRicBasis(targetCart, ts);
          const pos = interpolateCzmlCartesian(cart, ts);
          if (!b || !pos) continue;
          const d = vecSub(pos, b.p);
          const px = cx + (vecDot(d, b.iHat) / 1000) * pxPerKm;
          const py = cy - (vecDot(d, b.rHat) / 1000) * pxPerKm;
          if (!started) { ctx.moveTo(px, py); started = true; }
          else ctx.lineTo(px, py);
          lastTs = ts;
        }
        if (lastTs < this.t_s) {
          const pos = interpolateCzmlCartesian(cart, this.t_s);
          if (pos) {
            const d = vecSub(pos, basis.p);
            const px = cx + (vecDot(d, basis.iHat) / 1000) * pxPerKm;
            const py = cy - (vecDot(d, basis.rHat) / 1000) * pxPerKm;
            if (!started) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    this.satScreenPts = [];
    const ricPlaced = [];
    const ricOverlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    for (const item of relStates) {
      const { spec, rKm, iKm, cKm } = item;
      const isTarget = spec.sat_id === targetId;
      const isScout = spec.role !== "OPTICAL_IMAGER";
      const isOpB = isTcas && spec.sat_id.includes("OP-B");
      const px = cx + iKm * pxPerKm;
      const py = cy - rKm * pxPerKm;
      this.satScreenPts.push({ satId: spec.sat_id, x: px, y: py });

      ctx.save();
      ctx.fillStyle = isOpB ? "#F59E0B" : isTarget ? "#06B6D4" : isScout ? "#06B6D4" : "#FFFFFF";
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = 1.5;
      if (isScout || isTarget) {
        ctx.translate(px, py);
        ctx.rotate(Math.PI / 4);
        const sz = isTarget ? 10 : 8;
        ctx.fillRect(-sz / 2, -sz / 2, sz, sz);
        ctx.strokeRect(-sz / 2, -sz / 2, sz, sz);
      } else {
        ctx.fillRect(px - 4, py - 4, 8, 8);
        ctx.strokeRect(px - 4, py - 4, 8, 8);
      }
      ctx.restore();

      const cUnit = isTcas ? `${(cKm * 1000).toFixed(0)}m` : `${cKm.toFixed(1)}km`;
      const label = isTarget
        ? `${spec.sat_id} (ORIGIN)`
        : `${spec.sat_id}  C:${cKm >= 0 ? "+" : ""}${cUnit}`;
      ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(label).width;
      let ly = py - 9;
      for (const dy of [0, -16, 16, -32, 32]) {
        const box = [px + 9, py - 9 + dy, px + 15 + tw, py + 4 + dy];
        if (!ricPlaced.some((p) => ricOverlaps(box, p))) {
          ly = py - 9 + dy;
          ricPlaced.push(box);
          break;
        }
      }
      ctx.fillStyle = "rgba(5, 5, 7, 0.9)";
      ctx.fillRect(px + 9, ly, tw + 6, 13);
      ctx.fillStyle = isOpB ? "#F59E0B" : isTarget ? "#06B6D4" : isScout ? "#06B6D4" : "#FFFFFF";
      ctx.fillText(label, px + 12, ly + 10);
    }
  }

  _renderEquirect2D(ctx, w, h) {
    const spanLon = 360 / this.viewZoom;
    const pxPerDeg = w / spanLon;
    const mapH = 180 * pxPerDeg;
    const topY = h / 2 - (90 - this.viewCenterLat) * pxPerDeg;
    const shiftX = -((wrapLon(this.viewCenterLon) + 180) / 360) * (360 * pxPerDeg) + w / 2;

    const fullW = 360 * pxPerDeg;
    for (const tile of [-1, 0, 1]) {
      const ox = shiftX + tile * fullW;
      if (ox + fullW < 0 || ox > w) continue;
      ctx.drawImage(this.earthCanvas, ox, topY, fullW, mapH);
      if (this.cloudsVisible && this.cloudCanvas && this.bundle && this.bundle.cloud_grid) {
        const cg = this.bundle.cloud_grid;
        const cTop = h / 2 - (cg.lat_max - this.viewCenterLat) * pxPerDeg;
        const cH = (cg.lat_max - cg.lat_min) * pxPerDeg;
        ctx.drawImage(this.cloudCanvas, ox, cTop, fullW, cH);
      }
      if (this.auroraCanvas) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.78;
        ctx.drawImage(this.auroraCanvas, ox, topY, fullW, mapH);
        ctx.restore();
      }
    }

    ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
    ctx.font = '8.5px "JetBrains Mono", ui-monospace, monospace';
    for (const lat of [-10, 0, 10]) {
      const py = h / 2 - (lat - this.viewCenterLat) * pxPerDeg;
      if (py > 70 && py < h - 42) {
        ctx.fillText(lat === 0 ? "EQ 0°" : `${lat > 0 ? "+" : ""}${lat}°`, 10, py - 3);
      }
    }
  }

  _renderOrtho3D(ctx, w, h) {
    const r = Math.min(w, h) * 0.43 * this.viewZoom;
    const cx = w / 2;
    const cy = h / 2;

    const starRng = mulberry32(0x5072e17);
    for (let i = 0; i < 160; i += 1) {
      const sx = starRng() * w;
      const sy = starRng() * h;
      if (Math.hypot(sx - cx, sy - cy) <= r + 10) continue;
      const alpha = 0.2 + Math.pow(starRng(), 1.8) * 0.55;
      const sz = 0.7 + Math.pow(starRng(), 2.2) * 0.9;
      ctx.fillStyle = `rgba(224, 242, 254, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, sz, 0, Math.PI * 2);
      ctx.fill();
    }

    const limb = ctx.createRadialGradient(cx, cy, Math.max(1, r * 0.96), cx, cy, r + 14);
    limb.addColorStop(0, "rgba(0, 0, 0, 0.0)");
    limb.addColorStop(0.24, "rgba(186, 230, 253, 0.24)");
    limb.addColorStop(0.5, "rgba(6, 182, 212, 0.16)");
    limb.addColorStop(1, "rgba(0, 0, 0, 0.0)");
    ctx.fillStyle = limb;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 14, 0, Math.PI * 2);
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    const oceanGrad = ctx.createRadialGradient(cx, cy, r * 0.1, cx, cy, r);
    oceanGrad.addColorStop(0, "#060D16");
    oceanGrad.addColorStop(0.75, "#040911");
    oceanGrad.addColorStop(1, "#03060B");
    ctx.fillStyle = oceanGrad;
    ctx.fill();
    ctx.clip();

    ctx.strokeStyle = "rgba(255, 255, 255, 0.06)";
    ctx.lineWidth = 0.75;
    for (let lon = -180; lon < 180; lon += 15) {
      ctx.beginPath();
      let pen = false;
      for (let lat = -85; lat <= 85; lat += 5) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }
    for (let lat = -75; lat <= 75; lat += 15) {
      ctx.beginPath();
      let pen = false;
      for (let lon = -180; lon <= 180; lon += 5) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }

    ctx.fillStyle = "#111822";
    for (const ring of WORLD_POLYGONS) {
      ctx.beginPath();
      let anyVisible = false;
      let pen = false;
      for (const [lon, lat] of ring) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          anyVisible = true;
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else {
          pen = false;
        }
      }
      if (anyVisible) {
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(6, 182, 212, 0.16)";
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.strokeStyle = "#38536B";
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    }

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    for (const [lon, lat, weight] of CITY_LIGHT_HUBS) {
      const p = this._project(lon, lat, w, h);
      if (!p.visible) continue;
      const rad = 2.4 + weight * 2.2;
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
      g.addColorStop(0, "rgba(255, 240, 200, 0.72)");
      g.addColorStop(0.45, "rgba(245, 158, 11, 0.24)");
      g.addColorStop(1, "rgba(245, 158, 11, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = "rgba(6, 182, 212, 0.22)";
    ctx.setLineDash([5, 6]);
    ctx.lineWidth = 0.9;
    for (const lat of [-10, 10]) {
      ctx.beginPath();
      let pen = false;
      for (let lon = -180; lon <= 180; lon += 4) {
        const p = this._project(lon, lat, w, h);
        if (p.visible) {
          if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
          else ctx.lineTo(p.x, p.y);
        } else pen = false;
      }
      ctx.stroke();
    }
    ctx.restore();

    if (this.cloudsVisible && this.bundle && this.bundle.cloud_grid) {
      const cg = this.bundle.cloud_grid;
      const rows = cg.rows;
      const cols = cg.cols;
      const driftDeg = (cg.drift_deg_per_s || 0) * (this.cloudBucket >= 0 ? this.cloudBucket * 1200 : 0);
      for (let rIdx = 0; rIdx < rows; rIdx += 1) {
        const u = (rIdx + 0.5) / rows;
        const latEnv = cloudLatWeight(u);
        if (latEnv <= 0.02) continue;
        const lat = cg.lat_min + u * (cg.lat_max - cg.lat_min);
        const row = cg.values[rIdx];
        for (let cIdx = 0; cIdx < cols; cIdx += 1) {
          const v = row[cIdx];
          if (v < 0.44) continue;
          const lon = wrapLon(cg.lon_min + ((cIdx + 0.5) / cols) * 360 + driftDeg);
          const p = this._project(lon, lat, w, h);
          if (!p.visible) continue;
          const cell = proceduralCloudCell(lon - driftDeg, u);
          const alpha = Math.min(0.12, Math.max(0, (v - 0.36) / 0.64) * (0.4 + 0.6 * cell) * latEnv * 0.14);
          if (alpha < 0.008) continue;
          const rad = Math.max(5, r * 0.045);
          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
          grad.addColorStop(0, `rgba(218, 222, 228, ${alpha.toFixed(3)})`);
          grad.addColorStop(1, "rgba(218, 222, 228, 0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (this.auroraPoints && this.auroraPoints.length) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const glowRad = Math.max(5, r * 0.065);
      for (const pt of this.auroraPoints) {
        const intensity = Math.max(0, Math.min(1, Number(pt.intensity) || 0));
        if (intensity <= 0.01) continue;
        const p = this._project(pt.lon_deg, pt.lat_deg, w, h);
        if (!p.visible) continue;
        const a = Math.min(0.24, 0.04 + intensity * 0.2);
        const rad = glowRad * (0.7 + intensity * 0.65);
        const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, rad);
        grad.addColorStop(0, `rgba(16, 185, 129, ${a.toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(6, 182, 212, ${(a * 0.55).toFixed(3)})`);
        grad.addColorStop(1, "rgba(6, 182, 212, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    ctx.restore();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 2.0, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(6, 182, 212, 0.14)";
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r + 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(186, 224, 232, 0.36)";
    ctx.lineWidth = 0.85;
    ctx.stroke();
  }

  _renderOverlays(ctx, w, h) {
    const bundle = this.bundle;
    const timeline = bundle.timeline || [];
    const t = this.t_s;

    // Maritime events
    for (const ev of bundle.events || []) {
      const ep = this._project(ev.lon_deg, ev.lat_deg, w, h);
      if (!ep.visible) continue;
      const isCapturedNow = ev.status === "CAPTURED" && (ev.captured_s === null || t >= ev.captured_s - 90);
      const isActive = t >= ev.start_s && t <= ev.end_s;
      ctx.save();
      if (ev.status === "CAPTURED") {
        ctx.fillStyle = isCapturedNow ? "#10B981" : "#F59E0B";
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(ep.x, ep.y - 4);
        ctx.lineTo(ep.x + 4, ep.y);
        ctx.lineTo(ep.x, ep.y + 4);
        ctx.lineTo(ep.x - 4, ep.y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (ev.status === "DETECTED") {
        ctx.fillStyle = "#F59E0B";
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, isActive ? 3.4 : 2.5, 0, Math.PI * 2);
        ctx.fill();
        if (isActive) {
          ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(ep.x, ep.y, 6.5, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = isActive ? "rgba(161, 161, 170, 0.55)" : "rgba(113, 113, 122, 0.28)";
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Orbit ground tracks
    for (const spec of bundle.sat_specs || []) {
      const sid = spec.sat_id;
      const isScout = spec.role !== "OPTICAL_IMAGER";
      const trailStart = Math.max(0, t - 2400);
      ctx.save();
      ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.22)" : "rgba(212, 212, 216, 0.14)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      let pen = false;
      let prevX = 0;
      for (const frame of timeline) {
        if (frame.t_s > t + 1200) break;
        const st = frame.sats[sid];
        if (!st) continue;
        const p = this._project(st.lon_deg, st.lat_deg, w, h);
        if (p.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else ctx.lineTo(p.x, p.y);
          prevX = p.x;
        } else pen = false;
      }
      ctx.stroke();

      ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.78)" : "rgba(212, 212, 216, 0.5)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      pen = false;
      prevX = 0;
      for (const frame of timeline) {
        if (frame.t_s < trailStart || frame.t_s > t) continue;
        const st = frame.sats[sid];
        if (!st) continue;
        const p = this._project(st.lon_deg, st.lat_deg, w, h);
        if (p.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else ctx.lineTo(p.x, p.y);
          prevX = p.x;
        } else pen = false;
      }
      const cur = interpolateSatAt(timeline, sid, t);
      if (cur) {
        const cp = this._project(cur.lon_deg, cur.lat_deg, w, h);
        if (pen && cp.visible && Math.abs(cp.x - prevX) <= w * 0.4) {
          ctx.lineTo(cp.x, cp.y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    // Active GS cross-cue arcs (ISL beams owned by Layers3DManager)
    const activeCues = (bundle.cues || []).filter((c) => t >= c.t_s - 60 && t <= c.t_s + 240);
    for (const cue of activeCues) {
      const src = interpolateSatAt(timeline, cue.source_sat_id, t);
      if (!src) continue;
      const sp = this._project(src.lon_deg, src.lat_deg, w, h);
      if (!sp.visible) continue;
      if (cue.delivered_via === "GS" && (bundle.ground_stations || []).length) {
        const gs = bundle.ground_stations[0];
        const gp = this._project(gs.lon_deg, gs.lat_deg, w, h);
        if (gp.visible && Math.abs(sp.x - gp.x) <= w * 0.5) {
          ctx.save();
          ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
          ctx.setLineDash([4, 3]);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(gp.x, gp.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    this.satScreenPts = [];
    const placedLabels = [];
    const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const labelOffsets = [
      [10, -10],
      [10, 12],
      [-44, -10],
      [-44, 12],
      [10, 1],
    ];
    const conjFloor = (bundle.envelope && bundle.envelope.conjunction_floor_m) || 1000;
    const satEntries = (bundle.sat_specs || []).map((spec, idx) => {
      const st = interpolateSatAt(timeline, spec.sat_id, t);
      const isSelected = spec.sat_id === this.selectedSatId;
      const isConj = Boolean(st && (st.seu_active || st.mode === "SAFE_HOLD" || st.min_conjunction_dist_m < conjFloor * 2.5));
      const orderRank = isSelected ? 0 : isConj ? 1 : 2;
      return { spec, idx, st, orderRank };
    });
    satEntries.sort((a, b) => a.orderRank - b.orderRank || a.idx - b.idx);
    satEntries.forEach(({ spec, idx, st }) => {
      const sid = spec.sat_id;
      if (!st) return;
      const p = this._project(st.lon_deg, st.lat_deg, w, h);
      if (!p.visible) return;
      this.satScreenPts.push({ satId: sid, x: p.x, y: p.y });

      const isScout = spec.role !== "OPTICAL_IMAGER";
      const isSelected = sid === this.selectedSatId;
      const isSafe = st.mode === "SAFE_HOLD" || st.seu_active;
      const hasConj = st.min_conjunction_dist_m < conjFloor * 2.5;
      const baseColor = isSafe ? "#EF4444" : isScout ? "#06B6D4" : "#FFFFFF";

      ctx.save();
      if (hasConj || isSafe) {
        ctx.strokeStyle = "#EF4444";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
        ctx.stroke();
      }
      if (isSelected) {
        ctx.strokeStyle = "#06B6D4";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (isScout) {
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = baseColor;
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 1.2;
        ctx.fillRect(-4.5, -4.5, 9, 9);
        ctx.strokeRect(-4.5, -4.5, 9, 9);
      } else {
        ctx.fillStyle = baseColor;
        ctx.strokeStyle = "#000000";
        ctx.lineWidth = 1.2;
        ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
        ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
      }
      ctx.restore();

      const [ox, oy] = labelOffsets[idx % labelOffsets.length];
      ctx.save();
      ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
      const tw = ctx.measureText(sid).width;
      const bx = Math.max(4, Math.min(w - tw - 10, p.x + ox - 3));
      let by = Math.max(4, Math.min(h - 15, p.y + oy - 8));
      for (const dy of [0, -14, 14, -28, 28, -42, 42]) {
        const candY = Math.max(4, Math.min(h - 15, by + dy));
        const box = [bx - 2, candY - 2, bx + tw + 8, candY + 13];
        if (!placedLabels.some((prev) => overlaps(box, prev))) {
          by = candY;
          placedLabels.push(box);
          break;
        }
      }
      ctx.fillStyle = "rgba(5, 5, 7, 0.9)";
      ctx.fillRect(bx, by, tw + 6, 11);
      ctx.fillStyle = baseColor;
      ctx.fillText(sid, bx + 3, by + 8.5);
      ctx.restore();
    });
  }
}
