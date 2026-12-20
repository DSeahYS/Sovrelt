import { WORLD_POLYGONS } from "./earth-data.js";
import { initHeroGlobe } from "./hero-globe.js";

const DEG = Math.PI / 180;
const EARTH_RADIUS = 1.0;
const ORBIT_ALT_SCALE = 1.088;
const GS_SG = { id: "GS-SG", lat: 1.35, lon: 103.82 };
const SAT_CHAIN = ["SAR-1", "RF-2", "OPT-1", "OPT-2", "OPT-3"];

const CITY_CLUSTERS = [
  { lat: 1.35, lon: 103.82, n: 18, spread: 1.2, boost: 1.0 },
  { lat: 3.14, lon: 101.69, n: 10, spread: 1.6, boost: 0.75 },
  { lat: -6.2, lon: 106.85, n: 16, spread: 2.1, boost: 0.85 },
  { lat: -7.25, lon: 112.75, n: 9, spread: 1.8, boost: 0.6 },
  { lat: 13.75, lon: 100.5, n: 12, spread: 1.8, boost: 0.75 },
  { lat: 10.82, lon: 106.63, n: 10, spread: 1.6, boost: 0.7 },
  { lat: 21.03, lon: 105.85, n: 9, spread: 1.6, boost: 0.65 },
  { lat: 14.6, lon: 120.98, n: 12, spread: 1.6, boost: 0.78 },
  { lat: 22.32, lon: 114.17, n: 18, spread: 2.0, boost: 0.9 },
  { lat: 25.03, lon: 121.56, n: 12, spread: 1.2, boost: 0.78 },
  { lat: 31.23, lon: 121.47, n: 20, spread: 2.4, boost: 0.85 },
  { lat: 39.9, lon: 116.4, n: 16, spread: 2.5, boost: 0.75 },
  { lat: 35.68, lon: 139.65, n: 20, spread: 2.0, boost: 0.9 },
  { lat: 37.57, lon: 126.98, n: 12, spread: 1.5, boost: 0.75 },
  { lat: 19.08, lon: 72.88, n: 14, spread: 2.2, boost: 0.75 },
  { lat: 13.08, lon: 80.27, n: 10, spread: 2.0, boost: 0.68 },
  { lat: 28.61, lon: 77.21, n: 14, spread: 2.5, boost: 0.7 },
  { lat: 25.2, lon: 55.27, n: 10, spread: 1.8, boost: 0.72 },
  { lat: -33.87, lon: 151.21, n: 12, spread: 1.8, boost: 0.75 },
  { lat: -37.81, lon: 144.96, n: 8, spread: 1.6, boost: 0.62 },
  { lat: -31.95, lon: 115.86, n: 6, spread: 1.4, boost: 0.55 },
  { lat: 51.51, lon: -0.13, n: 14, spread: 2.5, boost: 0.7 },
  { lat: 48.86, lon: 2.35, n: 12, spread: 2.5, boost: 0.65 },
  { lat: 40.71, lon: -74.01, n: 16, spread: 2.8, boost: 0.75 },
  { lat: 34.05, lon: -118.24, n: 12, spread: 2.5, boost: 0.68 },
  { lat: -23.55, lon: -46.63, n: 10, spread: 2.2, boost: 0.62 },
  { lat: 6.52, lon: 3.38, n: 8, spread: 1.8, boost: 0.55 },
  { lat: 30.04, lon: 31.24, n: 10, spread: 1.5, boost: 0.66 },
];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrapLon(lon) {
  return (((lon + 180) % 360) + 360) % 360 - 180;
}

function latLonToVec3(latDeg, lonDeg, radius = EARTH_RADIUS) {
  const lat = latDeg * DEG;
  const lon = lonDeg * DEG;
  const cLat = Math.cos(lat);
  return [
    radius * cLat * Math.cos(lon),
    radius * Math.sin(lat),
    -radius * cLat * Math.sin(lon),
  ];
}

function interpolateSat(timeline, satId, tS) {
  if (!timeline || !timeline.length) return null;
  if (tS <= timeline[0].t_s) return timeline[0].sats[satId] || null;
  const last = timeline[timeline.length - 1];
  if (tS >= last.t_s) return last.sats[satId] || null;
  let lo = 0;
  let hi = timeline.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t_s <= tS) lo = mid;
    else hi = mid;
  }
  const f0 = timeline[lo];
  const f1 = timeline[hi];
  const s0 = f0.sats[satId];
  const s1 = f1.sats[satId];
  if (!s0 || !s1) return s0 || s1 || null;
  const alpha = Math.max(0, Math.min(1, (tS - f0.t_s) / Math.max(1e-6, f1.t_s - f0.t_s)));
  let dLon = s1.lon_deg - s0.lon_deg;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  return {
    lat_deg: s0.lat_deg + (s1.lat_deg - s0.lat_deg) * alpha,
    lon_deg: wrapLon(s0.lon_deg + dLon * alpha),
    alt_km: s0.alt_km + (s1.alt_km - s0.alt_km) * alpha,
    mode: alpha < 0.5 ? s0.mode : s1.mode,
  };
}

function formatElapsed(tS) {
  const sec = Math.max(0, Math.round(tS));
  const h = String(Math.floor(sec / 3600)).padStart(2, "0");
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `T+${h}:${m}:${s}`;
}

function formatEpochUtc(baseIso, tS) {
  const ms = Date.parse(baseIso) + Math.round(tS) * 1000;
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace(".000Z", "Z") : baseIso;
}

