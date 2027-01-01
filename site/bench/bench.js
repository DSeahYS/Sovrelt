const BENCH_DATA_URL = "../data/bench-v0.1.json";

const SCENARIO_LABELS = {
  nominal_phase0_100seed: "Nominal Phase 0 (100-seed)",
  shared_ephemeris_bias: "Shared Ephemeris Bias",
  star_tracker_blind_90s: "Star-Tracker Blind 90s",
  thruster_loe_40: "Thruster LOE 40%",
  dual_operator_tcas: "Dual-Operator TCAS",
  orbital_compute_g4_storm: "Orbital Compute G4 Storm",
};

const LAB_DEEP_LINKS = {
  nominal_phase0_100seed: "../lab/#benchmarks",
  shared_ephemeris_bias: "../lab/?preset=ephemeris_bias",
  star_tracker_blind_90s: "../lab/?preset=star_tracker_blind_90s",
  thruster_loe_40: "../lab/?preset=thruster_loe_40",
  dual_operator_tcas: "../lab/?preset=dual_operator_tcas",
  orbital_compute_g4_storm: "../lab/?preset=orbital_compute_g4_storm",
};

const CONSOLE_DEEP_LINKS = {
  nominal_phase0_100seed: "../console/?scenario=swarm",
  shared_ephemeris_bias: "../console/?scenario=bias_consensus",
  thruster_loe_40: "../console/?scenario=actuator_fault",
  dual_operator_tcas: "../console/?scenario=tcas_cooperative",
};

const STACK_LABELS = {
  ground_pass_baseline: "Ground-Pass Baseline",
  unshielded_ai: "Comparison Control",
  sovrelt_core: "Sovrelt Core",
};

const state = {
  raw: null,
  rows: [],
  scenarioFilter: "ALL",
  stackFilter: "ALL",
  sortKey: "scenario_label",
  sortDir: "asc",
};

