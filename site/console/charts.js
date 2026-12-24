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

function buildAreaPath(points, baseY) {
  if (!points.length) return "";
  const first = points[0];
  const last = points[points.length - 1];
  const segs = points.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return `M${first[0].toFixed(1)},${baseY.toFixed(1)} ${segs} L${last[0].toFixed(1)},${baseY.toFixed(1)} Z`;
}

function sampleSeriesAt(samples, tS) {
  if (!samples.length) return 0;
  if (tS <= samples[0][0]) return samples[0][1];
  const last = samples[samples.length - 1];
  if (tS >= last[0]) return last[1];
  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid][0] <= tS) lo = mid;
    else hi = mid;
  }
  const [t0, v0] = samples[lo];
  const [t1, v1] = samples[hi];
  const a = Math.max(0, Math.min(1, (tS - t0) / Math.max(1e-6, t1 - t0)));
  return v0 + (v1 - v0) * a;
}

function addVerticalGradient(defs, id, color, topOpacity) {
  const grad = el("linearGradient", { id, x1: "0", y1: "0", x2: "0", y2: "1" });
  grad.appendChild(el("stop", { offset: "0%", "stop-color": color, "stop-opacity": topOpacity }));
  grad.appendChild(el("stop", { offset: "100%", "stop-color": color, "stop-opacity": "0" }));
  defs.appendChild(grad);
}

function addPlayheadMarker(svg, cx, cy, color, haloFill) {
  svg.appendChild(
    el("circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: 4.5,
      fill: haloFill,
      stroke: color,
      "stroke-width": 0.7,
      "stroke-opacity": 0.55,
    })
  );
  svg.appendChild(
    el("circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: 2.1,
      fill: color,
      stroke: "#050507",
      "stroke-width": 0.75,
    })
  );
}

