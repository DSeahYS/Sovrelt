import {
  createParser,
  createStreamingParser,
  dataSources,
  mergeStatements,
} from "../vendor/openui/openui-core.mjs";
import {
  BRIEF_INTENTS,
  BRIEF_LIMITS,
  INTENT_META,
  parseLabSnapshot,
  serializeSnapshotForPrompt,
  sovreltLibrary,
} from "./library.js";
import { buildSamplePatch, compileOfflineBrief } from "./offline-compiler.js";
import { renderBriefTree } from "./dom-renderer.js";

const SCHEMA = sovreltLibrary.toJSONSchema();

function prefersReducedMotion() {
  return Boolean(
    typeof window !== "undefined" &&
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function formatValidationErrors(result) {
  const lines = [];
  const meta = result?.meta ?? {};
  if (Array.isArray(meta.errors)) {
    for (const err of meta.errors) {
      const where = err.statementId ? `statement "${err.statementId}"` : "program";
      const path = err.path ? ` (${err.path})` : "";
      lines.push(`[${err.code}] ${where}${path}: ${err.message}`);
    }
  }
  if (Array.isArray(meta.orphaned) && meta.orphaned.length > 0) {
    lines.push(`Orphaned statements not reachable from root: ${meta.orphaned.join(", ")}`);
  }
  if (Array.isArray(meta.unresolved) && meta.unresolved.length > 0) {
    lines.push(`Unresolved identifiers: ${meta.unresolved.join(", ")}`);
  }
  return lines;
}

function formatSourcesSummary(sources, renderInfo) {
  const parts = [];
  const componentIds = sources?.components ? Object.keys(sources.components) : [];
  parts.push(`Components rendered: ${componentIds.length} (${renderInfo.renderedNodes} DOM nodes)`);
  if (renderInfo.metricsBound.length > 0) {
    parts.push(`Host-bound MetricKeys: ${renderInfo.metricsBound.join(", ")}`);
  }
  if (renderInfo.kktProbes.length > 0) {
    const summary = renderInfo.kktProbes
      .map((p) => `${p.decision} ${p.dvSafe.map((n) => Number(n).toFixed(3)).join(",")}`)
      .join(" | ");
    parts.push(`KKT gate probe(s): ${summary}`);
  }
  if (componentIds.length > 0) {
    parts.push(`AST statement IDs: ${componentIds.slice(0, 12).join(", ")}${componentIds.length > 12 ? "..." : ""}`);
  }
  return parts;
}

export function renderBrief(mountEl, openUiSource, rawSnapshot, options = {}) {
  const snapshot = parseLabSnapshot(rawSnapshot, options.deps ?? {});
  const parser = createParser(SCHEMA);
  const result = parser.parse(String(openUiSource ?? ""));
  const sources = dataSources(result);
  const renderInfo =
    mountEl && typeof mountEl.replaceChildren === "function"
      ? renderBriefTree(mountEl, result.root, snapshot, {
          provenance: options.provenance ?? "offline",
          onAction: options.onAction,
        })
      : { renderedNodes: 0, warnings: [], kktProbes: [], metricsBound: [] };
  return {
    result,
    sources,
    snapshot,
    renderedNodes: renderInfo.renderedNodes,
    warnings: renderInfo.warnings,
    kktProbes: renderInfo.kktProbes,
    metricsBound: renderInfo.metricsBound,
  };
}

function chunkSourceByLines(source) {
  const lines = String(source ?? "").split("\n");
  const chunks = [];
  for (let i = 0; i < lines.length; i += 1) {
    const suffix = i < lines.length - 1 ? "\n" : "";
    const line = lines[i];
    if (line.length <= 72) {
      chunks.push(line + suffix);
    } else {
      for (let pos = 0; pos < line.length; pos += 48) {
        chunks.push(line.slice(pos, pos + 48) + (pos + 48 >= line.length ? suffix : ""));
      }
    }
  }
  return chunks;
}

export function mountAssuranceBrief(mountEl, bridge) {
  if (!mountEl) return null;

  const deps = {
    proofLayers: bridge?.proofLayers,
    standards: bridge?.standards,
    solveKkt: bridge?.solveKkt,
  };

  let runState = { status: "idle", detail: "Ready", progressPct: 0 };
  let activeIntent = "active_fault";
  let provenance = "offline";
  let currentSource = "";
  let cleanResetSource = "";
  let lastResult = null;
  let lastRenderInfo = { renderedNodes: 0, warnings: [], kktProbes: [], metricsBound: [] };
  let lastSources = null;
  let activeAbort = null;
  let progressTimer = null;
  let rafId = null;
  let pendingRender = null;
  let userPinnedSource = false;

  const shell = makeEl("div", "brief-workbench");

  const topBar = makeEl("div", "brief-topbar");
  const topLeft = makeEl("div", "brief-topbar-title");
  topLeft.appendChild(
    makeEl("span", "brief-eyebrow", "OPENUI LANG // HOST-BOUND SYNTHESIS")
  );
  topLeft.appendChild(
    makeEl("p", "brief-topbar-desc", "Declarative briefs compiled deterministically offline or streamed via an optional Edge gateway. Every metric and KKT clamp stays host-owned.")
  );
  const statusPill = makeEl("span", "decision-pill mono is-neutral", "IDLE");
  topBar.appendChild(topLeft);
  topBar.appendChild(statusPill);
  shell.appendChild(topBar);

  const intentGroup = makeEl("div", "brief-intent-row");
  intentGroup.setAttribute("role", "group");
  intentGroup.setAttribute("aria-label", "Assurance brief intents");
  const intentButtons = new Map();
  for (const intent of BRIEF_INTENTS) {
    const meta = INTENT_META[intent];
    const btn = makeEl("button", "brief-intent-btn", meta.label);
    btn.type = "button";
    btn.title = meta.description;
    btn.setAttribute("data-brief-intent", intent);
    btn.setAttribute("aria-pressed", intent === activeIntent ? "true" : "false");
    if (intent === activeIntent) btn.classList.add("is-active");
    intentButtons.set(intent, btn);
    intentGroup.appendChild(btn);
  }
  shell.appendChild(intentGroup);

  const promptSection = makeEl("div", "brief-prompt-band");
  const promptHeader = makeEl("div", "brief-field-head");
  const promptLabel = makeEl("label", "brief-field-label", "Custom prompt (optional, uses /api/openui-brief when configured)");
  promptLabel.setAttribute("for", "briefPromptInput");
  const promptCount = makeEl("span", "brief-field-meta", `0 / ${BRIEF_LIMITS.MAX_PROMPT_LEN}`);
  promptHeader.appendChild(promptLabel);
  promptHeader.appendChild(promptCount);

  const promptInput = document.createElement("textarea");
  promptInput.id = "briefPromptInput";
  promptInput.className = "brief-textarea";
  promptInput.rows = 2;
  promptInput.maxLength = BRIEF_LIMITS.MAX_PROMPT_LEN;
  promptInput.placeholder = "Ask for an underwriter brief, fault analysis, or a KKT vector proposal...";

  const promptFeedback = makeEl("div", "brief-inline-notice");
  promptFeedback.setAttribute("aria-live", "polite");
  promptFeedback.hidden = true;

  const promptActions = makeEl("div", "brief-prompt-actions");
  const generateBtn = makeEl("button", "brief-btn-primary", "Generate Brief");
  generateBtn.type = "button";
  const stopBtn = makeEl("button", "brief-btn-secondary", "Stop");
  stopBtn.type = "button";
  stopBtn.hidden = true;
  promptActions.appendChild(generateBtn);
  promptActions.appendChild(stopBtn);

  promptSection.appendChild(promptHeader);
  promptSection.appendChild(promptInput);
  promptSection.appendChild(promptFeedback);
  promptSection.appendChild(promptActions);
  shell.appendChild(promptSection);

  const progressBand = makeEl("div", "brief-progress-band");
  progressBand.hidden = true;
  progressBand.setAttribute("role", "status");
  const progressLabel = makeEl("span", "brief-progress-label", "Synthesizing OpenUI Lang stream...");
  const progressTrack = makeEl("div", "brief-progress-track");
  const progressFill = makeEl("div", "brief-progress-fill");
  progressTrack.appendChild(progressFill);
  progressBand.appendChild(progressLabel);
  progressBand.appendChild(progressTrack);
  shell.appendChild(progressBand);

  const outputSlot = makeEl("div", "brief-output-slot");
  outputSlot.setAttribute("aria-live", "polite");
  shell.appendChild(outputSlot);

  const drawer = document.createElement("details");
  drawer.className = "brief-source-drawer";
  const drawerSummary = makeEl("summary", "brief-source-summary", "Inspect / Edit OpenUI Lang Source");
  drawer.appendChild(drawerSummary);

  const drawerBody = makeEl("div", "brief-source-body");
  const sourceLabel = makeEl("label", "brief-field-label", "OpenUI Lang program");
  sourceLabel.setAttribute("for", "briefSourceEditor");
  const sourceEditor = document.createElement("textarea");
  sourceEditor.id = "briefSourceEditor";
  sourceEditor.className = "brief-textarea is-mono";
  sourceEditor.rows = 9;
  sourceEditor.spellcheck = false;

  const sourceErrors = makeEl("div", "brief-error-list");
  sourceErrors.setAttribute("role", "alert");
  sourceErrors.hidden = true;

  const drawerControls = makeEl("div", "brief-drawer-controls");
  const applySourceBtn = makeEl("button", "brief-btn-secondary", "Apply Source");
  applySourceBtn.type = "button";
  const patchBtn = makeEl("button", "brief-btn-secondary", "Merge Sample Patch");
  patchBtn.type = "button";
  const resetBtn = makeEl("button", "brief-btn-secondary", "Reset");
  resetBtn.type = "button";
  const exportBtn = makeEl("button", "brief-btn-secondary", "Export Brief Receipt (.json)");
  exportBtn.type = "button";
  drawerControls.appendChild(applySourceBtn);
  drawerControls.appendChild(patchBtn);
  drawerControls.appendChild(resetBtn);
  drawerControls.appendChild(exportBtn);

  const receiptStatus = makeEl("span", "brief-field-meta");
  receiptStatus.setAttribute("aria-live", "polite");

  const provSummaryBox = makeEl("div", "brief-provenance-summary");

  drawerBody.appendChild(sourceLabel);
  drawerBody.appendChild(sourceEditor);
  drawerBody.appendChild(sourceErrors);
  drawerBody.appendChild(drawerControls);
  drawerBody.appendChild(receiptStatus);
  drawerBody.appendChild(provSummaryBox);
  drawer.appendChild(drawerBody);
  shell.appendChild(drawer);

  mountEl.replaceChildren(shell);

  function setRunState(next) {
    runState = next;
    const isBusy = next.status === "loading_slow" || next.status === "streaming";
    stopBtn.hidden = !isBusy;
    generateBtn.disabled = isBusy;
    if (next.status === "idle") {
      statusPill.className = "decision-pill mono is-neutral";
      statusPill.textContent = "IDLE";
    } else if (next.status === "loading_slow") {
      statusPill.className = "decision-pill mono is-warning";
      statusPill.textContent = "WAITING (>400MS)";
    } else if (next.status === "streaming") {
      statusPill.className = "decision-pill mono is-nominal";
      statusPill.textContent = "STREAMING";
    } else if (next.status === "ready") {
      statusPill.className = "decision-pill mono is-nominal";
      statusPill.textContent = "READY";
    } else {
      statusPill.className = "decision-pill mono is-violation";
      statusPill.textContent = "ERROR";
    }
    if (next.status === "loading_slow" || (next.status === "streaming" && next.progressPct > 0 && next.progressPct < 100)) {
      progressBand.hidden = false;
      progressLabel.textContent = next.detail;
      progressFill.style.width = `${Math.max(8, Math.min(100, next.progressPct))}%`;
    } else {
      progressBand.hidden = true;
    }
  }

  function showPromptNotice(message, tone = "warning") {
    if (!message) {
      promptFeedback.hidden = true;
      promptFeedback.textContent = "";
      return;
    }
    promptFeedback.hidden = false;
    promptFeedback.className = `brief-inline-notice ${tone === "error" ? "is-violation" : "is-warning"}`;
    promptFeedback.textContent = message;
  }

  function clearProgressTimer() {
    if (progressTimer !== null) {
      window.clearTimeout(progressTimer);
      progressTimer = null;
    }
  }

  function cancelActiveRun() {
    clearProgressTimer();
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    pendingRender = null;
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  }

  function syncDiagnostics(result, renderInfo, sources) {
    const errLines = formatValidationErrors(result);
    if (errLines.length > 0) {
      sourceErrors.hidden = false;
      const frag = document.createDocumentFragment();
      for (const line of errLines) {
        frag.appendChild(makeEl("div", "brief-error-line", line));
      }
      sourceErrors.replaceChildren(frag);
    } else {
      sourceErrors.hidden = true;
      sourceErrors.replaceChildren();
    }

    const summaryFrag = document.createDocumentFragment();
    summaryFrag.appendChild(makeEl("span", "brief-field-label", "Provenance Summary (dataSources)"));
    for (const line of formatSourcesSummary(sources, renderInfo)) {
      summaryFrag.appendChild(makeEl("div", "brief-provenance-line", line));
    }
    if (renderInfo.warnings.length > 0) {
      for (const w of renderInfo.warnings) {
        summaryFrag.appendChild(makeEl("div", "brief-provenance-line is-warning", `Lint: ${w}`));
      }
    }
    provSummaryBox.replaceChildren(summaryFrag);
  }

  function flushPendingRender() {
    rafId = null;
    if (!pendingRender) return;
    const { result, snapshot, provMode } = pendingRender;
    pendingRender = null;
    const sources = dataSources(result);
    const info = renderBriefTree(outputSlot, result.root, snapshot, {
      provenance: provMode,
      onAction: bridge?.onAction,
    });
    lastResult = result;
    lastSources = sources;
    lastRenderInfo = info;
    syncDiagnostics(result, info, sources);
  }

  function scheduleRender(result, snapshot, provMode, immediate = false) {
    pendingRender = { result, snapshot, provMode };
    if (immediate) {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      flushPendingRender();
      return;
    }
    if (rafId === null) {
      rafId = window.requestAnimationFrame(flushPendingRender);
    }
  }

  function getSnapshot() {
    const raw = typeof bridge?.getSnapshotInput === "function" ? bridge.getSnapshotInput() : {};
    return parseLabSnapshot(raw, deps);
  }

  function updateIntentButtons() {
    for (const [intent, btn] of intentButtons.entries()) {
      const active = intent === activeIntent;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    }
  }

  function applySourceImmediate(source, provMode, saveAsClean = false) {
    currentSource = String(source ?? "");
    if (saveAsClean) cleanResetSource = currentSource;
    sourceEditor.value = currentSource;
    provenance = provMode;
    const snapshot = getSnapshot();
    const parser = createParser(SCHEMA);
    const result = parser.parse(currentSource);
    scheduleRender(result, snapshot, provMode, true);
    setRunState({ status: "ready", detail: "Ready", progressPct: 100 });
  }

  function runOfflineStream(intent, fallbackReason = "") {
    cancelActiveRun();
    activeIntent = intent;
    updateIntentButtons();
    userPinnedSource = false;
    provenance = "offline";
    showPromptNotice(fallbackReason || "", "warning");

    const snapshot = getSnapshot();
    const fullSource = compileOfflineBrief(intent, snapshot);
    cleanResetSource = fullSource;
    currentSource = fullSource;
    sourceEditor.value = fullSource;

    if (prefersReducedMotion()) {
      const parser = createParser(SCHEMA);
      const result = parser.parse(fullSource);
      scheduleRender(result, snapshot, "offline", true);
      setRunState({ status: "ready", detail: "Ready", progressPct: 100 });
      return;
    }

    const controller = new AbortController();
    activeAbort = controller;
    const chunks = chunkSourceByLines(fullSource);
    const streamParser = createStreamingParser(SCHEMA);
    let idx = 0;

    setRunState({
      status: "streaming",
      detail: `Streaming local brief (0/${chunks.length})`,
      progressPct: 10,
    });

    const step = () => {
      if (controller.signal.aborted) return;
      const chunk = chunks[idx];
      idx += 1;
      const complete = idx >= chunks.length;
      const result = streamParser.push(chunk, complete);
      scheduleRender(result, snapshot, "offline", complete);
      const pct = Math.round((idx / chunks.length) * 100);
      if (complete) {
        activeAbort = null;
        setRunState({ status: "ready", detail: "Ready", progressPct: 100 });
        return;
      }
      setRunState({
        status: "streaming",
        detail: `Streaming local brief (${idx}/${chunks.length})`,
        progressPct: pct,
      });
      window.setTimeout(step, 18);
    };
    window.setTimeout(step, 0);
  }

  async function runLivePrompt(rawPrompt) {
    const prompt = rawPrompt.trim();
    if (!prompt) {
      runOfflineStream(activeIntent, "");
      return;
    }
    if (prompt.length > BRIEF_LIMITS.MAX_PROMPT_LEN) {
      showPromptNotice(
        `Prompt exceeds ${BRIEF_LIMITS.MAX_PROMPT_LEN} characters (${prompt.length} entered). Shorten before generating.`,
        "error"
      );
      return;
    }

    cancelActiveRun();
    showPromptNotice("", "warning");
    userPinnedSource = true;

    const controller = new AbortController();
    activeAbort = controller;
    const snapshot = getSnapshot();
    const timeoutId = window.setTimeout(() => controller.abort("timeout"), BRIEF_LIMITS.STREAM_TIMEOUT_MS);

    progressTimer = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        setRunState({
          status: "loading_slow",
          detail: "Waiting for /api/openui-brief stream (>400 ms)...",
          progressPct: 24,
        });
      }
    }, BRIEF_LIMITS.PROGRESS_THRESHOLD_MS);

    setRunState({
      status: "streaming",
      detail: "Requesting /api/openui-brief...",
      progressPct: 10,
    });

    try {
      const response = await fetch("/api/openui-brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: activeIntent,
          prompt,
          contextSnapshot: serializeSnapshotForPrompt(snapshot),
        }),
        signal: controller.signal,
      });

      clearProgressTimer();

      if (!response.ok) {
        let reason = `Live AI endpoint returned HTTP ${response.status}.`;
        try {
          const payload = await response.json();
          if (payload?.error) reason = `${payload.error} (HTTP ${response.status}).`;
        } catch {
          // Ignore non-JSON error bodies.
        }
        runOfflineStream(
          activeIntent,
          `${reason} Showing deterministic local brief from the verified snapshot.`
        );
        return;
      }

      if (!response.body || typeof response.body.getReader !== "function") {
        runOfflineStream(
          activeIntent,
          "Live AI stream body unavailable in this browser. Showing deterministic local brief."
        );
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const streamParser = createStreamingParser(SCHEMA);
      let sseBuffer = "";
      let accumulated = "";
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > BRIEF_LIMITS.MAX_STREAM_BYTES) {
          controller.abort("max_bytes");
          throw new Error(`Stream exceeded ${BRIEF_LIMITS.MAX_STREAM_BYTES} byte limit.`);
        }
        sseBuffer += decoder.decode(value, { stream: true });
        const parts = sseBuffer.split("\n\n");
        sseBuffer = parts.pop() ?? "";
        for (const frame of parts) {
          const dataLine = frame
            .split("\n")
            .find((line) => line.startsWith("data:"));
          if (!dataLine) continue;
          const payloadText = dataLine.slice(5).trim();
          if (payloadText === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payloadText);
            if (typeof parsed.delta === "string" && parsed.delta.length > 0) {
              accumulated += parsed.delta;
              currentSource = accumulated;
              sourceEditor.value = accumulated;
              provenance = "ai_untrusted";
              const res = streamParser.push(parsed.delta, false);
              scheduleRender(res, snapshot, "ai_untrusted", false);
              setRunState({
                status: "streaming",
                detail: `Streaming AI brief (${totalBytes} B / ${BRIEF_LIMITS.MAX_STREAM_BYTES} B max)`,
                progressPct: Math.min(95, Math.round((totalBytes / BRIEF_LIMITS.MAX_STREAM_BYTES) * 100) + 15),
              });
            }
          } catch {
            // Skip malformed SSE frame without aborting valid stream data.
          }
        }
      }

      if (!accumulated.trim()) {
        runOfflineStream(
          activeIntent,
          "Live AI stream returned no OpenUI Lang statements. Showing deterministic local brief."
        );
        return;
      }

      const finalResult = streamParser.getResult(true);
      scheduleRender(finalResult, snapshot, "ai_untrusted", true);
      setRunState({ status: "ready", detail: "Ready", progressPct: 100 });
    } catch (err) {
      clearProgressTimer();
      if (controller.signal.aborted && controller.signal.reason === "user") {
        setRunState({ status: "ready", detail: "Stopped", progressPct: 100 });
        showPromptNotice("Stream stopped by user. Partial source retained in the editor.", "warning");
        return;
      }
      const message =
        controller.signal.reason === "timeout"
          ? `Live AI request timed out after ${BRIEF_LIMITS.STREAM_TIMEOUT_MS / 1000}s.`
          : `Live AI endpoint unavailable (${err?.message ?? err}).`;
      runOfflineStream(
        activeIntent,
        `${message} Showing deterministic local brief from the verified snapshot.`
      );
    } finally {
      window.clearTimeout(timeoutId);
      clearProgressTimer();
      if (activeAbort === controller) activeAbort = null;
    }
  }

  async function exportReceipt() {
    if (typeof bridge?.canonicalStringify !== "function" || typeof bridge?.computeSha256Hex !== "function") {
      receiptStatus.textContent = "SHA-256 helper unavailable on this host.";
      return;
    }
    const sourceHash = await bridge.computeSha256Hex(currentSource);
    const payload = {
      schema: "sovrelt-openui-brief-v1",
      exported_at_utc: new Date().toISOString(),
      intent: activeIntent,
      provenance_mode: provenance,
      openui_source: currentSource,
      openui_source_sha256: sourceHash,
      metrics_bound: lastRenderInfo.metricsBound,
      validation_errors: lastResult?.meta?.errors ?? [],
      claim_lint_warnings: lastRenderInfo.warnings,
      kkt_probes: lastRenderInfo.kktProbes,
    };
    const canonical = bridge.canonicalStringify(payload);
    const digest = await bridge.computeSha256Hex(canonical);
    if (!digest) {
      receiptStatus.textContent = "Web Crypto SHA-256 unavailable (requires HTTPS or localhost).";
      return;
    }
    const receipt = {
      canonical_encoding: "ecmascript-json-sorted-keys-compact",
      payload_sha256: digest,
      payload,
    };
    const blob = new Blob([JSON.stringify(receipt, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `sovrelt-openui-brief-${activeIntent}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    receiptStatus.textContent = `Exported brief receipt (sha256:${digest.slice(0, 12)}..)`;
  }

  for (const [intent, btn] of intentButtons.entries()) {
    btn.addEventListener("click", () => {
      runOfflineStream(intent, "");
    });
  }

  promptInput.addEventListener("input", () => {
    promptCount.textContent = `${promptInput.value.length} / ${BRIEF_LIMITS.MAX_PROMPT_LEN}`;
    if (!promptFeedback.hidden && promptFeedback.classList.contains("is-violation")) {
      showPromptNotice("", "warning");
    }
  });

  generateBtn.addEventListener("click", () => {
    runLivePrompt(promptInput.value);
  });

  stopBtn.addEventListener("click", () => {
    if (activeAbort) activeAbort.abort("user");
    clearProgressTimer();
    setRunState({ status: "ready", detail: "Stopped", progressPct: 100 });
  });

  applySourceBtn.addEventListener("click", () => {
    cancelActiveRun();
    userPinnedSource = true;
    applySourceImmediate(sourceEditor.value, "user_edited", false);
    showPromptNotice("Applied edited OpenUI Lang source through host validator.", "warning");
  });

  patchBtn.addEventListener("click", () => {
    cancelActiveRun();
    const patch = buildSamplePatch(activeIntent);
    const merged = mergeStatements(sourceEditor.value || currentSource, patch);
    userPinnedSource = true;
    applySourceImmediate(merged, "user_edited", false);
    showPromptNotice("Merged sample patch via mergeStatements(). Use Reset to restore clean snapshot.", "warning");
  });

  resetBtn.addEventListener("click", () => {
    cancelActiveRun();
    userPinnedSource = false;
    const base = cleanResetSource || compileOfflineBrief(activeIntent, getSnapshot());
    applySourceImmediate(base, "offline", true);
    showPromptNotice("", "warning");
  });

  exportBtn.addEventListener("click", () => {
    exportReceipt().catch((err) => {
      receiptStatus.textContent = `Export failed: ${err?.message ?? err}`;
    });
  });

  // Render initial deterministic brief synchronously on mount.
  applySourceImmediate(compileOfflineBrief(activeIntent, getSnapshot()), "offline", true);

  return {
    refresh() {
      if (userPinnedSource || activeAbort) return;
      const snapshot = getSnapshot();
      const updated = compileOfflineBrief(activeIntent, snapshot);
      applySourceImmediate(updated, "offline", true);
    },
    destroy() {
      cancelActiveRun();
      mountEl.replaceChildren();
    },
    getState() {
      return {
        ...runState,
        intent: activeIntent,
        provenance,
        validationErrorCount: lastResult?.meta?.errors?.length ?? 0,
        hasSources: Boolean(lastSources),
      };
    },
  };
}
