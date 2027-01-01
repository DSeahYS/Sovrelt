const DEG = Math.PI / 180;
const EARTH_R = 1.0;
const ORBIT_PRIMARY_R = 1.14;
const ORBIT_SECONDARY_R = 1.155;
const IMG_W = 1600;
const IMG_H = 900;
const EARTH_FIT = { cx: 0.971, cy: 1.446, r: 1.245 };
const GS_SG_IMG = { u: 0.65, v: 0.84 };
const DESKTOP_BP = 900;
const MAX_PARALLAX_PX = 10;
const STAR_COUNT = 900;
const MAX_ISL_ARCS = 3;
const ARC_SEGMENTS = 32;
const CAMERA_FOV = 16;
const CAMERA_Z = 14;

const PRIMARY_NORMAL = [-0.46, -0.7, 0.55];
const SECONDARY_NORMAL = [-0.14, 0.45, 0.88];

const LABEL_Y_OFFSET = {
  "SAR-1": "-165%",
  "RF-2": "55%",
  "OPT-1": "-165%",
  "OPT-2": "55%",
  "OPT-3": "-165%",
  "GS-SG": "-145%",
};

const DEFAULT_SAT_SPECS = [
  { sat_id: "SAR-1", role: "SAR_SCOUT" },
  { sat_id: "RF-2", role: "RF_SCOUT" },
  { sat_id: "OPT-1", role: "OPTICAL_IMAGER" },
  { sat_id: "OPT-2", role: "OPTICAL_IMAGER" },
  { sat_id: "OPT-3", role: "OPTICAL_IMAGER" },
];