function addReadoutBadges(svg, rightX, yTop, items, fontFamily) {
  let cursorX = rightX;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    const textW = item.text.length * 4.55;
    const boxW = Math.ceil(textW + 7);
    const boxX = cursorX - boxW;
    svg.appendChild(
      el("rect", {
        x: boxX.toFixed(1),
        y: yTop.toFixed(1),
        width: boxW.toFixed(1),
        height: 10.5,
        rx: 1.5,
        fill: "#09090C",
        stroke: "rgba(255,255,255,0.12)",
        "stroke-width": 0.65,
      })
    );
    const txt = el("text", {
      x: (boxX + boxW / 2).toFixed(1),
      y: (yTop + 7.7).toFixed(1),
      fill: item.color,
      "font-size": 7.5,
      "font-weight": 600,
      "font-family": fontFamily,
      "text-anchor": "middle",
    });
    txt.textContent = item.text;
    svg.appendChild(txt);
    cursorX = boxX - 4;
  }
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
  const safeT = Number.isFinite(Number(currentT_s)) ? Number(currentT_s) : 0;
  const w = 300;
  const h = 64;
  const padL = 25;
  const padR = 32;
  const padT = 13;
  const padB = 11;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const baseY = padT + innerH;
  const gridStroke = "rgba(255,255,255,0.08)";
  const fontFamily = '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace';

  const toX = (t) => padL + (Math.max(0, Math.min(durationS, t)) / durationS) * innerW;

  const conjFloor = Number((envelope && envelope.conjunction_floor_m) || 1000);
  const minSocFloor = Number((envelope && envelope.min_soc_pct) || 20);
  const conjCap = Math.max(2500, conjFloor * 1.6);

  const socPts = [];
  const conjPts = [];
  const socSamples = [];
  const conjSamples = [];
  for (const frame of timeline) {
    const sats = Object.values(frame.sats);
    const minSoc = sats.reduce((acc, s) => Math.min(acc, s.soc_pct), 100);
    const minConj = sats.reduce((acc, s) => Math.min(acc, s.min_conjunction_dist_m), conjCap);
    const x = toX(frame.t_s);
    socSamples.push([frame.t_s, minSoc]);
    conjSamples.push([frame.t_s, minConj]);
    socPts.push([x, padT + (1 - Math.max(0, Math.min(100, minSoc)) / 100) * innerH]);
    conjPts.push([x, padT + (1 - Math.max(0, Math.min(conjCap, minConj)) / conjCap) * innerH]);
  }

  const curSoc = sampleSeriesAt(socSamples, safeT);
  const curConj = sampleSeriesAt(conjSamples, safeT);
  const curSocY = padT + (1 - Math.max(0, Math.min(100, curSoc)) / 100) * innerH;
  const curConjY = padT + (1 - Math.max(0, Math.min(conjCap, curConj)) / conjCap) * innerH;
  const xCur = toX(safeT);

  const svg1 = el("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "xMidYMid meet" });
  const defs1 = el("defs");
  addVerticalGradient(defs1, "chart-env-cyan-fill", "#06B6D4", "0.22");
  addVerticalGradient(defs1, "chart-env-amber-fill", "#F59E0B", "0.12");
  svg1.appendChild(defs1);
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
      stroke: "rgba(255,255,255,0.22)",
      "stroke-width": 0.85,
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

  svg1.appendChild(el("path", { d: buildAreaPath(conjPts, baseY), fill: "url(#chart-env-amber-fill)" }));
  svg1.appendChild(el("path", { d: buildAreaPath(socPts, baseY), fill: "url(#chart-env-cyan-fill)" }));
  svg1.appendChild(el("polyline", { fill: "none", stroke: "#F59E0B", "stroke-width": 1.25, points: buildPolyline(conjPts) }));
  svg1.appendChild(el("polyline", { fill: "none", stroke: "#06B6D4", "stroke-width": 1.4, points: buildPolyline(socPts) }));

  svg1.appendChild(el("line", { x1: xCur, y1: padT, x2: xCur, y2: baseY, stroke: "#22D3EE", "stroke-width": 0.95, opacity: 0.8 }));
  addPlayheadMarker(svg1, xCur, curConjY, "#F59E0B", "rgba(245,158,11,0.22)");
  addPlayheadMarker(svg1, xCur, curSocY, "#22D3EE", "rgba(6,182,212,0.24)");

  addReadoutBadges(
    svg1,
    padL + innerW,
    1.5,
    [
      { text: `SOC ${curSoc.toFixed(1)}%`, color: "#22D3EE" },
      { text: `CONJ ${Math.round(curConj).toLocaleString("en-US")}m`, color: curConj <= conjFloor ? "#EF4444" : "#F59E0B" },
    ],
    fontFamily
  );

  const lbl1a = el("text", { x: 2, y: padT + 6.5, fill: "#B4B4BE", "font-size": 7.8, "font-family": fontFamily });
  lbl1a.textContent = "100";
  const lbl1b = el("text", { x: 4, y: baseY, fill: "#8A8A94", "font-size": 7.8, "font-family": fontFamily });
  lbl1b.textContent = "0%";
  const lbl1r = el("text", { x: padL + innerW + 2.5, y: conjFloorY + 2.5, fill: "#EF4444", "font-size": 7.5, "font-family": fontFamily });
  lbl1r.textContent = `${Math.round(conjFloor)}m`;
  const lbl1t = el("text", { x: padL + innerW / 2, y: h - 2.5, fill: "#8A8A94", "font-size": 7.5, "font-family": fontFamily, "text-anchor": "middle" });
  lbl1t.textContent = `${(durationS / 3600).toFixed(0)}H RUN`;
  svg1.append(lbl1a, lbl1b, lbl1r, lbl1t);
  attachScrub(svg1, w, padL, innerW, durationS, onSeek);
  envContainer.replaceChildren(svg1);

  const maxCaps = Math.max(5, ...timeline.map((f) => f.fleet.usable_captures));
  const maxWaste = Math.max(12, ...timeline.map((f) => f.fleet.wasted_downlink_mb));
  const capPts = [];
  const wastePts = [];
  const capSamples = [];
  const wasteSamples = [];
  for (const frame of timeline) {
    const x = toX(frame.t_s);
    capSamples.push([frame.t_s, frame.fleet.usable_captures]);
    wasteSamples.push([frame.t_s, frame.fleet.wasted_downlink_mb]);
    capPts.push([x, padT + (1 - frame.fleet.usable_captures / maxCaps) * innerH]);
    wastePts.push([x, padT + (1 - frame.fleet.wasted_downlink_mb / maxWaste) * innerH]);
  }

  const curCap = sampleSeriesAt(capSamples, safeT);
  const curWaste = sampleSeriesAt(wasteSamples, safeT);
  const curCapY = padT + (1 - Math.max(0, Math.min(maxCaps, curCap)) / maxCaps) * innerH;
  const curWasteY = padT + (1 - Math.max(0, Math.min(maxWaste, curWaste)) / maxWaste) * innerH;

  const svg2 = el("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "xMidYMid meet" });
  const defs2 = el("defs");
  addVerticalGradient(defs2, "chart-yield-cyan-fill", "#06B6D4", "0.22");
  addVerticalGradient(defs2, "chart-yield-amber-fill", "#F59E0B", "0.12");
  svg2.appendChild(defs2);
  svg2.appendChild(el("rect", { x: 0, y: 0, width: w, height: h, fill: "#050507" }));
  for (const frac of [0, 0.5, 1]) {
    const y = padT + frac * innerH;
    svg2.appendChild(el("line", { x1: padL, y1: y, x2: padL + innerW, y2: y, stroke: gridStroke, "stroke-width": 0.8 }));
  }

  svg2.appendChild(el("path", { d: buildAreaPath(wastePts, baseY), fill: "url(#chart-yield-amber-fill)" }));
  svg2.appendChild(el("path", { d: buildAreaPath(capPts, baseY), fill: "url(#chart-yield-cyan-fill)" }));
  svg2.appendChild(el("polyline", { fill: "none", stroke: "#F59E0B", "stroke-width": 1.25, points: buildPolyline(wastePts) }));
  svg2.appendChild(el("polyline", { fill: "none", stroke: "#06B6D4", "stroke-width": 1.45, points: buildPolyline(capPts) }));

  svg2.appendChild(el("line", { x1: xCur, y1: padT, x2: xCur, y2: baseY, stroke: "#22D3EE", "stroke-width": 0.95, opacity: 0.8 }));
  addPlayheadMarker(svg2, xCur, curWasteY, "#F59E0B", "rgba(245,158,11,0.22)");
  addPlayheadMarker(svg2, xCur, curCapY, "#22D3EE", "rgba(6,182,212,0.24)");

  addReadoutBadges(
    svg2,
    padL + innerW,
    1.5,
    [
      { text: `CAP ${Math.round(curCap)}`, color: "#22D3EE" },
      { text: `WST ${curWaste.toFixed(1)}MB`, color: "#F59E0B" },
    ],
    fontFamily
  );

  const lbl2a = el("text", { x: 3, y: padT + 6.5, fill: "#FFFFFF", "font-size": 7.8, "font-family": fontFamily });
  lbl2a.textContent = String(maxCaps);
  const lbl2b = el("text", { x: 7, y: baseY, fill: "#8A8A94", "font-size": 7.8, "font-family": fontFamily });
  lbl2b.textContent = "0";
  const lbl2r = el("text", { x: padL + innerW + 2.5, y: padT + 6.5, fill: "#B4B4BE", "font-size": 7.5, "font-family": fontFamily });
  lbl2r.textContent = `${Math.round(maxWaste)}MB`;
  const lbl2t = el("text", { x: padL, y: h - 2.5, fill: "#8A8A94", "font-size": 7.5, "font-family": fontFamily });
  lbl2t.textContent = "0H";
  const lbl2e = el("text", { x: padL + innerW, y: h - 2.5, fill: "#8A8A94", "font-size": 7.5, "font-family": fontFamily, "text-anchor": "end" });
  lbl2e.textContent = `${(durationS / 3600).toFixed(0)}H`;
  svg2.append(lbl2a, lbl2b, lbl2r, lbl2t, lbl2e);
  attachScrub(svg2, w, padL, innerW, durationS, onSeek);
  yieldContainer.replaceChildren(svg2);
}
