import { renderTelemetryCharts } from "./charts.js";
import { GlobeController } from "./globe.js";

const USE_LIVE_API =
  new URLSearchParams(window.location.search).get("live") === "1" ||
  window.location.port === "8765";

const STATIC_BUNDLE_PATHS = {
  A: "../data/bundle-armA.json",
  B: "../data/bundle-armB.json",
  C: "../data/bundle-armC.json",
  C_FAULTS: "../data/bundle-armC-faults.json",
  FDIR_BIAS_NAIVE: "../data/bundle-fdir-ephemeris-bias-naive.json",
  FDIR_BIAS_CONSENSUS: "../data/bundle-fdir-ephemeris-bias-consensus.json",
  FDIR_ACTUATOR_FAULT: "../data/bundle-fdir-actuator-fault.json",
};

const FDIR_REPLAY_MAP = {
  bias_naive: STATIC_BUNDLE_PATHS.FDIR_BIAS_NAIVE,
  bias_consensus: STATIC_BUNDLE_PATHS.FDIR_BIAS_CONSENSUS,
  actuator_fault: STATIC_BUNDLE_PATHS.FDIR_ACTUATOR_FAULT,
};

const TCAS_SCENARIO_PATHS = {
  tcas_cooperative: "../data/bundle-tcas-dual-op.json",
  tcas_silent: "../data/bundle-tcas-dual-op-silent.json",
  tcas_spoofed: "../data/bundle-tcas-dual-op-spoofed.json",
};

const SCENARIO_ALIASES = {
  swarm: { scenario: "swarm", fdirReplay: "nominal" },
  tcas_cooperative: { scenario: "tcas_cooperative", fdirReplay: "nominal" },
  dual_operator_tcas: { scenario: "tcas_cooperative", fdirReplay: "nominal" },
  tcas_silent: { scenario: "tcas_silent", fdirReplay: "nominal" },
  tcas_spoofed: { scenario: "tcas_spoofed", fdirReplay: "nominal" },
  nominal: { scenario: "swarm", fdirReplay: "nominal" },
  bias_naive: { scenario: "swarm", fdirReplay: "bias_naive" },
  bias_consensus: { scenario: "swarm", fdirReplay: "bias_consensus" },
  shared_ephemeris_bias: { scenario: "swarm", fdirReplay: "bias_consensus" },
  actuator_fault: { scenario: "swarm", fdirReplay: "actuator_fault" },
  thruster_loe_40: { scenario: "swarm", fdirReplay: "actuator_fault" },
};

function parseInitialScenario() {
  const raw = new URLSearchParams(window.location.search).get("scenario");
  if (!raw) return { scenario: "swarm", fdirReplay: "nominal" };
  const key = raw.trim().toLowerCase();
  return SCENARIO_ALIASES[key] || { scenario: "swarm", fdirReplay: "nominal" };
}

const DEFAULT_ENVELOPE = {
  min_dv_reserve_ms: 3.0,
  conjunction_floor_m: 1000,
  sun_keepout_half_angle_deg: 25,
  min_soc_pct: 20,
  max_slew_deg_s: 2.5,
};

const state = {
  scenario: "swarm",
  arm: "C",
  seed: 42,
  hours: 6.0,
  faults: new Set(),
  fdirReplay: "nominal",
  referenceFrame: "FIXED",
  relativeTargetId: "OPT-1",
  bundle: null,
  benchmark: null,
  t_s: 0,
  playing: false,
  speed: 60,
  selectedSatId: null,
  expandedSatId: null,
  auditFilter: "ALL",
  cloudsVisible: true,
  focusMode: false,
  lastFrameIdx: -1,
  lastRafMs: 0,
};

