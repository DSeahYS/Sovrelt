const DEG = Math.PI / 180;
const TAU = Math.PI * 2;

const FALLBACK_TOKENS = {
  bgBlueprint: "#eef0ff",
  accentPrimary: "#243dd8",
  accentBright: "#1b31c0",
  fgMuted: "#535a6a",
  borderGrid: "#d8d9d5",
  stateViolation: "#b42318",
  fontMono: "JetBrains Mono",
};

const ORBIT_PLANES = [
  {
    key: "6deg",
    tiltRad: -6 * DEG,
    ratio: 0.56,
    ringCount: 11,
    minFrac: 0.24,
    maxFrac: 0.90,
    driftX: 2.3,
    driftY: -1.05,
    primaryFrac: 0.78,
    alphaBase: 0.085,
    alphaSpan: 0.19,
  },
  {
    key: "14deg",
    tiltRad: 14 * DEG,
    ratio: 0.44,
    ringCount: 9,
    minFrac: 0.26,
    maxFrac: 0.85,
    driftX: -2.15,
    driftY: 1.25,
    primaryFrac: 0.62,
    alphaBase: 0.08,
    alphaSpan: 0.16,
  },
];

const NODES = [
  { id: "OPT-1", planeIdx: 0, baseAngle: 192 * DEG, speed: 0.019, pref: "left" },
  { id: "SAR-1", planeIdx: 0, baseAngle: 44 * DEG, speed: 0.019, pref: "right" },
  { id: "OPT-2", planeIdx: 1, baseAngle: 256 * DEG, speed: -0.024, pref: "above" },
  { id: "RF-2", planeIdx: 1, baseAngle: 118 * DEG, speed: -0.024, pref: "below-left" },
];

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function parseRgb(raw, fallback) {
  const str = String(raw || "").trim();
  const rgbMatch = str.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(str) ? str : fallback;
  const body = hex.slice(1);
  if (body.length === 3) {
    return [
      parseInt(body[0] + body[0], 16),
      parseInt(body[1] + body[1], 16),
      parseInt(body[2] + body[2], 16),
    ];
  }
  return [
    parseInt(body.slice(0, 2), 16),
    parseInt(body.slice(2, 4), 16),
    parseInt(body.slice(4, 6), 16),
  ];
}

function rgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function readTokens() {
  const tokenEl =
    document.body && document.body.hasAttribute("data-surface")
      ? document.body
      : document.documentElement;
  const styles =
    typeof window.getComputedStyle === "function"
      ? window.getComputedStyle(tokenEl)
      : null;
  const pick = (name, fallback) => {
    const val = styles ? styles.getPropertyValue(name).trim() : "";
    return val || fallback;
  };
  const bgBlueprint = pick("--bg-blueprint", FALLBACK_TOKENS.bgBlueprint);
  const accentPrimary = pick("--accent-primary", FALLBACK_TOKENS.accentPrimary);
  const accentBright = pick("--accent-bright", FALLBACK_TOKENS.accentBright);
  const fgMuted = pick("--fg-muted", FALLBACK_TOKENS.fgMuted);
  const borderGrid = pick("--border-grid", FALLBACK_TOKENS.borderGrid);
  const stateViolation = pick("--state-violation", FALLBACK_TOKENS.stateViolation);
  const rawFont = pick("--font-mono", FALLBACK_TOKENS.fontMono);
  const fontMono = rawFont.includes("monospace") ? rawFont : `${rawFont}, ui-monospace, monospace`;

  const bgRgb = parseRgb(bgBlueprint, FALLBACK_TOKENS.bgBlueprint);
  const isLight = 0.2126 * bgRgb[0] + 0.7152 * bgRgb[1] + 0.0722 * bgRgb[2] > 140;
  const nodeFill = pick("--svg-node-fill", isLight ? "#fdfdfa" : bgBlueprint);

  return {
    bgBlueprint,
    bgRgb,
    isLight,
    nodeFill,
    accentRgb: parseRgb(accentPrimary, FALLBACK_TOKENS.accentPrimary),
    brightRgb: parseRgb(accentBright, FALLBACK_TOKENS.accentBright),
    mutedRgb: parseRgb(fgMuted, FALLBACK_TOKENS.fgMuted),
    gridRgb: parseRgb(borderGrid, FALLBACK_TOKENS.borderGrid),
    dangerRgb: parseRgb(stateViolation, FALLBACK_TOKENS.stateViolation),
    fontMono,
  };
}

