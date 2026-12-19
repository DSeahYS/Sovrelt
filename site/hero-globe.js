import { WORLD_POLYGONS } from "./earth-data.js";

const DEG = Math.PI / 180;
const R_EARTH_KM = 6378.137;
const GS_SG = { id: "GS-SG", lat: 1.35, lon: 103.82, minElevDeg: 10.0, altKm: 550.0 };

function wrapLon(lon) {
  return (((lon + 180) % 360) + 360) % 360 - 180;
}

function visibilityRadiusDeg(altKm, minElevDeg) {
  const el = minElevDeg * DEG;
  const rho = Math.asin(Math.max(-1, Math.min(1, (R_EARTH_KM / (R_EARTH_KM + altKm)) * Math.cos(el))));
  return (Math.PI / 2 - el - rho) / DEG;
}

function makeCircleRing(latDeg, lonDeg, radiusDeg, stepDeg = 6) {
  const lat1 = latDeg * DEG;
  const lon1 = lonDeg * DEG;
  const ang = radiusDeg * DEG;
  const sLat1 = Math.sin(lat1);
  const cLat1 = Math.cos(lat1);
  const sAng = Math.sin(ang);
  const cAng = Math.cos(ang);
  const pts = [];
  for (let az = 0; az <= 360; az += stepDeg) {
    const b = az * DEG;
    const lat2 = Math.asin(Math.max(-1, Math.min(1, sLat1 * cAng + cLat1 * sAng * Math.cos(b))));
    const lon2 = lon1 + Math.atan2(Math.sin(b) * sAng * cLat1, cAng - sLat1 * Math.sin(lat2));
    pts.push([lat2 / DEG, lon2 / DEG]);
  }
  return pts;
}

function satVector(latDeg, lonDeg, altScale = 1.0) {
  const phi = latDeg * DEG;
  const lam = lonDeg * DEG;
  const cPhi = Math.cos(phi);
  return [cPhi * Math.cos(lam) * altScale, Math.sin(phi) * altScale, cPhi * Math.sin(lam) * altScale];
}

