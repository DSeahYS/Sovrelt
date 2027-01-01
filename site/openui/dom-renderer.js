import {
  ACTION_KINDS,
  ARM_KEYS,
  BRIEF_LIMITS,
  PRESET_KEYS,
  PROVENANCE_MODES,
  SCENARIO_KEYS,
  SECTION_IDS,
  TONE_KEYS,
  lintClaimText,
} from "./library.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const PROVENANCE_COPY = Object.freeze({
  offline: Object.freeze({
    label: "DETERMINISTIC LOCAL COMPILER · VERIFIED SNAPSHOT",
    toneClass: "is-nominal",
    icon: "shield",
  }),
  ai_untrusted: Object.freeze({
    label: "AI-SYNTHESIZED (UNTRUSTED) · NUMBERS HOST-BOUND",
    toneClass: "is-warning",
    icon: "warning",
  }),
  user_edited: Object.freeze({
    label: "USER-EDITED OPENUI LANG · HOST-VALIDATED",
    toneClass: "is-nominal",
    icon: "check",
  }),
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function createIcon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("brief-icon");

  const addPath = (d) => {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  };

  if (name === "shield") {
    addPath("M8 2l5 2v3.8c0 3.1-2.1 5.4-5 6.2-2.9-.8-5-3.1-5-6.2V4l5-2z");
    addPath("M5.8 8.2l1.5 1.5 3-3.2");
  } else if (name === "warning") {
    addPath("M8 2.2L14 13H2L8 2.2z");
    addPath("M8 6v3.2");
    addPath("M8 11.2h.01");
  } else if (name === "check") {
    addPath("M3 8.4l3.1 3.1L13 4.6");
  } else if (name === "vector") {
    addPath("M3 13L12.5 3.5");
    addPath("M8.2 3.5h4.3v4.3");
  } else if (name === "arrow") {
    addPath("M3 8h10");
    addPath("M9 4.5L12.5 8 9 11.5");
  } else {
    addPath("M8 2.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z");
    addPath("M8 7.2v3.5");
    addPath("M8 5.1h.01");
  }
  return svg;
}

function toneClass(tone) {
  const safe = TONE_KEYS.includes(tone) ? tone : "neutral";
  if (safe === "nominal") return "is-nominal";
  if (safe === "warning") return "is-warning";
  if (safe === "violation") return "is-violation";
  return "is-neutral";
}