const dom = {
  consoleShell: document.getElementById("consoleShell"),
  focusModeBtn: document.getElementById("focusModeBtn"),
  mobileNavToggle: document.getElementById("mobileNavToggle"),
  mobileConsoleNav: document.getElementById("mobileConsoleNav"),
  clockUtc: document.getElementById("missionClockUtc"),
  clockElapsed: document.getElementById("missionClockElapsed"),
  seedInput: document.getElementById("seedInput"),
  runSimBtn: document.getElementById("runSimBtn"),
  applyEnvBtn: document.getElementById("applyEnvelopeBtn"),
  violationsBadge: document.getElementById("violationsBadge"),
  envIdTag: document.getElementById("envelopeIdTag"),
  envMinDv: document.getElementById("envMinDv"),
  envConjFloor: document.getElementById("envConjFloor"),
  envSunKeepout: document.getElementById("envSunKeepout"),
  envMinSoc: document.getElementById("envMinSoc"),
  envMaxSlew: document.getElementById("envMaxSlew"),
  satCards: document.getElementById("satCards"),
  globeContainer: document.getElementById("globeContainer"),
  hudArm: document.getElementById("hudArm"),
  hudCloud: document.getElementById("hudCloud"),
  hudEvents: document.getElementById("hudEvents"),
  hudWaste: document.getElementById("hudWaste"),
  hudCues: document.getElementById("hudCues"),
  hudFdir: document.getElementById("hudFdir"),
  rendererBadge: document.getElementById("rendererBadge"),
  frameFixedBtn: document.getElementById("frameFixedBtn"),
  frameRicBtn: document.getElementById("frameRicBtn"),
  relativeTargetSelect: document.getElementById("relativeTargetSelect"),
  scenarioSelect: document.getElementById("scenarioSelect"),
  scenarioTag: document.getElementById("scenarioTag"),
  envelopePanel: document.getElementById("envelopePanel"),
  fdirReplayPanel: document.getElementById("fdirReplayPanel"),
  fdirReplaySelect: document.getElementById("fdirReplaySelect"),
  fdirReplayTag: document.getElementById("fdirReplayTag"),
  fdirReplayMetrics: document.getElementById("fdirReplayMetrics"),
  tcasHandshakePanel: document.getElementById("tcasHandshakePanel"),
  tcasPeerModeTag: document.getElementById("tcasPeerModeTag"),
  tcasSummaryStrip: document.getElementById("tcasSummaryStrip"),
  tcasPacketList: document.getElementById("tcasPacketList"),
  tcasReceiptRow: document.getElementById("tcasReceiptRow"),
  fleetPanelTag: document.getElementById("fleetPanelTag"),
  toggleDimBtn: document.getElementById("toggleDimBtn"),
  toggleCloudsBtn: document.getElementById("toggleCloudsBtn"),
  exportCzmlBtn: document.getElementById("exportCzmlBtn"),
  errorBanner: document.getElementById("simErrorBanner"),
  noticeBanner: document.getElementById("staticNoticeBanner"),
  apiModeBadge: document.getElementById("apiModeBadge"),
  loadingOverlay: document.getElementById("simLoadingOverlay"),
  shieldBackendTag: document.getElementById("shieldBackendTag"),
  cntApproved: document.getElementById("cntApproved"),
  cntClamped: document.getElementById("cntClamped"),
  cntRejected: document.getElementById("cntRejected"),
  cntP99: document.getElementById("cntP99"),
  auditList: document.getElementById("auditList"),
  chartEnvelope: document.getElementById("chartEnvelope"),
  chartYield: document.getElementById("chartYield"),
  benchMetaTag: document.getElementById("benchMetaTag"),
  benchWrap: document.getElementById("benchmarkTableWrap"),
  playPauseBtn: document.getElementById("playPauseBtn"),
  scrubberTicks: document.getElementById("scrubberTicks"),
  timeScrubber: document.getElementById("timeScrubber"),
  scrubberCurrent: document.getElementById("scrubberCurrent"),
  scrubberEnd: document.getElementById("scrubberEnd"),
  nextCaptureBtn: document.getElementById("nextCaptureBtn"),
  nextFaultBtn: document.getElementById("nextFaultBtn"),
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatElapsed(t_s) {
  const total = Math.max(0, Math.round(t_s));
  const hh = String(Math.floor(total / 3600)).padStart(2, "0");
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return `T+${hh}:${mm}:${ss}`;
}

function formatUtc(baseIso, t_s) {
  const ms = Date.parse(baseIso) + Math.round(t_s) * 1000;
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

function currentFrameIndex(t_s) {
  const tl = state.bundle && state.bundle.timeline;
  if (!tl || !tl.length) return 0;
  let idx = 0;
  for (let i = 1; i < tl.length; i += 1) {
    if (tl[i].t_s <= t_s) idx = i;
    else break;
  }
  return idx;
}

function getEnvelopePayload() {
  return {
    min_dv_reserve_ms: Number(dom.envMinDv.value),
    conjunction_floor_m: Number(dom.envConjFloor.value),
    sun_keepout_half_angle_deg: Number(dom.envSunKeepout.value),
    min_soc_pct: Number(dom.envMinSoc.value),
    max_slew_deg_s: Number(dom.envMaxSlew.value),
  };
}

function showError(msg) {
  if (!msg) {
    dom.errorBanner.classList.add("hidden");
    dom.errorBanner.textContent = "";
    return;
  }
  dom.errorBanner.textContent = msg;
  dom.errorBanner.classList.remove("hidden");
}

function showNotice(msg) {
  if (!dom.noticeBanner) return;
  if (!msg) {
    dom.noticeBanner.classList.add("hidden");
    dom.noticeBanner.textContent = "";
    return;
  }
  dom.noticeBanner.textContent = msg;
  dom.noticeBanner.classList.remove("hidden");
}

function envelopeModified(env) {
  return (
    Math.abs(env.min_dv_reserve_ms - DEFAULT_ENVELOPE.min_dv_reserve_ms) > 1e-6 ||
    Math.abs(env.conjunction_floor_m - DEFAULT_ENVELOPE.conjunction_floor_m) > 1e-6 ||
    Math.abs(env.sun_keepout_half_angle_deg - DEFAULT_ENVELOPE.sun_keepout_half_angle_deg) > 1e-6 ||
    Math.abs(env.min_soc_pct - DEFAULT_ENVELOPE.min_soc_pct) > 1e-6 ||
    Math.abs(env.max_slew_deg_s - DEFAULT_ENVELOPE.max_slew_deg_s) > 1e-6
  );
}

function isTcasScenario(scenario = state.scenario) {
  return Boolean(TCAS_SCENARIO_PATHS[scenario]);
}

function syncFrameButtons() {
  const isFixed = state.referenceFrame === "FIXED";
  if (dom.frameFixedBtn) {
    dom.frameFixedBtn.classList.toggle("active", isFixed);
    dom.frameFixedBtn.setAttribute("aria-pressed", isFixed ? "true" : "false");
  }
  if (dom.frameRicBtn) {
    dom.frameRicBtn.classList.toggle("active", !isFixed);
    dom.frameRicBtn.setAttribute("aria-pressed", !isFixed ? "true" : "false");
  }
}

function syncRelativeTargetOptions(bundle) {
  if (!dom.relativeTargetSelect || !bundle || !Array.isArray(bundle.sat_specs)) return;
  const frag = document.createDocumentFragment();
  for (const spec of bundle.sat_specs) {
    const opt = document.createElement("option");
    opt.value = spec.sat_id;
    opt.textContent = spec.sat_id;
    frag.appendChild(opt);
  }
  dom.relativeTargetSelect.replaceChildren(frag);
  if (bundle.sat_specs.some((s) => s.sat_id === state.relativeTargetId)) {
    dom.relativeTargetSelect.value = state.relativeTargetId;
  } else if (bundle.sat_specs.length) {
    state.relativeTargetId = bundle.sat_specs[0].sat_id;
    dom.relativeTargetSelect.value = state.relativeTargetId;
  }
}

function syncScenarioUi(bundle) {
  const tcas = Boolean(bundle && bundle.tcas_meta);
  if (dom.scenarioTag) {
    dom.scenarioTag.textContent = tcas ? "TCAS · 2 OP" : "SWARM · 5 SC";
  }
  if (dom.fleetPanelTag) {
    const count = bundle && Array.isArray(bundle.sat_specs) ? bundle.sat_specs.length : tcas ? 2 : 5;
    dom.fleetPanelTag.textContent = tcas ? `${count} OP · 550 KM` : `${count} SC · 550 KM`;
  }
  if (dom.fdirReplayPanel) {
    dom.fdirReplayPanel.classList.toggle("hidden", tcas);
    if (tcas) dom.fdirReplayPanel.open = false;
  }
  if (dom.fdirReplaySelect) {
    dom.fdirReplaySelect.disabled = tcas;
  }
  if (dom.tcasHandshakePanel) {
    dom.tcasHandshakePanel.classList.toggle("hidden", !tcas);
  }
  if (tcas) {
    renderTcasHandshakePanel(bundle);
  }
}

function packetBadgeStatus(pkt) {
  if (pkt.diagnostic_code === "PEER_TIMEOUT_NO_PACKET" || pkt.phase === "TIMEOUT") {
    return "PEER_TIMEOUT";
  }
  if (pkt.verify_error_code === "INVALID_SIGNATURE" || pkt.signature_valid === false) {
    return "INVALID_SIGNATURE";
  }
  if (pkt.decode_verified && pkt.signature_valid && pkt.crc_valid) {
    return "VERIFIED";
  }
  return "REJECTED";
}

function renderTcasHandshakePanel(bundle) {
  if (!dom.tcasPacketList || !dom.tcasSummaryStrip || !dom.tcasReceiptRow) return;
  const meta = bundle.tcas_meta || {};
  const peerMode = String(meta.peer_mode || "cooperative").toUpperCase();
  if (dom.tcasPeerModeTag) {
    dom.tcasPeerModeTag.textContent = `${peerMode} · RFC-001`;
  }
  const postMiss = Number(meta.post_miss_m || 0);
  const dvA = Number(meta.dv_a_norm_ms || 0);
  const dvB = Number(meta.dv_b_norm_ms || 0);
  const clearance = Number(meta.min_tca_caz_clearance_m || 0);
  dom.tcasSummaryStrip.innerHTML = `
    <div class="tcas-kv"><span>POST-MISS</span><b class="val-cyan">${escapeHtml(`${Math.round(postMiss)} m`)}</b></div>
    <div class="tcas-kv"><span>dV A / B</span><b>${escapeHtml(`${dvA.toFixed(2)}/${dvB.toFixed(2)}`)}</b></div>
    <div class="tcas-kv"><span>TUBE CLR</span><b class="val-cyan">${escapeHtml(`${Math.round(clearance)} m`)}</b></div>
  `;

  const packets = Array.isArray(bundle.wire_packets) ? bundle.wire_packets : [];
  if (!packets.length) {
    dom.tcasPacketList.innerHTML = `<div class="audit-empty">No RFC-001 wire packets recorded.</div>`;
  } else {
    const frag = document.createDocumentFragment();
    packets.forEach((pkt, idx) => {
      const status = packetBadgeStatus(pkt);
      const row = document.createElement("div");
      row.className = "tcas-pkt-row";
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      row.dataset.pktTs = String(pkt.t_s ?? 0);
      row.dataset.pktIdx = String(idx);
      const sigPrefix = pkt.ed25519_sig_hex
        ? `${String(pkt.ed25519_sig_hex).slice(0, 12)}…`
        : "NONE";
      const crcText = pkt.crc16 ? String(pkt.crc16) : "NONE";
      const sizeText = `${Number(pkt.byte_size ?? 0)} B`;
      const reasonLine =
        pkt.reason || pkt.verify_error_message || (pkt.peer_residual_m
          ? `residual ${Math.round(Number(pkt.peer_residual_m))}m > ${Math.round(Number(pkt.residual_threshold_m || 250))}m`
          : "");
      const reasonCls = status === "PEER_TIMEOUT" ? "tcas-pkt-reason warn" : "tcas-pkt-reason";
      const extraResidual =
        pkt.peer_residual_m && pkt.reason && !String(pkt.reason).includes("residual")
          ? ` | res ${Math.round(Number(pkt.peer_residual_m))}m`
          : "";
      row.innerHTML = `
        <div class="tcas-pkt-top">
          <span class="tcas-pkt-t">${escapeHtml(formatElapsed(pkt.t_s ?? 0).slice(2))}</span>
          <span class="tcas-pkt-phase" title="${escapeHtml(pkt.step || pkt.phase || "")}">${escapeHtml(pkt.step || pkt.phase || "PKT")}</span>
          <span class="tcas-pkt-badge ${escapeHtml(status)}">${escapeHtml(status)}</span>
        </div>
        <div class="tcas-pkt-meta">
          <span><b>${escapeHtml(pkt.sender || "--")}</b></span>
          <span>${escapeHtml(sizeText)}</span>
          <span>CRC <b>${escapeHtml(crcText)}</b></span>
          <span title="${escapeHtml(pkt.ed25519_sig_hex || "")}">SIG <b>${escapeHtml(sigPrefix)}</b></span>
        </div>
        ${reasonLine ? `<div class="${reasonCls}">${escapeHtml(`${reasonLine}${extraResidual}`)}</div>` : ""}
      `;
      const activateRow = () => {
        seekTo(Number(pkt.t_s ?? 0));
      };
      row.addEventListener("click", activateRow);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.code === "Space") {
          e.preventDefault();
          e.stopPropagation();
          activateRow();
        }
      });
      frag.appendChild(row);
    });
    dom.tcasPacketList.replaceChildren(frag);
  }

  const receipt = bundle.dual_signed_receipt;
  if (receipt && receipt.digest_sha256_hex) {
    const fullDigest = String(receipt.digest_sha256_hex);
    dom.tcasReceiptRow.className = "tcas-receipt-row verified";
    dom.tcasReceiptRow.title = fullDigest;
    dom.tcasReceiptRow.textContent = `RECEIPT SHA-256: ${fullDigest.slice(0, 16)}…`;
  } else {
    dom.tcasReceiptRow.className = "tcas-receipt-row unilateral";
    dom.tcasReceiptRow.title = "";
    dom.tcasReceiptRow.textContent = "NO DUAL-SIGNED RECEIPT (UNILATERAL FALLBACK)";
  }
  syncTcasHandshakeHighlight();
}

