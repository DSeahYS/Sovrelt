const SVG_NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

function buildPolyline(points) {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
}

function attachScrub(svg, viewW, padL, innerW, durationS, onSeek) {
  if (!onSeek) return;
  let dragging = false;
  const seekFromEvent = (e) => {
    const rect = svg.getBoundingClientRect();
    const scaleX = viewW / Math.max(1, rect.width);
    const localX = (e.clientX - rect.left) * scaleX;
    const frac = Math.max(0, Math.min(1, (localX - padL) / innerW));
    onSeek(frac * durationS);
  };
  svg.addEventListener("pointerdown", (e) => {
    dragging = true;
    svg.setPointerCapture(e.pointerId);
    seekFromEvent(e);
  });
  svg.addEventListener("pointermove", (e) => {
    if (dragging) seekFromEvent(e);
  });
  svg.addEventListener("pointerup", () => {
    dragging = false;
  });
}

export function renderTelemetryCharts(envContainer, yieldContainer, timeline, envelope, currentT_s, onSeek) {
  if (!timeline || !timeline.length) return;
  const durationS = Math.max(1, timeline[timeline.length - 1].t_s);
  const w = 300;
  const h = 84;
  const padL = 24;
  const padR = 30;
  const padT = 8;
  const padB = 13;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const gridStroke = "rgba(255,255,255,0.08)";
  const fontFamily = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';

  const toX = (t) => padL + (Math.max(0, Math.min(durationS, t)) / durationS) * innerW;

  // Chart 1: Min Fleet SoC % and Min Conjunction Distance
  const conjFloor = Number((envelope && envelope.conjunction_floor_m) || 1000);
  const minSocFloor = Number((envelope && envelope.min_soc_pct) || 20);
  const conjCap = Math.max(2500, conjFloor * 1.6);

  const socPts = [];
  const conjPts = [];
  for (const frame of timeline) {
    const sats = Object.values(frame.sats);
    const minSoc = sats.reduce((acc, s) => Math.min(acc, s.soc_pct), 100);
    const minConj = sats.reduce((acc, s) => Math.min(acc, s.min_conjunction_dist_m), conjCap);
    const x = toX(frame.t_s);
    socPts.push([x, padT + (1 - Math.max(0, Math.min(100, minSoc)) / 100) * innerH]);
    conjPts.push([x, padT + (1 - Math.max(0, Math.min(conjCap, minConj)) / conjCap) * innerH]);
  }

  const svg1 = el("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "xMidYMid meet" });
  svg1.appendChild(el("rect", { x: 0, y: 0, width: w, height: h, fill: "#050507" }));
  for (const frac of [0, 0.5, 1]) {
    const y = padT + frac * innerH;
    svg1.appendChild(el("line", { x1: padL, y1: y, x2: padL + innerW, y2: y, stroke: gridStroke, "stroke-width": 0.8 }));
  }

  const socFloorY = padT + (1 - minSocFloor / 100) * innerH;
  svg1.appendChild(
    el("line", {
      x1: padL,
      y1: socFloorY,
      x2: padL + innerW,
      y2: socFloorY,
      stroke: "rgba(255,255,255,0.24)",
      "stroke-width": 0.9,
      "stroke-dasharray": "3 3",
    })
  );

  const conjFloorY = padT + (1 - Math.min(1, conjFloor / conjCap)) * innerH;
  svg1.appendChild(
    el("line", {
      x1: padL,
      y1: conjFloorY,
      x2: padL + innerW,
      y2: conjFloorY,
      stroke: "#EF4444",
      "stroke-width": 1,
      "stroke-dasharray": "4 2",
    })
  );

  svg1.appendChild(el("polyline", { fill: "none", stroke: "#06B6D4", "stroke-width": 1.35, points: buildPolyline(socPts) }));
  svg1.appendChild(el("polyline", { fill: "none", stroke: "#F59E0B", "stroke-width": 1.2, points: buildPolyline(conjPts) }));

  const xCur = toX(currentT_s);
  svg1.appendChild(el("line", { x1: xCur, y1: padT, x2: xCur, y2: padT + innerH, stroke: "#06B6D4", "stroke-width": 1, opacity: 0.9 }));
  svg1.appendChild(el("circle", { cx: xCur, cy: padT, r: 1.6, fill: "#06B6D4" }));

  const lbl1a = el("text", { x: 2, y: padT + 6.5, fill: "#A1A1AA", "font-size": 7, "font-family": fontFamily });
  lbl1a.textContent = "100";
  const lbl1b = el("text", { x: 5, y: padT + innerH, fill: "#71717A", "font-size": 7, "font-family": fontFamily });
  lbl1b.textContent = "0%";
  const lbl1r = el("text", { x: padL + innerW + 2, y: conjFloorY + 2.5, fill: "#EF4444", "font-size": 6.8, "font-family": fontFamily });
  lbl1r.textContent = `${Math.round(conjFloor)}m`;
  const lbl1t = el("text", { x: padL + innerW / 2, y: h - 2.5, fill: "#71717A", "font-size": 6.8, "font-family": fontFamily, "text-anchor": "middle" });
  lbl1t.textContent = `${(durationS / 3600).toFixed(0)}H RUN`;
  svg1.append(lbl1a, lbl1b, lbl1r, lbl1t);
  attachScrub(svg1, w, padL, innerW, durationS, onSeek);
  envContainer.replaceChildren(svg1);

  // Chart 2: Cumulative Usable Captures vs Wasted Cloud Downlink MB
  const maxCaps = Math.max(5, ...timeline.map((f) => f.fleet.usable_captures));
  const maxWaste = Math.max(12, ...timeline.map((f) => f.fleet.wasted_downlink_mb));
  const capPts = [];
  const wastePts = [];
  for (const frame of timeline) {
    const x = toX(frame.t_s);
    capPts.push([x, padT + (1 - frame.fleet.usable_captures / maxCaps) * innerH]);
    wastePts.push([x, padT + (1 - frame.fleet.wasted_downlink_mb / maxWaste) * innerH]);
  }

  const svg2 = el("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "xMidYMid meet" });
  svg2.appendChild(el("rect", { x: 0, y: 0, width: w, height: h, fill: "#050507" }));
  for (const frac of [0, 0.5, 1]) {
    const y = padT + frac * innerH;
    svg2.appendChild(el("line", { x1: padL, y1: y, x2: padL + innerW, y2: y, stroke: gridStroke, "stroke-width": 0.8 }));
  }
  svg2.appendChild(el("polyline", { fill: "none", stroke: "#06B6D4", "stroke-width": 1.4, points: buildPolyline(capPts) }));
  svg2.appendChild(el("polyline", { fill: "none", stroke: "#F59E0B", "stroke-width": 1.25, points: buildPolyline(wastePts) }));
  svg2.appendChild(el("line", { x1: xCur, y1: padT, x2: xCur, y2: padT + innerH, stroke: "#06B6D4", "stroke-width": 1, opacity: 0.9 }));
  svg2.appendChild(el("circle", { cx: xCur, cy: padT, r: 1.6, fill: "#06B6D4" }));

  const lbl2a = el("text", { x: 3, y: padT + 6.5, fill: "#FFFFFF", "font-size": 7, "font-family": fontFamily });
  lbl2a.textContent = String(maxCaps);
  const lbl2b = el("text", { x: 7, y: padT + innerH, fill: "#71717A", "font-size": 7, "font-family": fontFamily });
  lbl2b.textContent = "0";
  const lbl2r = el("text", { x: padL + innerW + 2, y: padT + 6.5, fill: "#A1A1AA", "font-size": 6.8, "font-family": fontFamily });
  lbl2r.textContent = `${Math.round(maxWaste)}MB`;
  const lbl2t = el("text", { x: padL, y: h - 2.5, fill: "#71717A", "font-size": 6.8, "font-family": fontFamily });
  lbl2t.textContent = "0H";
  const lbl2e = el("text", { x: padL + innerW, y: h - 2.5, fill: "#71717A", "font-size": 6.8, "font-family": fontFamily, "text-anchor": "end" });
  lbl2e.textContent = `${(durationS / 3600).toFixed(0)}H`;
  svg2.append(lbl2a, lbl2b, lbl2r, lbl2t, lbl2e);
  attachScrub(svg2, w, padL, innerW, durationS, onSeek);
  yieldContainer.replaceChildren(svg2);
}