function clampText(raw, maxLen = BRIEF_LIMITS.MAX_TEXT_LEN) {
  const s = String(raw ?? "");
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

function isValidAction(kind, target) {
  if (!ACTION_KINDS.includes(kind)) return false;
  if (kind === "select_arm") return ARM_KEYS.includes(target);
  if (kind === "select_scenario") return SCENARIO_KEYS.includes(target);
  if (kind === "select_preset") return PRESET_KEYS.includes(target);
  if (kind === "scroll_section") return SECTION_IDS.includes(target);
  if (kind === "open_verifier") return target === "" || target === "verifier";
  if (kind === "apply_kkt") return true;
  return false;
}

function formatVec(vec) {
  if (!Array.isArray(vec) || vec.length !== 3) return "[0.000, 0.000, 0.000]";
  return `[${vec.map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(3) : "0.000")).join(", ")}]`;
}

export function renderBriefTree(mountEl, rootNode, snapshot, options = {}) {
  const provenance = PROVENANCE_MODES.includes(options.provenance)
    ? options.provenance
    : "offline";
  const onAction = typeof options.onAction === "function" ? options.onAction : () => {};
  const warnings = [];
  const kktProbes = [];
  const metricsBound = new Set();
  let renderedNodes = 0;
  let truncated = false;

  const canAddNode = (depth) => {
    if (depth > BRIEF_LIMITS.MAX_TREE_DEPTH) {
      truncated = true;
      return false;
    }
    if (renderedNodes >= BRIEF_LIMITS.MAX_NODES) {
      truncated = true;
      return false;
    }
    renderedNodes += 1;
    return true;
  };

  const frag = document.createDocumentFragment();
  const wrapper = el("div", "brief-output-doc");

  const provMeta = PROVENANCE_COPY[provenance];
  const banner = el("div", `brief-provenance-banner ${provMeta.toneClass}`);
  banner.setAttribute("role", "status");
  banner.appendChild(createIcon(provMeta.icon));
  banner.appendChild(el("span", "brief-provenance-text", provMeta.label));
  wrapper.appendChild(banner);

  function renderMetric(metricKey) {
    const entry = snapshot?.metrics?.[metricKey];
    if (!entry) {
      warnings.push(`Unknown MetricKey rejected: ${String(metricKey)}`);
      return null;
    }
    metricsBound.add(metricKey);
    const cell = el("div", "brief-metric-cell");
    cell.title = `Source: ${entry.sourcePath}`;
    cell.appendChild(el("span", "brief-metric-label", entry.label));
    const displayVal = entry.unit ? `${entry.value} ${entry.unit}` : entry.value;
    cell.appendChild(el("strong", `brief-metric-value ${toneClass(entry.tone)}`, displayVal));
    cell.appendChild(el("span", "brief-metric-key", entry.key));
    return cell;
  }

  function renderNode(node, depth) {
    if (!node || typeof node !== "object" || node.type !== "element") return null;
    if (!canAddNode(depth)) return null;
    const props = node.props && typeof node.props === "object" ? node.props : {};

    switch (node.typeName) {
      case "BriefSection": {
        const container = el("div", "brief-section-flow");
        const headerNode = renderNode(props.header, depth + 1);
        if (headerNode) container.appendChild(headerNode);
        const blocks = Array.isArray(props.blocks) ? props.blocks : [];
        for (const child of blocks) {
          const rendered = renderNode(child, depth + 1);
          if (rendered) container.appendChild(rendered);
        }
        return container;
      }

      case "VerdictHeader": {
        const head = el("div", "brief-verdict-header");
        const textWrap = el("div", "brief-verdict-title-wrap");
        textWrap.appendChild(el("span", "brief-verdict-scope", clampText(props.scopeLabel, 120)));
        textWrap.appendChild(el("h3", "brief-verdict-title", clampText(props.title, 120)));
        head.appendChild(textWrap);
        const badge = el(
          "span",
          `decision-pill mono ${toneClass(props.tone)}`,
          String(props.tone ?? "neutral").toUpperCase()
        );
        head.appendChild(badge);
        return head;
      }

      case "MetricStrip": {
        const strip = el("div", "brief-metric-strip");
        const items = Array.isArray(props.items) ? props.items.slice(0, 6) : [];
        for (const item of items) {
          if (!item || item.typeName !== "BoundMetric") continue;
          if (!canAddNode(depth + 1)) break;
          const refKey = item.props?.ref;
          const cell = renderMetric(refKey);
          if (cell) strip.appendChild(cell);
        }
        return strip.childElementCount > 0 ? strip : null;
      }

      case "BoundMetric": {
        const single = el("div", "brief-metric-strip is-single");
        const cell = renderMetric(props.ref);
        if (!cell) return null;
        single.appendChild(cell);
        return single;
      }

      case "ComparisonRow": {
        const row = el("div", "brief-comparison-row");
        const left = snapshot?.metrics?.[props.leftRef];
        const right = snapshot?.metrics?.[props.rightRef];
        if (!left || !right) {
          warnings.push(`Invalid ComparisonRow MetricKey: ${String(props.leftRef)} / ${String(props.rightRef)}`);
          return null;
        }
        metricsBound.add(left.key);
        metricsBound.add(right.key);
        const head = el("div", "brief-comparison-head");
        head.appendChild(el("strong", "brief-comparison-label", clampText(props.label, 120)));
        if (props.note) {
          head.appendChild(el("span", "brief-comparison-note", clampText(props.note, 200)));
        }
        row.appendChild(head);
        const pair = el("div", "brief-comparison-pair");
        const leftBox = el("div", "brief-comparison-item");
        leftBox.appendChild(el("span", "brief-metric-label", left.label));
        leftBox.appendChild(
          el("strong", `brief-metric-value ${toneClass(left.tone)}`, left.unit ? `${left.value} ${left.unit}` : left.value)
        );
        const rightBox = el("div", "brief-comparison-item");
        rightBox.appendChild(el("span", "brief-metric-label", right.label));
        rightBox.appendChild(
          el("strong", `brief-metric-value ${toneClass(right.tone)}`, right.unit ? `${right.value} ${right.unit}` : right.value)
        );
        pair.appendChild(leftBox);
        pair.appendChild(rightBox);
        row.appendChild(pair);
        return row;
      }

      case "KktProbeCard": {
        const rawX = Number(props.dvX);
        const rawY = Number(props.dvY);
        const rawZ = Number(props.dvZ);
        const rawMax = Number(props.dvMax);
        const rawB0 = Number(props.kozB0);
        const validNums = [rawX, rawY, rawZ, rawMax, rawB0].every(Number.isFinite);
        const dvX = validNums ? Math.max(-1, Math.min(1, rawX)) : 0;
        const dvY = validNums ? Math.max(-1, Math.min(1, rawY)) : 0;
        const dvZ = validNums ? Math.max(-1, Math.min(1, rawZ)) : 0;
        const dvMax = validNums ? Math.max(0, Math.min(1, rawMax)) : 0;
        const kozB0 = validNums ? Math.max(-0.7, Math.min(1, rawB0)) : 0;

        const solved = snapshot.solveKkt([dvX, dvY, dvZ], dvMax, kozB0);
        kktProbes.push({
          proposed: [dvX, dvY, dvZ],
          dvMax,
          kozB0,
          decision: solved.decision,
          dvSafe: solved.dvSafe,
          l2Delta: solved.l2Delta,
          activeConstraints: solved.activeConstraints,
        });

        const block = el("div", "brief-kkt-probe");
        const head = el("div", "brief-kkt-head");
        const titleGroup = el("div", "brief-kkt-title-group");
        titleGroup.appendChild(createIcon("vector"));
        titleGroup.appendChild(el("strong", "brief-kkt-title", "KKT Gate on Proposed Vector"));
        head.appendChild(titleGroup);
        const decTone =
          solved.decision === "APPROVED"
            ? "is-nominal"
            : solved.decision === "CLAMPED"
              ? "is-warning"
              : "is-violation";
        head.appendChild(el("span", `decision-pill mono ${decTone}`, solved.decision));
        block.appendChild(head);

        const grid = el("div", "brief-kkt-grid");
        const cells = [
          ["Proposed dv (m/s)", formatVec([dvX, dvY, dvZ]), "is-neutral"],
          ["Bounds (dv_max / b0)", `${dvMax.toFixed(3)} / ${kozB0.toFixed(3)} m/s`, "is-neutral"],
          ["Host Safe dv (m/s)", formatVec(solved.dvSafe), decTone],
          [
            "Active Constraints",
            Array.isArray(solved.activeConstraints) && solved.activeConstraints.length
              ? solved.activeConstraints.join(", ")
              : "NONE",
            decTone,
          ],
          ["L2 Adjustment", `${Number(solved.l2Delta ?? 0).toFixed(4)} m/s`, "is-neutral"],
        ];
        for (const [label, val, cls] of cells) {
          const c = el("div", "brief-metric-cell");
          c.appendChild(el("span", "brief-metric-label", label));
          c.appendChild(el("strong", `brief-metric-value ${cls}`, val));
          grid.appendChild(c);
        }
        block.appendChild(grid);

        const btn = el("button", "brief-btn-secondary", "Apply to KKT Sliders");
        btn.type = "button";
        btn.addEventListener("click", () => {
          onAction({
            kind: "apply_kkt",
            target: "wasm-shield",
            params: { dvX, dvY, dvZ, dvMax, kozB0 },
          });
        });
        block.appendChild(btn);
        return block;
      }

      case "ProseNote": {
        const text = clampText(props.text, BRIEF_LIMITS.MAX_TEXT_LEN);
        const note = el("div", `brief-prose-note ${toneClass(props.tone)}`);
        const textLine = el("p", "brief-prose-text");
        if (provenance === "ai_untrusted") {
          const tag = el("span", "brief-ai-tag", "AI NOTE · UNVERIFIED");
          note.appendChild(tag);
        }
        textLine.textContent = text;
        note.appendChild(textLine);

        const lint = lintClaimText(text);
        if (lint.flagged) {
          warnings.push(lint.warning);
          const warnEl = el("div", "brief-lint-warning");
          warnEl.setAttribute("role", "alert");
          warnEl.appendChild(createIcon("warning"));
          warnEl.appendChild(el("span", "", lint.warning));
          note.appendChild(warnEl);
        }
        return note;
      }

      case "ProofScopeCard": {
        const row = snapshot?.proofLayers?.[props.layer];
        if (!row) {
          warnings.push(`Unknown ProofLayerKey rejected: ${String(props.layer)}`);
          return null;
        }
        const card = el("div", "brief-scope-row");
        const head = el("div", "brief-scope-head");
        head.appendChild(el("strong", "brief-scope-title", row.layer));
        head.appendChild(el("span", "brief-scope-artifact", row.artifact));
        card.appendChild(head);
        card.appendChild(el("p", "brief-scope-line", `Proven: ${row.proven}`));
        card.appendChild(el("p", "brief-scope-boundary", `Boundary: ${row.boundary}`));
        return card;
      }

      case "StandardsCard": {
        const row = snapshot?.standards?.[props.standard];
        if (!row) {
          warnings.push(`Unknown StandardKey rejected: ${String(props.standard)}`);
          return null;
        }
        const card = el("div", "brief-scope-row");
        const head = el("div", "brief-scope-head");
        head.appendChild(el("strong", "brief-scope-title", row.standard));
        head.appendChild(el("span", "brief-scope-artifact", "READINESS ONLY"));
        card.appendChild(head);
        card.appendChild(el("p", "brief-scope-line", `Aligned: ${row.artifacts}`));
        card.appendChild(el("p", "brief-scope-boundary", `Scope: ${row.clarification}`));
        return card;
      }

      case "ActionBar": {
        const bar = el("div", "brief-action-bar");
        const actions = Array.isArray(props.actions) ? props.actions.slice(0, 5) : [];
        for (const actionNode of actions) {
          if (!actionNode || actionNode.typeName !== "ActionButton") continue;
          if (!canAddNode(depth + 1)) break;
          const aProps = actionNode.props ?? {};
          const kind = String(aProps.kind ?? "");
          const target = String(aProps.target ?? "");
          const label = clampText(aProps.label ?? "Open", 48);
          const allowed = isValidAction(kind, target);
          const btn = el("button", "brief-btn-secondary", label);
          btn.type = "button";
          if (!allowed) {
            btn.disabled = true;
            btn.title = `Disallowed action target: ${kind}:${target}`;
            warnings.push(`Blocked disallowed action: ${kind}:${target}`);
          } else {
            btn.appendChild(createIcon("arrow"));
            btn.addEventListener("click", () => {
              onAction({ kind, target });
            });
          }
          bar.appendChild(btn);
        }
        return bar.childElementCount > 0 ? bar : null;
      }

      default:
        warnings.push(`Unknown component skipped: ${String(node.typeName)}`);
        return null;
    }
  }

  if (rootNode) {
    const rootEl = renderNode(rootNode, 0);
    if (rootEl) wrapper.appendChild(rootEl);
  } else {
    wrapper.appendChild(
      el("p", "brief-empty-note", "No valid BriefSection root parsed yet.")
    );
  }

  if (truncated) {
    const capMsg = `Brief display capped at ${BRIEF_LIMITS.MAX_NODES} nodes and depth ${BRIEF_LIMITS.MAX_TREE_DEPTH}.`;
    warnings.push(capMsg);
    wrapper.appendChild(el("div", "brief-lint-warning", capMsg));
  }

  frag.appendChild(wrapper);
  mountEl.replaceChildren(frag);

  return {
    renderedNodes,
    warnings,
    kktProbes,
    metricsBound: Array.from(metricsBound),
  };
}