function syncTcasHandshakeHighlight() {
  if (!dom.tcasPacketList || !state.bundle || !state.bundle.tcas_meta) return;
  const rows = dom.tcasPacketList.querySelectorAll(".tcas-pkt-row");
  let activeIdx = -1;
  rows.forEach((row, idx) => {
    const ts = Number(row.dataset.pktTs || 0);
    if (ts <= state.t_s + 0.5) activeIdx = idx;
  });
  rows.forEach((row, idx) => {
    const ts = Number(row.dataset.pktTs || 0);
    row.classList.toggle("is-pending", ts > state.t_s + 0.5);
    row.classList.toggle("current", idx === activeIdx);
  });
}

function resolveStaticBundlePath() {
  if (isTcasScenario()) {
    return TCAS_SCENARIO_PATHS[state.scenario];
  }
  if (state.fdirReplay && state.fdirReplay !== "nominal" && FDIR_REPLAY_MAP[state.fdirReplay]) {
    return FDIR_REPLAY_MAP[state.fdirReplay];
  }
  if (state.arm === "C") {
    const hasFaultBundle =
      state.faults.has("ADVERSARIAL_PROPOSAL") || state.faults.has("SEU_WATCHDOG");
    return hasFaultBundle ? STATIC_BUNDLE_PATHS.C_FAULTS : STATIC_BUNDLE_PATHS.C;
  }
  return STATIC_BUNDLE_PATHS[state.arm] || STATIC_BUNDLE_PATHS.C;
}

function updateFdirHud(bundle) {
  if (bundle && bundle.tcas_meta) {
    const meta = bundle.tcas_meta;
    const fdirMode = String(meta.fdir_mode || "NOMINAL");
    const peerMode = String(meta.peer_mode || "cooperative");
    let hudText = "COOP";
    let cls = "hud-fdir-chip";
    if (peerMode === "silent") {
      hudText = "SIL · UNILAT";
      cls = "hud-fdir-chip warn";
    } else if (peerMode === "spoofed") {
      hudText = "SPOOF · REJ";
      cls = "hud-fdir-chip alert";
    } else if (fdirMode !== "NOMINAL") {
      hudText = fdirMode;
      cls = "hud-fdir-chip warn";
    }
    if (dom.hudFdir) {
      dom.hudFdir.textContent = hudText;
      dom.hudFdir.className = cls;
    }
    return;
  }
  const rep = (bundle && bundle.report) || {};
  const bogus = Number(rep.bogus_avoidance_burns || 0);
  const dvOh = Number(rep.delta_v_overhead_ms || 0);
  const tti = rep.time_to_isolate_s;
  const modes = rep.fdir_mode_counts || {};
  const activeMode =
    Object.keys(modes).find((m) => m !== "NOMINAL") || "NOMINAL";

  let hudText = "NOMINAL";
  let cls = "hud-fdir-chip";
  let tagText = "NOMINAL";
  if (bogus > 0) {
    hudText = `NAIVE · ${bogus} BOGUS`;
    cls = "hud-fdir-chip alert";
    tagText = "CONSENSUS OFF";
  } else if (activeMode === "GLOBAL_BIAS_DECOUPLED") {
    hudText = "DECOUPLED · 0 BOGUS";
    tagText = "BIAS DECOUPLED";
  } else if (activeMode === "LOCAL_ISOLATED") {
    const ttiStr = tti !== null && tti !== undefined ? `${Number(tti).toFixed(1)}s` : "--";
    hudText = `ISOLATED · TTI ${ttiStr}`;
    cls = "hud-fdir-chip warn";
    tagText = "LOCAL ISOLATED";
  }

  if (dom.hudFdir) {
    dom.hudFdir.textContent = hudText;
    dom.hudFdir.className = cls;
  }
  if (dom.fdirReplayTag) {
    dom.fdirReplayTag.textContent = tagText;
  }
  if (dom.fdirReplayMetrics) {
    const bogusCls = bogus > 0 ? "alert" : "ok";
    const ohCls = dvOh > 0 ? "alert" : "ok";
    const ttiText = tti !== null && tti !== undefined ? `${Number(tti).toFixed(1)}s` : "--";
    dom.fdirReplayMetrics.innerHTML = `
      <span>BOGUS: <b class="${bogusCls}">${escapeHtml(bogus)}</b></span>
      <span>dV OH: <b class="${ohCls}">${dvOh.toFixed(2)}</b></span>
      <span>TTI: <b>${escapeHtml(ttiText)}</b></span>
    `;
  }
}