function projectOrtho(latDeg, lonDeg, centerLatRad, centerLonRad, radius, cx, cy, altScale = 1.0) {
  const phi = latDeg * DEG;
  const dLam = (lonDeg * DEG) - centerLonRad;
  const sPhi = Math.sin(phi);
  const cPhi = Math.cos(phi);
  const sPhi0 = Math.sin(centerLatRad);
  const cPhi0 = Math.cos(centerLatRad);
  const cDLam = Math.cos(dLam);
  const z = sPhi0 * sPhi + cPhi0 * cPhi * cDLam;
  const x = cPhi * Math.sin(dLam);
  const y = cPhi0 * sPhi - sPhi0 * cPhi * cDLam;
  return {
    x: cx + x * radius * altScale,
    y: cy - y * radius * altScale,
    z: z * altScale,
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

function generateDefaultCloudCells() {
  const cells = [];
  for (let i = 0; i < 64; i += 1) {
    const lon = -180 + (i / 64) * 360;
    const wave = Math.sin(i * 0.91) * 5.2 + Math.cos(i * 0.37) * 3.1;
    const lat = Math.max(-13, Math.min(13, wave));
    const opacity = 0.08 + 0.08 * (0.5 + 0.5 * Math.sin(i * 1.4));
    cells.push({ lat, lon, spanLon: 8.5, spanLat: 2.3, opacity });
  }
  return cells;
}

function extractCloudCells(cloudGrid) {
  if (!cloudGrid || !Array.isArray(cloudGrid.values) || !cloudGrid.values.length) {
    return generateDefaultCloudCells();
  }
  const rows = cloudGrid.rows || cloudGrid.values.length;
  const cols = cloudGrid.cols || cloudGrid.values[0].length;
  const latMin = cloudGrid.lat_min ?? -15;
  const latMax = cloudGrid.lat_max ?? 15;
  const lonMin = cloudGrid.lon_min ?? -180;
  const lonMax = cloudGrid.lon_max ?? 180;
  const dLat = (latMax - latMin) / Math.max(1, rows - 1);
  const dLon = (lonMax - lonMin) / cols;
  const cells = [];
  for (let r = 0; r < rows; r += 2) {
    const row = cloudGrid.values[r];
    if (!Array.isArray(row)) continue;
    const lat = latMin + r * dLat;
    for (let c = 0; c < cols; c += 2) {
      const val = Number(row[c] || 0);
      if (val < 0.5) continue;
      const lon = lonMin + (c + 0.5) * dLon;
      cells.push({
        lat,
        lon,
        spanLon: dLon * 1.85,
        spanLat: dLat * 1.65,
        opacity: Math.min(0.24, 0.05 + (val - 0.5) * 0.34),
      });
    }
  }
  return cells.length ? cells : generateDefaultCloudCells();
}

export function initHeroGlobe(canvasId = "heroGlobe") {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  const clockEl = document.getElementById("heroClock");
  const epochEl = document.getElementById("heroEpoch");
  const cloudEl = document.getElementById("heroCloudPct");
  const violEl = document.getElementById("heroViolations");

  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const gsRingDeg = visibilityRadiusDeg(GS_SG.altKm, GS_SG.minElevDeg);
  const gsRingPts = makeCircleRing(GS_SG.lat, GS_SG.lon, gsRingDeg, 6);

  const state = {
    bundle: null,
    epochIso: "2026-06-01T00:00:00Z",
    durationS: 21600,
    simT: 4860,
    baseSpeed: 28,
    driftDegPerS: -0.00025,
    cloudCells: generateDefaultCloudCells(),
    satSpecs: [],
    trackPoints: {},
    cues: [],
    width: 0,
    height: 0,
    dpr: 1,
    centerLon: 98.0,
    centerLat: 6.0,
    targetParallaxLon: 0,
    targetParallaxLat: 0,
    parallaxLon: 0,
    parallaxLat: 0,
    inView: true,
    tabVisible: !document.hidden,
    rafId: 0,
    lastFrameMs: 0,
  };

  function handleResize() {
    const rect = canvas.parentElement ? canvas.parentElement.getBoundingClientRect() : canvas.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(320, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (w !== state.width || h !== state.height || dpr !== state.dpr) {
      state.width = w;
      state.height = h;
      state.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
  }

  function updateClockReadout() {
    if (clockEl) clockEl.textContent = formatElapsed(state.simT);
    if (epochEl) epochEl.textContent = formatEpochUtc(state.epochIso, state.simT);
  }

  function drawGraticule(cLat, cLon, radius, cx, cy) {
    ctx.strokeStyle = "rgba(30, 41, 59, 0.72)";
    ctx.lineWidth = 0.85;
    ctx.beginPath();
    for (let lon = -180; lon < 180; lon += 30) {
      let drawing = false;
      for (let lat = -84; lat <= 84; lat += 6) {
        const p = projectOrtho(lat, lon, cLat, cLon, radius, cx, cy);
        if (p.z > 0) {
          if (!drawing) {
            ctx.moveTo(p.x, p.y);
            drawing = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          drawing = false;
        }
      }
    }
    for (let lat = -60; lat <= 60; lat += 30) {
      let drawing = false;
      for (let lon = -180; lon <= 180; lon += 6) {
        const p = projectOrtho(lat, lon, cLat, cLon, radius, cx, cy);
        if (p.z > 0) {
          if (!drawing) {
            ctx.moveTo(p.x, p.y);
            drawing = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          drawing = false;
        }
      }
    }
    ctx.stroke();

    // Equatorial band highlight (-10 to +10 deg).
    ctx.strokeStyle = "rgba(6, 182, 212, 0.24)";
    ctx.lineWidth = 1.0;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    for (const lat of [-10, 10]) {
      let drawing = false;
      for (let lon = -180; lon <= 180; lon += 4) {
        const p = projectOrtho(lat, lon, cLat, cLon, radius, cx, cy);
        if (p.z > 0) {
          if (!drawing) {
            ctx.moveTo(p.x, p.y);
            drawing = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          drawing = false;
        }
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawContinents(cLat, cLon, radius, cx, cy) {
    ctx.fillStyle = "#131C2E";
    ctx.strokeStyle = "#2A3A54";
    ctx.lineWidth = 1.0;
    for (const ring of WORLD_POLYGONS) {
      let anyVisible = false;
      ctx.beginPath();
      let started = false;
      for (let i = 0; i < ring.length; i += 1) {
        const [lon, lat] = ring[i];
        const p = projectOrtho(lat, lon, cLat, cLon, radius, cx, cy);
        if (p.z > -0.05) {
          anyVisible = true;
          if (!started) {
            ctx.moveTo(p.x, p.y);
            started = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
        } else {
          started = false;
        }
      }
      if (anyVisible) {
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  function drawClouds(cLat, cLon, radius, cx, cy) {
    const lonShift = state.driftDegPerS * state.simT * 8.0;
    ctx.save();
    for (let i = 0; i < state.cloudCells.length; i += 1) {
      const cell = state.cloudCells[i];
      const lon = wrapLon(cell.lon + lonShift);
      const p = projectOrtho(cell.lat, lon, cLat, cLon, radius, cx, cy, 1.012);
      if (p.z <= 0.08) continue;
      const w = Math.max(4, radius * (cell.spanLon * DEG) * Math.max(0.28, p.z));
      const h = Math.max(2.5, radius * (cell.spanLat * DEG));
      ctx.fillStyle = `rgba(203, 213, 225, ${(cell.opacity * Math.min(1, p.z * 1.4)).toFixed(3)})`;
      ctx.fillRect(p.x - w * 0.5, p.y - h * 0.5, w, h);
    }
    ctx.restore();
  }

  function drawGroundStation(cLat, cLon, radius, cx, cy) {
    ctx.save();
    ctx.strokeStyle = "rgba(6, 182, 212, 0.78)";
    ctx.fillStyle = "rgba(6, 182, 212, 0.07)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < gsRingPts.length; i += 1) {
      const [lat, lon] = gsRingPts[i];
      const p = projectOrtho(lat, lon, cLat, cLon, radius, cx, cy, 1.003);
      if (p.z > 0) {
        if (!started) {
          ctx.moveTo(p.x, p.y);
          started = true;
        } else {
          ctx.lineTo(p.x, p.y);
        }
      } else {
        started = false;
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);

    const gsPt = projectOrtho(GS_SG.lat, GS_SG.lon, cLat, cLon, radius, cx, cy, 1.005);
    if (gsPt.z > 0) {
      ctx.fillStyle = "#06B6D4";
      ctx.beginPath();
      ctx.moveTo(gsPt.x, gsPt.y - 4.5);
      ctx.lineTo(gsPt.x + 4.5, gsPt.y);
      ctx.lineTo(gsPt.x, gsPt.y + 4.5);
      ctx.lineTo(gsPt.x - 4.5, gsPt.y);
      ctx.closePath();
      ctx.fill();

      const title = "GS-SG";
      const coords = "1.35N 103.82E";
      const lx = gsPt.x + 9;
      const ly = gsPt.y - 9;
      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      const wTitle = ctx.measureText(title).width;
      ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
      const wCoords = ctx.measureText(coords).width;
      const boxW = Math.max(wTitle, wCoords) + 10;
      const boxH = 26;

      ctx.fillStyle = "rgba(11, 15, 23, 0.9)";
      ctx.strokeStyle = "rgba(6, 182, 212, 0.5)";
      ctx.lineWidth = 1;
      ctx.fillRect(lx, ly, boxW, boxH);
      ctx.strokeRect(lx, ly, boxW, boxH);

      ctx.font = '600 10px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = "#F1F5F9";
      ctx.fillText(title, lx + 5, ly + 11);
      ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = "#CBD5E1";
      ctx.fillText(coords, lx + 5, ly + 22);
    }
    ctx.restore();
  }

  function drawTracks(cLat, cLon, radius, cx, cy) {
    if (!state.satSpecs.length) return;
    ctx.save();
    for (const spec of state.satSpecs) {
      const pts = state.trackPoints[spec.sat_id];
      if (!pts || pts.length < 2) continue;
      const isScout = spec.role !== "OPTICAL_IMAGER";
      ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.36)" : "rgba(203, 213, 225, 0.2)";
      ctx.lineWidth = isScout ? 1.5 : 1.0;
      ctx.beginPath();
      let drawing = false;
      let prevX = 0;
      let prevY = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i];
        const p = projectOrtho(pt.lat, pt.lon, cLat, cLon, radius, cx, cy, 1.086);
        if (p.z > -0.02) {
          const jump = drawing ? Math.hypot(p.x - prevX, p.y - prevY) : 0;
          if (!drawing || jump > radius * 0.45) {
            ctx.moveTo(p.x, p.y);
          } else {
            ctx.lineTo(p.x, p.y);
          }
          prevX = p.x;
          prevY = p.y;
          drawing = true;
        } else {
          drawing = false;
        }
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSatellitesAndLinks(cLat, cLon, radius, cx, cy) {
    const timeline = state.bundle && state.bundle.timeline;
    if (!timeline || !timeline.length || !state.satSpecs.length) return;

    const positions = {};
    const projected = {};
    for (const spec of state.satSpecs) {
      const st = interpolateSat(timeline, spec.sat_id, state.simT);
      if (!st) continue;
      positions[spec.sat_id] = st;
      const altScale = 1.0 + Math.min(0.11, (st.alt_km || 550) / R_EARTH_KM);
      projected[spec.sat_id] = projectOrtho(st.lat_deg, st.lon_deg, cLat, cLon, radius, cx, cy, altScale);
    }

    // Active ISL cross-cue arcs from real cue events.
    const activeWindowS = 360;
    const recentCues = state.cues.filter(
      (c) => c.t_s <= state.simT && state.simT - c.t_s <= activeWindowS && Array.isArray(c.target_sat_ids)
    );
    const activePairs = new Set();

    ctx.save();
    for (let i = 0; i < recentCues.length; i += 1) {
      const cue = recentCues[i];
      const src = projected[cue.source_sat_id];
      if (!src || src.z < -0.1) continue;
      const age = (state.simT - cue.t_s) / activeWindowS;
      const alpha = Math.max(0.18, 1.0 - age * 0.85);
      for (const tid of cue.target_sat_ids) {
        const dst = projected[tid];
        if (!dst || dst.z < -0.1) continue;
        const key = `${cue.source_sat_id}->${tid}`;
        if (activePairs.has(key)) continue;
        activePairs.add(key);

        const midX = (src.x + dst.x) * 0.5;
        const midY = (src.y + dst.y) * 0.5 - 18 - Math.hypot(dst.x - src.x, dst.y - src.y) * 0.14;

        ctx.strokeStyle = `rgba(6, 182, 212, ${(0.88 * alpha).toFixed(3)})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(src.x, src.y);
        ctx.quadraticCurveTo(midX, midY, dst.x, dst.y);
        ctx.stroke();

        // Pulse dot traveling along the quadratic arc.
        const u = (age * 2.2) % 1.0;
        const inv = 1 - u;
        const px = inv * inv * src.x + 2 * inv * u * midX + u * u * dst.x;
        const py = inv * inv * src.y + 2 * inv * u * midY + u * u * dst.y;
        ctx.fillStyle = `rgba(241, 245, 249, ${(0.95 * alpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Subtle standby chain links between adjacent spacecraft for spatial continuity.
    const chain = ["SAR-1", "RF-2", "OPT-1", "OPT-2", "OPT-3"];
    ctx.strokeStyle = "rgba(6, 182, 212, 0.24)";
    ctx.lineWidth = 1.0;
    ctx.setLineDash([3, 4]);
    for (let i = 0; i < chain.length - 1; i += 1) {
      const aId = chain[i];
      const bId = chain[i + 1];
      if (activePairs.has(`${aId}->${bId}`)) continue;
      const a = projected[aId];
      const b = projected[bId];
      if (!a || !b || a.z < 0 || b.z < 0) continue;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Draw satellites, nadir ground pins, and staggered collision-free labels.
    const labelOffsets = {
      "SAR-1": { dx: 22, dy: -22, align: "left" },
      "RF-2": { dx: 20, dy: 24, align: "left" },
      "OPT-1": { dx: 0, dy: -38, align: "center" },
      "OPT-2": { dx: 0, dy: 38, align: "center" },
      "OPT-3": { dx: -24, dy: -16, align: "right" },
    };
    const placedLabels = [];
    ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';

    for (let idx = 0; idx < state.satSpecs.length; idx += 1) {
      const spec = state.satSpecs[idx];
      const st = positions[spec.sat_id];
      const p = projected[spec.sat_id];
      if (!st || !p || p.z < -0.04) continue;
      const gnd = projectOrtho(st.lat_deg, st.lon_deg, cLat, cLon, radius, cx, cy, 1.0);
      const isScout = spec.role !== "OPTICAL_IMAGER";
      const color = st.mode === "SAFE_HOLD" ? "#EF4444" : isScout ? "#06B6D4" : "#CBD5E1";

      if (gnd.z > 0) {
        ctx.strokeStyle = isScout ? "rgba(6, 182, 212, 0.28)" : "rgba(203, 213, 225, 0.2)";
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(gnd.x, gnd.y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }

      ctx.fillStyle = "#0B0F17";
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, isScout ? 5.2 : 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, isScout ? 2.1 : 1.7, 0, Math.PI * 2);
      ctx.fill();

      const fallbackDir = idx % 2 === 0 ? -1 : 1;
      const cfg = labelOffsets[spec.sat_id] || { dx: 14, dy: fallbackDir * 22, align: "left" };
      const textW = ctx.measureText(spec.sat_id).width;
      const pillW = textW + 8;
      const pillH = 14;
      let bx = p.x + cfg.dx;
      if (cfg.align === "center") bx -= pillW * 0.5;
      else if (cfg.align === "right") bx -= pillW;
      let by = p.y + cfg.dy - pillH * 0.5;

      // Iterative vertical separation so tightly clustered nodes never overlap text.
      const pushDir = cfg.dy < 0 ? -1 : 1;
      for (let pass = 0; pass < 6; pass += 1) {
        const hit = placedLabels.find(
          (r) =>
            bx < r.x + r.w + 4 &&
            bx + pillW + 4 > r.x &&
            by < r.y + r.h + 3 &&
            by + pillH + 3 > r.y
        );
        if (!hit) break;
        by += pushDir * (pillH + 4);
      }
      bx = Math.max(8, Math.min(state.width - pillW - 8, bx));
      by = Math.max(64, Math.min(state.height - pillH - 84, by));
      placedLabels.push({
        x: bx,
        y: by,
        w: pillW,
        h: pillH,
        sx: p.x,
        sy: p.y,
        color,
        text: spec.sat_id,
      });
    }

    for (let i = 0; i < placedLabels.length; i += 1) {
      const lb = placedLabels[i];
      const anchorX = Math.max(lb.x, Math.min(lb.x + lb.w, lb.sx));
      const anchorY = Math.max(lb.y, Math.min(lb.y + lb.h, lb.sy));
      ctx.strokeStyle = "rgba(100, 116, 139, 0.55)";
      ctx.lineWidth = 0.85;
      ctx.beginPath();
      ctx.moveTo(lb.sx, lb.sy);
      ctx.lineTo(anchorX, anchorY);
      ctx.stroke();

      ctx.fillStyle = "rgba(11, 15, 23, 0.88)";
      ctx.strokeStyle = lb.color;
      ctx.lineWidth = 0.85;
      ctx.fillRect(lb.x, lb.y, lb.w, lb.h);
      ctx.strokeRect(lb.x, lb.y, lb.w, lb.h);

      ctx.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = "#F1F5F9";
      ctx.fillText(lb.text, lb.x + 4, lb.y + 10.5);
    }
    ctx.restore();
  }

  function pickCenterLon() {
    const timeline = state.bundle && state.bundle.timeline;
    if (!timeline || !timeline.length) return 98.0;
    const refSat = interpolateSat(timeline, "OPT-1", state.simT) || interpolateSat(timeline, "SAR-1", state.simT);
    if (!refSat) return 98.0;
    // Slowly track equatorial pass while keeping Maritime Continent framed when close.
    const rawLon = refSat.lon_deg;
    const diffSg = Math.abs(wrapLon(rawLon - GS_SG.lon));
    if (diffSg < 55) return GS_SG.lon * 0.5 + rawLon * 0.5;
    return rawLon;
  }

  function renderFrame() {
    handleResize();
    const { width, height, dpr } = state;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    ctx.fillStyle = "#0B0F17";
    ctx.fillRect(0, 0, width, height);

    // Subtle coordinate crosshair background in charcoal space.
    ctx.strokeStyle = "rgba(30, 41, 59, 0.35)";
    ctx.lineWidth = 1;
    const gridStep = 64;
    ctx.beginPath();
    for (let x = gridStep; x < width; x += gridStep) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = gridStep; y < height; y += gridStep) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    const isWide = width >= 960;
    const radius = isWide ? Math.min(height * 0.44, width * 0.32) : Math.min(width * 0.44, height * 0.34);
    const cx = isWide ? width * 0.67 : width * 0.5;
    const cy = isWide ? height * 0.49 : height * 0.46;

    const targetLon = pickCenterLon();
    state.centerLon = state.centerLon + wrapLon(targetLon - state.centerLon) * 0.08;
    state.parallaxLon += (state.targetParallaxLon - state.parallaxLon) * 0.08;
    state.parallaxLat += (state.targetParallaxLat - state.parallaxLat) * 0.08;

    const cLon = wrapLon(state.centerLon + state.parallaxLon) * DEG;
    const cLat = Math.max(-28, Math.min(28, state.centerLat + state.parallaxLat)) * DEG;

    // Outer orbital ring halo (crisp technical circle, zero glow blob).
    ctx.strokeStyle = "rgba(30, 41, 59, 0.85)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 1.09, 0, Math.PI * 2);
    ctx.stroke();

    // Sphere disk clip.
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = "#0E1522";
    ctx.fill();
    ctx.clip();

    drawGraticule(cLat, cLon, radius, cx, cy);
    drawContinents(cLat, cLon, radius, cx, cy);
    drawClouds(cLat, cLon, radius, cx, cy);
    drawGroundStation(cLat, cLon, radius, cx, cy);
    ctx.restore();

    // Crisp 1px horizon limb.
    ctx.strokeStyle = "rgba(6, 182, 212, 0.38)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    drawTracks(cLat, cLon, radius, cx, cy);
    drawSatellitesAndLinks(cLat, cLon, radius, cx, cy);
    updateClockReadout();
  }

  function step(nowMs) {
    if (!state.inView || !state.tabVisible || prefersReduced) {
      state.rafId = 0;
      return;
    }
    if (!state.lastFrameMs) state.lastFrameMs = nowMs;
    const dt = Math.min(0.08, Math.max(0, (nowMs - state.lastFrameMs) / 1000));
    state.lastFrameMs = nowMs;
    state.simT += dt * state.baseSpeed;
    if (state.simT > state.durationS) {
      state.simT = 0;
    }
    renderFrame();
    state.rafId = window.requestAnimationFrame(step);
  }

  function startLoop() {
    if (prefersReduced || state.rafId || !state.inView || !state.tabVisible) return;
    state.lastFrameMs = 0;
    state.rafId = window.requestAnimationFrame(step);
  }

  function stopLoop() {
    if (state.rafId) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = 0;
    }
  }

  function buildTracksFromTimeline(bundle) {
    const out = {};
    const timeline = bundle.timeline || [];
    for (const spec of bundle.sat_specs || []) {
      out[spec.sat_id] = timeline
        .map((f) => f.sats && f.sats[spec.sat_id])
        .filter(Boolean)
        .map((st) => ({ lat: st.lat_deg, lon: st.lon_deg }));
    }
    return out;
  }

  function pickInitialTimestamp(bundle) {
    const cues = Array.isArray(bundle.cues) ? bundle.cues : [];
    const nearGs = cues.find((c) => {
      const f = interpolateSat(bundle.timeline, c.source_sat_id, c.t_s);
      return f && Math.abs(wrapLon(f.lon_deg - GS_SG.lon)) < 36;
    });
    if (nearGs) return Math.min(state.durationS, nearGs.t_s + 40);
    if (cues.length) return Math.min(state.durationS, cues[0].t_s + 40);
    return 1800;
  }

  async function loadOrbitalData() {
    try {
      const res = await fetch("./data/bundle-armC.json");
      if (!res.ok) return;
      const bundle = await res.json();
      state.bundle = bundle;
      state.satSpecs = Array.isArray(bundle.sat_specs) ? bundle.sat_specs : [];
      state.cues = Array.isArray(bundle.cues) ? bundle.cues : [];
      state.trackPoints = buildTracksFromTimeline(bundle);
      if (bundle.timeline && bundle.timeline.length) {
        state.durationS = bundle.timeline[bundle.timeline.length - 1].t_s || 21600;
        if (bundle.czml && bundle.czml[0] && bundle.czml[0].clock && bundle.czml[0].clock.interval) {
          state.epochIso = bundle.czml[0].clock.interval.split("/")[0];
        }
      }
      if (bundle.cloud_grid) {
        state.driftDegPerS = bundle.cloud_grid.drift_deg_per_s ?? -0.00025;
        state.cloudCells = extractCloudCells(bundle.cloud_grid);
        if (cloudEl && Number.isFinite(bundle.cloud_grid.mean_t0)) {
          cloudEl.textContent = `CLOUD ~${Math.round(bundle.cloud_grid.mean_t0 * 100)}%`;
        }
      }
      if (violEl && bundle.report && Number.isFinite(bundle.report.invariant_violations)) {
        violEl.textContent = `VIOLATIONS: ${bundle.report.invariant_violations}`;
      }
      state.simT = pickInitialTimestamp(bundle);
      state.centerLon = pickCenterLon();
      renderFrame();
    } catch {
      // Keep clean fallback orbital canvas with zero uncaught errors.
      renderFrame();
    }
  }

  if (!prefersReduced) {
    window.addEventListener(
      "pointermove",
      (ev) => {
        const nx = (ev.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
        const ny = (ev.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
        state.targetParallaxLon = nx * 8.0;
        state.targetParallaxLat = -ny * 5.0;
      },
      { passive: true }
    );
  }

  window.addEventListener("resize", () => renderFrame(), { passive: true });

  document.addEventListener("visibilitychange", () => {
    state.tabVisible = !document.hidden;
    if (state.tabVisible) startLoop();
    else stopLoop();
  });

  if (typeof window.IntersectionObserver === "function") {
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        state.inView = Boolean(entry && entry.isIntersecting);
        if (state.inView) startLoop();
        else stopLoop();
      },
      { threshold: 0.05 }
    );
    observer.observe(canvas);
  }

  renderFrame();
  loadOrbitalData().then(() => startLoop());

  return { stop: stopLoop, render: renderFrame };
}