function buildProceduralTextures() {
  const width = 2048;
  const height = 1024;
  const toX = (lon) => ((lon + 180) / 360) * width;
  const toY = (lat) => ((90 - lat) / 180) * height;

  // 1. Albedo + sharp coastlines + orbital graticule.
  const earthCanvas = document.createElement("canvas");
  earthCanvas.width = width;
  earthCanvas.height = height;
  const ectx = earthCanvas.getContext("2d");

  const oceanGrad = ectx.createLinearGradient(0, 0, 0, height);
  oceanGrad.addColorStop(0, "#07101C");
  oceanGrad.addColorStop(0.5, "#050A13");
  oceanGrad.addColorStop(1, "#07101C");
  ectx.fillStyle = oceanGrad;
  ectx.fillRect(0, 0, width, height);

  // Subtle lat/lon graticule over ocean.
  ectx.strokeStyle = "rgba(30, 49, 76, 0.36)";
  ectx.lineWidth = 1;
  ectx.beginPath();
  for (let lon = -180; lon <= 180; lon += 15) {
    const x = Math.round(toX(lon)) + 0.5;
    ectx.moveTo(x, 0);
    ectx.lineTo(x, height);
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const y = Math.round(toY(lat)) + 0.5;
    ectx.moveTo(0, y);
    ectx.lineTo(width, y);
  }
  ectx.stroke();

  // Equatorial NEO corridor guide (-10 to +10 deg).
  ectx.save();
  ectx.strokeStyle = "rgba(6, 182, 212, 0.28)";
  ectx.lineWidth = 1.25;
  ectx.setLineDash([8, 10]);
  ectx.beginPath();
  for (const lat of [-10, 10]) {
    const y = Math.round(toY(lat)) + 0.5;
    ectx.moveTo(0, y);
    ectx.lineTo(width, y);
  }
  ectx.stroke();
  ectx.setLineDash([]);
  ectx.strokeStyle = "rgba(56, 189, 248, 0.22)";
  ectx.beginPath();
  const eqY = Math.round(toY(0)) + 0.5;
  ectx.moveTo(0, eqY);
  ectx.lineTo(width, eqY);
  ectx.stroke();
  ectx.restore();

  // 2. Specular mask (bright ocean, matte land).
  const specCanvas = document.createElement("canvas");
  specCanvas.width = 1024;
  specCanvas.height = 512;
  const sctx = specCanvas.getContext("2d");
  sctx.fillStyle = "#FFFFFF";
  sctx.fillRect(0, 0, specCanvas.width, specCanvas.height);

  // Outer coastline glow then crisp fill + sharp shoreline stroke.
  for (const ring of WORLD_POLYGONS) {
    ectx.beginPath();
    sctx.beginPath();
    for (let i = 0; i < ring.length; i += 1) {
      const [lon, lat] = ring[i];
      const x = toX(lon);
      const y = toY(lat);
      if (i === 0) {
        ectx.moveTo(x, y);
        sctx.moveTo(x * 0.5, y * 0.5);
      } else {
        ectx.lineTo(x, y);
        sctx.lineTo(x * 0.5, y * 0.5);
      }
    }
    ectx.closePath();
    sctx.closePath();

    ectx.fillStyle = "#152036";
    ectx.fill();
    ectx.strokeStyle = "rgba(36, 72, 110, 0.42)";
    ectx.lineWidth = 4.0;
    ectx.stroke();
    ectx.strokeStyle = "#2E6A99";
    ectx.lineWidth = 1.4;
    ectx.stroke();

    sctx.fillStyle = "#141414";
    sctx.fill();
  }

  // Faint cyan accent highlight along Maritime Continent coastlines.
  ectx.strokeStyle = "rgba(6, 182, 212, 0.16)";
  ectx.lineWidth = 1.0;
  for (const ring of WORLD_POLYGONS) {
    let touchesApac = false;
    for (let i = 0; i < ring.length; i += 1) {
      const [lon, lat] = ring[i];
      if (lon >= 92 && lon <= 145 && lat >= -12 && lat <= 26) {
        touchesApac = true;
        break;
      }
    }
    if (!touchesApac) continue;
    ectx.beginPath();
    for (let i = 0; i < ring.length; i += 1) {
      const [lon, lat] = ring[i];
      const x = toX(lon);
      const y = toY(lat);
      if (i === 0) ectx.moveTo(x, y);
      else ectx.lineTo(x, y);
    }
    ectx.closePath();
    ectx.stroke();
  }

  // 3. Night-side city lights (deterministic amber + cyan accents around SG & APAC).
  const nightCanvas = document.createElement("canvas");
  nightCanvas.width = 1024;
  nightCanvas.height = 512;
  const nctx = nightCanvas.getContext("2d");
  nctx.fillStyle = "#000000";
  nctx.fillRect(0, 0, nightCanvas.width, nightCanvas.height);

  const rand = mulberry32(421038);
  for (const cluster of CITY_CLUSTERS) {
    const cx = ((cluster.lon + 180) / 360) * nightCanvas.width;
    const cy = ((90 - cluster.lat) / 180) * nightCanvas.height;
    const isSg = Math.abs(cluster.lat - GS_SG.lat) < 0.2 && Math.abs(cluster.lon - GS_SG.lon) < 0.2;

    const haloR = isSg ? 14 : 9 * cluster.boost;
    const halo = nctx.createRadialGradient(cx, cy, 0.5, cx, cy, haloR);
    if (isSg) {
      halo.addColorStop(0, "rgba(56, 189, 248, 0.92)");
      halo.addColorStop(0.45, "rgba(245, 158, 11, 0.55)");
      halo.addColorStop(1, "rgba(0, 0, 0, 0)");
    } else {
      halo.addColorStop(0, `rgba(245, 158, 11, ${(0.58 * cluster.boost).toFixed(2)})`);
      halo.addColorStop(0.55, `rgba(6, 182, 212, ${(0.18 * cluster.boost).toFixed(2)})`);
      halo.addColorStop(1, "rgba(0, 0, 0, 0)");
    }
    nctx.fillStyle = halo;
    nctx.beginPath();
    nctx.arc(cx, cy, haloR, 0, Math.PI * 2);
    nctx.fill();

    for (let i = 0; i < cluster.n; i += 1) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 1.35) * cluster.spread;
      const px = ((cluster.lon + Math.cos(ang) * dist + 180) / 360) * nightCanvas.width;
      const py = ((90 - (cluster.lat + Math.sin(ang) * dist * 0.85)) / 180) * nightCanvas.height;
      const r = 0.7 + rand() * 1.1;
      const useCyan = isSg ? rand() > 0.45 : rand() > 0.82;
      nctx.fillStyle = useCyan
        ? `rgba(125, 211, 252, ${(0.45 + rand() * 0.5).toFixed(2)})`
        : `rgba(251, 191, 36, ${(0.42 + rand() * 0.52).toFixed(2)})`;
      nctx.beginPath();
      nctx.arc(px, py, r, 0, Math.PI * 2);
      nctx.fill();
    }
  }

  // 4. Equatorial cloud deck (~70% coverage in [-18, +18] deg latitude).
  const cloudCanvas = buildCloudCanvas(null);

  return { earthCanvas, specCanvas, nightCanvas, cloudCanvas };
}