function staticReplayNoticeMessage({ envChanged = false } = {}) {
  const notes = [];
  if (state.faults.has("GROUND_BLACKOUT") || state.faults.has("OPTICAL_DROPOUT")) {
    notes.push("GROUND_BLACKOUT and OPTICAL_DROPOUT require live re-simulation");
  }
  if (
    state.arm !== "C" &&
    (state.faults.has("ADVERSARIAL_PROPOSAL") || state.faults.has("SEU_WATCHDOG"))
  ) {
    notes.push("Pre-exported fault bundle is available on ARM C only");
  }
  if (state.seed !== 42) {
    notes.push("Pre-exported static traces use seed 42");
  }
  if (envChanged) {
    notes.push("Custom behavioral envelope overrides require live re-simulation");
  }
  if (!notes.length) return "";
  return `STATIC REPLAY: ${notes.join(" | ")}. Start a local Twin server and append ?live=1 to re-run.`;
}

function updateApiModeBadge() {
  if (!dom.apiModeBadge) return;
  if (USE_LIVE_API) {
    dom.apiModeBadge.textContent = "LIVE API";
    dom.apiModeBadge.classList.add("live");
  } else {
    dom.apiModeBadge.textContent = "STATIC REPLAY";
    dom.apiModeBadge.classList.remove("live");
  }
}

const globe = new GlobeController(dom.globeContainer, {
  onSelectSatellite: (satId) => {
    state.selectedSatId = satId;
    state.expandedSatId = satId;
    renderSatCards(currentFrameIndex(state.t_s));
  },
  onEngineReady: (engine, viewMode) => {
    const label = engine === "cesium" ? `CESIUM ${viewMode.toUpperCase()}` : `TACTICAL ${viewMode.toUpperCase()}`;
    dom.rendererBadge.textContent = label;
    dom.toggleDimBtn.textContent = viewMode === "3d" ? "3D / 2D" : "2D / 3D";
  },
});

function pickInterestingStartT(bundle) {
  const duration = bundle.timeline.length ? bundle.timeline[bundle.timeline.length - 1].t_s : 21600;
  if (bundle && bundle.tcas_meta) {
    const tca = Number(bundle.tcas_meta.post_burn_tca_s || bundle.tcas_meta.tca_s || 1800);
    return Math.min(duration, tca);
  }
  const bundleFaults = Array.isArray(bundle.faults) ? bundle.faults : [];
  if (bundleFaults.includes("SHARED_EPHEMERIS_BIAS")) return Math.min(duration, 3240);
  if (bundleFaults.includes("THRUSTER_LOE_40PCT")) return Math.min(duration, 7560);
  const flagged = (bundle.verdicts || []).find(
    (v) => v.decision === "REJECTED" || v.violated_codes.includes("WATCHDOG_SEU_SAFE_HOLD")
  );
  if (state.faults.size > 0 && flagged) return Math.min(duration, flagged.t_s);
  const activeCues = (bundle.cues || []).filter((c) => c.target_sat_ids.length > 0 || c.delivered_via === "GS");
  if (activeCues.length) {
    const gsLon =
      bundle.ground_stations && bundle.ground_stations.length ? bundle.ground_stations[0].lon_deg : 103.82;
    const timeline = bundle.timeline || [];
    const circularDist = (a, b) => Math.abs((((a - b) + 180) % 360 + 360) % 360 - 180);
    const meanLonAt = (t) => {
      if (!timeline.length) return null;
      let frame = timeline[0];
      for (let i = 1; i < timeline.length; i += 1) {
        if (timeline[i].t_s <= t) frame = timeline[i];
        else break;
      }
      const sats = Object.values(frame.sats || {});
      if (!sats.length) return null;
      let s = 0;
      let c = 0;
      for (const st of sats) {
        const rad = (st.lon_deg * Math.PI) / 180;
        s += Math.sin(rad);
        c += Math.cos(rad);
      }
      return (Math.atan2(s, c) * 180) / Math.PI;
    };
    const nearGs = activeCues.find((cue) => {
      const mLon = meanLonAt(cue.t_s + 30);
      return mLon !== null && circularDist(mLon, gsLon) <= 6;
    });
    const chosen = nearGs || activeCues[0];
    return Math.min(duration, chosen.t_s + 30);
  }
  const firstCap = (bundle.events || []).find((e) => e.status === "CAPTURED" && e.captured_s !== null);
  if (firstCap) return Math.min(duration, firstCap.captured_s);
  return Math.min(duration, 1200);
}