const SHOWCASE_PAIRS = [
  ["SAR-1", "OPT-1"],
  ["RF-2", "OPT-2"],
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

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
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function norm3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function buildOrbitBasis(rawNormal) {
  const n = norm3(rawNormal);
  const ref = Math.abs(n[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm3(cross3(ref, n));
  const v = norm3(cross3(n, u));
  return { u, v, n };
}

const PRIMARY_BASIS = buildOrbitBasis(PRIMARY_NORMAL);
const SECONDARY_BASIS = buildOrbitBasis(SECONDARY_NORMAL);

function evalOrbitPoint(basis, radius, angleRad, normalOffset = 0) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return [
    radius * (c * basis.u[0] + s * basis.v[0]) + normalOffset * basis.n[0],
    radius * (c * basis.u[1] + s * basis.v[1]) + normalOffset * basis.n[1],
    radius * (c * basis.u[2] + s * basis.v[2]) + normalOffset * basis.n[2],
  ];
}

function computeEarthProjection(vw, vh) {
  if (vw >= DESKTOP_BP) {
    // Matches CSS object-fit: cover; object-position: right center; against 1600x900 photo.
    const scale = Math.max(vw / IMG_W, vh / IMG_H);
    const rw = IMG_W * scale;
    const rh = IMG_H * scale;
    const offsetX = vw - rw;
    const offsetY = (vh - rh) * 0.5;
    return {
      isDesktop: true,
      cx: offsetX + EARTH_FIT.cx * rw,
      cy: offsetY + EARTH_FIT.cy * rh,
      r: EARTH_FIT.r * rh,
      gsX: offsetX + GS_SG_IMG.u * rw,
      gsY: offsetY + GS_SG_IMG.v * rh,
    };
  }
  const r = Math.min(vw * 1.18, vh * 0.88);
  const cx = vw * 0.5;
  const cy = vh * 0.82 + r * 0.72;
  return {
    isDesktop: false,
    cx,
    cy,
    r,
    gsX: cx - r * 0.06,
    gsY: cy - r * 0.84,
  };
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
  const alpha = clamp((tS - f0.t_s) / Math.max(1e-6, f1.t_s - f0.t_s), 0, 1);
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

function buildFallbackData() {
  const offsets = {
    "SAR-1": 10.0,
    "RF-2": 6.0,
    "OPT-1": 0.0,
    "OPT-2": -4.0,
    "OPT-3": -8.0,
  };
  const timeline = [];
  for (let t = 0; t <= 6000; t += 120) {
    const baseLon = 138.0 + (t / 6000) * 360;
    const sats = {};
    for (const s of DEFAULT_SAT_SPECS) {
      const lon = wrapLon(baseLon + offsets[s.sat_id]);
      const lat = 6.0 * Math.sin(lon * DEG + s.sat_id.length * 0.08);
      sats[s.sat_id] = { lat_deg: lat, lon_deg: lon, alt_km: 550, mode: "NOMINAL" };
    }
    timeline.push({ t_s: t, sats });
  }
  return {
    sat_specs: DEFAULT_SAT_SPECS,
    timeline,
    cues: [
      { source_sat_id: "SAR-1", target_sat_ids: ["OPT-1"], t_s: 360 },
      { source_sat_id: "RF-2", target_sat_ids: ["OPT-2"], t_s: 420 },
    ],
    durationS: 6000,
    simT: 460,
  };
}

function collectActivePairs(cues, simT, lookup) {
  const activeWindowS = 480;
  const pairs = [];
  const seen = new Set();
  for (let i = 0; i < cues.length && pairs.length < MAX_ISL_ARCS; i += 1) {
    const cue = cues[i];
    if (cue.t_s > simT || simT - cue.t_s > activeWindowS) continue;
    if (!Array.isArray(cue.target_sat_ids) || !lookup[cue.source_sat_id]) continue;
    for (let j = 0; j < cue.target_sat_ids.length; j += 1) {
      const tid = cue.target_sat_ids[j];
      if (!lookup[tid]) continue;
      const key = `${cue.source_sat_id}->${tid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ src: cue.source_sat_id, dst: tid, age: (simT - cue.t_s) / activeWindowS });
      if (pairs.length >= MAX_ISL_ARCS) break;
    }
  }
  if (!pairs.length) {
    for (const [src, dst] of SHOWCASE_PAIRS) {
      if (lookup[src] && lookup[dst]) pairs.push({ src, dst, age: 0.2 });
    }
  }
  return pairs;
}

function generateStarRecords() {
  const rand = mulberry32(90217);
  const stars = [];
  for (let i = 0; i < STAR_COUNT; i += 1) {
    const inLeftVoid = i < STAR_COUNT * 0.65;
    const u = inLeftVoid ? Math.pow(rand(), 1.35) * 0.62 : rand();
    const v = inLeftVoid ? Math.pow(rand(), 1.18) * 0.72 : rand() * 0.9;
    const isCool = rand() > 0.56;
    const isHeroStar = rand() > 0.955;
    stars.push({
      u,
      v,
      depth: rand(),
      size: isHeroStar ? 2.5 + rand() * 1.15 : 1.05 + Math.pow(rand(), 1.8) * 1.6,
      r: isCool ? 0.749 : 1.0,
      g: isCool ? 0.875 : 1.0,
      b: 1.0,
      alpha: isHeroStar ? 0.78 + rand() * 0.2 : 0.28 + Math.pow(rand(), 1.3) * 0.52,
      phase: rand() * Math.PI * 2,
      speed: 0.5 + rand() * 1.35,
    });
  }
  return stars;
}

function createGlowTexture(THREE, sharp) {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  const mid = size * 0.5;
  const grad = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  if (sharp) {
    grad.addColorStop(0.0, "rgba(255,255,255,1.0)");
    grad.addColorStop(0.28, "rgba(255,255,255,0.94)");
    grad.addColorStop(0.55, "rgba(255,255,255,0.22)");
    grad.addColorStop(1.0, "rgba(255,255,255,0.0)");
  } else {
    grad.addColorStop(0.0, "rgba(255,255,255,0.85)");
    grad.addColorStop(0.25, "rgba(255,255,255,0.34)");
    grad.addColorStop(0.62, "rgba(255,255,255,0.06)");
    grad.addColorStop(1.0, "rgba(255,255,255,0.0)");
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

function resolveContainerAndCanvas(canvasOrContainer) {
  let el = canvasOrContainer;
  if (typeof canvasOrContainer === "string") {
    el = document.getElementById(canvasOrContainer);
  }
  if (!el) return { container: null, canvas: null, stageEl: null };
  if (el.tagName === "CANVAS") {
    const parent = el.parentElement || el;
    return {
      container: parent,
      canvas: el,
      stageEl: document.getElementById("heroStage") || parent,
    };
  }
  let canvas = el.querySelector("canvas");
  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.id = "heroGlobe";
    canvas.className = "hero-canvas";
    canvas.setAttribute(
      "aria-label",
      "Transparent 3D orbital constellation overlay above Southeast Asia"
    );
    el.prepend(canvas);
  }
  return {
    container: el,
    canvas,
    stageEl: document.getElementById("heroStage") || el,
  };
}

function computeSatAngleDeg(satId, st, anchorSt, centerDeg) {
  if (!st || !anchorSt) return centerDeg;
  const dLon = wrapLon(st.lon_deg - anchorSt.lon_deg);
  const spreadDeg = -dLon * 1.48;
  return centerDeg + spreadDeg;
}

function isTagVisible(x, y, width, height, isDesktop) {
  if (!isDesktop) return false;
  return x >= width * 0.46 && x <= width - 28 && y >= 84 && y <= height - 150;
}

export function initHeroWebGL(canvasOrContainer, options = {}) {
  const { container, canvas, stageEl } = resolveContainerAndCanvas(canvasOrContainer);
  if (!container || !canvas) {
    return { setScrollProgress: () => {}, destroy: () => {} };
  }

  canvas.style.position = "relative";
  canvas.style.zIndex = "2";
  canvas.style.pointerEvents = "none";

  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let destroyed = false;
  let scrollProgress = 0;
  let activeCleanup = null;
  let requestStaticDraw = null;
  let syncScrollPause = null;
  const bgImg = stageEl ? stageEl.querySelector(".hero-earth-bg") : null;
  let lastPx = NaN;
  let lastPy = NaN;
  const labelCache = {};

  let createdLabelLayer = false;
  let labelLayer = container.querySelector(".hero-3d-labels");
  if (!labelLayer) {
    labelLayer = document.createElement("div");
    labelLayer.className = "hero-3d-labels";
    labelLayer.setAttribute("aria-hidden", "true");
    container.appendChild(labelLayer);
    createdLabelLayer = true;
  }
  labelLayer.style.pointerEvents = "none";
  labelLayer.style.zIndex = "3";

  const labelEls = {};
  function getOrCreateLabel(id, text, cls) {
    if (labelEls[id]) return labelEls[id];
    const el = document.createElement("span");
    el.className = `hero-3d-tag mono ${cls || ""}`;
    el.textContent = text;
    el.style.opacity = "0";
    labelLayer.appendChild(el);
    labelEls[id] = el;
    return el;
  }

  function clearLabels() {
    Object.keys(labelEls).forEach((k) => {
      const node = labelEls[k];
      if (node && node.parentElement) node.parentElement.removeChild(node);
      delete labelEls[k];
    });
    if (labelLayer) labelLayer.innerHTML = "";
    if (createdLabelLayer && labelLayer && labelLayer.parentElement) {
      labelLayer.parentElement.removeChild(labelLayer);
      labelLayer = null;
    }
  }

  function applyStageParallax(px, py) {
    const cx = clamp(px, -MAX_PARALLAX_PX, MAX_PARALLAX_PX);
    const cy = clamp(py, -MAX_PARALLAX_PX, MAX_PARALLAX_PX);
    if (!Number.isNaN(lastPx) && Math.abs(cx - lastPx) <= 0.15 && Math.abs(cy - lastPy) <= 0.15) {
      return;
    }
    lastPx = cx;
    lastPy = cy;
    if (bgImg) {
      bgImg.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) scale(1.03)`;
    }
  }

  function resetStageParallax() {
    lastPx = NaN;
    lastPy = NaN;
    if (bgImg) {
      bgImg.style.transform = "";
    }
  }

  function positionLabel(id, x, y, width, height, isDesktop, opacityScale = 1) {
    const el = labelEls[id];
    if (!el) return;
    const prev = labelCache[id] || (labelCache[id] = { t: "", o: "" });
    if (!isTagVisible(x, y, width, height, isDesktop)) {
      if (prev.o !== "0") {
        prev.o = "0";
        el.style.opacity = "0";
      }
      return;
    }
    const yOff = LABEL_Y_OFFSET[id] || "-150%";
    const rx = (Math.round(x * 2) / 2).toFixed(1);
    const ry = (Math.round(y * 2) / 2).toFixed(1);
    const tStr = `translate3d(${rx}px, ${ry}px, 0) translate(-50%, ${yOff})`;
    const oStr = (Math.round(clamp(0.92 * opacityScale, 0, 0.94) * 50) / 50).toFixed(2);
    if (prev.t !== tStr) {
      prev.t = tStr;
      el.style.transform = tStr;
    }
    if (prev.o !== oStr) {
      prev.o = oStr;
      el.style.opacity = oStr;
    }
  }

  async function loadBundle(state) {
    try {
      const dataUrl = options.bundleUrl || "./data/bundle-armC.json";
      const res = await fetch(dataUrl);
      if (!res.ok || destroyed) return;
      const bundle = await res.json();
      if (destroyed || !bundle || !Array.isArray(bundle.timeline) || !bundle.timeline.length) return;
      state.bundle = bundle;
      state.satSpecs = Array.isArray(bundle.sat_specs) && bundle.sat_specs.length
        ? bundle.sat_specs
        : DEFAULT_SAT_SPECS;
      state.cues = Array.isArray(bundle.cues) ? bundle.cues : [];
      state.durationS = bundle.timeline[bundle.timeline.length - 1].t_s || 21600;
      if (state.cues.length) {
        state.simT = clamp(state.cues[0].t_s + 20, 0, state.durationS);
      }
      if (state.onBundleLoaded) state.onBundleLoaded();
    } catch {
      // Keep synthetic fallback track quietly when offline or blocked.
    }
  }

  function hasWebGLSupport() {
    try {
      const probe = document.createElement("canvas");
      const gl =
        probe.getContext("webgl2", { alpha: true, antialias: true }) ||
        probe.getContext("webgl", { alpha: true, antialias: true });
      if (!gl) return false;
      const ext = gl.getExtension("WEBGL_lose_context");
      if (ext) ext.loseContext();
      return true;
    } catch {
      return false;
    }
  }

  function createSharedState() {
    const fallback = buildFallbackData();
    return {
      bundle: fallback,
      satSpecs: fallback.sat_specs,
      cues: fallback.cues,
      durationS: fallback.durationS,
      simT: fallback.simT,
      width: 0,
      height: 0,
      dpr: 1,
      inView: true,
      tabVisible: !document.hidden,
      rafId: 0,
      lastMs: 0,
      targetMouseX: 0,
      targetMouseY: 0,
      mouseX: 0,
      mouseY: 0,
      smoothScroll: 0,
      onBundleLoaded: null,
    };
  }

  function mount2DFallback() {
    if (destroyed) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const state = createSharedState();
    const starRecords = generateStarRecords();
    getOrCreateLabel("GS-SG", "GS-SG", "is-gs");
    state.satSpecs.forEach((spec) => {
      const isScout = spec.role !== "OPTICAL_IMAGER";
      getOrCreateLabel(spec.sat_id, spec.sat_id, isScout ? "is-scout" : "is-opt");
    });

    function measure() {
      const rect = container.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(360, Math.round(rect.height));
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      if (w !== state.width || h !== state.height || dpr !== state.dpr) {
        state.width = w;
        state.height = h;
        state.dpr = dpr;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
    }

    function drawOrbitStroke(proj, basis, radius, color, alpha, px, py) {
      ctx.save();
      ctx.beginPath();
      let started = false;
      const steps = 160;
      for (let i = 0; i <= steps; i += 1) {
        const ang = (i / steps) * Math.PI * 2;
        const p = evalOrbitPoint(basis, radius, ang, 0);
        const hidden = p[2] < 0 && Math.hypot(p[0], p[1]) < 0.992;
        if (hidden) {
          started = false;
          continue;
        }
        const sx = proj.cx + px + p[0] * proj.r;
        const sy = proj.cy + py - p[1] * proj.r;
        if (!started) {
          ctx.moveTo(sx, sy);
          started = true;
        } else {
          ctx.lineTo(sx, sy);
        }
      }
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    function drawFrame(nowMs) {
      const t = prefersReduced ? 0 : nowMs * 0.001;
      const w = state.width;
      const h = state.height;
      const dpr = state.dpr;
      const proj = computeEarthProjection(w, h);

      state.smoothScroll += (scrollProgress - state.smoothScroll) * 0.12;
      const px = -state.mouseX * 8.5;
      const py = -state.mouseY * 6.5;
      applyStageParallax(px, py);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const scrollFade = 1 - state.smoothScroll * 0.65;

      // Stars masked outside the Earth limb.
      for (let i = 0; i < starRecords.length; i += 1) {
        const st = starRecords[i];
        const sx = st.u * w - state.mouseX * 6;
        const sy = st.v * h - state.mouseY * 4;
        const dx = sx - (proj.cx + px);
        const dy = sy - (proj.cy + py);
        if (Math.hypot(dx, dy) < proj.r * 0.992) continue;
        const twinkle = 0.78 + 0.22 * Math.sin(t * st.speed + st.phase);
        const rad = st.size * 0.65;
        ctx.fillStyle = `rgba(${Math.round(st.r * 255)},${Math.round(st.g * 255)},255,${(st.alpha * twinkle * scrollFade).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx, sy, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      drawOrbitStroke(proj, SECONDARY_BASIS, ORBIT_SECONDARY_R, "#FFFFFF", 0.16 * scrollFade, px, py);
      drawOrbitStroke(proj, PRIMARY_BASIS, ORBIT_PRIMARY_R, "#22D3EE", 0.38 * scrollFade, px, py);

      // GS-SG pulsing beacon aligned to Malay Peninsula.
      const gsx = proj.gsX + px;
      const gsy = proj.gsY + py;
      const pulse = (t * 0.62) % 1;
      ctx.save();
      ctx.strokeStyle = `rgba(34,211,238,${((1 - pulse) * 0.72 * scrollFade).toFixed(3)})`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(gsx, gsy, 4 + pulse * 14, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = `rgba(34,211,238,${(0.9 * scrollFade).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(gsx, gsy, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      positionLabel("GS-SG", gsx, gsy, w, h, proj.isDesktop, scrollFade);

      const timeline = state.bundle.timeline;
      const anchorSt = interpolateSat(timeline, "OPT-1", state.simT);
      const centerDeg = (proj.isDesktop ? 79.5 : 86.0) + (prefersReduced ? 0 : Math.sin(t * 0.18) * 3.8);
      const satPts = {};

      for (const spec of state.satSpecs) {
        const st = interpolateSat(timeline, spec.sat_id, state.simT);
        const deg = computeSatAngleDeg(spec.sat_id, st, anchorSt, centerDeg);
        const dLat = st && anchorSt ? (st.lat_deg - anchorSt.lat_deg) * 0.008 : 0;
        const p = evalOrbitPoint(PRIMARY_BASIS, ORBIT_PRIMARY_R, deg * DEG, dLat);
        satPts[spec.sat_id] = {
          x: proj.cx + px + p[0] * proj.r,
          y: proj.cy + py - p[1] * proj.r,
          z: p[2],
          p,
          isScout: spec.role !== "OPTICAL_IMAGER",
        };
      }

      const pairs = collectActivePairs(state.cues, state.simT, satPts);
      pairs.forEach((pair, idx) => {
        const a = satPts[pair.src];
        const b = satPts[pair.dst];
        if (!a || !b) return;
        const mx = (a.x + b.x) * 0.5;
        const my = (a.y + b.y) * 0.5 - Math.max(28, Math.hypot(b.x - a.x, b.y - a.y) * 0.24);
        ctx.save();
        ctx.strokeStyle = `rgba(34,211,238,${(0.68 * scrollFade).toFixed(3)})`;
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx, my, b.x, b.y);
        ctx.stroke();

        const u = ((t * 0.42) + idx * 0.37) % 1;
        const inv = 1 - u;
        const bx = inv * inv * a.x + 2 * inv * u * mx + u * u * b.x;
        const by = inv * inv * a.y + 2 * inv * u * my + u * u * b.y;
        const g = ctx.createRadialGradient(bx, by, 0, bx, by, 8);
        g.addColorStop(0, `rgba(255,255,255,${scrollFade.toFixed(2)})`);
        g.addColorStop(0.35, `rgba(34,211,238,${(0.75 * scrollFade).toFixed(2)})`);
        g.addColorStop(1, "rgba(34,211,238,0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, 8, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });

      for (const spec of state.satSpecs) {
        const pt = satPts[spec.sat_id];
        if (!pt) continue;
        const col = pt.isScout ? "34,211,238" : "244,244,245";
        const haloR = pt.isScout ? 13 : 10;
        const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, haloR);
        grad.addColorStop(0, `rgba(255,255,255,${(0.95 * scrollFade).toFixed(2)})`);
        grad.addColorStop(0.3, `rgba(${col},${(0.42 * scrollFade).toFixed(2)})`);
        grad.addColorStop(1, `rgba(${col},0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, haloR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(${col},${scrollFade.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.isScout ? 2.4 : 2.0, 0, Math.PI * 2);
        ctx.fill();
        positionLabel(spec.sat_id, pt.x, pt.y, w, h, proj.isDesktop, scrollFade);
      }
    }

    function tick(nowMs) {
      if (destroyed || prefersReduced || !state.inView || !state.tabVisible) {
        state.rafId = 0;
        return;
      }
      if (!state.lastMs) state.lastMs = nowMs;
      const dt = Math.min(0.08, Math.max(0, (nowMs - state.lastMs) / 1000));
      state.lastMs = nowMs;
      state.simT = (state.simT + dt * 18) % state.durationS;
      state.mouseX += (state.targetMouseX - state.mouseX) * 0.06;
      state.mouseY += (state.targetMouseY - state.mouseY) * 0.06;
      drawFrame(nowMs);
      state.rafId = window.requestAnimationFrame(tick);
    }

    function startLoop() {
      if (destroyed || prefersReduced || state.rafId || !state.inView || !state.tabVisible || scrollProgress >= 0.98) return;
      state.lastMs = 0;
      state.rafId = window.requestAnimationFrame(tick);
    }

    function stopLoop() {
      if (state.rafId) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    }

    syncScrollPause = () => {
      if (scrollProgress >= 0.98) stopLoop();
      else startLoop();
    };

    function onPointerMove(ev) {
      state.targetMouseX = (ev.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      state.targetMouseY = (ev.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }

    function handleWindowResize() {
      measure();
      drawFrame(performance.now());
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

    requestStaticDraw = () => drawFrame(performance.now());
    state.onBundleLoaded = () => {
      state.satSpecs.forEach((spec) => {
        const isScout = spec.role !== "OPTICAL_IMAGER";
        getOrCreateLabel(spec.sat_id, spec.sat_id, isScout ? "is-scout" : "is-opt");
      });
      drawFrame(performance.now());
    };

    measure();
    drawFrame(0);
    startLoop();
    loadBundle(state);

    activeCleanup = () => {
      stopLoop();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("resize", handleWindowResize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (observer) observer.disconnect();
      ctx.clearRect(0, 0, state.width, state.height);
    };
  }

  async function boot() {
    if (!hasWebGLSupport()) {
      mount2DFallback();
      return;
    }

    let THREE;
    try {
      THREE = await import("https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js");
    } catch {
      mount2DFallback();
      return;
    }
    if (destroyed) return;

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      mount2DFallback();
      return;
    }

    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    renderer.setPixelRatio(dpr);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(CAMERA_FOV, 16 / 9, 1, 80);
    camera.position.set(0, 0, CAMERA_Z);

    const worldGroup = new THREE.Group();
    scene.add(worldGroup);

    // Depth-only sphere clips far-side orbit tracks and arcs behind the photo limb.
    const occluderGeo = new THREE.SphereGeometry(EARTH_R * 0.992, 72, 54);
    const occluderMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
    });
    const occluderMesh = new THREE.Mesh(occluderGeo, occluderMat);
    occluderMesh.renderOrder = 0;
    worldGroup.add(occluderMesh);

    const orbitGroup = new THREE.Group();
    worldGroup.add(orbitGroup);

    const starRecords = generateStarRecords();
    const starPositions = new Float32Array(STAR_COUNT * 3);
    const starColors = new Float32Array(STAR_COUNT * 3);
    const starSizes = new Float32Array(STAR_COUNT);
    const starAlphas = new Float32Array(STAR_COUNT);
    const starPhases = new Float32Array(STAR_COUNT);
    const starSpeeds = new Float32Array(STAR_COUNT);
    for (let i = 0; i < STAR_COUNT; i += 1) {
      const s = starRecords[i];
      starColors[i * 3] = s.r;
      starColors[i * 3 + 1] = s.g;
      starColors[i * 3 + 2] = s.b;
      starSizes[i] = s.size;
      starAlphas[i] = s.alpha;
      starPhases[i] = s.phase;
      starSpeeds[i] = s.speed;
    }

    const starGeo = new THREE.BufferGeometry();
    const starPosAttr = new THREE.BufferAttribute(starPositions, 3);
    starGeo.setAttribute("position", starPosAttr);
    starGeo.setAttribute("aColor", new THREE.BufferAttribute(starColors, 3));
    starGeo.setAttribute("aSize", new THREE.BufferAttribute(starSizes, 1));
    starGeo.setAttribute("aAlpha", new THREE.BufferAttribute(starAlphas, 1));
    starGeo.setAttribute("aPhase", new THREE.BufferAttribute(starPhases, 1));
    starGeo.setAttribute("aSpeed", new THREE.BufferAttribute(starSpeeds, 1));

    const starMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: dpr },
        uOpacity: { value: 1 },
      },
      vertexShader: `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        attribute float aPhase;
        attribute float aSpeed;
        uniform float uTime;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          float twinkle = 0.78 + 0.22 * sin(uTime * aSpeed + aPhase);
          vAlpha = aAlpha * twinkle;
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uPixelRatio;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 d = gl_PointCoord - vec2(0.5);
          float r = length(d) * 2.0;
          if (r > 1.0) discard;
          float core = 1.0 - smoothstep(0.0, 0.42, r);
          float halo = pow(1.0 - r, 2.5) * 0.46;
          float alpha = clamp((core + halo) * vAlpha * uOpacity, 0.0, 1.0);
          gl_FragColor = vec4(vColor, alpha);
        }
      `,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const stars = new THREE.Points(starGeo, starMat);
    stars.renderOrder = 1;
    stars.frustumCulled = false;
    scene.add(stars);

    function createOrbitLine(basis, radius, colorHex, opacity) {
      const pts = [];
      const segments = 192;
      for (let i = 0; i <= segments; i += 1) {
        const p = evalOrbitPoint(basis, radius, (i / segments) * Math.PI * 2, 0);
        pts.push(new THREE.Vector3(p[0], p[1], p[2]));
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineBasicMaterial({
        color: colorHex,
        transparent: true,
        opacity,
        depthTest: true,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 2;
      return { line, geo, mat };
    }

    const primaryOrbit = createOrbitLine(PRIMARY_BASIS, ORBIT_PRIMARY_R, 0x22d3ee, 0.38);
    const secondaryOrbit = createOrbitLine(SECONDARY_BASIS, ORBIT_SECONDARY_R, 0xffffff, 0.16);
    orbitGroup.add(secondaryOrbit.line);
    orbitGroup.add(primaryOrbit.line);

    const sharpTex = createGlowTexture(THREE, true);
    const haloTex = createGlowTexture(THREE, false);

    // GS-SG pulsing surface beacon anchored to photo coords via ray-sphere intersection.
    const gsGroup = new THREE.Group();
    const gsCoreGeo = new THREE.CircleGeometry(0.0046, 24);
    const gsCoreMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.92,
      depthTest: true,
      depthWrite: false,
    });
    const gsCoreMesh = new THREE.Mesh(gsCoreGeo, gsCoreMat);
    gsCoreMesh.renderOrder = 3;
    gsGroup.add(gsCoreMesh);

    const gsRingGeo = new THREE.RingGeometry(0.008, 0.0102, 40);
    const gsRingMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.72,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const gsRingMesh = new THREE.Mesh(gsRingGeo, gsRingMat);
    gsRingMesh.renderOrder = 3;
    gsGroup.add(gsRingMesh);
    worldGroup.add(gsGroup);

    const satsGroup = new THREE.Group();
    const arcsGroup = new THREE.Group();
    orbitGroup.add(satsGroup);
    orbitGroup.add(arcsGroup);

    const state = createSharedState();
    const satEntries = {};
    const satDisposables = [];

    getOrCreateLabel("GS-SG", "GS-SG", "is-gs");

    function clearSatNodes() {
      while (satsGroup.children.length) satsGroup.remove(satsGroup.children[0]);
      satDisposables.forEach((d) => d.dispose());
      satDisposables.length = 0;
      Object.keys(satEntries).forEach((k) => delete satEntries[k]);
    }

    function buildSatNodes() {
      clearSatNodes();
      for (const spec of state.satSpecs) {
        const isScout = spec.role !== "OPTICAL_IMAGER";
        const color = isScout ? 0x22d3ee : 0xf4f4f5;
        const node = new THREE.Group();

        const coreMat = new THREE.SpriteMaterial({
          map: sharpTex,
          color: 0xffffff,
          transparent: true,
          opacity: 0.96,
          depthTest: true,
          depthWrite: false,
        });
        const core = new THREE.Sprite(coreMat);
        const coreScale = isScout ? 0.016 : 0.0135;
        core.scale.set(coreScale, coreScale, 1);
        core.renderOrder = 5;
        node.add(core);

        const haloMat = new THREE.SpriteMaterial({
          map: haloTex,
          color,
          transparent: true,
          opacity: isScout ? 0.62 : 0.42,
          blending: THREE.AdditiveBlending,
          depthTest: true,
          depthWrite: false,
        });
        const halo = new THREE.Sprite(haloMat);
        const haloScale = isScout ? 0.056 : 0.044;
        halo.scale.set(haloScale, haloScale, 1);
        halo.renderOrder = 5;
        node.add(halo);

        satDisposables.push(coreMat, haloMat);
        satsGroup.add(node);
        satEntries[spec.sat_id] = { node, coreMat, haloMat, isScout };
        getOrCreateLabel(spec.sat_id, spec.sat_id, isScout ? "is-scout" : "is-opt");
      }
    }

    const arcPool = [];
    for (let i = 0; i < MAX_ISL_ARCS; i += 1) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array((ARC_SEGMENTS + 1) * 3), 3));
      const mat = new THREE.LineBasicMaterial({
        color: 0x22d3ee,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthTest: true,
        depthWrite: false,
      });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 4;
      line.visible = false;
      arcsGroup.add(line);

      const beadMat = new THREE.SpriteMaterial({
        map: sharpTex,
        color: 0xe0faff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthTest: true,
        depthWrite: false,
      });
      const bead = new THREE.Sprite(beadMat);
      bead.scale.set(0.022, 0.022, 1);
      bead.renderOrder = 4;
      bead.visible = false;
      arcsGroup.add(bead);

      arcPool.push({ line, geo, mat, bead, beadMat });
    }

    const tanHalfFov = Math.tan((CAMERA_FOV * DEG) * 0.5);
    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();
    const tmpMid = new THREE.Vector3();
    const tmpNormal = new THREE.Vector3();
    const tmpCamDir = new THREE.Vector3();
    const tmpWorld = new THREE.Vector3();
    const unitZ = new THREE.Vector3(0, 0, 1);
    const gsLocalPos = new THREE.Vector3();
    const gsLocalNormal = new THREE.Vector3();
    let cachedProj = null;

    function rebuildStarfieldPositions() {
      if (!state.width || !state.height) return;
      const aspect = state.width / state.height;
      const attr = starGeo.getAttribute("position");
      for (let i = 0; i < STAR_COUNT; i += 1) {
        const s = starRecords[i];
        const z = -9.5 - s.depth * 9.0;
        const dist = CAMERA_Z - z;
        const halfH = dist * tanHalfFov * 1.06;
        const halfW = halfH * aspect;
        const x = (s.u * 2 - 1) * halfW;
        const y = (1 - s.v * 2) * halfH;
        attr.setXYZ(i, x, y, z);
      }
      attr.needsUpdate = true;
    }

    function alignEarthToViewport(px, py) {
      const w = state.width;
      const h = state.height;
      const proj = computeEarthProjection(w, h);
      cachedProj = proj;
      const pxToWorld = (2 * tanHalfFov * CAMERA_Z) / h;
      const wx = (proj.cx + px - w * 0.5) * pxToWorld;
      const wy = (h * 0.5 - (proj.cy + py)) * pxToWorld;
      const worldScale = proj.r * pxToWorld;

      worldGroup.position.set(wx, wy, 0);
      worldGroup.scale.setScalar(worldScale);

      // Ray-sphere hit aligns GS-SG exactly with photo pixels at any aspect ratio.
      const gsWx = (proj.gsX + px - w * 0.5) * pxToWorld;
      const gsWy = (h * 0.5 - (proj.gsY + py)) * pxToWorld;
      const ox = -wx / worldScale;
      const oy = -wy / worldScale;
      const oz = CAMERA_Z / worldScale;
      const tx = (gsWx - wx) / worldScale - ox;
      const ty = (gsWy - wy) / worldScale - oy;
      const tz = -oz;
      const len = Math.hypot(tx, ty, tz) || 1;
      const dx = tx / len;
      const dy = ty / len;
      const dz = tz / len;
      const b = ox * dx + oy * dy + oz * dz;
      const c = ox * ox + oy * oy + oz * oz - 1.0;
      const disc = b * b - c;
      if (disc >= 0) {
        const hitT = -b - Math.sqrt(disc);
        gsLocalPos.set(ox + dx * hitT, oy + dy * hitT, oz + dz * hitT);
        gsLocalNormal.copy(gsLocalPos).normalize();
        gsGroup.position.copy(gsLocalNormal).multiplyScalar(1.004);
        gsGroup.quaternion.setFromUnitVectors(unitZ, gsLocalNormal);
        gsGroup.visible = true;
      } else {
        gsGroup.visible = false;
      }
      return proj;
    }

    function projectWorldTag(id, targetObj, isDesktop, opacityScale, checkFacing) {
      const el = labelEls[id];
      if (!el || !isDesktop) {
        if (el) el.style.opacity = "0";
        return;
      }
      targetObj.getWorldPosition(tmpWorld);
      if (checkFacing) {
        tmpNormal.copy(tmpWorld).sub(worldGroup.position).normalize();
        tmpCamDir.copy(camera.position).sub(tmpWorld).normalize();
        if (tmpNormal.dot(tmpCamDir) < 0.04) {
          el.style.opacity = "0";
          return;
        }
      }
      tmpWorld.project(camera);
      const sx = (tmpWorld.x * 0.5 + 0.5) * state.width;
      const sy = (-tmpWorld.y * 0.5 + 0.5) * state.height;
      positionLabel(id, sx, sy, state.width, state.height, true, opacityScale);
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
        rebuildStarfieldPositions();
      }
    }

    function updateAndRender(nowMs) {
      const t = prefersReduced ? 0 : nowMs * 0.001;
      state.smoothScroll += (scrollProgress - state.smoothScroll) * (prefersReduced ? 1 : 0.1);
      const scrollFade = clamp(1 - state.smoothScroll * 0.68, 0.2, 1);

      const px = -state.mouseX * 8.5;
      const py = -state.mouseY * 6.5;
      applyStageParallax(px, py);

      const proj = alignEarthToViewport(px, py);
      camera.position.z = CAMERA_Z - state.smoothScroll * 0.45;
      camera.position.y = state.smoothScroll * 0.12;

      orbitGroup.rotation.y = state.mouseX * 0.055;
      orbitGroup.rotation.x = state.mouseY * 0.038 + state.smoothScroll * 0.08;
      orbitGroup.rotation.z = -state.smoothScroll * 0.025;

      stars.position.x = -state.mouseX * 0.12;
      stars.position.y = state.mouseY * 0.08;
      starMat.uniforms.uTime.value = t;
      starMat.uniforms.uOpacity.value = scrollFade;

      primaryOrbit.mat.opacity = 0.38 * scrollFade;
      secondaryOrbit.mat.opacity = 0.16 * scrollFade;

      const pulse = (t * 0.62) % 1;
      const ringScale = 0.72 + pulse * 2.15;
      gsRingMesh.scale.set(ringScale, ringScale, 1);
      gsRingMat.opacity = (1 - pulse) * 0.72 * scrollFade;
      gsCoreMat.opacity = 0.92 * scrollFade;
      worldGroup.updateMatrixWorld(true);
      projectWorldTag("GS-SG", gsGroup, proj.isDesktop, scrollFade, true);

      const timeline = state.bundle.timeline;
      const anchorSt = interpolateSat(timeline, "OPT-1", state.simT);
      const centerDeg = (proj.isDesktop ? 79.5 : 86.0) + (prefersReduced ? 0 : Math.sin(t * 0.18) * 3.8);

      for (const spec of state.satSpecs) {
        const entry = satEntries[spec.sat_id];
        if (!entry) continue;
        const st = interpolateSat(timeline, spec.sat_id, state.simT);
        const deg = computeSatAngleDeg(spec.sat_id, st, anchorSt, centerDeg);
        const dLat = st && anchorSt ? (st.lat_deg - anchorSt.lat_deg) * 0.008 : 0;
        const p = evalOrbitPoint(PRIMARY_BASIS, ORBIT_PRIMARY_R, deg * DEG, dLat);
        entry.node.position.set(p[0], p[1], p[2]);
        entry.coreMat.opacity = 0.96 * scrollFade;
        entry.haloMat.opacity = (entry.isScout ? 0.62 : 0.42) * scrollFade;
      }

      orbitGroup.updateMatrixWorld(true);
      for (const spec of state.satSpecs) {
        const entry = satEntries[spec.sat_id];
        if (entry) projectWorldTag(spec.sat_id, entry.node, proj.isDesktop, scrollFade, false);
      }

      const pairs = collectActivePairs(state.cues, state.simT, satEntries);
      for (let i = 0; i < MAX_ISL_ARCS; i += 1) {
        const slot = arcPool[i];
        const pair = pairs[i];
        if (!pair) {
          slot.line.visible = false;
          slot.bead.visible = false;
          continue;
        }
        tmpA.copy(satEntries[pair.src].node.position);
        tmpB.copy(satEntries[pair.dst].node.position);
        const dist = tmpA.distanceTo(tmpB);
        tmpMid.copy(tmpA).add(tmpB).multiplyScalar(0.5);
        tmpMid.normalize().multiplyScalar(ORBIT_PRIMARY_R + 0.06 + Math.min(0.14, dist * 0.2));

        const posAttr = slot.geo.getAttribute("position");
        for (let s = 0; s <= ARC_SEGMENTS; s += 1) {
          const u = s / ARC_SEGMENTS;
          const inv = 1 - u;
          posAttr.setXYZ(
            s,
            inv * inv * tmpA.x + 2 * inv * u * tmpMid.x + u * u * tmpB.x,
            inv * inv * tmpA.y + 2 * inv * u * tmpMid.y + u * u * tmpB.y,
            inv * inv * tmpA.z + 2 * inv * u * tmpMid.z + u * u * tmpB.z
          );
        }
        posAttr.needsUpdate = true;

        const arcAlpha = clamp(0.84 - pair.age * 0.4, 0.36, 0.84) * scrollFade;
        slot.mat.opacity = arcAlpha;
        slot.line.visible = true;

        const uBead = ((t * 0.42) + i * 0.37) % 1;
        const invB = 1 - uBead;
        slot.bead.position.set(
          invB * invB * tmpA.x + 2 * invB * uBead * tmpMid.x + uBead * uBead * tmpB.x,
          invB * invB * tmpA.y + 2 * invB * uBead * tmpMid.y + uBead * uBead * tmpB.y,
          invB * invB * tmpA.z + 2 * invB * uBead * tmpMid.z + uBead * uBead * tmpB.z
        );
        slot.beadMat.opacity = clamp(arcAlpha + 0.2, 0, 1);
        slot.bead.visible = true;
      }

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

      state.simT = (state.simT + dt * 18) % state.durationS;
      state.mouseX += (state.targetMouseX - state.mouseX) * 0.06;
      state.mouseY += (state.targetMouseY - state.mouseY) * 0.06;

      updateAndRender(nowMs);
      state.rafId = window.requestAnimationFrame(tick);
    }

    function startLoop() {
      if (destroyed || prefersReduced || state.rafId || !state.inView || !state.tabVisible || scrollProgress >= 0.98) return;
      state.lastMs = 0;
      state.rafId = window.requestAnimationFrame(tick);
    }

    function stopLoop() {
      if (state.rafId) {
        window.cancelAnimationFrame(state.rafId);
        state.rafId = 0;
      }
    }

    syncScrollPause = () => {
      if (scrollProgress >= 0.98) stopLoop();
      else startLoop();
    };

    function onPointerMove(ev) {
      state.targetMouseX = (ev.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      state.targetMouseY = (ev.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }

    function handleWindowResize() {
      handleResize();
      updateAndRender(performance.now());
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

    buildSatNodes();
    requestStaticDraw = () => {
      if (cachedProj || container) updateAndRender(performance.now());
    };
    state.onBundleLoaded = () => {
      buildSatNodes();
      updateAndRender(performance.now());
    };

    handleResize();
    updateAndRender(0);
    startLoop();
    loadBundle(state);

    activeCleanup = () => {
      stopLoop();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("resize", handleWindowResize);
      document.removeEventListener("visibilitychange", onVisibility);
      if (observer) observer.disconnect();

      clearSatNodes();
      arcPool.forEach((slot) => {
        slot.geo.dispose();
        slot.mat.dispose();
        slot.beadMat.dispose();
      });
      primaryOrbit.geo.dispose();
      primaryOrbit.mat.dispose();
      secondaryOrbit.geo.dispose();
      secondaryOrbit.mat.dispose();
      gsCoreGeo.dispose();
      gsCoreMat.dispose();
      gsRingGeo.dispose();
      gsRingMat.dispose();
      occluderGeo.dispose();
      occluderMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      sharpTex.dispose();
      haloTex.dispose();
      renderer.dispose();
    };
  }

  boot();

  return {
    setScrollProgress(val) {
      scrollProgress = clamp(Number(val) || 0, 0, 1);
      if (syncScrollPause) syncScrollPause();
      if (prefersReduced && requestStaticDraw) requestStaticDraw();
    },
    destroy() {
      destroyed = true;
      if (activeCleanup) activeCleanup();
      clearLabels();
      resetStageParallax();
    },
  };
}