function evalEllipse(cx, cy, a, b, tiltRad, theta) {
  const lx = Math.cos(theta) * a;
  const ly = Math.sin(theta) * b;
  const ct = Math.cos(tiltRad);
  const st = Math.sin(tiltRad);
  return {
    x: cx + lx * ct - ly * st,
    y: cy + lx * st + ly * ct,
  };
}

function rectsOverlap(a, b, pad = 3) {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

function drawCrosshair(ctx, x, y, arm, color, lw = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.beginPath();
  ctx.moveTo(x - arm, y);
  ctx.lineTo(x + arm, y);
  ctx.moveTo(x, y - arm);
  ctx.lineTo(x, y + arm);
  ctx.stroke();
}

function drawTag(ctx, text, x, y, w, h, tokens, strokeColor, textColor, fontSize) {
  ctx.fillStyle = rgba(tokens.bgRgb, tokens.isLight ? 0.90 : 0.88);
  ctx.fillRect(x, y, w, h);
  if (strokeColor) {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 0.9;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }
  ctx.fillStyle = textColor;
  ctx.font = `500 ${fontSize}px ${tokens.fontMono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + w * 0.5, y + h * 0.5 + 0.4);
}

function drawArrowHead(ctx, tipX, tipY, angle, size, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(tipX, tipY);
  ctx.lineTo(
    tipX - Math.cos(angle - 0.46) * size,
    tipY - Math.sin(angle - 0.46) * size
  );
  ctx.lineTo(
    tipX - Math.cos(angle + 0.46) * size,
    tipY - Math.sin(angle + 0.46) * size
  );
  ctx.closePath();
  ctx.fill();
}

export function initHeroBlueprint() {
  const canvas = document.getElementById("heroGlobe");
  const stage = document.getElementById("heroStage") || (canvas ? canvas.parentElement : null);
  if (!canvas || !stage) {
    return { setScrollProgress() {}, destroy() {} };
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { setScrollProgress() {}, destroy() {} };
  }

  const motionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  let prefersReduced = Boolean(motionQuery && motionQuery.matches);

  let tokens = readTokens();
  let width = 0;
  let height = 0;
  let dpr = 1;
  let rafId = 0;
  let startTs = performance.now();
  let phaseSec = 0;
  let scrollProgress = 0;
  let tabVisible = !document.hidden;
  let destroyed = false;

  const gridBuffer = document.createElement("canvas");
  const gridCtx = gridBuffer.getContext("2d");

  function computeLayout(w, h) {
    const cx = w * 0.50;
    const cy = h * 0.50;
    const pad = clamp(Math.min(w, h) * 0.032, 12, 20);
    const showMeta = w >= 340;
    const metaYOff = 11;
    // Reserve annotation and compass label clearance so 000°/180°/270° stay clear.
    const maxOuterV = showMeta
      ? h * 0.5 - pad - metaYOff - 31
      : h * 0.5 - pad - 18;
    const maxOuterH = w * 0.5 - pad - 28;
    const R = Math.max(68, Math.min(Math.min(w, h) * 0.40, Math.min(maxOuterV, maxOuterH) / 0.96));
    const fontSize = clamp(R * 0.033, 8.5, 10);
    return { w, h, cx, cy, R, pad, metaYOff, fontSize };
  }

  function rebuildGridBuffer() {
    if (!gridCtx || width < 1 || height < 1) return;
    gridBuffer.width = Math.max(1, Math.round(width * dpr));
    gridBuffer.height = Math.max(1, Math.round(height * dpr));
    gridCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    gridCtx.fillStyle = tokens.bgBlueprint;
    gridCtx.fillRect(0, 0, width, height);

    const step = width >= 960 ? 22 : 18;
    const minorDot = rgba(tokens.accentRgb, tokens.isLight ? 0.14 : 0.13);
    const majorDot = rgba(tokens.accentRgb, tokens.isLight ? 0.25 : 0.24);
    const offsetX = (width % step) * 0.5;
    const offsetY = (height % step) * 0.5;

    gridCtx.fillStyle = minorDot;
    gridCtx.beginPath();
    let row = 0;
    for (let y = offsetY; y <= height; y += step) {
      let col = 0;
      for (let x = offsetX; x <= width; x += step) {
        if (row % 5 !== 0 || col % 5 !== 0) {
          gridCtx.rect(Math.round(x) - 0.5, Math.round(y) - 0.5, 1.2, 1.2);
        }
        col += 1;
      }
      row += 1;
    }
    gridCtx.fill();

    gridCtx.strokeStyle = majorDot;
    gridCtx.lineWidth = 0.8;
    gridCtx.beginPath();
    row = 0;
    for (let y = offsetY; y <= height; y += step) {
      let col = 0;
      for (let x = offsetX; x <= width; x += step) {
        if (row % 5 === 0 && col % 5 === 0) {
          const px = Math.round(x) + 0.5;
          const py = Math.round(y) + 0.5;
          gridCtx.moveTo(px - 2.5, py);
          gridCtx.lineTo(px + 2.5, py);
          gridCtx.moveTo(px, py - 2.5);
          gridCtx.lineTo(px, py + 2.5);
        }
        col += 1;
      }
      row += 1;
    }
    gridCtx.stroke();

    const layout = computeLayout(width, height);
    const { pad } = layout;

    gridCtx.strokeStyle = rgba(tokens.gridRgb, tokens.isLight ? 0.72 : 0.45);
    gridCtx.lineWidth = 1;
    gridCtx.strokeRect(pad + 0.5, pad + 0.5, width - pad * 2 - 1, height - pad * 2 - 1);

    const corners = [
      [pad, pad, 1, 1],
      [width - pad, pad, -1, 1],
      [pad, height - pad, 1, -1],
      [width - pad, height - pad, -1, -1],
    ];
    const markColor = rgba(tokens.brightRgb, tokens.isLight ? 0.54 : 0.48);
    corners.forEach(([cx, cy, sx, sy]) => {
      drawCrosshair(gridCtx, cx, cy, 8, markColor, 1);
      gridCtx.strokeStyle = markColor;
      gridCtx.lineWidth = 1.2;
      gridCtx.beginPath();
      gridCtx.moveTo(cx, cy + sy * 14);
      gridCtx.lineTo(cx, cy);
      gridCtx.lineTo(cx + sx * 14, cy);
      gridCtx.stroke();
    });

    const metaSize = clamp(layout.fontSize - 0.5, 8, 9.5);
    gridCtx.font = `500 ${metaSize}px ${tokens.fontMono}`;
    gridCtx.fillStyle = rgba(tokens.mutedRgb, 0.78);
    gridCtx.textBaseline = "middle";
    if (width >= 340) {
      const metaY = pad + layout.metaYOff;
      gridCtx.textAlign = "left";
      gridCtx.fillText("FIG. 00 // SOCP-RTA CONJUNCTION", pad + 14, metaY);
      gridCtx.textAlign = "right";
      gridCtx.fillText("INC 6° / 14° · 550 KM LEO", width - pad - 14, metaY);
      gridCtx.textAlign = "left";
      gridCtx.fillText("QOCO C11 · STATIC HEAP", pad + 14, height - metaY);
      gridCtx.textAlign = "right";
      gridCtx.fillText("ASTM F3269-21", width - pad - 14, height - metaY);
    }
  }

  function buildKeepOutGeometry(layout) {
    const { cx, cy, R } = layout;
    const kx = cx + R * 0.42;
    const ky = cy - R * 0.22;
    const kr = clamp(R * 0.145, 22, 54);
    const rEff = kr + clamp(R * 0.02, 4, 9);

    const p0 = { x: cx + R * 0.17, y: cy - R * 0.45 };
    const p1 = { x: cx + R * 0.70, y: cy + R * 0.03 };

    const d0 = Math.hypot(p0.x - kx, p0.y - ky);
    const d1 = Math.hypot(p1.x - kx, p1.y - ky);
    const a0 = Math.atan2(p0.y - ky, p0.x - kx);
    const a1 = Math.atan2(p1.y - ky, p1.x - kx);
    const t1Ang = a0 + Math.acos(clamp(rEff / Math.max(d0, rEff + 0.01), -1, 1));
    const t2Ang = a1 - Math.acos(clamp(rEff / Math.max(d1, rEff + 0.01), -1, 1));

    const t1 = { x: kx + Math.cos(t1Ang) * rEff, y: ky + Math.sin(t1Ang) * rEff };
    const t2 = { x: kx + Math.cos(t2Ang) * rEff, y: ky + Math.sin(t2Ang) * rEff };

    const vx = p1.x - p0.x;
    const vy = p1.y - p0.y;
    const vLenSq = vx * vx + vy * vy || 1;
    const uProj = clamp(((kx - p0.x) * vx + (ky - p0.y) * vy) / vLenSq, 0, 1);
    const closest = { x: p0.x + uProj * vx, y: p0.y + uProj * vy };

    let sweep = t2Ang - t1Ang;
    if (sweep < 0) sweep += TAU;
    const midAng = t1Ang + sweep * 0.5;
    const apex = { x: kx + Math.cos(midAng) * rEff, y: ky + Math.sin(midAng) * rEff };

    return { kx, ky, kr, rEff, p0, p1, t1, t2, t1Ang, t2Ang, sweep, closest, midAng, apex };
  }

  function renderOuterCompass(layout) {
    const { cx, cy, R, fontSize } = layout;
    const outerR = R * 0.96;

    ctx.strokeStyle = rgba(tokens.accentRgb, 0.22);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = rgba(tokens.accentRgb, 0.08);
    ctx.lineWidth = 0.75;
    ctx.beginPath();
    ctx.arc(cx, cy, R * 0.995, 0, TAU);
    ctx.stroke();

    for (let deg = 0; deg < 360; deg += 5) {
      const ang = (deg - 90) * DEG;
      const isMajor = deg % 30 === 0;
      const isMid = deg % 15 === 0;
      const len = isMajor ? 10 : isMid ? 6.5 : 3.5;
      const c = Math.cos(ang);
      const s = Math.sin(ang);

      ctx.strokeStyle = rgba(tokens.accentRgb, isMajor ? 0.56 : isMid ? 0.34 : 0.20);
      ctx.lineWidth = isMajor ? 1.1 : 0.75;
      ctx.beginPath();
      ctx.moveTo(cx + c * (outerR - len), cy + s * (outerR - len));
      ctx.lineTo(cx + c * outerR, cy + s * outerR);
      ctx.stroke();
    }

    const labelDegs = R >= 220 ? [0, 60, 120, 180, 240, 300] : [0, 90, 180, 270];
    const labelSize = Math.max(8, fontSize - 1);
    const labelRects = [];
    ctx.font = `500 ${labelSize}px ${tokens.fontMono}`;
    ctx.fillStyle = rgba(tokens.mutedRgb, 0.80);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    labelDegs.forEach((deg) => {
      const ang = (deg - 90) * DEG;
      const lr = outerR + 13;
      const lx = cx + Math.cos(ang) * lr;
      const ly = cy + Math.sin(ang) * lr;
      const label = `${String(deg).padStart(3, "0")}°`;
      ctx.fillText(label, lx, ly);
      const lw = Math.ceil(ctx.measureText(label).width) + 2;
      const lh = Math.ceil(labelSize + 2);
      labelRects.push({ x: lx - lw * 0.5, y: ly - lh * 0.5, w: lw, h: lh });
    });
    return labelRects;
  }

  function renderOrbitalRings(layout, tSec) {
    const { cx, cy, R } = layout;

    ORBIT_PLANES.forEach((plane, pIdx) => {
      const ct = Math.cos(plane.tiltRad);
      const st = Math.sin(plane.tiltRad);
      const axisSpan = R * 0.94;
      ctx.strokeStyle = rgba(tokens.accentRgb, 0.14);
      ctx.lineWidth = 0.75;
      ctx.setLineDash([3, 5]);
      ctx.beginPath();
      ctx.moveTo(cx - ct * axisSpan, cy - st * axisSpan);
      ctx.lineTo(cx + ct * axisSpan, cy + st * axisSpan);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = 0; i < plane.ringCount; i += 1) {
        const u = i / Math.max(1, plane.ringCount - 1);
        const frac = plane.minFrac + u * (plane.maxFrac - plane.minFrac);
        const a = R * frac;
        const b = a * plane.ratio;
        const wobble = Math.sin(tSec * 0.22 + pIdx * 1.9 + i * 0.35) * 1.6;
        const ox = cx + (plane.driftX * (i - plane.ringCount * 0.45) + wobble) * (R / 260);
        const oy = cy + (plane.driftY * (i - plane.ringCount * 0.45) - wobble * 0.5) * (R / 260);
        const alpha = plane.alphaBase + (1 - Math.abs(u - 0.55) * 1.5) * plane.alphaSpan;

        ctx.strokeStyle = rgba(tokens.accentRgb, clamp(alpha, 0.06, 0.30));
        ctx.lineWidth = i % 3 === 0 ? 1.05 : 0.72;
        ctx.beginPath();
        ctx.ellipse(ox, oy, a, b, plane.tiltRad, 0, TAU);
        ctx.stroke();
      }

      const arcStart = tSec * (pIdx === 0 ? 0.045 : -0.036) + pIdx * 2.1;
      const pa = R * (plane.primaryFrac + 0.055);
      const pb = pa * plane.ratio;
      ctx.strokeStyle = rgba(tokens.brightRgb, 0.24);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.ellipse(cx, cy, pa, pb, plane.tiltRad, arcStart, arcStart + 1.15);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(cx, cy, pa, pb, plane.tiltRad, arcStart + Math.PI, arcStart + Math.PI + 0.72);
      ctx.stroke();

      const primaryA = R * plane.primaryFrac;
      const primaryB = primaryA * plane.ratio;
      ctx.strokeStyle = rgba(pIdx === 0 ? tokens.brightRgb : tokens.accentRgb, pIdx === 0 ? 0.58 : 0.46);
      ctx.lineWidth = pIdx === 0 ? 1.35 : 1.15;
      ctx.beginPath();
      ctx.ellipse(cx, cy, primaryA, primaryB, plane.tiltRad, 0, TAU);
      ctx.stroke();
    });
  }

  function renderNadirRing(layout) {
    const { cx, cy, R, fontSize } = layout;
    const nadirR = clamp(R * 0.145, 24, 52);

    ctx.fillStyle = rgba(tokens.accentRgb, 0.035);
    ctx.beginPath();
    ctx.arc(cx, cy, nadirR, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = rgba(tokens.accentRgb, 0.34);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, nadirR, 0, TAU);
    ctx.stroke();

    ctx.strokeStyle = rgba(tokens.accentRgb, 0.44);
    ctx.lineWidth = 0.9;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(cx, cy, nadirR * 0.62, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    drawCrosshair(ctx, cx, cy, nadirR * 1.28, rgba(tokens.accentRgb, 0.28), 0.85);

    ctx.fillStyle = tokens.nodeFill;
    ctx.strokeStyle = rgba(tokens.brightRgb, 0.95);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, TAU);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = rgba(tokens.brightRgb, 0.95);
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, TAU);
    ctx.fill();

    const text = "GS-SG 1.35N 103.82E";
    const tagSize = Math.max(8, fontSize - 0.5);
    ctx.font = `500 ${tagSize}px ${tokens.fontMono}`;
    const tw = Math.ceil(ctx.measureText(text).width) + 12;
    const th = Math.ceil(tagSize + 7);
    const tx = cx - tw * 0.5;
    const ty = cy + nadirR + 7;
    drawTag(
      ctx,
      text,
      tx,
      ty,
      tw,
      th,
      tokens,
      rgba(tokens.accentRgb, 0.34),
      rgba(tokens.brightRgb, 0.94),
      tagSize
    );

    return {
      nadirCircleRect: {
        x: cx - nadirR,
        y: cy - nadirR,
        w: nadirR * 2,
        h: nadirR * 2,
      },
      nadirTagRect: { x: tx, y: ty, w: tw, h: th },
    };
  }

  function renderKeepOutAndDeflection(layout, geom, tSec) {
    const { fontSize } = layout;
    const { kx, ky, kr, rEff, p0, p1, t1, t2, t1Ang, t2Ang, sweep, closest, midAng, apex } = geom;

    ctx.save();
    ctx.beginPath();
    ctx.arc(kx, ky, kr, 0, TAU);
    ctx.clip();

    ctx.fillStyle = rgba(tokens.dangerRgb, tokens.isLight ? 0.05 : 0.09);
    ctx.fillRect(kx - kr, ky - kr, kr * 2, kr * 2);

    ctx.strokeStyle = rgba(tokens.dangerRgb, tokens.isLight ? 0.14 : 0.22);
    ctx.lineWidth = 0.9;
    const hatchStep = 7;
    ctx.beginPath();
    for (let d = -kr * 2; d <= kr * 2; d += hatchStep) {
      ctx.moveTo(kx + d - kr, ky + kr);
      ctx.lineTo(kx + d + kr, ky - kr);
    }
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = rgba(tokens.dangerRgb, 0.88);
    ctx.lineWidth = 1.45;
    ctx.setLineDash([5, 3.5]);
    ctx.beginPath();
    ctx.arc(kx, ky, kr, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    drawCrosshair(ctx, kx, ky, 4.5, rgba(tokens.dangerRgb, 0.62), 0.9);

    ctx.strokeStyle = rgba(tokens.dangerRgb, 0.62);
    ctx.lineWidth = 1.3;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const xArm = 3.6;
    ctx.strokeStyle = rgba(tokens.dangerRgb, 0.92);
    ctx.lineWidth = 1.35;
    ctx.beginPath();
    ctx.moveTo(closest.x - xArm, closest.y - xArm);
    ctx.lineTo(closest.x + xArm, closest.y + xArm);
    ctx.moveTo(closest.x + xArm, closest.y - xArm);
    ctx.lineTo(closest.x - xArm, closest.y + xArm);
    ctx.stroke();

    ctx.strokeStyle = rgba(tokens.brightRgb, 0.62);
    ctx.lineWidth = 0.9;
    ctx.setLineDash([2, 2.5]);
    ctx.beginPath();
    ctx.moveTo(closest.x, closest.y);
    ctx.lineTo(apex.x, apex.y);
    ctx.stroke();
    ctx.setLineDash([]);

    const tracePath = () => {
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(t1.x, t1.y);
      ctx.arc(kx, ky, rEff, t1Ang, t2Ang, false);
      ctx.lineTo(p1.x, p1.y);
    };

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = rgba(tokens.accentRgb, tokens.isLight ? 0.14 : 0.22);
    ctx.lineWidth = 5.5;
    tracePath();
    ctx.stroke();

    ctx.strokeStyle = rgba(tokens.brightRgb, 0.96);
    ctx.lineWidth = 2.25;
    tracePath();
    ctx.stroke();

    const exitAngle = Math.atan2(p1.y - t2.y, p1.x - t2.x);
    drawArrowHead(ctx, p1.x, p1.y, exitAngle, 7.5, rgba(tokens.brightRgb, 0.98));

    [t1, t2].forEach((pt) => {
      ctx.fillStyle = tokens.nodeFill;
      ctx.strokeStyle = rgba(tokens.brightRgb, 0.96);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 2.8, 0, TAU);
      ctx.fill();
      ctx.stroke();
    });

    ctx.fillStyle = rgba(tokens.brightRgb, 0.96);
    ctx.fillRect(p0.x - 2.6, p0.y - 2.6, 5.2, 5.2);

    if (!prefersReduced) {
      const len1 = Math.hypot(t1.x - p0.x, t1.y - p0.y);
      const lenArc = rEff * sweep;
      const len2 = Math.hypot(p1.x - t2.x, p1.y - t2.y);
      const total = len1 + lenArc + len2;
      const s = ((tSec * 0.26) % 1) * total;
      let bx = p0.x;
      let by = p0.y;
      if (s <= len1) {
        const f = s / Math.max(1, len1);
        bx = p0.x + (t1.x - p0.x) * f;
        by = p0.y + (t1.y - p0.y) * f;
      } else if (s <= len1 + lenArc) {
        const ang = t1Ang + ((s - len1) / Math.max(1, lenArc)) * sweep;
        bx = kx + Math.cos(ang) * rEff;
        by = ky + Math.sin(ang) * rEff;
      } else {
        const f = (s - len1 - lenArc) / Math.max(1, len2);
        bx = t2.x + (p1.x - t2.x) * f;
        by = t2.y + (p1.y - t2.y) * f;
      }
      ctx.fillStyle = tokens.nodeFill;
      ctx.strokeStyle = rgba(tokens.brightRgb, 1);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(bx, by, 3.6, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }

    const koLabel = "KEEP-OUT";
    const socpLabel = "QOCO SOCP u*";
    const tagSize = Math.max(8, fontSize - 0.5);
    ctx.font = `500 ${tagSize}px ${tokens.fontMono}`;

    const koW = Math.ceil(ctx.measureText(koLabel).width) + 10;
    const koH = Math.ceil(tagSize + 6);
    const koX = clamp(kx - kr * 0.72 - koW * 0.7, layout.pad + 6, layout.w - layout.pad - koW - 6);
    const koY = clamp(ky + kr * 0.62 + 3, layout.pad + 22, layout.h - layout.pad - koH - 6);
    drawTag(
      ctx,
      koLabel,
      koX,
      koY,
      koW,
      koH,
      tokens,
      rgba(tokens.dangerRgb, 0.48),
      rgba(tokens.dangerRgb, 0.94),
      tagSize
    );

    const socpW = Math.ceil(ctx.measureText(socpLabel).width) + 10;
    const socpH = Math.ceil(tagSize + 6);
    const lxEnd = apex.x + Math.cos(midAng) * 16;
    const lyEnd = apex.y + Math.sin(midAng) * 16;
    const socpX = clamp(lxEnd - 4, layout.pad + 6, layout.w - layout.pad - socpW - 6);
    const socpY = clamp(lyEnd - socpH, layout.pad + 22, layout.h - layout.pad - socpH - 6);
    ctx.strokeStyle = rgba(tokens.brightRgb, 0.45);
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    ctx.moveTo(apex.x, apex.y);
    ctx.lineTo(socpX + 6, socpY + socpH);
    ctx.stroke();
    drawTag(
      ctx,
      socpLabel,
      socpX,
      socpY,
      socpW,
      socpH,
      tokens,
      rgba(tokens.brightRgb, 0.48),
      rgba(tokens.brightRgb, 0.96),
      tagSize
    );

    return {
      keepOutRect: { x: kx - rEff, y: ky - rEff, w: rEff * 2, h: rEff * 2 },
      koTagRect: { x: koX, y: koY, w: koW, h: koH },
      socpTagRect: { x: socpX, y: socpY, w: socpW, h: socpH },
    };
  }

  function renderSpacecraftNodes(layout, blockers, tSec) {
    const { w, h, cx, cy, R, pad, fontSize } = layout;
    const tagSize = Math.max(8, fontSize - 0.5);
    const occupied = blockers.slice();

    NODES.forEach((node) => {
      const plane = ORBIT_PLANES[node.planeIdx];
      const a = R * plane.primaryFrac;
      const b = a * plane.ratio;
      const theta = node.baseAngle + (prefersReduced ? 0 : tSec * node.speed);
      const pos = evalEllipse(cx, cy, a, b, plane.tiltRad, theta);

      const dir = node.speed >= 0 ? -1 : 1;
      const trailLen = 0.24;
      const steps = 14;
      ctx.strokeStyle = rgba(tokens.brightRgb, 0.55);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i <= steps; i += 1) {
        const pt = evalEllipse(cx, cy, a, b, plane.tiltRad, theta + dir * (i / steps) * trailLen);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      const sz = 6.5;
      drawCrosshair(ctx, pos.x, pos.y, 7.5, rgba(tokens.accentRgb, 0.36), 0.8);
      ctx.fillStyle = tokens.nodeFill;
      ctx.strokeStyle = rgba(tokens.brightRgb, 0.96);
      ctx.lineWidth = 1.45;
      ctx.fillRect(pos.x - sz * 0.5, pos.y - sz * 0.5, sz, sz);
      ctx.strokeRect(pos.x - sz * 0.5, pos.y - sz * 0.5, sz, sz);

      ctx.fillStyle = rgba(tokens.brightRgb, 0.96);
      ctx.fillRect(pos.x - 1, pos.y - 1, 2, 2);

      occupied.push({ x: pos.x - 6, y: pos.y - 6, w: 12, h: 12 });

      ctx.font = `500 ${tagSize}px ${tokens.fontMono}`;
      const tw = Math.ceil(ctx.measureText(node.id).width) + 10;
      const th = Math.ceil(tagSize + 6);
      const gap = 10;

      const candidatesByPref = {
        left: [
          { x: pos.x - gap - tw, y: pos.y - th * 0.5 },
          { x: pos.x - tw * 0.5, y: pos.y - gap - th },
          { x: pos.x - tw * 0.5, y: pos.y + gap },
          { x: pos.x + gap, y: pos.y - th * 0.5 },
        ],
        right: [
          { x: pos.x + gap, y: pos.y - th * 0.5 },
          { x: pos.x - tw * 0.5, y: pos.y + gap },
          { x: pos.x - tw * 0.5, y: pos.y - gap - th },
          { x: pos.x - gap - tw, y: pos.y - th * 0.5 },
        ],
        above: [
          { x: pos.x - tw * 0.5, y: pos.y - gap - th },
          { x: pos.x - gap - tw, y: pos.y - th * 0.5 },
          { x: pos.x + gap, y: pos.y - th * 0.5 },
          { x: pos.x - tw * 0.5, y: pos.y + gap },
        ],
        "below-left": [
          { x: pos.x - gap - tw, y: pos.y + gap - 2 },
          { x: pos.x - tw * 0.5, y: pos.y + gap },
          { x: pos.x - gap - tw, y: pos.y - th * 0.5 },
          { x: pos.x + gap, y: pos.y + gap - 2 },
        ],
      };

      const candidates = candidatesByPref[node.pref] || candidatesByPref.right;
      const bounds = { x: pad + 4, y: pad + 20, maxX: w - pad - 4, maxY: h - pad - 20 };

      let chosen = {
        x: clamp(candidates[0].x, bounds.x, bounds.maxX - tw),
        y: clamp(candidates[0].y, bounds.y, bounds.maxY - th),
        w: tw,
        h: th,
      };
      for (const cand of candidates) {
        const rect = {
          x: clamp(cand.x, bounds.x, bounds.maxX - tw),
          y: clamp(cand.y, bounds.y, bounds.maxY - th),
          w: tw,
          h: th,
        };
        if (!occupied.some((occ) => rectsOverlap(rect, occ, 4))) {
          chosen = rect;
          break;
        }
      }

      occupied.push(chosen);
      drawTag(
        ctx,
        node.id,
        chosen.x,
        chosen.y,
        chosen.w,
        chosen.h,
        tokens,
        rgba(tokens.accentRgb, 0.42),
        rgba(tokens.brightRgb, 0.96),
        tagSize
      );
    });
  }

  function drawFrame(tSec) {
    if (destroyed || width < 1 || height < 1) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(gridBuffer, 0, 0, width, height);

    const layout = computeLayout(width, height);
    const keepOutGeom = buildKeepOutGeometry(layout);

    const compassRects = renderOuterCompass(layout);
    renderOrbitalRings(layout, tSec);
    const { nadirCircleRect, nadirTagRect } = renderNadirRing(layout);
    const { keepOutRect, koTagRect, socpTagRect } = renderKeepOutAndDeflection(
      layout,
      keepOutGeom,
      tSec
    );
    renderSpacecraftNodes(
      layout,
      [...compassRects, nadirCircleRect, nadirTagRect, keepOutRect, koTagRect, socpTagRect],
      tSec
    );
  }

  function resize() {
    if (destroyed) return;
    const rect = stage.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 1));
    const nextH = Math.max(1, Math.round(rect.height || canvas.clientHeight || 1));
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

    if (nextW === width && nextH === height && nextDpr === dpr) return;
    width = nextW;
    height = nextH;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    tokens = readTokens();
    rebuildGridBuffer();
    drawFrame(prefersReduced ? 0 : phaseSec);
  }

  function tick(now) {
    rafId = 0;
    if (destroyed || prefersReduced || !tabVisible || scrollProgress >= 0.98) return;
    phaseSec = (now - startTs) * 0.001;
    drawFrame(phaseSec);
    rafId = window.requestAnimationFrame(tick);
  }

  function syncLoop() {
    if (prefersReduced || destroyed || !tabVisible || scrollProgress >= 0.98) {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }
    if (!rafId) {
      startTs = performance.now() - phaseSec * 1000;
      rafId = window.requestAnimationFrame(tick);
    }
  }

  function handleVisibility() {
    tabVisible = !document.hidden;
    syncLoop();
  }

  function handleMotionChange(ev) {
    prefersReduced = Boolean(ev && ev.matches);
    syncLoop();
    drawFrame(prefersReduced ? 0 : phaseSec);
  }

  if (motionQuery) {
    if (typeof motionQuery.addEventListener === "function") {
      motionQuery.addEventListener("change", handleMotionChange);
    } else if (typeof motionQuery.addListener === "function") {
      motionQuery.addListener(handleMotionChange);
    }
  }

  let resizeObserver = null;
  if (typeof window.ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(stage);
  } else {
    window.addEventListener("resize", resize, { passive: true });
  }

  let surfaceObserver = null;
  if (typeof window.MutationObserver === "function") {
    surfaceObserver = new MutationObserver(() => {
      tokens = readTokens();
      rebuildGridBuffer();
      drawFrame(prefersReduced ? 0 : phaseSec);
    });
    surfaceObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-surface"],
    });
    if (document.body) {
      surfaceObserver.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-surface"],
      });
    }
  }

  document.addEventListener("visibilitychange", handleVisibility);

  if (document.fonts && typeof document.fonts.ready?.then === "function") {
    document.fonts.ready.then(() => {
      if (destroyed) return;
      tokens = readTokens();
      rebuildGridBuffer();
      drawFrame(prefersReduced ? 0 : phaseSec);
    });
  }

  resize();
  syncLoop();

  return {
    setScrollProgress(val) {
      scrollProgress = clamp(Number(val) || 0, 0, 1);
      syncLoop();
    },
    destroy() {
      destroyed = true;
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (motionQuery) {
        if (typeof motionQuery.removeEventListener === "function") {
          motionQuery.removeEventListener("change", handleMotionChange);
        } else if (typeof motionQuery.removeListener === "function") {
          motionQuery.removeListener(handleMotionChange);
        }
      }
      if (resizeObserver) resizeObserver.disconnect();
      else window.removeEventListener("resize", resize);
      if (surfaceObserver) surfaceObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
    },
  };
}