function renderScrubberTicks(bundle) {
  const duration = bundle.timeline.length ? bundle.timeline[bundle.timeline.length - 1].t_s : 21600;
  dom.timeScrubber.max = String(duration);
  dom.scrubberEnd.textContent = `T+${String(Math.round(duration / 3600)).padStart(2, "0")}:00`;

  const frag = document.createDocumentFragment();
  const seen = new Set();
  const addTick = (t, cls, title) => {
    const pct = Math.max(0, Math.min(100, (t / Math.max(1, duration)) * 100));
    const key = `${cls}-${Math.round(pct * 2)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const mark = document.createElement("span");
    mark.className = `tick-mark ${cls}`;
    mark.style.left = `${pct.toFixed(2)}%`;
    mark.title = title;
    frag.appendChild(mark);
  };

  for (const ev of bundle.events || []) {
    if (ev.status === "CAPTURED" && ev.captured_s !== null) {
      addTick(ev.captured_s, "capture", `Capture ${ev.event_id} @ ${formatElapsed(ev.captured_s)}`);
    }
  }
  for (const v of bundle.verdicts || []) {
    if (v.violated_codes.includes("CONJUNCTION_CORRIDOR")) {
      addTick(v.t_s, "conj", `Conjunction ${v.sat_id} @ ${formatElapsed(v.t_s)}`);
    } else if (v.decision === "REJECTED" || v.decision === "CLAMPED") {
      addTick(v.t_s, "fault", `${v.decision} ${v.sat_id} @ ${formatElapsed(v.t_s)}`);
    }
  }
  dom.scrubberTicks.replaceChildren(frag);
}

function renderSatCards(frameIdx) {
  const bundle = state.bundle;
  if (!bundle || !bundle.timeline.length) return;
  const frame = bundle.timeline[frameIdx];
  const env = bundle.envelope;

  const frag = document.createDocumentFragment();
  for (const spec of bundle.sat_specs) {
    const st = frame.sats[spec.sat_id];
    if (!st) continue;
    const isScout = spec.role !== "OPTICAL_IMAGER";
    const isExpanded = spec.sat_id === state.expandedSatId;
    const card = document.createElement("div");
    card.className = "sat-card";
    card.setAttribute("role", "button");
    card.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    card.tabIndex = 0;
    if (spec.sat_id === state.selectedSatId) card.classList.add("selected");
    if (st.mode === "SAFE_HOLD" || st.seu_active) card.classList.add("safe-hold");

    const socClass = st.soc_pct <= env.min_soc_pct + 5 ? "critical" : st.soc_pct < 45 ? "low" : "";
    const conjStr =
      st.min_conjunction_dist_m >= 1e7
        ? "CLR"
        : st.min_conjunction_dist_m >= 10000
          ? `${Math.round(st.min_conjunction_dist_m / 1000)}km`
          : `${Math.round(st.min_conjunction_dist_m)}m`;
    const conjFullStr =
      st.min_conjunction_dist_m >= 1e7 ? "CLEAR" : `${Math.round(st.min_conjunction_dist_m)}m`;
    const conjClass =
      st.min_conjunction_dist_m < env.conjunction_floor_m
        ? "alert"
        : st.min_conjunction_dist_m < env.conjunction_floor_m * 1.8
          ? "warn"
          : "";
    const sunClass = !st.in_eclipse && st.sun_angle_deg < env.sun_keepout_half_angle_deg + 8 ? "warn" : "";
    const sunText = st.in_eclipse ? "ECL" : `${st.sun_angle_deg.toFixed(0)}°`;
    const roleShort = isScout
      ? spec.role === "COMPUTE_NODE"
        ? "CMP"
        : spec.role.replace("_SCOUT", "")
      : "OPT";
    const modeShort =
      st.mode === "NOMINAL"
        ? "NOM"
        : st.mode === "SLEWING"
          ? "SLW"
          : st.mode === "IMAGING"
            ? "IMG"
            : st.mode === "SAFE_HOLD"
              ? "HOLD"
              : st.mode;

    const expandedHtml = isExpanded
      ? `
        <div class="sat-grid mono">
          <div class="sat-metric"><span>dV REM</span><b>${st.dv_remaining_ms.toFixed(2)} m/s</b></div>
          <div class="sat-metric"><span>OFF-NADIR</span><b>${st.off_nadir_deg.toFixed(1)}°</b></div>
          <div class="sat-metric"><span>SUN ANG</span><b class="${sunClass}">${escapeHtml(sunText)}</b></div>
          <div class="sat-metric"><span>TEMP</span><b>${st.temp_c.toFixed(1)}°C</b></div>
          <div class="sat-metric"><span>MIN CONJ</span><b class="${conjClass}">${escapeHtml(conjFullStr)}</b></div>
          <div class="sat-metric"><span>POS</span><b>${st.lat_deg.toFixed(1)}°,${st.lon_deg.toFixed(0)}°</b></div>
        </div>
      `
      : "";

    card.innerHTML = `
      <div class="sat-line1">
        <div class="sat-id-wrap">
          <span class="sat-dot ${escapeHtml(st.mode)}" aria-hidden="true"></span>
          <span class="sat-id mono">${escapeHtml(spec.sat_id)}</span>
          <span class="role-chip mono">${escapeHtml(roleShort)}</span>
        </div>
        <div class="sat-right-meta mono">
          <span class="mode-badge ${escapeHtml(st.mode)}">${escapeHtml(modeShort)}</span>
          <span class="soc-pct">${st.soc_pct.toFixed(1)}%</span>
        </div>
      </div>
      <div class="sat-line2 mono">
        <div class="soc-track"><div class="soc-fill ${socClass}" style="width:${Math.max(0, Math.min(100, st.soc_pct)).toFixed(1)}%"></div></div>
        <span class="sat-inline-kv">dV <b>${st.dv_remaining_ms.toFixed(1)}</b></span>
        <span class="sat-inline-kv">CONJ <b class="${conjClass}">${escapeHtml(conjStr)}</b></span>
        <span class="sat-inline-kv"><b class="${sunClass}">${escapeHtml(sunText)}</b></span>
      </div>
      ${expandedHtml}
    `;
    const activateCard = () => {
      const collapseSame = state.selectedSatId === spec.sat_id && state.expandedSatId === spec.sat_id;
      state.selectedSatId = spec.sat_id;
      state.expandedSatId = collapseSame ? null : spec.sat_id;
      if (!collapseSame) {
        globe.focusSatellite(spec.sat_id);
      }
      renderSatCards(currentFrameIndex(state.t_s));
    };
    card.addEventListener("click", activateCard);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        activateCard();
      }
    });
    frag.appendChild(card);
  }
  dom.satCards.replaceChildren(frag);
}

function renderAuditStream() {
  const bundle = state.bundle;
  if (!bundle) return;
  const rep = bundle.report;
  dom.cntApproved.textContent = String(rep.shield_approved);
  dom.cntClamped.textContent = String(rep.shield_clamped);
  dom.cntRejected.textContent = String(rep.shield_rejected);
  dom.cntP99.textContent = `${rep.shield_p99_ms.toFixed(2)}ms`;
  dom.shieldBackendTag.textContent = bundle.backend;

  let rows = bundle.verdicts || [];
  if (state.auditFilter === "FLAGGED") {
    rows = rows.filter((v) => v.decision === "CLAMPED" || v.decision === "REJECTED");
  } else if (state.auditFilter === "CONJ") {
    rows = rows.filter((v) => v.violated_codes.includes("CONJUNCTION_CORRIDOR"));
  }

  if (!rows.length) {
    dom.auditList.innerHTML = `<div class="audit-empty">No verdicts match filter "${escapeHtml(state.auditFilter)}".</div>`;
    return;
  }

  const near = rows.filter((v) => v.t_s <= state.t_s + 120);
  const display = (near.length ? near : rows).slice(-80).reverse();

  const frag = document.createDocumentFragment();
  for (const v of display) {
    const row = document.createElement("div");
    row.className = "audit-row";
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    if (Math.abs(v.t_s - state.t_s) <= 30) row.classList.add("current");

    const codesHtml = v.violated_codes
      .map((c) => {
        const severe = c === "WATCHDOG_SEU_SAFE_HOLD" || c === "CONJUNCTION_CORRIDOR" || c === "SUN_KEEPOUT_CONE";
        return `<span class="code-pill ${severe ? "severe" : ""}">${escapeHtml(c)}</span>`;
      })
      .join("");

    const fullHash = String(v.audit_hash_sha256 || "");
    row.innerHTML = `
      <div class="audit-row-top">
        <span class="audit-t">${formatElapsed(v.t_s).slice(2)}</span>
        <span class="audit-sat" title="${escapeHtml(v.sat_id)}">${escapeHtml(v.sat_id)}</span>
        <span class="dec-badge ${escapeHtml(v.decision)}">${escapeHtml(v.decision)}</span>
        <span class="audit-hash" title="${escapeHtml(fullHash)}">${escapeHtml(fullHash.slice(0, 12))}</span>
      </div>
      ${codesHtml ? `<div class="audit-codes">${codesHtml}</div>` : ""}
    `;
    const activateAudit = () => {
      state.selectedSatId = v.sat_id;
      state.expandedSatId = v.sat_id;
      seekTo(v.t_s);
      globe.focusSatellite(v.sat_id);
    };
    row.addEventListener("click", activateAudit);
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        activateAudit();
      }
    });
    frag.appendChild(row);
  }
  dom.auditList.replaceChildren(frag);
}

function renderBenchmarkSummary() {
  const b = state.benchmark;
  if (!b || !Array.isArray(b.arms)) return;
  dom.benchMetaTag.textContent = `${b.num_seeds} SEEDS · ${b.duration_hours}H`;
  const rows = b.arms
    .map((arm) => {
      const cls = arm.arm_id.startsWith("C") ? "arm-c" : "";
      const short = arm.arm_id.replace("_UNCUED", "").replace("_GROUND_PASS", " (GS)").replace("_DECENTRALIZED", " (ISL)");
      return `
        <tr class="${cls}">
          <td>${escapeHtml(short)}</td>
          <td>${(100 * arm.mean_usable_imagery_ratio).toFixed(1)}%</td>
          <td>${arm.mean_unique_events_captured.toFixed(1)}</td>
          <td>${arm.mean_wasted_downlink_mb.toFixed(0)}</td>
          <td>${escapeHtml(arm.total_invariant_violations)}</td>
        </tr>
      `;
    })
    .join("");
  dom.benchWrap.innerHTML = `
    <table class="bench-table">
      <thead>
        <tr>
          <th>ARM</th>
          <th>USABLE</th>
          <th>EVENTS</th>
          <th>WASTE</th>
          <th>VIOL</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function updateHudAndTime(force = false) {
  const bundle = state.bundle;
  if (!bundle || !bundle.timeline.length) return;
  const epochIso = bundle.czml[0].clock.interval.split("/")[0];
  dom.clockUtc.textContent = formatUtc(epochIso, state.t_s);
  dom.clockElapsed.textContent = formatElapsed(state.t_s);
  dom.scrubberCurrent.textContent = formatElapsed(state.t_s);
  dom.timeScrubber.value = String(Math.round(state.t_s));
  const maxScrub = Number(dom.timeScrubber.max) || 21600;
  const scrubPct = Math.max(0, Math.min(100, (state.t_s / Math.max(1, maxScrub)) * 100));
  dom.timeScrubber.style.setProperty("--scrub-pct", `${scrubPct.toFixed(2)}%`);

  const fIdx = currentFrameIndex(state.t_s);
  if (force || fIdx !== state.lastFrameIdx) {
    state.lastFrameIdx = fIdx;
    const frame = bundle.timeline[fIdx];
    const cloudPct = bundle.cloud_grid ? Math.round(bundle.cloud_grid.mean_t0 * 100) : 70;
    const capEv = bundle.events.filter((e) => e.status === "CAPTURED").length;
    if (bundle.tcas_meta) {
      const pm = String(bundle.tcas_meta.peer_mode || "coop").toLowerCase();
      const shortPm = pm === "cooperative" ? "COOP" : pm === "silent" ? "SIL" : pm === "spoofed" ? "SPF" : pm.slice(0, 4).toUpperCase();
      dom.hudArm.textContent = `TCAS-${shortPm}`;
    } else {
      dom.hudArm.textContent = state.arm;
    }
    dom.hudCloud.textContent = `~${cloudPct}%`;
    dom.hudEvents.textContent = `${frame.fleet.usable_captures}/${capEv || bundle.report.unique_events_captured}`;
    dom.hudWaste.textContent = `${frame.fleet.wasted_downlink_mb.toFixed(1)} MB`;
    dom.hudCues.textContent = String((bundle.cues || []).filter((c) => c.t_s <= state.t_s).length);

    const viol = frame.fleet.invariant_violations;
    dom.violationsBadge.textContent = `VIOLATIONS: ${viol}`;
    dom.violationsBadge.className = `violations-badge mono ${viol === 0 ? "ok" : "alert"}`;

    renderSatCards(fIdx);
    renderAuditStream();
  }

  syncTcasHandshakeHighlight();
  globe.setTime(state.t_s);
  renderTelemetryCharts(
    dom.chartEnvelope,
    dom.chartYield,
    bundle.timeline,
    bundle.envelope,
    state.t_s,
    seekTo
  );
}

function seekTo(t_s) {
  if (!state.bundle || !state.bundle.timeline.length) return;
  const maxT = state.bundle.timeline[state.bundle.timeline.length - 1].t_s;
  state.t_s = Math.max(0, Math.min(maxT, t_s));
  updateHudAndTime(true);
}

async function fetchBenchmark() {
  try {
    const url = USE_LIVE_API ? "/api/benchmark-summary" : "../data/phase0-100seed-summary.json";
    const res = await fetch(url);
    if (!res.ok) return;
    state.benchmark = await res.json();
    renderBenchmarkSummary();
  } catch (err) {
    console.warn("Benchmark summary load failed:", err);
  }
}

function syncToggleControls() {
  if (dom.scenarioSelect) dom.scenarioSelect.value = state.scenario;
  if (dom.fdirReplaySelect) dom.fdirReplaySelect.value = state.fdirReplay;
  dom.seedInput.value = String(state.seed);
  document.querySelectorAll(".seg-btn").forEach((b) => {
    const active = b.dataset.arm === state.arm;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", active ? "true" : "false");
  });
  document.querySelectorAll(".fault-btn").forEach((b) => {
    const active = state.faults.has(b.dataset.fault);
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function resolveStaticBundlePathFor(scenario, arm, faults, fdirReplay) {
  if (isTcasScenario(scenario)) {
    return TCAS_SCENARIO_PATHS[scenario];
  }
  if (fdirReplay && fdirReplay !== "nominal" && FDIR_REPLAY_MAP[fdirReplay]) {
    return FDIR_REPLAY_MAP[fdirReplay];
  }
  if (arm === "C") {
    const hasFaultBundle =
      faults.has("ADVERSARIAL_PROPOSAL") || faults.has("SEU_WATCHDOG");
    return hasFaultBundle ? STATIC_BUNDLE_PATHS.C_FAULTS : STATIC_BUNDLE_PATHS.C;
  }
  return STATIC_BUNDLE_PATHS[arm] || STATIC_BUNDLE_PATHS.C;
}

function staticReplayNoticeMessageFor({ envChanged = false, arm, faults, seed } = {}) {
  const notes = [];
  if (faults.has("GROUND_BLACKOUT") || faults.has("OPTICAL_DROPOUT")) {
    notes.push("GROUND_BLACKOUT and OPTICAL_DROPOUT require live re-simulation");
  }
  if (
    arm !== "C" &&
    (faults.has("ADVERSARIAL_PROPOSAL") || faults.has("SEU_WATCHDOG"))
  ) {
    notes.push("Pre-exported fault bundle is available on ARM C only");
  }
  if (seed !== 42) {
    notes.push("Pre-exported static traces use seed 42");
  }
  if (envChanged) {
    notes.push("Custom behavioral envelope overrides require live re-simulation");
  }
  if (!notes.length) return "";
  return `STATIC REPLAY: ${notes.join(" | ")}. Start a local Twin server and append ?live=1 to re-run.`;
}

async function runSimulation({
  useEnvelopeInputs = true,
  nextScenario = state.scenario,
  nextArm = state.arm,
  nextFaults = state.faults,
  nextFdirReplay = state.fdirReplay,
  resetToFixed = false,
} = {}) {
  const nextSeed = Math.max(0, parseInt(dom.seedInput.value, 10) || 0);
  const faultsCopy = new Set(nextFaults);
  dom.runSimBtn.disabled = true;
  dom.applyEnvBtn.disabled = true;
  dom.loadingOverlay.classList.remove("hidden");
  showError("");

  try {
    let bundle;
    let noticeText = "";
    if (isTcasScenario(nextScenario)) {
      const tcasUrl = TCAS_SCENARIO_PATHS[nextScenario];
      const res = await fetch(tcasUrl);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${tcasUrl}`);
      }
      bundle = await res.json();
      const peerMode = String((bundle.tcas_meta && bundle.tcas_meta.peer_mode) || "cooperative").toUpperCase();
      const keyOrigin = String(bundle.key_origin || (bundle.tcas_meta && bundle.tcas_meta.key_origin) || "deterministic-demo-seed");
      noticeText = `STATIC REPLAY: RFC-001 256B TCAS (${peerMode} · ${keyOrigin} keys · GS-SG blackout).`;
    } else if (!USE_LIVE_API) {
      const envChanged = useEnvelopeInputs && envelopeModified(getEnvelopePayload());
      noticeText = staticReplayNoticeMessageFor({
        envChanged,
        arm: nextArm,
        faults: faultsCopy,
        seed: nextSeed,
      });
      const staticUrl = resolveStaticBundlePathFor(nextScenario, nextArm, faultsCopy, nextFdirReplay);
      const res = await fetch(staticUrl);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${staticUrl}`);
      }
      bundle = await res.json();
    } else {
      const payload = {
        seed: nextSeed,
        arm: nextArm,
        hours: state.hours,
        faults: Array.from(faultsCopy),
      };
      if (nextFdirReplay === "bias_consensus" || nextFdirReplay === "bias_naive") {
        if (!payload.faults.includes("SHARED_EPHEMERIS_BIAS")) {
          payload.faults.push("SHARED_EPHEMERIS_BIAS");
        }
        if (nextFdirReplay === "bias_naive") {
          noticeText = "LIVE API runs with Swarm Consensus enabled; use static replay mode to compare naive per-craft shields.";
        }
      } else if (nextFdirReplay === "actuator_fault") {
        if (!payload.faults.includes("THRUSTER_LOE_40PCT")) {
          payload.faults.push("THRUSTER_LOE_40PCT");
        }
      }
      if (useEnvelopeInputs) {
        payload.envelope = getEnvelopePayload();
      }
      const res = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const detail = await res.text();
        throw new Error(`HTTP ${res.status}: ${detail}`);
      }
      bundle = await res.json();
    }

    state.scenario = nextScenario;
    state.arm = nextArm;
    state.faults = faultsCopy;
    state.fdirReplay = nextFdirReplay;
    state.seed = nextSeed;
    syncToggleControls();
    showNotice(noticeText);

    if (resetToFixed && !bundle.tcas_meta) {
      state.referenceFrame = "FIXED";
      state.relativeTargetId = "OPT-1";
      syncFrameButtons();
      globe.setReferenceFrame("FIXED", "OPT-1");
    }

    state.bundle = bundle;
    state.playing = false;
    dom.playPauseBtn.textContent = "PLAY";
    dom.playPauseBtn.classList.remove("playing");
    dom.envIdTag.textContent = bundle.envelope.envelope_id;
    updateFdirHud(bundle);
    syncScenarioUi(bundle);

    renderScrubberTicks(bundle);
    await globe.loadBundle(bundle);
    if (bundle.tcas_meta) {
      state.referenceFrame = "RIC";
      state.relativeTargetId = bundle.sat_specs.some((s) => s.sat_id === "OP-A/EO-01")
        ? "OP-A/EO-01"
        : globe.relativeTargetId;
      syncRelativeTargetOptions(bundle);
      syncFrameButtons();
      globe.setReferenceFrame("RIC", state.relativeTargetId);
    } else {
      state.relativeTargetId = globe.relativeTargetId;
      syncRelativeTargetOptions(bundle);
    }
    state.t_s = pickInterestingStartT(bundle);
    if (state.referenceFrame !== "RIC") {
      globe.centerOnConstellation(state.t_s, { instant: true });
    }
    state.lastFrameIdx = -1;
    updateHudAndTime(true);
  } catch (err) {
    syncToggleControls();
    showError(`Simulation request failed: ${err.message || err}`);
  } finally {
    dom.runSimBtn.disabled = false;
    dom.applyEnvBtn.disabled = false;
    dom.loadingOverlay.classList.add("hidden");
  }
}

function setFocusMode(enabled) {
  state.focusMode = Boolean(enabled);
  if (dom.consoleShell) {
    dom.consoleShell.classList.toggle("focus-mode", state.focusMode);
  }
  if (dom.focusModeBtn) {
    dom.focusModeBtn.setAttribute("aria-pressed", state.focusMode ? "true" : "false");
    dom.focusModeBtn.textContent = state.focusMode ? "EXIT FOCUS" : "FOCUS MODE";
  }
  globe.resize();
  requestAnimationFrame(() => globe.resize());
}

function setMobileNavOpen(open) {
  if (!dom.mobileConsoleNav || !dom.mobileNavToggle) return;
  dom.mobileConsoleNav.hidden = !open;
  dom.mobileNavToggle.setAttribute("aria-expanded", open ? "true" : "false");
}

function togglePlay() {
  state.playing = !state.playing;
  dom.playPauseBtn.textContent = state.playing ? "PAUSE" : "PLAY";
  dom.playPauseBtn.classList.toggle("playing", state.playing);
  state.lastRafMs = performance.now();
}

function bindEvents() {
  if (dom.focusModeBtn) {
    dom.focusModeBtn.addEventListener("click", () => setFocusMode(!state.focusMode));
  }

  if (dom.mobileNavToggle && dom.mobileConsoleNav) {
    dom.mobileNavToggle.addEventListener("click", () => {
      const nextOpen = dom.mobileConsoleNav.hidden;
      setMobileNavOpen(nextOpen);
    });
    dom.mobileConsoleNav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => setMobileNavOpen(false));
    });
  }

  if (dom.scenarioSelect) {
    dom.scenarioSelect.addEventListener("change", () => {
      const next = dom.scenarioSelect.value || "swarm";
      runSimulation({
        useEnvelopeInputs: false,
        nextScenario: next,
        resetToFixed: next === "swarm",
      });
    });
  }

  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wasTcas = isTcasScenario();
      const nextArm = btn.dataset.arm;
      const nextFdirReplay = nextArm !== "C" ? "nominal" : state.fdirReplay;
      runSimulation({
        nextScenario: wasTcas ? "swarm" : state.scenario,
        nextArm,
        nextFdirReplay,
        resetToFixed: wasTcas,
      });
    });
  });

  document.querySelectorAll(".fault-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const wasTcas = isTcasScenario();
      const fault = btn.dataset.fault;
      const nextFaults = new Set(state.faults);
      if (nextFaults.has(fault)) nextFaults.delete(fault);
      else nextFaults.add(fault);
      runSimulation({
        nextScenario: wasTcas ? "swarm" : state.scenario,
        nextFaults,
        nextFdirReplay: "nominal",
        resetToFixed: wasTcas,
      });
    });
  });

  if (dom.fdirReplaySelect) {
    dom.fdirReplaySelect.addEventListener("change", () => {
      const nextFdirReplay = dom.fdirReplaySelect.value || "nominal";
      runSimulation({
        useEnvelopeInputs: false,
        nextArm: nextFdirReplay !== "nominal" ? "C" : state.arm,
        nextFdirReplay,
      });
    });
  }

  if (dom.frameFixedBtn) {
    dom.frameFixedBtn.addEventListener("click", () => {
      state.referenceFrame = "FIXED";
      syncFrameButtons();
      globe.setReferenceFrame("FIXED", state.relativeTargetId);
    });
  }

  if (dom.frameRicBtn) {
    dom.frameRicBtn.addEventListener("click", () => {
      state.referenceFrame = "RIC";
      state.relativeTargetId = (dom.relativeTargetSelect && dom.relativeTargetSelect.value) || "OPT-1";
      syncFrameButtons();
      globe.setReferenceFrame("RIC", state.relativeTargetId);
    });
  }

  if (dom.relativeTargetSelect) {
    dom.relativeTargetSelect.addEventListener("change", () => {
      state.relativeTargetId = dom.relativeTargetSelect.value || "OPT-1";
      if (state.referenceFrame === "RIC") {
        globe.setReferenceFrame("RIC", state.relativeTargetId);
      }
    });
  }

  dom.runSimBtn.addEventListener("click", () => runSimulation());
  dom.applyEnvBtn.addEventListener("click", () => runSimulation({ useEnvelopeInputs: true }));
  dom.seedInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSimulation();
  });

  dom.playPauseBtn.addEventListener("click", togglePlay);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (dom.mobileConsoleNav && !dom.mobileConsoleNav.hidden) {
        setMobileNavOpen(false);
        if (dom.mobileNavToggle) dom.mobileNavToggle.focus();
        return;
      }
      if (state.focusMode) {
        setFocusMode(false);
        if (dom.focusModeBtn) dom.focusModeBtn.focus();
        return;
      }
    }
    const tag = (e.target && e.target.tagName) || "";
    if (e.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
      e.preventDefault();
      togglePlay();
    }
  });

  document.querySelectorAll(".speed-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".speed-btn").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      state.speed = Number(btn.dataset.speed) || 60;
    });
  });

  dom.timeScrubber.addEventListener("input", () => {
    seekTo(Number(dom.timeScrubber.value));
  });

  dom.nextCaptureBtn.addEventListener("click", () => {
    if (!state.bundle) return;
    const caps = (state.bundle.events || [])
      .filter((e) => e.status === "CAPTURED" && e.captured_s !== null)
      .map((e) => e.captured_s)
      .sort((a, b) => a - b);
    if (!caps.length) return;
    const next = caps.find((t) => t > state.t_s + 1);
    seekTo(next !== undefined ? next : caps[0]);
  });

  dom.nextFaultBtn.addEventListener("click", () => {
    if (!state.bundle) return;
    const times = (state.bundle.verdicts || [])
      .filter((v) => v.decision === "CLAMPED" || v.decision === "REJECTED")
      .map((v) => v.t_s)
      .sort((a, b) => a - b);
    if (!times.length) return;
    const next = times.find((t) => t > state.t_s + 1);
    seekTo(next !== undefined ? next : times[0]);
  });

  document.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".filter-pill").forEach((p) => {
        const active = p === pill;
        p.classList.toggle("active", active);
        p.setAttribute("aria-pressed", active ? "true" : "false");
      });
      state.auditFilter = pill.dataset.filter;
      renderAuditStream();
    });
  });

  document.querySelectorAll(".view-btn[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".view-btn[data-view]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      globe.setViewPreset(btn.dataset.view);
    });
  });

  dom.toggleDimBtn.addEventListener("click", () => {
    const next = globe.viewMode === "3d" ? "2d" : "3d";
    globe.setViewPreset(next);
  });

  dom.toggleCloudsBtn.addEventListener("click", () => {
    state.cloudsVisible = !state.cloudsVisible;
    dom.toggleCloudsBtn.classList.toggle("active", state.cloudsVisible);
    dom.toggleCloudsBtn.setAttribute("aria-pressed", state.cloudsVisible ? "true" : "false");
    globe.setCloudsVisible(state.cloudsVisible);
  });

  dom.exportCzmlBtn.addEventListener("click", () => {
    if (!state.bundle) return;
    const blob = new Blob([JSON.stringify(state.bundle.czml)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = isTcasScenario()
      ? `sovrelt-${state.scenario}.czml`
      : `sovrelt-seed${state.seed}-arm${state.arm}.czml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  window.addEventListener("resize", () => globe.resize());
}

function tick(nowMs) {
  if (state.playing && state.bundle && state.bundle.timeline.length) {
    const dt = Math.max(0, Math.min(0.25, (nowMs - state.lastRafMs) / 1000));
    const maxT = state.bundle.timeline[state.bundle.timeline.length - 1].t_s;
    state.t_s += dt * state.speed;
    if (state.t_s >= maxT) {
      state.t_s = maxT;
      state.playing = false;
      dom.playPauseBtn.textContent = "PLAY";
      dom.playPauseBtn.classList.remove("playing");
    }
    updateHudAndTime(false);
  }
  state.lastRafMs = nowMs;
  requestAnimationFrame(tick);
}

const initialSelection = parseInitialScenario();
updateApiModeBadge();
bindEvents();
fetchBenchmark();
runSimulation({
  useEnvelopeInputs: false,
  nextScenario: initialSelection.scenario,
  nextFdirReplay: initialSelection.fdirReplay,
  nextArm: initialSelection.fdirReplay !== "nominal" ? "C" : state.arm,
  resetToFixed: initialSelection.scenario === "swarm",
});
requestAnimationFrame(tick);
