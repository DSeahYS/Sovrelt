/**
 * Sovrelt // Twin Mission Ops Console — Collapsible 48px Timeline Gantt Strip
 * Pure ES module with zero external dependencies and Vantablack instrument styling.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const STYLE_ELEMENT_ID = "sovrelt-gantt-strip-styles";
const TRACK_HEIGHT = 48;
const LANE_HEIGHT = 16;
const LABEL_GUTTER_W = 72;
const DEFAULT_VIEW_WIDTH = 1000;
const DEFAULT_DURATION_S = 21600;

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatMet(t_s) {
  const total = Math.max(0, Math.round(Number(t_s) || 0));
  const hh = String(Math.floor(total / 3600)).padStart(2, "0");
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `T+${hh}:${mm}:${ss}`;
}

function ensureStyles(doc) {
  if (!doc || !doc.head) return;
  if (doc.getElementById(STYLE_ELEMENT_ID)) return;

  const style = doc.createElement("style");
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .gantt-strip {
      display: flex;
      flex-direction: column;
      width: 100%;
      background: var(--c-void, #000000);
      border-top: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
      color: var(--c-text, #ffffff);
      font-family: var(--c-font-mono, "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
      font-variant-numeric: tabular-nums;
      user-select: none;
    }

    .gantt-strip-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      height: 20px;
      padding: 0 10px;
      background: var(--c-panel, #09090c);
      border-bottom: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
    }

    .gantt-strip.is-collapsed .gantt-strip-header {
      border-bottom-color: transparent;
    }

    .gantt-toggle-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 1px 4px;
      margin: 0;
      border: 1px solid transparent;
      border-radius: 2px;
      background: transparent;
      color: var(--c-text, #ffffff);
      font-family: inherit;
      font-size: 9px;
      font-weight: 600;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      cursor: pointer;
    }

    .gantt-toggle-btn:hover {
      border-color: var(--c-border, rgba(255, 255, 255, 0.08));
      background: var(--c-void, #000000);
      color: var(--c-cyan, #06b6d4);
    }

    .gantt-toggle-btn:focus-visible {
      outline: 1px solid var(--c-cyan, #06b6d4);
      outline-offset: -1px;
    }

    .gantt-toggle-caret {
      color: var(--c-cyan, #06b6d4);
      font-size: 9px;
      line-height: 1;
    }

    .gantt-count-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 1px 6px;
      border: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
      border-radius: 2px;
      background: var(--c-void, #000000);
      color: var(--c-muted, #8A8A94);
      font-size: 9px;
      letter-spacing: 0.04em;
      white-space: nowrap;
    }

    .gantt-count-badge b {
      font-weight: 600;
      color: var(--c-text, #ffffff);
    }

    .gantt-count-badge .gantt-c-aos {
      color: var(--c-cyan, #06b6d4);
    }

    .gantt-count-badge .gantt-c-ecl {
      color: var(--c-warn, #f59e0b);
    }

    .gantt-count-badge .gantt-c-cue {
      color: var(--c-ok, #10b981);
    }

    .gantt-strip-body {
      position: relative;
      width: 100%;
      height: 48px;
      overflow: hidden;
      background: var(--c-void, #000000);
    }

    .gantt-strip.is-collapsed .gantt-strip-body {
      display: none;
    }

    .gantt-svg {
      display: block;
      width: 100%;
      height: 48px;
      cursor: crosshair;
    }

    .gantt-block {
      cursor: pointer;
      transition: opacity 0.1s ease, filter 0.1s ease;
    }

    .gantt-block:hover {
      opacity: 1 !important;
      filter: brightness(1.2);
    }

    .gantt-block:focus-visible {
      outline: 1px solid var(--c-cyan, #06b6d4);
    }

    .gantt-empty-msg {
      position: absolute;
      top: 0;
      right: 0;
      bottom: 0;
      left: 72px;
      display: flex;
      align-items: center;
      justify-content: center;
      pointer-events: none;
      color: var(--c-muted, #8A8A94);
      font-size: 9.5px;
      letter-spacing: 0.04em;
    }

    .gantt-empty-msg.is-hidden {
      display: none;
    }
  `;
  doc.head.appendChild(style);
}

function createSvgEl(doc, tag, attrs = {}) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null) {
      node.setAttribute(key, String(val));
    }
  }
  return node;
}

function formatWindowTooltip(win) {
  const kind = String(win?.kind ?? "EVENT").toUpperCase();
  const sat = win?.sat_id ? String(win.sat_id) : "FLEET";
  const label = win?.label ? String(win.label) : kind;
  const startStr = formatMet(win?.start_s ?? 0);
  const endStr = formatMet(win?.end_s ?? win?.start_s ?? 0);

  if (kind === "CUE") {
    const targets = Array.isArray(win?.targets) && win.targets.length
      ? ` -> ${win.targets.join(",")}`
      : "";
    return `${label} · ${sat}${targets} · ${startStr}`;
  }

  const refTag = win?.is_reference ? " [REF]" : "";
  const elevTag = Number.isFinite(Number(win?.max_elev_deg))
    ? ` · MAX EL ${Number(win.max_elev_deg).toFixed(1)}°`
    : "";
  return `${label}${refTag} · ${sat} · ${startStr}–${endStr}${elevTag}`;
}

export class GanttStrip {
  constructor(containerEl, { onSeek, onToggleCollapse } = {}) {
    this.containerEl = containerEl;
    this.onSeek = typeof onSeek === "function" ? onSeek : () => {};
    this.onToggleCollapse = typeof onToggleCollapse === "function" ? onToggleCollapse : () => {};

    this.windows = [];
    this.durationS = DEFAULT_DURATION_S;
    this.currentT = 0;
    this.collapsed = false;
    this._dragging = false;
    this._viewWidth = DEFAULT_VIEW_WIDTH;
    this._resizeObserver = null;

    this.rootEl = null;
    this.toggleBtn = null;
    this.caretEl = null;
    this.countBadgeEl = null;
    this.bodyEl = null;
    this.svgEl = null;
    this.blocksGroupEl = null;
    this.playheadGlowEl = null;
    this.playheadLineEl = null;
    this.playheadCapEl = null;
    this.emptyMsgEl = null;

    const doc = containerEl?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    this._doc = doc;

    if (!containerEl || !doc) return;

    ensureStyles(doc);
    this._buildDom(doc);
    this._bindEvents();
    this._syncWidth();
    this._renderWindows();
    this.updateTime(this.currentT);
  }

  escapeHtml(value) {
    return escapeHtml(value);
  }

  _buildDom(doc) {
    const root = doc.createElement("section");
    root.className = "gantt-strip";
    root.setAttribute("aria-label", "Mission timeline Gantt strip");

    const header = doc.createElement("div");
    header.className = "gantt-strip-header";

    const toggleBtn = doc.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "gantt-toggle-btn";
    toggleBtn.setAttribute("aria-expanded", "true");
    toggleBtn.setAttribute("title", "Toggle timeline Gantt strip");
    toggleBtn.innerHTML = `<span class="gantt-toggle-caret" aria-hidden="true">▾</span><span>TIMELINE // AOS · ECLIPSE · CUES</span>`;

    const countBadge = doc.createElement("span");
    countBadge.className = "gantt-count-badge";
    countBadge.innerHTML = this._buildBadgeMarkup(0, 0, 0);

    header.append(toggleBtn, countBadge);

    const body = doc.createElement("div");
    body.className = "gantt-strip-body";

    const svg = createSvgEl(doc, "svg", {
      class: "gantt-svg",
      width: "100%",
      height: TRACK_HEIGHT,
      role: "img",
      "aria-label": "AOS, eclipse, and 256-byte cue timeline swimlanes",
    });

    const bgGroup = createSvgEl(doc, "g", { class: "gantt-grid" });
    bgGroup.appendChild(
      createSvgEl(doc, "rect", {
        x: 0,
        y: 0,
        width: LABEL_GUTTER_W,
        height: TRACK_HEIGHT,
        fill: "var(--c-panel, #09090c)",
      })
    );
    bgGroup.appendChild(
      createSvgEl(doc, "line", {
        x1: LABEL_GUTTER_W,
        y1: 0,
        x2: LABEL_GUTTER_W,
        y2: TRACK_HEIGHT,
        stroke: "var(--c-border, rgba(255, 255, 255, 0.08))",
        "stroke-width": 1,
      })
    );

    const lanes = [
      { label: "AOS/LOS", dotColor: "var(--c-cyan, #06b6d4)", y: 0 },
      { label: "ECLIPSE", dotColor: "var(--c-warn, #f59e0b)", y: LANE_HEIGHT },
      { label: "256B CUE", dotColor: "var(--c-ok, #10b981)", y: LANE_HEIGHT * 2 },
    ];

    for (let i = 0; i < lanes.length; i += 1) {
      const lane = lanes[i];
      if (i > 0) {
        bgGroup.appendChild(
          createSvgEl(doc, "line", {
            x1: 0,
            y1: lane.y,
            x2: "100%",
            y2: lane.y,
            stroke: "var(--c-border, rgba(255, 255, 255, 0.08))",
            "stroke-width": 1,
          })
        );
      }

      bgGroup.appendChild(
        createSvgEl(doc, "rect", {
          x: 6,
          y: lane.y + 6,
          width: 3,
          height: 4,
          rx: 0.5,
          fill: lane.dotColor,
        })
      );

      const textEl = createSvgEl(doc, "text", {
        x: 13,
        y: lane.y + 11,
        fill: "var(--c-muted, #8A8A94)",
        "font-size": 8.5,
        "font-family": 'var(--c-font-mono, "JetBrains Mono", ui-monospace, monospace)',
        "letter-spacing": "0.05em",
      });
      textEl.textContent = lane.label;
      bgGroup.appendChild(textEl);
    }

    const blocksGroup = createSvgEl(doc, "g", { class: "gantt-blocks" });

    const playheadGroup = createSvgEl(doc, "g", {
      class: "gantt-playhead-group",
      "pointer-events": "none",
    });

    const playheadGlow = createSvgEl(doc, "line", {
      class: "gantt-playhead-glow",
      x1: LABEL_GUTTER_W,
      y1: 0,
      x2: LABEL_GUTTER_W,
      y2: TRACK_HEIGHT,
      stroke: "rgba(6, 182, 212, 0.28)",
      "stroke-width": 3,
      "pointer-events": "none",
    });

    const playheadLine = createSvgEl(doc, "line", {
      class: "gantt-playhead",
      x1: LABEL_GUTTER_W,
      y1: 4,
      x2: LABEL_GUTTER_W,
      y2: TRACK_HEIGHT,
      stroke: "#22D3EE",
      "stroke-width": 1.25,
      "shape-rendering": "crispEdges",
      "pointer-events": "none",
    });

    const playheadCap = createSvgEl(doc, "polygon", {
      class: "gantt-playhead-cap",
      points: `${LABEL_GUTTER_W},0.5 ${LABEL_GUTTER_W + 3.8},4.3 ${LABEL_GUTTER_W},8.1 ${LABEL_GUTTER_W - 3.8},4.3`,
      fill: "#22D3EE",
      stroke: "#000000",
      "stroke-width": 0.75,
      "pointer-events": "none",
    });

    playheadGroup.append(playheadGlow, playheadLine, playheadCap);
    svg.append(bgGroup, blocksGroup, playheadGroup);

    const emptyMsg = doc.createElement("div");
    emptyMsg.className = "gantt-empty-msg";
    emptyMsg.textContent = "No AOS / eclipse windows in active trace.";

    body.append(svg, emptyMsg);
    root.append(header, body);
    this.containerEl.replaceChildren(root);

    this.rootEl = root;
    this.toggleBtn = toggleBtn;
    this.caretEl = toggleBtn.querySelector(".gantt-toggle-caret");
    this.countBadgeEl = countBadge;
    this.bodyEl = body;
    this.svgEl = svg;
    this.blocksGroupEl = blocksGroup;
    this.playheadGlowEl = playheadGlow;
    this.playheadLineEl = playheadLine;
    this.playheadCapEl = playheadCap;
    this.emptyMsgEl = emptyMsg;
  }

  _buildBadgeMarkup(aosCount, eclipseCount, cueCount) {
    return (
      `<span class="gantt-c-aos"><b>${escapeHtml(aosCount)}</b> AOS</span>` +
      `<span>·</span>` +
      `<span class="gantt-c-ecl"><b>${escapeHtml(eclipseCount)}</b> ECL</span>` +
      `<span>·</span>` +
      `<span class="gantt-c-cue"><b>${escapeHtml(cueCount)}</b> CUE</span>`
    );
  }

  _bindEvents() {
    this.toggleBtn.addEventListener("click", () => {
      this.setCollapsed(!this.collapsed);
    });

    const scrubFromClientX = (clientX) => {
      if (!this.svgEl) return;
      const rect = this.svgEl.getBoundingClientRect();
      const width = Math.max(1, rect.width || this._viewWidth);
      const plotW = Math.max(1, width - LABEL_GUTTER_W);
      const localX = clientX - rect.left;
      const frac = width > LABEL_GUTTER_W + 8
        ? Math.max(0, Math.min(1, (localX - LABEL_GUTTER_W) / plotW))
        : Math.max(0, Math.min(1, localX / width));
      this.onSeek(frac * this.durationS);
    };

    this.svgEl.addEventListener("pointerdown", (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target && typeof e.target.closest === "function" && e.target.closest(".gantt-block")) {
        return;
      }
      this._dragging = true;
      if (typeof this.svgEl.setPointerCapture === "function" && e.pointerId !== undefined) {
        try {
          this.svgEl.setPointerCapture(e.pointerId);
        } catch {
          // Ignore synthetic pointer events without active pointerId
        }
      }
      scrubFromClientX(e.clientX);
    });

    this.svgEl.addEventListener("pointermove", (e) => {
      if (!this._dragging) return;
      scrubFromClientX(e.clientX);
    });

    const stopDrag = () => {
      this._dragging = false;
    };
    this.svgEl.addEventListener("pointerup", stopDrag);
    this.svgEl.addEventListener("pointercancel", stopDrag);

    if (typeof ResizeObserver === "function" && this.bodyEl) {
      this._resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const nextWidth = Math.round(entry.contentRect?.width ?? 0);
          if (nextWidth > 0 && nextWidth !== this._viewWidth) {
            this._viewWidth = nextWidth;
            this._renderWindows();
            this.updateTime(this.currentT);
          }
        }
      });
      this._resizeObserver.observe(this.bodyEl);
    }
  }

  _syncWidth() {
    if (!this.bodyEl) return;
    const w = Math.round(this.bodyEl.getBoundingClientRect?.().width || this.bodyEl.clientWidth || 0);
    if (w > 0) {
      this._viewWidth = w;
    }
  }

  _timeToX(t_s) {
    const plotW = Math.max(1, this._viewWidth - LABEL_GUTTER_W);
    const clamped = Math.max(0, Math.min(this.durationS, Number(t_s) || 0));
    return LABEL_GUTTER_W + (clamped / this.durationS) * plotW;
  }

  setWindows(windows, { durationS = DEFAULT_DURATION_S, currentT = 0 } = {}) {
    this.windows = Array.isArray(windows) ? windows : [];
    const parsedDuration = Number(durationS);
    this.durationS = Number.isFinite(parsedDuration) && parsedDuration > 0
      ? parsedDuration
      : DEFAULT_DURATION_S;
    const parsedT = Number(currentT);
    this.currentT = Number.isFinite(parsedT) ? Math.max(0, Math.min(this.durationS, parsedT)) : 0;

    this._syncWidth();
    this._renderWindows();
    this.updateTime(this.currentT);
  }

  _renderWindows() {
    if (!this._doc || !this.blocksGroupEl) return;

    const doc = this._doc;
    let aosCount = 0;
    let eclipseCount = 0;
    let cueCount = 0;

    const refAos = [];
    const primaryAos = [];
    const eclipses = [];
    const cues = [];

    for (const win of this.windows) {
      if (!win || typeof win !== "object") continue;
      const startS = Number(win.start_s);
      if (!Number.isFinite(startS)) continue;
      const kind = String(win.kind ?? "").toUpperCase();

      if (kind === "AOS") {
        aosCount += 1;
        if (win.is_reference) {
          refAos.push(win);
        } else {
          primaryAos.push(win);
        }
      } else if (kind === "ECLIPSE") {
        eclipseCount += 1;
        eclipses.push(win);
      } else if (kind === "CUE") {
        cueCount += 1;
        cues.push(win);
      }
    }

    if (this.countBadgeEl) {
      this.countBadgeEl.innerHTML = this._buildBadgeMarkup(aosCount, eclipseCount, cueCount);
    }

    const totalCount = aosCount + eclipseCount + cueCount;
    if (this.emptyMsgEl) {
      this.emptyMsgEl.classList.toggle("is-hidden", totalCount > 0);
    }

    const fragment = doc.createDocumentFragment();

    const appendBlock = (win, rectAttrs) => {
      const rawStartS = Number(win.start_s);
      const tooltipText = formatWindowTooltip(win);

      const rect = createSvgEl(doc, "rect", {
        class: "gantt-block",
        tabindex: "0",
        role: "button",
        "aria-label": tooltipText,
        "data-kind": String(win.kind ?? "").toUpperCase(),
        "data-sat-id": String(win.sat_id ?? ""),
        ...rectAttrs,
      });

      const title = createSvgEl(doc, "title");
      title.textContent = tooltipText;
      rect.appendChild(title);

      const activate = (e) => {
        if (e && typeof e.stopPropagation === "function") e.stopPropagation();
        this.onSeek(rawStartS);
      };

      rect.addEventListener("click", activate);
      rect.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activate(e);
        }
      });

      fragment.appendChild(rect);
    };

    for (const win of refAos) {
      const x1 = this._timeToX(win.start_s);
      const x2 = this._timeToX(win.end_s ?? win.start_s);
      appendBlock(win, {
        x: x1.toFixed(1),
        y: 3,
        width: Math.max(2, x2 - x1).toFixed(1),
        height: 10,
        rx: 1,
        fill: "rgba(138, 138, 148, 0.16)",
        stroke: "var(--c-muted, #8A8A94)",
        "stroke-width": 0.9,
        "stroke-dasharray": "2 2",
        opacity: 0.85,
      });
    }

    for (const win of primaryAos) {
      const x1 = this._timeToX(win.start_s);
      const x2 = this._timeToX(win.end_s ?? win.start_s);
      appendBlock(win, {
        x: x1.toFixed(1),
        y: 2.5,
        width: Math.max(2.5, x2 - x1).toFixed(1),
        height: 11,
        rx: 1,
        fill: "#06B6D4",
        "fill-opacity": 0.82,
        stroke: "var(--c-cyan, #06b6d4)",
        "stroke-width": 0.75,
        opacity: 0.92,
      });
    }

    for (const win of eclipses) {
      const x1 = this._timeToX(win.start_s);
      const x2 = this._timeToX(win.end_s ?? win.start_s);
      appendBlock(win, {
        x: x1.toFixed(1),
        y: LANE_HEIGHT + 3,
        width: Math.max(2, x2 - x1).toFixed(1),
        height: 10,
        rx: 1,
        fill: "rgba(245, 158, 11, 0.35)",
        stroke: "rgba(245, 158, 11, 0.65)",
        "stroke-width": 0.5,
        opacity: 0.9,
      });
    }

    for (const win of cues) {
      const x = this._timeToX(win.start_s);
      appendBlock(win, {
        x: Math.max(LABEL_GUTTER_W, x - 1).toFixed(1),
        y: LANE_HEIGHT * 2 + 2,
        width: 2,
        height: 12,
        rx: 0.5,
        fill: "#E0FFFE",
        stroke: "var(--c-cyan, #06b6d4)",
        "stroke-width": 0.5,
        opacity: 0.95,
      });
    }

    this.blocksGroupEl.replaceChildren(fragment);
  }

  updateTime(t_s) {
    const parsed = Number(t_s);
    const clamped = Number.isFinite(parsed)
      ? Math.max(0, Math.min(this.durationS, parsed))
      : 0;
    this.currentT = clamped;

    if (!this.playheadLineEl) return;
    const x = this._timeToX(clamped);
    const xStr = x.toFixed(1);
    this.playheadLineEl.setAttribute("x1", xStr);
    this.playheadLineEl.setAttribute("x2", xStr);
    if (this.playheadGlowEl) {
      this.playheadGlowEl.setAttribute("x1", xStr);
      this.playheadGlowEl.setAttribute("x2", xStr);
    }
    if (this.playheadCapEl) {
      const lx = (x - 3.8).toFixed(1);
      const rx = (x + 3.8).toFixed(1);
      this.playheadCapEl.setAttribute("points", `${xStr},0.5 ${rx},4.3 ${xStr},8.1 ${lx},4.3`);
    }
  }

  setCollapsed(collapsed) {
    this.collapsed = Boolean(collapsed);
    if (this.rootEl) {
      this.rootEl.classList.toggle("is-collapsed", this.collapsed);
    }
    if (this.toggleBtn) {
      this.toggleBtn.setAttribute("aria-expanded", String(!this.collapsed));
    }
    if (this.caretEl) {
      this.caretEl.textContent = this.collapsed ? "▸" : "▾";
    }
    if (!this.collapsed) {
      this._syncWidth();
      this._renderWindows();
      this.updateTime(this.currentT);
    }
    this.onToggleCollapse(this.collapsed);
  }

  destroy() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this.containerEl) {
      this.containerEl.replaceChildren();
    }
  }
}