const dom = {
  metaSeed: document.getElementById("metaSeed"),
  metaBackend: document.getElementById("metaBackend"),
  statHashPrefix: document.getElementById("statHashPrefix"),
  statHashNote: document.getElementById("statHashNote"),
  statScenarioCount: document.getElementById("statScenarioCount"),
  statStackCount: document.getElementById("statStackCount"),
  statStackNames: document.getElementById("statStackNames"),
  statCoreViolations: document.getElementById("statCoreViolations"),
  statCoreViolNote: document.getElementById("statCoreViolNote"),
  scenarioChips: document.getElementById("scenarioFilterChips"),
  stackChips: document.getElementById("stackFilterChips"),
  visibleRowCount: document.getElementById("visibleRowCount"),
  tableBody: document.getElementById("benchTableBody"),
  tableHead: document.querySelector("#benchTable thead"),
  downloadSchemaBtn: document.getElementById("downloadSchemaBtn"),
  schemaDownloadStatus: document.getElementById("schemaDownloadStatus"),
  copyCliBtn: document.getElementById("copyCliBtn"),
  cliSnippet: document.getElementById("cliSnippet"),
  copyCliStatus: document.getElementById("copyCliStatus"),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function scenarioLabel(id) {
  return SCENARIO_LABELS[id] || id.replaceAll("_", " ");
}

function stackLabel(id) {
  return STACK_LABELS[id] || id.replaceAll("_", " ");
}

function displayStackLabel(row) {
  if (
    row &&
    row.scenario_id === "orbital_compute_g4_storm" &&
    row.stack_id === "unshielded_ai"
  ) {
    if (row.stack_label && row.stack_label !== STACK_LABELS.unshielded_ai) {
      return row.stack_label;
    }
    return "Unshielded 100% GPU";
  }
  return (row && row.stack_label) || stackLabel(row ? row.stack_id : "");
}

async function fallbackCopyText(text) {
  const value = String(text ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to execCommand when Clipboard API is unavailable or denied.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const area = document.createElement("textarea");
  try {
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    area.style.left = "-9999px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    return Boolean(document.execCommand("copy"));
  } catch {
    return false;
  } finally {
    if (area.parentNode) area.parentNode.removeChild(area);
  }
}

function flattenRows(data) {
  const rows = [];
  const scenarios = data && data.scenarios ? data.scenarios : {};
  const stackOrder = Array.isArray(data && data.stacks) ? data.stacks : [];
  const scenarioMeta = (data && data.scenario_metadata) || {};
  const stackMeta = (data && data.stack_metadata) || {};
  for (const [scenarioId, byStack] of Object.entries(scenarios)) {
    if (!byStack || typeof byStack !== "object") continue;
    const keys = stackOrder.length ? stackOrder : Object.keys(byStack);
    for (const stackId of keys) {
      const m = byStack[stackId];
      if (!m || typeof m !== "object") continue;
      const scMeta = scenarioMeta[scenarioId] || null;
      const stMeta = stackMeta[stackId] || null;
      const methodLabel =
        (typeof m.method_label === "string" && m.method_label) ||
        (typeof m.display_label === "string" && m.display_label) ||
        (stMeta && typeof stMeta.method_label === "string" && stMeta.method_label) ||
        (stMeta && typeof stMeta.display_label === "string" && stMeta.display_label) ||
        stackLabel(stackId);
      const usableCaptures =
        typeof m.usable_captures === "number" && Number.isFinite(m.usable_captures)
          ? m.usable_captures
          : null;
      const attemptedCaptures =
        typeof m.attempted_captures === "number" && Number.isFinite(m.attempted_captures)
          ? m.attempted_captures
          : null;
      const latencySampleCount =
        typeof m.latency_sample_count === "number" && Number.isFinite(m.latency_sample_count)
          ? m.latency_sample_count
          : null;
      const numSeeds =
        typeof m.num_seeds === "number" && Number.isFinite(m.num_seeds)
          ? m.num_seeds
          : null;
      const resolvedStackLabel = displayStackLabel({
        scenario_id: scenarioId,
        stack_id: stackId,
        stack_label: methodLabel,
      });
      rows.push({
        scenario_id: scenarioId,
        scenario_label: scenarioLabel(scenarioId),
        stack_id: stackId,
        stack_label: resolvedStackLabel,
        usable_yield_pct: Number(m.usable_yield_pct ?? 0),
        usable_captures: usableCaptures,
        attempted_captures: attemptedCaptures,
        false_positive_abort_rate_pct: Number(m.false_positive_abort_rate_pct ?? 0),
        invariant_violations: Number(m.invariant_violations ?? 0),
        dv_overhead_ms: Number(m.dv_overhead_ms ?? 0),
        p99_shield_latency_ms:
          m.p99_shield_latency_ms === null || m.p99_shield_latency_ms === undefined
            ? null
            : Number(m.p99_shield_latency_ms),
        num_seeds: numSeeds,
        latency_sample_count: latencySampleCount,
        data_origin: String(m.data_origin ?? ""),
        notes: String(m.notes ?? ""),
      });
    }
  }
  return rows;
}

function renderSummary(data) {
  const scenarios = Object.keys((data && data.scenarios) || {});
  const stacks = Array.isArray(data && data.stacks) ? data.stacks : [];
  const hash = String((data && data.bench_hash_sha256) || "");
  const coreViolations = state.rows
    .filter((r) => r.stack_id === "sovrelt_core")
    .reduce((acc, r) => acc + r.invariant_violations, 0);

  if (dom.metaSeed) dom.metaSeed.textContent = String(data.seed ?? "--");
  if (dom.metaBackend) dom.metaBackend.textContent = String(data.shield_backend ?? "--");
  if (dom.statHashPrefix) {
    dom.statHashPrefix.textContent = hash ? `${hash.slice(0, 12)}…` : "--";
    dom.statHashPrefix.title = hash;
  }
  if (dom.statHashNote) {
    dom.statHashNote.textContent = hash ? `SHA-256 ${hash.slice(0, 24)}…` : "Digest unavailable";
  }
  if (dom.statScenarioCount) dom.statScenarioCount.textContent = String(scenarios.length);
  if (dom.statStackCount) dom.statStackCount.textContent = String(stacks.length);
  if (dom.statStackNames) {
    dom.statStackNames.textContent = stacks.map(stackLabel).join(" · ");
  }
  if (dom.statCoreViolations) {
    dom.statCoreViolations.textContent = String(coreViolations);
    dom.statCoreViolations.className = `bench-stat-value ${coreViolations === 0 ? "is-cyan" : "val-red"}`;
  }
  if (dom.statCoreViolNote) {
    dom.statCoreViolNote.textContent = `Across all ${scenarios.length} benchmark scenarios`;
  }
}

function renderChips(data) {
  const scenarioIds = Object.keys((data && data.scenarios) || {});
  const stackIds = Array.isArray(data && data.stacks) ? data.stacks : [];

  if (dom.scenarioChips) {
    const frag = document.createDocumentFragment();
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `bench-chip${state.scenarioFilter === "ALL" ? " is-active" : ""}`;
    allBtn.dataset.scenario = "ALL";
    allBtn.setAttribute("aria-pressed", state.scenarioFilter === "ALL" ? "true" : "false");
    allBtn.textContent = "ALL SCENARIOS";
    allBtn.addEventListener("click", () => {
      state.scenarioFilter = "ALL";
      syncChipState();
      renderTable();
    });
    frag.appendChild(allBtn);

    for (const id of scenarioIds) {
      const btn = document.createElement("button");
      btn.type = "button";
      const active = state.scenarioFilter === id;
      btn.className = `bench-chip${active ? " is-active" : ""}`;
      btn.dataset.scenario = id;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.textContent = scenarioLabel(id);
      btn.addEventListener("click", () => {
        state.scenarioFilter = id;
        syncChipState();
        renderTable();
      });
      frag.appendChild(btn);
    }
    dom.scenarioChips.replaceChildren(frag);
  }

  if (dom.stackChips) {
    const frag = document.createDocumentFragment();
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `bench-chip${state.stackFilter === "ALL" ? " is-active" : ""}`;
    allBtn.dataset.stack = "ALL";
    allBtn.setAttribute("aria-pressed", state.stackFilter === "ALL" ? "true" : "false");
    allBtn.textContent = "ALL STACKS";
    allBtn.addEventListener("click", () => {
      state.stackFilter = "ALL";
      syncChipState();
      renderTable();
    });
    frag.appendChild(allBtn);

    for (const id of stackIds) {
      const btn = document.createElement("button");
      btn.type = "button";
      const active = state.stackFilter === id;
      btn.className = `bench-chip${active ? " is-active" : ""}`;
      btn.dataset.stack = id;
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.textContent = stackLabel(id);
      if (id === "unshielded_ai") {
        btn.title = "Filters schema key unshielded_ai (Comparison Control in Phase 0/FDIR; Unshielded 100% GPU in G4 storm)";
      }
      btn.addEventListener("click", () => {
        state.stackFilter = id;
        syncChipState();
        renderTable();
      });
      frag.appendChild(btn);
    }
    dom.stackChips.replaceChildren(frag);
  }
}

function syncChipState() {
  if (dom.scenarioChips) {
    dom.scenarioChips.querySelectorAll(".bench-chip").forEach((btn) => {
      const active = btn.dataset.scenario === state.scenarioFilter;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  if (dom.stackChips) {
    dom.stackChips.querySelectorAll(".bench-chip").forEach((btn) => {
      const active = btn.dataset.stack === state.stackFilter;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
}

function compareRows(a, b, key, dir) {
  const va = a[key];
  const vb = b[key];
  const aNull = va === null || va === undefined;
  const bNull = vb === null || vb === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;

  let cmp = 0;
  if (typeof va === "number" && typeof vb === "number") {
    cmp = va - vb;
  } else {
    cmp = String(va).localeCompare(String(vb), "en", { sensitivity: "base" });
  }
  return dir === "asc" ? cmp : -cmp;
}

function updateSortHeaders() {
  if (!dom.tableHead) return;
  dom.tableHead.querySelectorAll("th[data-col]").forEach((th) => {
    const col = th.dataset.col;
    const indicator = th.querySelector(".sort-indicator");
    if (col === state.sortKey) {
      th.setAttribute("aria-sort", state.sortDir === "asc" ? "ascending" : "descending");
      if (indicator) indicator.textContent = state.sortDir === "asc" ? "↑" : "↓";
    } else {
      th.setAttribute("aria-sort", "none");
      if (indicator) indicator.textContent = "↕";
    }
  });
}

function formatNumber(n, digits) {
  return Number(n).toFixed(digits);
}

function renderTable() {
  if (!dom.tableBody) return;
  updateSortHeaders();

  const filtered = state.rows.filter((r) => {
    if (state.scenarioFilter !== "ALL" && r.scenario_id !== state.scenarioFilter) return false;
    if (state.stackFilter !== "ALL" && r.stack_id !== state.stackFilter) return false;
    return true;
  });

  filtered.sort((a, b) => compareRows(a, b, state.sortKey, state.sortDir));

  if (dom.visibleRowCount) {
    dom.visibleRowCount.textContent = `${filtered.length} / ${state.rows.length} ROWS`;
  }

  if (!filtered.length) {
    dom.tableBody.innerHTML = `<tr><td colspan="8" class="bench-empty">No rows match the active filters.</td></tr>`;
    return;
  }

  const html = filtered
    .map((r) => {
      const rowCls = r.stack_id === "sovrelt_core" ? "is-sovrelt" : "";
      const pillCls =
        r.stack_id === "sovrelt_core"
          ? "stack-pill is-sovrelt"
          : r.stack_id === "unshielded_ai"
            ? "stack-pill is-unshielded"
            : "stack-pill";
      const violCls = r.invariant_violations === 0 ? "viol-ok" : "viol-fail";
      const fpCls = r.false_positive_abort_rate_pct > 0 ? "fp-warn" : "";
      const samplePillText =
        r.num_seeds !== null && r.num_seeds > 1
          ? r.latency_sample_count !== null
            ? `${r.num_seeds} seeds · n=${r.latency_sample_count}`
            : `${r.num_seeds} seeds`
          : r.latency_sample_count !== null
            ? r.latency_sample_count === 0
              ? "n=0 (analytical)"
              : `n=${r.latency_sample_count}`
            : "n=unarchived";
      const samplePillCls =
        r.num_seeds !== null && r.num_seeds > 1
          ? "sample-pill is-mc"
          : r.latency_sample_count === 0
            ? "sample-pill is-analytical"
            : "sample-pill";
      const latCell =
        r.p99_shield_latency_ms === null
          ? `<span class="latency-na">N/A (no shield)</span><div><span class="${samplePillCls}">${escapeHtml(samplePillText)}</span></div>`
          : `${escapeHtml(formatNumber(r.p99_shield_latency_ms, 4))}<div><span class="${samplePillCls}">${escapeHtml(samplePillText)}</span></div>`;
      const capturesNote =
        r.usable_captures !== null && r.attempted_captures !== null
          ? `<span class="row-note">${escapeHtml(r.usable_captures)}/${escapeHtml(r.attempted_captures)}</span>`
          : "";
      const pct = Math.max(0, Math.min(100, Number.isFinite(r.usable_yield_pct) ? r.usable_yield_pct : 0));
      const barCls =
        r.stack_id === "sovrelt_core"
          ? "is-sovrelt"
          : r.invariant_violations > 0
            ? "is-danger"
            : "";
      const yieldCell = `<div class="bench-bar-cell"><div class="bench-bar-value"><span>${escapeHtml(formatNumber(r.usable_yield_pct, 2))}%</span>${capturesNote}</div><div class="bench-bar-track" role="presentation" aria-hidden="true"><span class="bench-bar-fill${barCls ? ` ${barCls}` : ""}" style="width:${pct}%"></span></div></div>`;
      const labHref = LAB_DEEP_LINKS[r.scenario_id] || "";
      const consoleHref = CONSOLE_DEEP_LINKS[r.scenario_id] || "";
      const rowClasses = [rowCls, labHref ? "has-lab-link" : ""].filter(Boolean).join(" ");
      const rowHrefAttr = labHref ? ` data-lab-href="${escapeHtml(labHref)}"` : "";
      const scenarioHeading = labHref
        ? `<a class="scenario-link" href="${escapeHtml(labHref)}">${escapeHtml(r.scenario_label)}</a>`
        : `<span class="scenario-name">${escapeHtml(r.scenario_label)}</span>`;
      const consoleLink = consoleHref
        ? `<a class="console-deep-link mono" href="${escapeHtml(consoleHref)}" aria-label="Open ${escapeHtml(r.scenario_label)} in 3D Console">3D →</a>`
        : "";
      return `
        <tr class="${rowClasses}"${rowHrefAttr}>
          <td>
            <div class="scenario-head-row">${scenarioHeading}${consoleLink}</div>
            ${r.notes ? `<span class="row-note">${escapeHtml(r.notes)}</span>` : ""}
          </td>
          <td><span class="${pillCls}">${escapeHtml(displayStackLabel(r))}</span></td>
          <td class="is-num">${yieldCell}</td>
          <td class="is-num ${fpCls}">${escapeHtml(formatNumber(r.false_positive_abort_rate_pct, 1))}%</td>
          <td class="is-num ${violCls}">${escapeHtml(r.invariant_violations)}</td>
          <td class="is-num">${escapeHtml(formatNumber(r.dv_overhead_ms, 3))}</td>
          <td class="is-num">${latCell}</td>
          <td><span class="origin-tag">${escapeHtml(r.data_origin)}</span><div><span class="${samplePillCls}">${escapeHtml(r.num_seeds !== null ? `${r.num_seeds} seed${r.num_seeds === 1 ? "" : "s"}` : "seed n/a")}</span></div></td>
        </tr>
      `;
    })
    .join("");
  dom.tableBody.innerHTML = html;
}

function bindEvents() {
  if (dom.tableBody) {
    dom.tableBody.addEventListener("click", (ev) => {
      if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      if (ev.target.closest("a, button")) return;
      const sel = window.getSelection ? String(window.getSelection()) : "";
      if (sel.length > 0) return;
      const row = ev.target.closest("tr[data-lab-href]");
      if (!row) return;
      const href = row.getAttribute("data-lab-href");
      if (href) window.location.href = href;
    });
  }

  if (dom.tableHead) {
    dom.tableHead.querySelectorAll(".sort-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.sortKey;
        if (!key) return;
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
        } else {
          state.sortKey = key;
          state.sortDir = key === "usable_yield_pct" ? "desc" : "asc";
        }
        renderTable();
      });
    });
  }

  if (dom.downloadSchemaBtn) {
    dom.downloadSchemaBtn.addEventListener("click", () => {
      if (dom.schemaDownloadStatus) {
        dom.schemaDownloadStatus.className = "copy-status mono is-ok";
        dom.schemaDownloadStatus.textContent = "Downloading bench-v0.1-submission.schema.json...";
      }
    });
  }

  if (dom.copyCliBtn && dom.cliSnippet) {
    dom.copyCliBtn.addEventListener("click", async () => {
      const snippet = dom.cliSnippet.textContent || "";
      const copied = window.SovreltShell?.copyText
        ? await window.SovreltShell.copyText(snippet)
        : await fallbackCopyText(snippet);
      if (!dom.copyCliStatus) return;
      if (copied) {
        dom.copyCliStatus.className = "copy-status mono is-ok";
        dom.copyCliStatus.textContent = "Copied CLI validation snippet to clipboard.";
      } else {
        dom.copyCliStatus.className = "copy-status mono is-err";
        dom.copyCliStatus.textContent = "Clipboard unavailable — select and copy manually.";
      }
    });
  }
}

async function init() {
  bindEvents();
  try {
    const res = await fetch(BENCH_DATA_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${BENCH_DATA_URL}`);
    const data = await res.json();
    state.raw = data;
    state.rows = flattenRows(data);
    renderSummary(data);
    renderChips(data);
    renderTable();
  } catch (err) {
    if (dom.tableBody) {
      dom.tableBody.innerHTML = `<tr><td colspan="8" class="bench-empty">Failed to load benchmark data: ${escapeHtml(err.message || err)}</td></tr>`;
    }
    if (dom.statHashNote) {
      dom.statHashNote.textContent = `Error: ${err.message || err}`;
    }
  }
}

init();