function buildCloudCanvas(cloudGrid) {
  const w = 1024;
  const h = 512;
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, w, h);

  const rand = mulberry32(99018);

  // Layered wispy equatorial ITCZ convective bands (~70% fraction in [-18, +18] deg).
  for (let i = 0; i < 420; i += 1) {
    const lon = rand() * 360;
    const isBand = i < 310;
    const lat = isBand
      ? (rand() - 0.5) * 34 + Math.sin((lon * Math.PI) / 60) * 3.2
      : (rand() - 0.5) * 120;
    const x = (lon / 360) * w;
    const y = ((90 - lat) / 180) * h;
    const rx = isBand ? 14 + rand() * 44 : 10 + rand() * 32;
    const ry = isBand ? 4 + rand() * 14 : 3 + rand() * 10;
    const latFade = isBand ? Math.max(0.25, 1.0 - Math.abs(lat) / 22) : 0.35;
    const alpha = (isBand ? 0.09 + rand() * 0.14 : 0.03 + rand() * 0.06) * latFade;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    grad.addColorStop(0, `rgba(215, 228, 244, ${alpha.toFixed(3)})`);
    grad.addColorStop(0.55, `rgba(186, 206, 228, ${(alpha * 0.55).toFixed(3)})`);
    grad.addColorStop(1, "rgba(186, 206, 228, 0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Seamless wrap across antimeridian.
    if (x + rx > w || x - rx < 0) {
      const wx = x + rx > w ? x - w : x + w;
      ctx.save();
      ctx.translate(wx, y);
      ctx.scale(1, ry / rx);
      const wg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      wg.addColorStop(0, `rgba(215, 228, 244, ${alpha.toFixed(3)})`);
      wg.addColorStop(1, "rgba(186, 206, 228, 0)");
      ctx.fillStyle = wg;
      ctx.beginPath();
      ctx.arc(0, 0, rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  // Blend in real equatorial cloud grid when available.
  if (cloudGrid && Array.isArray(cloudGrid.values) && cloudGrid.values.length) {
    const rows = cloudGrid.rows || cloudGrid.values.length;
    const cols = cloudGrid.cols || cloudGrid.values[0].length;
    const latMin = cloudGrid.lat_min ?? -15;
    const latMax = cloudGrid.lat_max ?? 15;
    const yTop = ((90 - latMax) / 180) * h;
    const yBot = ((90 - latMin) / 180) * h;

    const raw = document.createElement("canvas");
    raw.width = cols;
    raw.height = rows;
    const rctx = raw.getContext("2d");
    const img = rctx.createImageData(cols, rows);
    for (let r = 0; r < rows; r += 1) {
      const srcRow = cloudGrid.values[rows - 1 - r];
      const edgeFade = Math.min(1, Math.min(r, rows - 1 - r) / 2.4);
      for (let col = 0; col < cols; col += 1) {
        const val = Number(srcRow[col] || 0);
        const a = Math.max(0, Math.min(1, (val - 0.34) / 0.66)) * 0.42 * edgeFade;
        const idx = (r * cols + col) * 4;
        img.data[idx] = 212;
        img.data[idx + 1] = 226;
        img.data[idx + 2] = 242;
        img.data[idx + 3] = Math.round(a * 255);
      }
    }
    rctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(raw, 0, yTop, w, yBot - yTop);
  }

  return c;
}

function buildFallbackData() {
  // Lightweight synthetic equatorial track so the hero still looks crisp before fetch resolves or offline.
  const satSpecs = [
    { sat_id: "SAR-1", role: "SAR_SCOUT" },
    { sat_id: "RF-2", role: "RF_SCOUT" },
    { sat_id: "OPT-1", role: "OPTICAL_IMAGER" },
    { sat_id: "OPT-2", role: "OPTICAL_IMAGER" },
    { sat_id: "OPT-3", role: "OPTICAL_IMAGER" },
  ];
  const timeline = [];
  const offsets = { "SAR-1": 14, "RF-2": 8, "OPT-1": 0, "OPT-2": -7, "OPT-3": -14 };
  for (let t = 0; t <= 6000; t += 60) {
    const baseLon = 75 + (t / 6000) * 360;
    const sats = {};
    for (const s of satSpecs) {
      const lon = wrapLon(baseLon + offsets[s.sat_id]);
      const lat = 6.0 * Math.sin((lon * Math.PI) / 180 + (s.sat_id.length * 0.1));
      sats[s.sat_id] = { lat_deg: lat, lon_deg: lon, alt_km: 550, mode: "NOMINAL" };
    }
    timeline.push({ t_s: t, sats });
  }
  return {
    sat_specs: satSpecs,
    timeline,
    cues: [
      { source_sat_id: "SAR-1", target_sat_ids: ["OPT-1", "OPT-2"], t_s: 360 },
      { source_sat_id: "RF-2", target_sat_ids: ["OPT-3"], t_s: 420 },
    ],
    durationS: 6000,
    simT: 480,
  };
}

function resolveContainerAndCanvas(canvasOrContainer) {
  let el = canvasOrContainer;
  if (typeof canvasOrContainer === "string") {
    el = document.getElementById(canvasOrContainer);
  }
  if (!el) return { container: null, canvas: null };
  if (el.tagName === "CANVAS") {
    return { container: el.parentElement || el, canvas: el };
  }
  let canvas = el.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "heroGlobe";
    canvas.className = "hero-canvas";
    canvas.setAttribute(
      "aria-label",
      "Interactive 3D orbital constellation visualization centered over Southeast Asia"
    );
    el.prepend(canvas);
  }
  return { container: el, canvas };
}

export function initHeroWebGL(canvasOrContainer, options = {}) {
  const { container, canvas } = resolveContainerAndCanvas(canvasOrContainer);
  if (!container || !canvas) {
    return { setScrollProgress: () => {}, destroy: () => {} };
  }

  let destroyed = false;
  let scrollProgress = 0;
  let fallbackCtrl = null;
  let cleanupWebGL = null;

  function mountFallback() {
    if (destroyed || fallbackCtrl) return;
    if (!canvas.id) canvas.id = "heroGlobe";
    try {
      fallbackCtrl = initHeroGlobe(canvas.id);
    } catch {
      fallbackCtrl = null;
    }
  }

  function hasWebGLSupport() {
    try {
      const probe = document.createElement("canvas");
      const gl =
        probe.getContext("webgl2", { antialias: true, powerPreference: "default" }) ||
        probe.getContext("webgl", { antialias: true, powerPreference: "default" });
      if (!gl) return false;
      const ext = gl.getExtension("WEBGL_lose_context");
      if (ext) ext.loseContext();
      return true;
    } catch {
      return false;
    }
  }

  async function boot() {
    if (!hasWebGLSupport()) {
      mountFallback();
      return;
    }

    let THREE;
    try {
      THREE = await import("https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js");
    } catch {
      mountFallback();
      return;
    }
    if (destroyed) return;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      mountFallback();
      return;
    }

    const prefersReduced =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const clockEl = document.getElementById("heroClock");
    const epochEl = document.getElementById("heroEpoch");
    const cloudEl = document.getElementById("heroCloudPct");
    const violEl = document.getElementById("heroViolations");

    renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
    renderer.setClearColor(0x05080f, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 60);
    camera.position.set(0, 0.28, 4.15);

    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    const earthGroup = new THREE.Group();
    worldGroup.add(earthGroup);

    // Subtle pinpoint starfield.
    const starCount = 700;
    const starPos = new Float32Array(starCount * 3);
    const starRand = mulberry32(7331);
    for (let i = 0; i < starCount; i += 1) {
      const u = starRand();
      const v = starRand();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const r = 14 + starRand() * 14;
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPos[i * 3 + 1] = r * Math.cos(phi);
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xcbd5e1,
      size: 0.045,
      sizeAttenuation: true,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const stars = new THREE.Points(starGeo, starMat);
    scene.add(stars);

    // Build textures & Earth shader.
    const { earthCanvas, specCanvas, nightCanvas, cloudCanvas } = buildProceduralTextures();
    const earthTex = new THREE.CanvasTexture(earthCanvas);
    earthTex.colorSpace = THREE.SRGBColorSpace;
    earthTex.anisotropy = 4;
    const specTex = new THREE.CanvasTexture(specCanvas);
    const nightTex = new THREE.CanvasTexture(nightCanvas);
    nightTex.colorSpace = THREE.SRGBColorSpace;
    let cloudTex = new THREE.CanvasTexture(cloudCanvas);
    cloudTex.wrapS = THREE.RepeatWrapping;
    cloudTex.wrapT = THREE.ClampToEdgeWrapping;

    const sunDir = new THREE.Vector3(0.56, 0.26, 0.78).normalize();
    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 96, 64);
    const earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uEarthMap: { value: earthTex },
        uNightMap: { value: nightTex },
        uSpecMask: { value: specTex },
        uCloudMap: { value: cloudTex },
        uSunDir: { value: sunDir },
        uCloudOffset: { value: 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform sampler2D uEarthMap;
        uniform sampler2D uNightMap;
        uniform sampler2D uSpecMask;
        uniform sampler2D uCloudMap;
        uniform vec3 uSunDir;
        uniform float uCloudOffset;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uSunDir);

          float ndl = dot(N, L);
          float day = smoothstep(-0.18, 0.28, ndl);
          float twilight = exp(-pow((ndl + 0.02) / 0.14, 2.0));

          vec3 base = texture2D(uEarthMap, vUv).rgb;
          vec3 nightLights = texture2D(uNightMap, vUv).rgb;
          float oceanMask = texture2D(uSpecMask, vUv).r;

          vec2 cloudUv = vec2(fract(vUv.x + uCloudOffset), vUv.y);
          vec4 cloud = texture2D(uCloudMap, cloudUv);

          // Crisp day/night contrast with readable obsidian night side.
          vec3 color = base * mix(0.46, 1.38, day);

          // Delicate cyan-blue scatter tint along the solar terminator.
          color += vec3(0.024, 0.36, 0.48) * twilight * 0.14;

          // Subtle ocean specular highlight.
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 42.0) * oceanMask * day;
          color += vec3(0.28, 0.62, 0.78) * spec * 0.38;

          // Drifting equatorial cloud deck.
          vec3 cloudLit = cloud.rgb * mix(0.22, 1.02, day);
          color = mix(color, cloudLit, cloud.a * 0.72);

          // Subtle night-side city lights peaking through thin clouds.
          float nightMask = (1.0 - smoothstep(-0.14, 0.16, ndl)) * (1.0 - cloud.a * 0.45);
          color += nightLights * nightMask * 1.15;

          // Crisp inner Fresnel atmosphere tint.
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
          color += vec3(0.024, 0.714, 0.831) * fresnel * mix(0.28, 0.68, day);

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });
    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthGroup.add(earthMesh);

    // BackSide Rayleigh / Fresnel atmospheric limb glow.
    const atmoGeo = new THREE.SphereGeometry(EARTH_RADIUS * 1.145, 72, 48);
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDir },
      },
      vertexShader: `
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          float viewDot = max(0.0, dot(-N, V));
          // Smoothly fade near silhouette outer edge and boost near planetary limb.
          float intensity = pow(clamp(0.76 - viewDot, 0.0, 1.0), 2.8) * smoothstep(0.0, 0.24, viewDot);
          float sunBias = mix(0.32, 1.0, smoothstep(-0.4, 0.6, dot(N, normalize(uSunDir))));
          vec3 col = mix(vec3(0.024, 0.714, 0.831), vec3(0.22, 0.74, 0.97), viewDot * 0.8);
          float alpha = clamp(intensity * sunBias * 1.15, 0.0, 0.68);
          gl_FragColor = vec4(col, alpha);
        }
      `,
      side: THREE.BackSide,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    earthGroup.add(atmoMesh);

    // Subtle thin equatorial reference ring outside orbit altitude.
    const refRingGeo = new THREE.RingGeometry(ORBIT_ALT_SCALE + 0.04, ORBIT_ALT_SCALE + 0.043, 160);
    const refRingMat = new THREE.MeshBasicMaterial({
      color: 0x1e3a5f,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const refRing = new THREE.Mesh(refRingGeo, refRingMat);
    refRing.rotation.x = Math.PI / 2;
    earthGroup.add(refRing);

    // GS-SG Singapore ground station beacon + pulsing ring.
    const gsPos = latLonToVec3(GS_SG.lat, GS_SG.lon, EARTH_RADIUS * 1.006);
    const gsGroup = new THREE.Group();
    gsGroup.position.set(gsPos[0], gsPos[1], gsPos[2]);
    const gsNormal = new THREE.Vector3(gsPos[0], gsPos[1], gsPos[2]).normalize();
    gsGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), gsNormal);

    const gsCoreGeo = new THREE.CircleGeometry(0.014, 24);
    const gsCoreMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    gsGroup.add(new THREE.Mesh(gsCoreGeo, gsCoreMat));

    const gsPulseGeo = new THREE.RingGeometry(0.022, 0.028, 36);
    const gsPulseMat = new THREE.MeshBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    const gsPulseMesh = new THREE.Mesh(gsPulseGeo, gsPulseMat);
    gsGroup.add(gsPulseMesh);

    const gsFootprintGeo = new THREE.RingGeometry(0.24, 0.244, 64);
    const gsFootprintMat = new THREE.MeshBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    gsGroup.add(new THREE.Mesh(gsFootprintGeo, gsFootprintMat));
    earthGroup.add(gsGroup);

    // Orbital tracks & satellites group.
    const tracksGroup = new THREE.Group();
    const satsGroup = new THREE.Group();
    const arcsGroup = new THREE.Group();
    earthGroup.add(tracksGroup);
    earthGroup.add(satsGroup);
    earthGroup.add(arcsGroup);

    // Projected crisp HTML label layer inside container.
    let labelLayer = container.querySelector(".hero-3d-labels");
    if (!labelLayer) {
      labelLayer = document.createElement("div");
      labelLayer.className = "hero-3d-labels";
      labelLayer.setAttribute("aria-hidden", "true");
      container.appendChild(labelLayer);
    }

    const labelEls = {};
    function getOrCreateLabel(id, text, cls) {
      if (labelEls[id]) return labelEls[id];
      const el = document.createElement("span");
      el.className = `hero-3d-tag mono ${cls || ""}`;
      el.textContent = text;
      labelLayer.appendChild(el);
      labelEls[id] = el;
      return el;
    }
    getOrCreateLabel("GS-SG", "GS-SG", "is-gs");

    // Satellite mesh registry.
    const satMeshes = {};
    const disposableTrackObjs = [];
    const fallback = buildFallbackData();
    const state = {
      bundle: fallback,
      satSpecs: fallback.sat_specs,
      cues: fallback.cues,
      epochIso: "2026-06-01T00:00:00Z",
      durationS: fallback.durationS,
      simT: fallback.simT,
      baseSpeed: 26,
      width: 0,
      height: 0,
      inView: true,
      tabVisible: !document.hidden,
      rafId: 0,
      lastMs: 0,
      targetMouseX: 0,
      targetMouseY: 0,
      mouseX: 0,
      mouseY: 0,
      smoothScroll: 0,
      baseYaw: 0,
    };

    function clearTracksAndSats() {
      while (tracksGroup.children.length) {
        const ch = tracksGroup.children[0];
        tracksGroup.remove(ch);
      }
      while (satsGroup.children.length) {
        satsGroup.remove(satsGroup.children[0]);
      }
      disposableTrackObjs.forEach((o) => o.dispose());
      disposableTrackObjs.length = 0;
      Object.keys(satMeshes).forEach((k) => delete satMeshes[k]);
    }

    function buildConstellationVisuals() {
      clearTracksAndSats();
      const timeline = state.bundle.timeline || [];

      for (const spec of state.satSpecs) {
        const isScout = spec.role !== "OPTICAL_IMAGER";
        const pts = [];
        for (let i = 0; i < timeline.length; i += 1) {
          const st = timeline[i].sats && timeline[i].sats[spec.sat_id];
          if (!st) continue;
          const v = latLonToVec3(st.lat_deg, st.lon_deg, ORBIT_ALT_SCALE);
          pts.push(new THREE.Vector3(v[0], v[1], v[2]));
        }
        if (pts.length > 2) {
          const geo = new THREE.BufferGeometry().setFromPoints(pts);
          const mat = new THREE.LineBasicMaterial({
            color: isScout ? 0x06b6d4 : 0x94a3b8,
            transparent: true,
            opacity: isScout ? 0.42 : 0.22,
          });
          tracksGroup.add(new THREE.Line(geo, mat));
          disposableTrackObjs.push(geo, mat);
        }

        const color = isScout ? 0x06b6d4 : 0xe2e8f0;
        const satNode = new THREE.Group();

        const coreGeo = new THREE.SphereGeometry(isScout ? 0.017 : 0.013, 14, 14);
        const coreMat = new THREE.MeshBasicMaterial({ color });
        satNode.add(new THREE.Mesh(coreGeo, coreMat));
        disposableTrackObjs.push(coreGeo, coreMat);

        const haloGeo = new THREE.SphereGeometry(isScout ? 0.031 : 0.024, 12, 12);
        const haloMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: isScout ? 0.28 : 0.16,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        satNode.add(new THREE.Mesh(haloGeo, haloMat));
        disposableTrackObjs.push(haloGeo, haloMat);

        // Nadir pin connecting spacecraft down to Earth surface.
        const nadirGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(0, 0, 0),
          new THREE.Vector3(0, 0, 0),
        ]);
        const nadirMat = new THREE.LineBasicMaterial({
          color,
          transparent: true,
          opacity: 0.28,
        });
        const nadirLine = new THREE.Line(nadirGeo, nadirMat);
        satsGroup.add(nadirLine);
        disposableTrackObjs.push(nadirGeo, nadirMat);

        satsGroup.add(satNode);
        satMeshes[spec.sat_id] = { node: satNode, nadirLine, nadirGeo, isScout };
        getOrCreateLabel(spec.sat_id, spec.sat_id, isScout ? "is-scout" : "is-opt");
      }
    }

    // Active optical laser ISL cross-cue arcs + photon beads (pooled).
    const maxArcs = 6;
    const arcPool = [];
    const arcSegments = 28;
    for (let i = 0; i < maxArcs; i += 1) {
      const geo = new THREE.BufferGeometry();
      const posArr = new Float32Array((arcSegments + 1) * 3);
      geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.visible = false;
      arcsGroup.add(line);

      const beadGeo = new THREE.SphereGeometry(0.011, 10, 10);
      const beadMat = new THREE.MeshBasicMaterial({
        color: 0xf8fafc,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const bead = new THREE.Mesh(beadGeo, beadMat);
      bead.visible = false;
      arcsGroup.add(bead);

      arcPool.push({ line, geo, mat, bead, beadGeo, beadMat });
    }

    // Faint standby chain line linking adjacent sats.
    const chainGeo = new THREE.BufferGeometry();
    chainGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(SAT_CHAIN.length * 3), 3));
    const chainMat = new THREE.LineBasicMaterial({
      color: 0x06b6d4,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const chainLine = new THREE.Line(chainGeo, chainMat);
    arcsGroup.add(chainLine);

    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpMid = new THREE.Vector3();
    const tmpPt = new THREE.Vector3();
    const tmpWorld = new THREE.Vector3();
    const tmpCamVec = new THREE.Vector3();
    const tmpNormal = new THREE.Vector3();

    const LABEL_Y_OFFSET = {
      "SAR-1": "-165%",
      "RF-2": "55%",
      "OPT-1": "-165%",
      "OPT-2": "55%",
      "OPT-3": "-165%",
      "GS-SG": "-145%",
    };

    function projectLabel(id, localVec, visibleOverride = true) {
      const el = labelEls[id];
      if (!el) return;
      tmpWorld.copy(localVec);
      earthGroup.localToWorld(tmpWorld);

      // Hide labels when behind planetary limb.
      const centerWorld = worldGroup.position;
      tmpNormal.copy(tmpWorld).sub(centerWorld).normalize();
      tmpCamVec.copy(camera.position).sub(tmpWorld).normalize();
      const facing = tmpNormal.dot(tmpCamVec);
      if (!visibleOverride || facing < 0.08) {
        el.style.opacity = "0";
        return;
      }

      tmpWorld.project(camera);
      const x = (tmpWorld.x * 0.5 + 0.5) * state.width;
      const y = (-tmpWorld.y * 0.5 + 0.5) * state.height;
      const edgeFade = Math.min(1, (facing - 0.08) / 0.22);
      const inBounds = x > 24 && x < state.width - 24 && y > 72 && y < state.height - 96;
      const yOff = LABEL_Y_OFFSET[id] || "-135%";
      el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, ${yOff})`;
      el.style.opacity = inBounds ? (edgeFade * 0.92).toFixed(2) : "0";
    }

    function computeCenteredYaw(lonDeg) {
      // Align requested longitude directly toward +Z camera axis (east = +X right, west = -X left).
      return -(lonDeg + 90) * DEG;
    }

    function updateSceneGeometry(nowSec) {
      const timeline = state.bundle.timeline || [];
      const positions = {};
      for (const spec of state.satSpecs) {
        const st = interpolateSat(timeline, spec.sat_id, state.simT);
        if (!st) continue;
        positions[spec.sat_id] = st;
        const entry = satMeshes[spec.sat_id];
        if (!entry) continue;
        const vp = latLonToVec3(st.lat_deg, st.lon_deg, ORBIT_ALT_SCALE);
        const vg = latLonToVec3(st.lat_deg, st.lon_deg, EARTH_RADIUS * 1.002);
        entry.node.position.set(vp[0], vp[1], vp[2]);

        const posAttr = entry.nadirGeo.getAttribute("position");
        posAttr.setXYZ(0, vg[0], vg[1], vg[2]);
        posAttr.setXYZ(1, vp[0], vp[1], vp[2]);
        posAttr.needsUpdate = true;

        projectLabel(spec.sat_id, entry.node.position);
      }

      // GS-SG pulsing ring & label.
      const pulse = (nowSec * 0.65) % 1.0;
      const scale = 1.0 + pulse * 2.4;
      gsPulseMesh.scale.set(scale, scale, 1);
      gsPulseMat.opacity = (1.0 - pulse) * 0.8;
      projectLabel("GS-SG", gsGroup.position);

      // Update standby chain line.
      const chainAttr = chainGeo.getAttribute("position");
      let chainCount = 0;
      for (const id of SAT_CHAIN) {
        const entry = satMeshes[id];
        if (!entry) continue;
        chainAttr.setXYZ(chainCount, entry.node.position.x, entry.node.position.y, entry.node.position.z);
        chainCount += 1;
      }
      chainGeo.setDrawRange(0, chainCount);
      chainAttr.needsUpdate = true;

      // Update optical ISL laser cross-cue arcs.
      const activeWindowS = 420;
      const pairs = [];
      const seen = new Set();
      for (let i = 0; i < state.cues.length && pairs.length < maxArcs; i += 1) {
        const cue = state.cues[i];
        if (cue.t_s > state.simT || state.simT - cue.t_s > activeWindowS) continue;
        if (!Array.isArray(cue.target_sat_ids)) continue;
        const srcEntry = satMeshes[cue.source_sat_id];
        if (!srcEntry) continue;
        for (const tid of cue.target_sat_ids) {
          const dstEntry = satMeshes[tid];
          if (!dstEntry) continue;
          const key = `${cue.source_sat_id}->${tid}`;
          if (seen.has(key)) continue;
          seen.add(key);
          pairs.push({
            a: srcEntry.node.position,
            b: dstEntry.node.position,
            age: (state.simT - cue.t_s) / activeWindowS,
          });
          if (pairs.length >= maxArcs) break;
        }
      }

      // If no cue active in current sim window, show one calm demo link between SAR-1 and OPT-1.
      if (!pairs.length && satMeshes["SAR-1"] && satMeshes["OPT-1"]) {
        pairs.push({
          a: satMeshes["SAR-1"].node.position,
          b: satMeshes["OPT-1"].node.position,
          age: 0.25,
        });
      }

      for (let i = 0; i < maxArcs; i += 1) {
        const slot = arcPool[i];
        const pair = pairs[i];
        if (!pair) {
          slot.line.visible = false;
          slot.bead.visible = false;
          continue;
        }
        tmpA.copy(pair.a);
        tmpB.copy(pair.b);
        const dist = tmpA.distanceTo(tmpB);
        tmpMid.copy(tmpA).add(tmpB).multiplyScalar(0.5);
        tmpMid.normalize().multiplyScalar(ORBIT_ALT_SCALE + 0.06 + Math.min(0.16, dist * 0.16));

        const attr = slot.geo.getAttribute("position");
        for (let s = 0; s <= arcSegments; s += 1) {
          const t = s / arcSegments;
          const inv = 1 - t;
          tmpPt.set(
            inv * inv * tmpA.x + 2 * inv * t * tmpMid.x + t * t * tmpB.x,
            inv * inv * tmpA.y + 2 * inv * t * tmpMid.y + t * t * tmpB.y,
            inv * inv * tmpA.z + 2 * inv * t * tmpMid.z + t * t * tmpB.z
          );
          attr.setXYZ(s, tmpPt.x, tmpPt.y, tmpPt.z);
        }
        attr.needsUpdate = true;

        const alpha = Math.max(0.28, 0.92 - pair.age * 0.55);
        slot.mat.opacity = alpha;
        slot.line.visible = true;

        const u = ((nowSec * 0.55) + i * 0.31) % 1.0;
        const invU = 1 - u;
        slot.bead.position.set(
          invU * invU * tmpA.x + 2 * invU * u * tmpMid.x + u * u * tmpB.x,
          invU * invU * tmpA.y + 2 * invU * u * tmpMid.y + u * u * tmpB.y,
          invU * invU * tmpA.z + 2 * invU * u * tmpMid.z + u * u * tmpB.z
        );
        slot.beadMat.opacity = Math.min(1, alpha + 0.25);
        slot.bead.visible = true;
      }

      // Focus camera yaw near Singapore / active pass smoothly.
      const refSat = positions["OPT-1"] || positions["SAR-1"];
      let focusLon = GS_SG.lon - 2;
      if (refSat) {
        const diff = Math.abs(wrapLon(refSat.lon_deg - GS_SG.lon));
        if (diff < 65) {
          focusLon = GS_SG.lon * 0.65 + refSat.lon_deg * 0.35;
        }
      }
      const targetYaw = computeCenteredYaw(focusLon) + state.mouseX * 0.22;
      if (state.baseYaw === 0) state.baseYaw = targetYaw;
      state.baseYaw += (targetYaw - state.baseYaw) * 0.035;

      state.smoothScroll += (scrollProgress - state.smoothScroll) * 0.08;
      earthGroup.rotation.y = state.baseYaw + (prefersReduced ? 0 : Math.sin(nowSec * 0.08) * 0.08);
      earthGroup.rotation.x = 0.16 + state.mouseY * 0.14 + state.smoothScroll * 0.14;
      earthGroup.rotation.z = -0.05;

      const isDesktop = state.width >= 960;
      const baseZ = isDesktop ? 3.95 : 4.95;
      camera.position.z = baseZ - state.smoothScroll * 0.72;
      camera.position.y = (isDesktop ? 0.14 : -0.1) + state.smoothScroll * 0.16;
      worldGroup.position.x = isDesktop ? 0.88 : 0.0;
      worldGroup.position.y = isDesktop ? -0.04 : 0.18;

      earthMat.uniforms.uCloudOffset.value = (nowSec * 0.0042) % 1.0;

      if (clockEl) clockEl.textContent = formatElapsed(state.simT);
      if (epochEl) epochEl.textContent = formatEpochUtc(state.epochIso, state.simT);
    }

    function handleResize() {
      const rect = container.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(360, Math.round(rect.height));
      if (w !== state.width || h !== state.height) {
        state.width = w;
        state.height = h;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    }

    function renderOnce(nowMs) {
      handleResize();
      updateSceneGeometry(nowMs * 0.001);
      renderer.render(scene, camera);
    }

    function tick(nowMs) {
      if (destroyed || prefersReduced || !state.inView || !state.tabVisible) {
        state.rafId = 0;
        return;
      }
      if (!state.lastMs) state.lastMs = nowMs;
      const dt = Math.min(0.08, Math.max(0, (nowMs - state.lastMs) / 1000));
      state.lastMs = nowMs;

      state.simT += dt * state.baseSpeed;
      if (state.simT > state.durationS) state.simT = 0;
      state.mouseX += (state.targetMouseX - state.mouseX) * 0.06;
      state.mouseY += (state.targetMouseY - state.mouseY) * 0.06;

      renderOnce(nowMs);
      state.rafId = window.requestAnimationFrame(tick);
    }

    function startLoop() {
      if (destroyed || prefersReduced || state.rafId || !state.inView || !state.tabVisible) return;
      state.lastMs = 0;
      state.rafId = window.requestAnimationFrame(tick);
    }

    function stopLoop() {
      if (state.rafId) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    }

    function onPointerMove(ev) {
      state.targetMouseX = (ev.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      state.targetMouseY = (ev.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }

    function handleWindowResize() {
      renderOnce(performance.now());
    }

    function onVisibility() {
      state.tabVisible = !document.hidden;
      if (state.tabVisible) startLoop();
      else stopLoop();
    }

    let observer = null;
    if (typeof window.IntersectionObserver === "function") {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          state.inView = Boolean(entry && entry.isIntersecting);
          if (state.inView) startLoop();
          else stopLoop();
        },
        { threshold: 0.02 }
      );
      observer.observe(container);
    }

    if (!prefersReduced) {
      window.addEventListener("pointermove", onPointerMove, { passive: true });
    }
    window.addEventListener("resize", handleWindowResize, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);

    buildConstellationVisuals();
    renderOnce(performance.now());
    startLoop();

    // Load live deterministic 5-SC orbital replay bundle.
    try {
      const dataUrl = options.bundleUrl || "./data/bundle-armC.json";
      const res = await fetch(dataUrl);
      if (res.ok && !destroyed) {
        const bundle = await res.json();
        if (!destroyed && bundle && Array.isArray(bundle.timeline) && bundle.timeline.length) {
          state.bundle = bundle;
          state.satSpecs = Array.isArray(bundle.sat_specs) ? bundle.sat_specs : state.satSpecs;
          state.cues = Array.isArray(bundle.cues) ? bundle.cues : [];
          state.durationS = bundle.timeline[bundle.timeline.length - 1].t_s || 21600;
          if (bundle.czml && bundle.czml[0] && bundle.czml[0].clock && bundle.czml[0].clock.interval) {
            state.epochIso = bundle.czml[0].clock.interval.split("/")[0];
          }
          if (bundle.cloud_grid) {
            const newCloudCanvas = buildCloudCanvas(bundle.cloud_grid);
            const newCloudTex = new THREE.CanvasTexture(newCloudCanvas);
            newCloudTex.wrapS = THREE.RepeatWrapping;
            newCloudTex.wrapT = THREE.ClampToEdgeWrapping;
            earthMat.uniforms.uCloudMap.value = newCloudTex;
            cloudTex.dispose();
            cloudTex = newCloudTex;
            if (cloudEl && Number.isFinite(bundle.cloud_grid.mean_t0)) {
              cloudEl.textContent = `CLOUD ~${Math.round(bundle.cloud_grid.mean_t0 * 100)}%`;
            }
          }
          if (violEl && bundle.report && Number.isFinite(bundle.report.invariant_violations)) {
            violEl.textContent = `VIOLATIONS: ${bundle.report.invariant_violations}`;
          }
          // Start right on an equatorial cross-cue near GS-SG.
          const nearCue = state.cues.find((c) => {
            const f = interpolateSat(bundle.timeline, c.source_sat_id, c.t_s);
            return f && Math.abs(wrapLon(f.lon_deg - GS_SG.lon)) < 38;
          });
          if (nearCue) state.simT = Math.min(state.durationS, nearCue.t_s + 45);
          else if (state.cues.length) state.simT = Math.min(state.durationS, state.cues[0].t_s + 45);
          else state.simT = 1800;

          buildConstellationVisuals();
          renderOnce(performance.now());
        }
      }
    } catch {
      // Retain procedural orbital fallback silently.
    }

    cleanupWebGL = () => {
      stopLoop();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("resize", handleWindowResize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (observer) observer.disconnect();

      clearTracksAndSats();
      arcPool.forEach((slot) => {
        slot.geo.dispose();
        slot.mat.dispose();
        slot.beadGeo.dispose();
        slot.beadMat.dispose();
      });
      chainGeo.dispose();
      chainMat.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      atmoGeo.dispose();
      atmoMat.dispose();
      refRingGeo.dispose();
      refRingMat.dispose();
      gsCoreGeo.dispose();
      gsCoreMat.dispose();
      gsPulseGeo.dispose();
      gsPulseMat.dispose();
      gsFootprintGeo.dispose();
      gsFootprintMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      earthTex.dispose();
      specTex.dispose();
      nightTex.dispose();
      cloudTex.dispose();
      renderer.dispose();
      if (labelLayer && labelLayer.parentElement) {
        labelLayer.innerHTML = "";
      }
    };
  }

  boot();

  return {
    setScrollProgress(val) {
      scrollProgress = Math.max(0, Math.min(1, Number(val) || 0));
    },
    destroy() {
      destroyed = true;
      if (cleanupWebGL) cleanupWebGL();
      if (fallbackCtrl && typeof fallbackCtrl.stop === "function") fallbackCtrl.stop();
    },
  };
}
