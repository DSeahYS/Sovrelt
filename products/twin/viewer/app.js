import { renderTelemetryCharts } from "./charts.js";
import { GlobeController } from "./globe.js";
import {
  parseOrbitalFile,
  pairOmmEncounter,
  computeConsistencyScore,
  createSampleCdmBundle,
} from "./parsers.js";
import {
  RE_EARTH_M,
  gmstFromDate,
  simulateCustomSwarm,
  REFERENCE_GROUND_STATIONS,
  computeTimelineWindows,
  estSolarInputW,
} from "./astro.js";
import {
  projectToBPlane,
  solveAvoidanceBurn,
  computeTradeSpace,
  buildEncounterBundle,
  buildEncounterReceipt,
} from "./bplane.js";
import {
  fetchLiveSpaceWeather,
  fetchLiveConjunctions,
  fetchLiveEonetEvents,
  fetchSpaceFeed,
} from "./live.js";
import {
  LAYER_REGISTRY,
  createDefaultLayerState,
} from "./layers3d.js";
import { GanttStrip } from "./gantt.js";
import { CommandPalette, CAMERA_HOTKEYS } from "./palette.js";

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
  custom_swarm: { scenario: "custom_swarm", fdirReplay: "nominal" },
  nominal: { scenario: "swarm", fdirReplay: "nominal" },
  bias_naive: { scenario: "swarm", fdirReplay: "bias_naive" },
  bias_consensus: { scenario: "swarm", fdirReplay: "bias_consensus" },
  shared_ephemeris_bias: { scenario: "swarm", fdirReplay: "bias_consensus" },
  actuator_fault: { scenario: "swarm", fdirReplay: "actuator_fault" },
  thruster_loe_40: { scenario: "swarm", fdirReplay: "actuator_fault" },
};

const GS_PRESETS = Object.freeze({
  Singapore: { lat: 1.35, lon: 103.82 },
  Tokyo: { lat: 35.68, lon: 139.65 },
  Munich: { lat: 48.14, lon: 11.58 },
  "Palo Alto": { lat: 37.44, lon: -122.14 },
});

const VALID_SCENARIOS = new Set(["swarm", "tcas_cooperative", "tcas_silent", "tcas_spoofed", "custom_swarm"]);
const VALID_ARMS = new Set(["A", "B", "C"]);
const VALID_FAULTS = new Set(["GROUND_BLACKOUT", "OPTICAL_DROPOUT", "ADVERSARIAL_PROPOSAL", "SEU_WATCHDOG"]);
const VALID_FDIR = new Set(["nominal", "bias_naive", "bias_consensus", "actuator_fault"]);
const MAX_ORBITAL_FILE_BYTES = 5 * 1024 * 1024;
const WGS84_E2 = (1 / 298.257223563) * (2 - 1 / 298.257223563);

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseHashState() {
  const raw = (window.location.hash || "").replace(/^#/, "");
  if (!raw || !raw.includes("v=1")) return null;
  const params = new URLSearchParams(raw);
  if (params.get("v") !== "1") return null;

  const out = {};
  const scen = (params.get("scenario") || "").trim().toLowerCase();
  if (VALID_SCENARIOS.has(scen)) out.scenario = scen;
  const arm = (params.get("arm") || "").trim().toUpperCase();
  if (VALID_ARMS.has(arm)) out.arm = arm;
  if (params.has("seed")) out.seed = Math.round(clampNum(params.get("seed"), 0, 99999, 42));
  if (params.has("faults")) {
    out.faults = params
      .get("faults")
      .split(",")
      .map((f) => f.trim().toUpperCase())
      .filter((f) => VALID_FAULTS.has(f));
  }
  const fdir = (params.get("fdir") || "").trim().toLowerCase();
  if (VALID_FDIR.has(fdir)) out.fdirReplay = fdir;
  const frame = (params.get("frame") || "").trim().toUpperCase();
  if (frame === "FIXED" || frame === "RIC") out.referenceFrame = frame;
  const target = (params.get("target") || "").trim();
  if (target && target.length <= 40) out.relativeTargetId = target;
  if (params.has("t")) out.t_s = clampNum(params.get("t"), 0, 172800, 0);
  if (params.has("clouds")) out.cloudsVisible = params.get("clouds") !== "0";
  const view = (params.get("view") || "").trim().toLowerCase();
  if (view === "equatorial" || view === "singapore") out.viewPreset = view;
  const mode = (params.get("mode") || "").trim().toLowerCase();
  if (mode === "live" || mode === "replay") out.dataMode = mode;
  if (params.has("lead")) out.leadOrbits = clampNum(params.get("lead"), 0.25, 6.0, 1.5);
  if (params.has("cs_alt")) {
    const preset = params.get("cs_gs") || "Singapore";
    out.customSwarm = {
      altitudeKm: clampNum(params.get("cs_alt"), 160, 36000, 550),
      inclinationDeg: clampNum(params.get("cs_inc"), 0, 180, 53),
      numSats: Math.round(clampNum(params.get("cs_sats"), 2, 36, 8)),
      fovDeg: clampNum(params.get("cs_fov"), 2, 120, 20),
      gsPreset: Object.prototype.hasOwnProperty.call(GS_PRESETS, preset) ? preset : "Custom",
      gsLatDeg: clampNum(params.get("cs_lat"), -90, 90, 1.35),
      gsLonDeg: clampNum(params.get("cs_lon"), -180, 180, 103.82),
    };
  }
  return out;
}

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
  viewPreset: "equatorial",
  dataMode: "replay",
  layers: createDefaultLayerState("replay"),
  dragScale: 1.0,
  liveWeather: null,
  liveConjunctions: null,
  liveEonetEvents: [],
  liveCatalogGroup: null,
  liveCatalogObjects: [],
  liveCatalogStatus: "Select a group to query CelesTrak GP feed.",
  liveCatalogWarn: false,
  liveSatnogsData: null,
  liveSatnogsTarget: null,
  lastOverlayChipsSig: "",
  lastBoresightSig: "",
  activeEncounter: null,
  activeEncounterSource: null,
  activeOmmCatalog: null,
  activeSolution: null,
  activeTradeSpace: null,
  activeReceipt: null,
  leadOrbits: 1.5,
  auditViewMode: "split",
  customSwarm: {
    altitudeKm: 550,
    inclinationDeg: 53,
    numSats: 8,
    fovDeg: 20,
    gsPreset: "Singapore",
    gsLatDeg: 1.35,
    gsLonDeg: 103.82,
  },
  isRecording: false,
  bundle: null,
  benchmark: null,
  t_s: 0,
  playing: false,
  speed: 60,
  selectedSatId: null,
  expandedSatId: null,
  selectedAuditVerdict: null,
  sampleDismissed: false,
  lastInspectorSig: "",
  auditFilter: "ALL",
  cloudsVisible: true,
  focusMode: false,
  lastFrameIdx: -1,
  lastRafMs: 0,
};

let toastTimerId = null;
let encounterReloadTimerId = null;
let dragDepth = 0;

const dom = {
  consoleShell: document.getElementById("consoleShell"),
  cmdPaletteBtn: document.getElementById("cmdPaletteBtn"),
  focusModeBtn: document.getElementById("focusModeBtn"),
  faultsToggleBtn: document.getElementById("faultsToggleBtn"),
  faultsPopover: document.getElementById("faultsPopover"),
  layersBtn: document.getElementById("layersBtn"),
  layersPopover: document.getElementById("layersPopover"),
  hudTopStack: document.querySelector(".hud-top-stack"),
  ganttHost: document.getElementById("ganttHost"),
  boresightHud: document.getElementById("boresightHud"),
  bsSatId: document.getElementById("bsSatId"),
  bsAlt: document.getElementById("bsAlt"),
  bsGsd: document.getElementById("bsGsd"),
  bsOffNadir: document.getElementById("bsOffNadir"),
  bsCloud: document.getElementById("bsCloud"),
  bsPower: document.getElementById("bsPower"),
  exitBoresightBtn: document.getElementById("exitBoresightBtn"),
  overlayTelemetryChips: document.getElementById("overlayTelemetryChips"),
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
  satInspectorPanel: document.getElementById("satInspectorPanel"),
  inspSatId: document.getElementById("inspSatId"),
  inspAlt: document.getElementById("inspAlt"),
  inspCoords: document.getElementById("inspCoords"),
  inspSocVal: document.getElementById("inspSocVal"),
  inspSocBar: document.getElementById("inspSocBar"),
  inspDvVal: document.getElementById("inspDvVal"),
  inspDvBar: document.getElementById("inspDvBar"),
  inspConj: document.getElementById("inspConj"),
  inspSunMode: document.getElementById("inspSunMode"),
  inspPwr: document.getElementById("inspPwr"),
  inspNadir: document.getElementById("inspNadir"),
  inspTemp: document.getElementById("inspTemp"),
  inspFocusBtn: document.getElementById("inspFocusBtn"),
  inspBoresightBtn: document.getElementById("inspBoresightBtn"),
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
  modeReplayBtn: document.getElementById("modeReplayBtn"),
  modeLiveBtn: document.getElementById("modeLiveBtn"),
  flightOpsOriginTag: document.getElementById("flightOpsOriginTag"),
  orbitalFileInput: document.getElementById("orbitalFileInput"),
  importOrbitalBtn: document.getElementById("importOrbitalBtn"),
  sampleCdmBtn: document.getElementById("sampleCdmBtn"),
  exportReceiptBtn: document.getElementById("exportReceiptBtn"),
  exportDossierBtn: document.getElementById("exportDossierBtn"),
  solverMetaRow: document.getElementById("solverMetaRow"),
  solverBackendBadge: document.getElementById("solverBackendBadge"),
  consistencyDetails: document.getElementById("consistencyDetails"),
  consistencyBadge: document.getElementById("consistencyBadge"),
  consistencyFlagsList: document.getElementById("consistencyFlagsList"),
  ommSelectorPanel: document.getElementById("ommSelectorPanel"),
  ommCatalogTag: document.getElementById("ommCatalogTag"),
  ommWarnTag: document.getElementById("ommWarnTag"),
  ommObjASelect: document.getElementById("ommObjASelect"),
  ommObjBSelect: document.getElementById("ommObjBSelect"),
  ommAnalyzeBtn: document.getElementById("ommAnalyzeBtn"),
  liveOrbitPanel: document.getElementById("liveOrbitPanel"),
  swpcStatusTag: document.getElementById("swpcStatusTag"),
  liveKpVal: document.getElementById("liveKpVal"),
  liveScaleVal: document.getElementById("liveScaleVal"),
  liveDragVal: document.getElementById("liveDragVal"),
  liveFlareVal: document.getElementById("liveFlareVal"),
  liveAuroraVal: document.getElementById("liveAuroraVal"),
  liveSrcVal: document.getElementById("liveSrcVal"),
  liveImfBzVal: document.getElementById("liveImfBzVal"),
  liveWindVal: document.getElementById("liveWindVal"),
  liveGoes6hVal: document.getElementById("liveGoes6hVal"),
  liveEonetCount: document.getElementById("liveEonetCount"),
  liveEonetList: document.getElementById("liveEonetList"),
  liveCatalogTag: document.getElementById("liveCatalogTag"),
  liveCatalogStatus: document.getElementById("liveCatalogStatus"),
  liveCatalogList: document.getElementById("liveCatalogList"),
  liveSatnogsBox: document.getElementById("liveSatnogsBox"),
  swpcAlertsWrap: document.getElementById("swpcAlertsWrap"),
  swpcAlertsList: document.getElementById("swpcAlertsList"),
  refreshLiveBtn: document.getElementById("refreshLiveBtn"),
  liveConjList: document.getElementById("liveConjList"),
  customSwarmPanel: document.getElementById("customSwarmPanel"),
  customSwarmTag: document.getElementById("customSwarmTag"),
  csAltInput: document.getElementById("csAltInput"),
  csIncInput: document.getElementById("csIncInput"),
  csSatsInput: document.getElementById("csSatsInput"),
  csFovInput: document.getElementById("csFovInput"),
  csGsPreset: document.getElementById("csGsPreset"),
  csGsLatInput: document.getElementById("csGsLatInput"),
  csGsLonInput: document.getElementById("csGsLonInput"),
  buildCustomSwarmBtn: document.getElementById("buildCustomSwarmBtn"),
  customSwarmMetrics: document.getElementById("customSwarmMetrics"),
  dropOverlay: document.getElementById("dropOverlay"),
  consoleToast: document.getElementById("consoleToast"),
  viewportStage: document.querySelector(".viewport-stage"),
  shareLinkBtn: document.getElementById("shareLinkBtn"),
  recClipBtn: document.getElementById("recClipBtn"),
  auditPanel: document.querySelector(".audit-panel"),
  auditDetailDrawer: document.getElementById("auditDetailDrawer"),
  bplaneSection: document.getElementById("bplaneSection"),
  bplaneTitle: document.getElementById("bplaneTitle"),
  bplaneStatusTag: document.getElementById("bplaneStatusTag"),
  clearEncounterBtn: document.getElementById("clearEncounterBtn"),
  bplaneActiveView: document.getElementById("bplaneActiveView"),
  bplaneSvgWrap: document.getElementById("bplaneSvgWrap"),
  bplaneStats: document.getElementById("bplaneStats"),
  heatmapReadout: document.getElementById("heatmapReadout"),
  tradeHeatmap: document.getElementById("tradeHeatmap"),
  leadTimeSlider: document.getElementById("leadTimeSlider"),
  leadTimeLabel: document.getElementById("leadTimeLabel"),
  bplaneEmptyCard: document.getElementById("bplaneEmptyCard"),
  bplaneImportBtn: document.getElementById("bplaneImportBtn"),
  bplaneSampleBtn: document.getElementById("bplaneSampleBtn"),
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

function canonicalSortedJson(value) {
  if (value === undefined || value === null) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalSortedJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalSortedJson(value[k])}`).join(",")}}`;
}

function sortKeysDeep(value) {
  if (value === undefined || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => sortKeysDeep(item));
  const out = {};
  for (const k of Object.keys(value).sort()) {
    if (value[k] !== undefined) out[k] = sortKeysDeep(value[k]);
  }
  return out;
}

async function computeSha256HexOrFallback(text) {
  if (
    globalThis.crypto &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === "function" &&
    typeof TextEncoder !== "undefined"
  ) {
    try {
      const bytes = new TextEncoder().encode(text);
      const buf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return { digest: hex, status: "SHA256_WEBCRYPTO" };
    } catch {
      return { digest: "UNAVAILABLE_SUBTLE_CRYPTO_ERROR", status: "UNAVAILABLE" };
    }
  }
  return { digest: "UNAVAILABLE_INSECURE_CONTEXT", status: "UNAVAILABLE" };
}

async function buildComplianceDossier() {
  const bundle = state.bundle;
  const rep = (bundle && bundle.report) || {};
  const verdicts = bundle && Array.isArray(bundle.verdicts) ? bundle.verdicts : [];
  const nearVerdicts = verdicts.filter((v) => v.t_s <= state.t_s);
  const latestVerdict = nearVerdicts.length
    ? nearVerdicts[nearVerdicts.length - 1]
    : verdicts.length
      ? verdicts[verdicts.length - 1]
      : null;
  const timeline = bundle && Array.isArray(bundle.timeline) ? bundle.timeline : [];
  const frame = timeline.length ? timeline[currentFrameIndex(state.t_s)] : null;
  const satValues = frame && frame.sats ? Object.values(frame.sats) : [];
  const dvValues = satValues
    .map((s) => Number(s && s.dv_remaining_ms))
    .filter((n) => Number.isFinite(n));
  const minDvRemaining = dvValues.length ? Math.min(...dvValues) : null;
  const env = (bundle && bundle.envelope) || {};
  const policyMinDv = Number.isFinite(Number(env.min_dv_reserve_ms))
    ? Number(env.min_dv_reserve_ms)
    : Number(dom.envMinDv ? dom.envMinDv.value : DEFAULT_ENVELOPE.min_dv_reserve_ms);
  const conjFloorM = Number.isFinite(Number(env.conjunction_floor_m))
    ? Number(env.conjunction_floor_m)
    : Number(dom.envConjFloor ? dom.envConjFloor.value : DEFAULT_ENVELOPE.conjunction_floor_m);
  const solverBackend =
    (state.activeEncounterSource &&
      state.activeEncounterSource !== "sample_preview" &&
      state.activeSolution &&
      state.activeSolution.solver_backend) ||
    (bundle && bundle.backend) ||
    "qoco-socp";
  const latestVerdictSummary = latestVerdict
    ? {
        audit_hash_sha256: latestVerdict.audit_hash_sha256 || null,
        decision: latestVerdict.decision || null,
        sat_id: latestVerdict.sat_id || null,
        t_s: Number.isFinite(Number(latestVerdict.t_s)) ? Number(latestVerdict.t_s) : null,
        violated_codes: Array.isArray(latestVerdict.violated_codes)
          ? latestVerdict.violated_codes
          : [],
      }
    : null;
  const payload = {
    ASTM_F3269_21_Adapted: {
      actuator_gate_model: "MONITOR_SWITCH_SOCP_GATE",
      boundary: "Deterministic monitor/switch safety shield gating proposed maneuvers before actuation.",
      latest_decision: latestVerdictSummary ? latestVerdictSummary.decision : null,
      note: "Adapted from UAS Run-Time Assurance (ASTM F3269-21); software replay boundary only, not a flight certification claim.",
      standard: "ASTM F3269-21 (adapted from UAS RTA)",
      watchdog_recoveries: Number.isFinite(Number(rep.watchdog_recoveries))
        ? Number(rep.watchdog_recoveries)
        : 0,
    },
    ESA_Zero_Debris_2030: {
      encounter_cleared: state.activeSolution ? Boolean(state.activeSolution.cleared) : null,
      encounter_post_miss_m: state.activeSolution ? state.activeSolution.post_miss_m : null,
      encounter_post_pc_foster: state.activeSolution ? state.activeSolution.post_pc_foster : null,
      invariant_violations: Number.isFinite(Number(rep.invariant_violations))
        ? Number(rep.invariant_violations)
        : 0,
      min_dv_reserve_policy_ms: policyMinDv,
      min_dv_reserve_remaining_ms: minDvRemaining,
      scope: "Post-pass clearance and delta-v reserve tracking.",
      total_dv_used_ms: Number.isFinite(Number(rep.total_dv_ms)) ? Number(rep.total_dv_ms) : null,
    },
    EU_Space_Act_Draft: {
      active_conjunction_loaded: Boolean(state.activeEncounter),
      conjunction_floor_m: conjFloorM,
      encounter_receipt_sha256:
        state.activeReceipt && state.activeReceipt.digest_sha256_hex
          ? state.activeReceipt.digest_sha256_hex
          : null,
      live_conjunction_feed_status: state.liveConjunctions
        ? state.liveConjunctions.status
        : "NOT_LOADED",
      scope: "Conjunction screening and tamper-evident event log export.",
      shield_approved: Number.isFinite(Number(rep.shield_approved)) ? Number(rep.shield_approved) : 0,
      shield_clamped: Number.isFinite(Number(rep.shield_clamped)) ? Number(rep.shield_clamped) : 0,
      shield_p99_ms: Number.isFinite(Number(rep.shield_p99_ms)) ? Number(rep.shield_p99_ms) : null,
      shield_rejected: Number.isFinite(Number(rep.shield_rejected)) ? Number(rep.shield_rejected) : 0,
      status: "SOFTWARE_LOG_ONLY",
      tamper_evident_verdicts_total: verdicts.length,
    },
    Underwriter_Summary: {
      classification: "TAMPER_EVIDENT_SOFTWARE_LOG_ONLY",
      disclaimer: "Tamper-evident software log only; not accredited Cat A/B ISVV, flight-reliability guarantee, or regulatory approval.",
      export_origin: "Export-Transparent · Non-US-Origin · SGCA-Compliant",
      invariant_violations: Number.isFinite(Number(rep.invariant_violations))
        ? Number(rep.invariant_violations)
        : 0,
      total_verdicts_logged: verdicts.length,
    },
    generated_utc: new Date().toISOString(),
    mission_state: {
      active_scenario: state.scenario,
      arm: state.arm,
      data_mode: state.dataMode,
      fdir_replay: state.fdirReplay,
      latest_shield_verdict: latestVerdictSummary,
      reference_frame: state.referenceFrame,
      report_hash_sha256: rep.report_hash_sha256 || null,
      seed: state.seed,
      sim_elapsed_s: Math.round(state.t_s),
      solver_backend: solverBackend,
    },
    schema: "sovrelt-verify-compliance-dossier-v1",
  };
  const hashRes = await computeSha256HexOrFallback(canonicalSortedJson(payload));
  return sortKeysDeep({
    ...payload,
    hash_status: hashRes.status,
    payload_sha256: hashRes.digest,
  });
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

function showToast(msg, tone = "info", durationMs = 2400) {
  if (!dom.consoleToast) return;
  if (toastTimerId !== null) {
    clearTimeout(toastTimerId);
    toastTimerId = null;
  }
  dom.consoleToast.textContent = msg;
  dom.consoleToast.className = `console-toast mono${tone === "warn" ? " warn" : tone === "alert" ? " alert" : ""}`;
  if (durationMs > 0) {
    toastTimerId = setTimeout(() => {
      dom.consoleToast.classList.add("hidden");
      toastTimerId = null;
    }, durationMs);
  }
}

function formatPc(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return "<1e-12";
  if (n < 1e-12) return "<1e-12";
  if (n >= 0.01) return n.toFixed(3);
  return n.toExponential(1);
}

function formatMiss(meters) {
  const n = Number(meters);
  if (!Number.isFinite(n)) return "--";
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(2)} km`;
  return `${n.toFixed(0)} m`;
}

function lagrangeInterpVec3(cartesian, t) {
  if (!Array.isArray(cartesian) || cartesian.length < 8) return null;
  const n = Math.floor(cartesian.length / 4);
  let idx = 0;
  while (idx + 1 < n && cartesian[(idx + 1) * 4] < t) idx += 1;
  const start = Math.max(0, Math.min(n - Math.min(4, n), idx - 1));
  const count = Math.min(4, n - start);
  const out = [0, 0, 0];
  for (let i = 0; i < count; i += 1) {
    const ti = cartesian[(start + i) * 4];
    let li = 1;
    for (let j = 0; j < count; j += 1) {
      if (i === j) continue;
      const tj = cartesian[(start + j) * 4];
      li *= (t - tj) / (ti - tj);
    }
    out[0] += li * cartesian[(start + i) * 4 + 1];
    out[1] += li * cartesian[(start + i) * 4 + 2];
    out[2] += li * cartesian[(start + i) * 4 + 3];
  }
  return out;
}

function extractEncounterFromTcasBundle(bundle) {
  if (!bundle || !bundle.tcas_meta || !Array.isArray(bundle.czml)) return null;
  const tcaS = Number(bundle.tcas_meta.tca_s);
  const pktA = bundle.czml.find((p) => p && p.id === "OP-A-UNMITIGATED");
  const pktB = bundle.czml.find((p) => p && p.id === "OP-B-UNMITIGATED");
  const cA = pktA && pktA.position && pktA.position.cartesian;
  const cB = pktB && pktB.position && pktB.position.cartesian;
  if (!Array.isArray(cA) || !Array.isArray(cB) || !Number.isFinite(tcaS)) return null;

  const r1 = lagrangeInterpVec3(cA, tcaS);
  const r2 = lagrangeInterpVec3(cB, tcaS);
  const dt = 1.0;
  const r1p = lagrangeInterpVec3(cA, tcaS + dt);
  const r1m = lagrangeInterpVec3(cA, tcaS - dt);
  const r2p = lagrangeInterpVec3(cB, tcaS + dt);
  const r2m = lagrangeInterpVec3(cB, tcaS - dt);
  if (!r1 || !r2 || !r1p || !r1m || !r2p || !r2m) return null;

  const v1 = [(r1p[0] - r1m[0]) / (2 * dt), (r1p[1] - r1m[1]) / (2 * dt), (r1p[2] - r1m[2]) / (2 * dt)];
  const v2 = [(r2p[0] - r2m[0]) / (2 * dt), (r2p[1] - r2m[1]) / (2 * dt), (r2p[2] - r2m[2]) / (2 * dt)];

  const tubes = Array.isArray(bundle.reachability_tubes)
    ? bundle.reachability_tubes.filter((tb) => tb && tb.is_tca)
    : [];
  const tubeToCov = (tube) => {
    if (tube && Array.isArray(tube.semi_axes_ric_m) && tube.semi_axes_ric_m.length === 3) {
      const s0 = Math.max(1, Number(tube.semi_axes_ric_m[0]) / 3);
      const s1 = Math.max(1, Number(tube.semi_axes_ric_m[1]) / 3);
      const s2 = Math.max(1, Number(tube.semi_axes_ric_m[2]) / 3);
      return [
        [s0 * s0, 0, 0],
        [0, s1 * s1, 0],
        [0, 0, s2 * s2],
      ];
    }
    return [
      [2500, 0, 0],
      [0, 14400, 0],
      [0, 0, 900],
    ];
  };
  const tubeA = tubes.find((tb) => String(tb.sat_id).includes("OP-A"));
  const tubeB = tubes.find((tb) => String(tb.sat_id).includes("OP-B"));

  const epochIso =
    (bundle.czml[0] && bundle.czml[0].clock && bundle.czml[0].clock.interval
      ? bundle.czml[0].clock.interval.split("/")[0]
      : "2026-06-01T00:00:00Z");
  const epochMs = Date.parse(epochIso) || Date.UTC(2026, 5, 1, 0, 0, 0);
  const tcaUtc = new Date(epochMs + tcaS * 1000).toISOString();
  const missM = Math.hypot(r2[0] - r1[0], r2[1] - r1[1], r2[2] - r1[2]);

  const encounter = {
    kind: "encounter",
    source_format: "TCAS_BUNDLE_REPLAY",
    data_origin: "TCAS BUNDLE REPLAY",
    filename: "",
    title: `OP-A/EO-01 vs OP-B/CMP-07 (${Math.round(missM)} m TCAS)`,
    tca_utc: tcaUtc,
    creation_utc: new Date(epochMs).toISOString(),
    miss_distance_m: missM,
    hbr_m: 20.0,
    obj1: {
      name: "EO-01",
      id: "OP-A/EO-01",
      catalog_name: "TCAS",
      r_eci_m: r1,
      v_eci_ms: v1,
      cov_rtn_m2: tubeToCov(tubeA),
      cov_method: "REACHABILITY_TUBE_3SIG",
      maneuverable: "YES",
      bstar: 0,
      cd_a_m: 0.02,
      cov_missing_off_diag: true,
    },
    obj2: {
      name: "CMP-07",
      id: "OP-B/CMP-07",
      catalog_name: "TCAS",
      r_eci_m: r2,
      v_eci_ms: v2,
      cov_rtn_m2: tubeToCov(tubeB),
      cov_method: "REACHABILITY_TUBE_3SIG",
      maneuverable: bundle.tcas_meta.peer_mode === "cooperative" ? "YES" : "NO",
      bstar: 0,
      cd_a_m: 0.02,
      cov_missing_off_diag: true,
    },
    consistency: null,
  };
  encounter.consistency = computeConsistencyScore(encounter);
  return encounter;
}

function renderConsistencyAndSolver() {
  const enc = state.activeEncounter;
  if (!enc) {
    if (dom.solverMetaRow) dom.solverMetaRow.classList.add("hidden");
    if (dom.consistencyDetails) dom.consistencyDetails.classList.add("hidden");
    if (dom.exportReceiptBtn) dom.exportReceiptBtn.disabled = true;
    if (dom.flightOpsOriginTag) dom.flightOpsOriginTag.textContent = "LOCAL";
    return;
  }
  if (dom.flightOpsOriginTag) {
    dom.flightOpsOriginTag.textContent = enc.data_origin || "LOCAL";
  }
  if (dom.solverMetaRow && dom.solverBackendBadge) {
    const backend = (state.activeSolution && state.activeSolution.solver_backend) || "JS-BPLANE-SOCP (WASM pending CI)";
    const fullText = `SOLVER: ${backend}`;
    dom.solverBackendBadge.textContent = fullText;
    dom.solverBackendBadge.title = fullText;
    dom.solverMetaRow.classList.remove("hidden");
  }
  if (dom.exportReceiptBtn) {
    dom.exportReceiptBtn.disabled = !state.activeReceipt;
  }
  const c = enc.consistency || computeConsistencyScore(enc);
  enc.consistency = c;
  if (dom.consistencyDetails && dom.consistencyBadge && dom.consistencyFlagsList) {
    const cls = c.score >= 90 ? "grade-a" : c.score >= 60 ? "grade-warn" : "grade-bad";
    dom.consistencyBadge.className = `consistency-badge mono ${cls}`;
    const flagSuffix = c.flags.length ? ` · ${c.flags.length} FLAG${c.flags.length === 1 ? "" : "S"}` : "";
    dom.consistencyBadge.textContent = `CONSISTENCY ${c.score}/100 ${c.grade}${flagSuffix}`;
    if (!c.flags.length) {
      dom.consistencyFlagsList.innerHTML = `<li class="ok">All ephemeris, covariance PSD, and velocity checks passed.</li>`;
    } else {
      dom.consistencyFlagsList.innerHTML = c.flags
        .map((f) => `<li class="${escapeHtml(f.severity === "severe" ? "severe" : "warning")}">[${escapeHtml(f.code)}] ${escapeHtml(f.message)}</li>`)
        .join("");
    }
    dom.consistencyDetails.classList.remove("hidden");
  }
}

function renderBPlanePanel() {
  if (!dom.bplaneActiveView || !dom.bplaneEmptyCard || !dom.bplaneStatusTag) return;
  const enc = state.activeEncounter;
  const sol = state.activeSolution;
  const ts = state.activeTradeSpace;

  if (!enc || !sol || !ts) {
    dom.bplaneActiveView.classList.add("hidden");
    dom.bplaneEmptyCard.classList.remove("hidden");
    dom.bplaneStatusTag.className = "bplane-status-tag";
    dom.bplaneStatusTag.textContent = "STANDBY";
    dom.bplaneStatusTag.title = "";
    if (dom.clearEncounterBtn) dom.clearEncounterBtn.classList.add("hidden");
    if (dom.bplaneTitle) dom.bplaneTitle.textContent = "B-PLANE TARGET & TRADE SPACE";
    return;
  }

  dom.bplaneEmptyCard.classList.add("hidden");
  dom.bplaneActiveView.classList.remove("hidden");
  if (dom.clearEncounterBtn) dom.clearEncounterBtn.classList.remove("hidden");
  const isSyntheticSample =
    state.activeEncounterSource === "sample_preview" || enc.data_origin === "SYNTHETIC SAMPLE";
  if (dom.bplaneTitle) {
    const tag = state.activeEncounterSource === "tcas" ? "TCAS B-PLANE" : (isSyntheticSample ? "SAMPLE B-PLANE" : "CDM B-PLANE");
    dom.bplaneTitle.textContent = tag;
  }
  if (isSyntheticSample) {
    dom.bplaneStatusTag.className = "bplane-status-tag sample";
    dom.bplaneStatusTag.textContent = `SAMPLE · ${Math.round(sol.pre_miss_m)}M`;
    dom.bplaneStatusTag.title = "Synthetic LEO sample conjunction (local B-plane preview)";
  } else {
    dom.bplaneStatusTag.className = `bplane-status-tag ${sol.cleared ? "cleared" : "alert"}`;
    dom.bplaneStatusTag.textContent = sol.cleared
      ? `CLEARED${sol.drag_scale > 1.001 ? ` · ${sol.drag_scale.toFixed(2)}×D` : ""}`
      : "BELOW TARGET";
    dom.bplaneStatusTag.title = "";
  }

  const bp = projectToBPlane(enc);
  const scale2 = sol.drag_scale * sol.drag_scale;
  const s1 = bp.sigma1_m * sol.drag_scale;
  const s2 = bp.sigma2_m * sol.drag_scale;
  const thetaDeg = (bp.theta_rad * 180) / Math.PI;
  const [xi0, zeta0] = bp.miss_bplane_m;
  const [px, pz] = sol.post_miss_bplane_m;
  const maxCoord = Math.max(
    1150,
    Math.abs(xi0),
    Math.abs(zeta0),
    Math.abs(px),
    Math.abs(pz),
    s1 * 3.1,
    sol.hbr_m * 2
  );
  const spanM = maxCoord * 1.18;
  const W = 176;
  const H = 124;
  const cx = W / 2;
  const cy = H / 2;
  const halfPlot = Math.min(W, H) * 0.44;
  const k = halfPlot / spanM;
  const toSvg = (x, z) => [cx + x * k, cy - z * k];

  const [xPre, yPre] = toSvg(xi0, zeta0);
  const [xPost, yPost] = toSvg(px, pz);
  const rx1 = Math.max(1.2, s1 * k);
  const ry1 = Math.max(1.2, s2 * k);
  const rx3 = Math.max(2.5, 3 * s1 * k);
  const ry3 = Math.max(2.5, 3 * s2 * k);
  const hbrR = Math.max(2.2, sol.hbr_m * k);
  const kozR = Math.max(4, 1000 * k);
  const spanLabel = formatMiss(spanM);
  const rot = (-thetaDeg).toFixed(2);
  const covNote = scale2 > 1.001 ? `3σ (${sol.drag_scale.toFixed(2)}×)` : "3σ";

  dom.bplaneSvgWrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Encounter B-plane target plot">
      <defs>
        <marker id="bpArrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="4.5" markerHeight="4.5" orient="auto-start-reverse">
          <path d="M 0 0 L 6 3 L 0 6 z" fill="#06B6D4" />
        </marker>
      </defs>
      <rect x="0" y="0" width="${W}" height="${H}" fill="#000000" />
      <line x1="6" y1="${cy}" x2="${W - 6}" y2="${cy}" stroke="rgba(255,255,255,0.12)" stroke-width="0.7" />
      <line x1="${cx}" y1="6" x2="${cx}" y2="${H - 6}" stroke="rgba(255,255,255,0.12)" stroke-width="0.7" />
      <circle cx="${cx}" cy="${cy}" r="${kozR.toFixed(1)}" fill="rgba(239,68,68,0.06)" stroke="rgba(239,68,68,0.38)" stroke-width="0.75" stroke-dasharray="2.5 2.5" />
      <circle cx="${cx}" cy="${cy}" r="${hbrR.toFixed(1)}" fill="rgba(239,68,68,0.32)" stroke="#EF4444" stroke-width="0.8" />
      <g transform="translate(${xPre.toFixed(1)} ${yPre.toFixed(1)}) rotate(${rot})">
        <ellipse cx="0" cy="0" rx="${rx3.toFixed(1)}" ry="${ry3.toFixed(1)}" fill="rgba(255,255,255,0.025)" stroke="rgba(212,212,216,0.45)" stroke-width="0.75" stroke-dasharray="3 2" />
        <ellipse cx="0" cy="0" rx="${rx1.toFixed(1)}" ry="${ry1.toFixed(1)}" fill="rgba(245,158,11,0.09)" stroke="rgba(245,158,11,0.72)" stroke-width="0.8" />
      </g>
      <line x1="${xPre.toFixed(1)}" y1="${yPre.toFixed(1)}" x2="${xPost.toFixed(1)}" y2="${yPost.toFixed(1)}" stroke="#06B6D4" stroke-width="1.2" marker-end="url(#bpArrow)" />
      <g transform="translate(${xPre.toFixed(1)} ${yPre.toFixed(1)})">
        <line x1="-3.2" y1="-3.2" x2="3.2" y2="3.2" stroke="#EF4444" stroke-width="1.2" />
        <line x1="3.2" y1="-3.2" x2="-3.2" y2="3.2" stroke="#EF4444" stroke-width="1.2" />
      </g>
      <circle cx="${xPost.toFixed(1)}" cy="${yPost.toFixed(1)}" r="3.0" fill="#06B6D4" stroke="#000000" stroke-width="0.9" />
      <text x="6" y="10" fill="#71717A" font-size="6.8" font-family="JetBrains Mono, monospace">ζ (N) · ${escapeHtml(covNote)}</text>
      <text x="${W - 6}" y="${cy - 3}" text-anchor="end" fill="#71717A" font-size="6.8" font-family="JetBrains Mono, monospace">ξ (T)</text>
      <text x="${W - 6}" y="${H - 5}" text-anchor="end" fill="#71717A" font-size="6.6" font-family="JetBrains Mono, monospace">±${escapeHtml(spanLabel)}</text>
      <text x="6" y="${H - 5}" fill="#EF4444" font-size="6.4" font-family="JetBrains Mono, monospace">× PRE</text>
      <text x="31" y="${H - 5}" fill="#06B6D4" font-size="6.4" font-family="JetBrains Mono, monospace">● POST</text>
    </svg>
  `;

  dom.bplaneStats.innerHTML = `
    <div class="bp-stat"><span>PRE MISS</span><b class="alert">${escapeHtml(formatMiss(sol.pre_miss_m))}</b></div>
    <div class="bp-stat"><span>POST MISS</span><b class="cyan">${escapeHtml(formatMiss(sol.post_miss_m))}</b></div>
    <div class="bp-stat"><span>Δv MAG</span><b>${escapeHtml(sol.dv_mag_ms.toFixed(3))} m/s</b></div>
    <div class="bp-stat"><span>Pc(F) PRE</span><b class="${sol.pre_pc_foster > 1e-4 ? "alert" : "warn"}">${escapeHtml(formatPc(sol.pre_pc_foster))}</b></div>
    <div class="bp-stat"><span>Pc(F) POST</span><b class="${sol.post_pc_foster <= 1e-6 ? "ok" : "warn"}">${escapeHtml(formatPc(sol.post_pc_foster))}</b></div>
    <div class="bp-stat"><span>Pc(C) POST</span><b class="${sol.post_pc_chan <= 1e-6 ? "ok" : "warn"}">${escapeHtml(formatPc(sol.post_pc_chan))}</b></div>
  `;

  const points = ts.points || [];
  const dvs = points.map((p) => p.dv_mag_ms);
  const minDv = Math.min(...dvs, 0);
  const maxDv = Math.max(...dvs, 1e-6);
  const heatFrag = document.createDocumentFragment();
  points.forEach((pt) => {
    const norm = Math.max(0, Math.min(1, (pt.dv_mag_ms - minDv) / Math.max(1e-6, maxDv - minDv)));
    let bg;
    if (!pt.cleared) {
      bg = "rgba(239, 68, 68, 0.48)";
    } else if (norm < 0.33) {
      bg = `rgba(16, 185, 129, ${(0.28 + (1 - norm) * 0.32).toFixed(2)})`;
    } else if (norm < 0.68) {
      bg = `rgba(6, 182, 212, ${(0.24 + (1 - norm) * 0.28).toFixed(2)})`;
    } else {
      bg = `rgba(245, 158, 11, ${(0.24 + norm * 0.34).toFixed(2)})`;
    }
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = `heatmap-cell mono${Math.abs(pt.lead_orbits - state.leadOrbits) < 0.01 ? " active" : ""}`;
    cell.style.background = bg;
    cell.title = `${pt.lead_orbits} orb · Δv ${pt.dv_mag_ms.toFixed(3)} m/s · Pc(F) ${formatPc(pt.post_pc_foster)}`;
    cell.innerHTML = `<span>${escapeHtml(pt.lead_orbits >= 1 && Number.isInteger(pt.lead_orbits) ? String(pt.lead_orbits) : String(pt.lead_orbits).replace("0.", "."))}</span>`;
    cell.addEventListener("mouseenter", () => {
      if (dom.heatmapReadout) {
        dom.heatmapReadout.textContent = `${pt.lead_orbits.toFixed(2)} orb · Δv ${pt.dv_mag_ms.toFixed(3)} m/s · Pc ${formatPc(pt.post_pc_foster)}${pt.cleared ? " · CLR" : " · LOW"}`;
      }
    });
    cell.addEventListener("click", () => {
      setLeadOrbits(pt.lead_orbits, { immediate3d: true });
    });
    heatFrag.appendChild(cell);
  });
  dom.tradeHeatmap.replaceChildren(heatFrag);

  const leadMin = Math.round(sol.lead_time_s / 60);
  if (dom.leadTimeSlider) dom.leadTimeSlider.value = String(state.leadOrbits);
  if (dom.leadTimeLabel) dom.leadTimeLabel.textContent = `LEAD ${state.leadOrbits.toFixed(2)}O (${leadMin}m)`;
  if (dom.heatmapReadout) {
    dom.heatmapReadout.textContent = `OPT ${ts.recommended_lead_orbits}O · CUR ${state.leadOrbits.toFixed(2)}O · Δv ${sol.dv_mag_ms.toFixed(3)} m/s · Pc ${formatPc(sol.post_pc_foster)}`;
  }
}

async function refreshEncounterReceipt(encounter, solution) {
  try {
    const receipt = await buildEncounterReceipt(encounter, solution);
    if (state.activeEncounter === encounter && state.activeSolution === solution) {
      state.activeReceipt = receipt;
      renderConsistencyAndSolver();
      renderAuditStream();
    }
  } catch (err) {
    console.warn("Encounter receipt SHA-256 unavailable:", err);
    state.activeReceipt = null;
    renderConsistencyAndSolver();
  }
}

async function loadEncounterBundleOnGlobe(encounter, solution, { preserveOffset = false } = {}) {
  const prevTcaS =
    state.bundle && state.bundle.tcas_meta ? Number(state.bundle.tcas_meta.tca_s || 0) : null;
  const offsetFromTca = preserveOffset && prevTcaS !== null ? state.t_s - prevTcaS : 0;

  const bundle = buildEncounterBundle(encounter, solution);
  if (state.activeEncounterSource === "tcas" && state.bundle && state.bundle.wire_packets) {
    bundle.wire_packets = state.bundle.wire_packets;
    bundle.dual_signed_receipt = state.bundle.dual_signed_receipt;
    bundle.tcas_meta.peer_mode = state.bundle.tcas_meta.peer_mode || "cooperative";
  }

  state.bundle = bundle;
  state.playing = false;
  closeAuditDetail();
  ensureDefaultSelectedSat(bundle);
  dom.playPauseBtn.textContent = "PLAY";
  dom.playPauseBtn.classList.remove("playing");
  dom.envIdTag.textContent = bundle.envelope.envelope_id;
  updateFdirHud(bundle);
  syncScenarioUi(bundle);
  renderScrubberTicks(bundle);

  await globe.loadBundle(bundle);
  refreshGanttWindows();
  state.referenceFrame = "RIC";
  const primaryId = bundle.sat_specs[0] ? bundle.sat_specs[0].sat_id : globe.relativeTargetId;
  state.relativeTargetId = primaryId;
  syncRelativeTargetOptions(bundle);
  syncFrameButtons();
  globe.setReferenceFrame("RIC", primaryId);

  const newTcaS = Number(bundle.tcas_meta.tca_s || 0);
  const maxT = bundle.timeline.length ? bundle.timeline[bundle.timeline.length - 1].t_s : newTcaS;
  state.t_s = preserveOffset
    ? Math.max(0, Math.min(maxT, newTcaS + offsetFromTca))
    : Math.min(maxT, newTcaS);
  state.lastFrameIdx = -1;
  updateHudAndTime(true);
}

function scheduleEncounterGlobeReload(immediate = false) {
  if (encounterReloadTimerId !== null) {
    clearTimeout(encounterReloadTimerId);
    encounterReloadTimerId = null;
  }
  const run = () => {
    encounterReloadTimerId = null;
    if (!state.activeEncounter || !state.activeSolution) return;
    loadEncounterBundleOnGlobe(state.activeEncounter, state.activeSolution, { preserveOffset: true });
  };
  if (immediate) run();
  else encounterReloadTimerId = setTimeout(run, 120);
}

function setLeadOrbits(nextLead, { immediate3d = false } = {}) {
  const lead = clampNum(nextLead, 0.25, 6.0, 1.5);
  state.leadOrbits = lead;
  if (!state.activeEncounter) return;
  const sol = solveAvoidanceBurn(state.activeEncounter, {
    leadOrbits: lead,
    dragScale: state.dragScale,
  });
  state.activeSolution = sol;
  renderBPlanePanel();
  renderConsistencyAndSolver();
  refreshEncounterReceipt(state.activeEncounter, sol);
  if (state.activeEncounterSource !== "sample_preview") {
    scheduleEncounterGlobeReload(immediate3d);
  }
}

async function activateEncounter(
  encounter,
  { source = "custom", keepCurrentGlobe = false, initialLeadOrbits = null } = {}
) {
  const ts = computeTradeSpace(encounter, { dragScale: state.dragScale });
  const chosenLead = initialLeadOrbits !== null
    ? clampNum(initialLeadOrbits, 0.25, 6.0, ts.recommended_lead_orbits)
    : ts.recommended_lead_orbits;
  const sol = solveAvoidanceBurn(encounter, {
    leadOrbits: chosenLead,
    dragScale: state.dragScale,
  });

  state.activeEncounter = encounter;
  state.activeEncounterSource = source;
  state.activeTradeSpace = ts;
  state.leadOrbits = chosenLead;
  state.activeSolution = sol;
  state.activeReceipt = null;

  renderConsistencyAndSolver();
  renderBPlanePanel();
  refreshEncounterReceipt(encounter, sol);

  if (!keepCurrentGlobe) {
    const originLbl = encounter.data_origin === "SYNTHETIC SAMPLE" ? "SYNTHETIC SAMPLE" : (encounter.source_format || "USER FILE");
    showNotice(`${originLbl}: ${encounter.title} · Pre ${formatMiss(sol.pre_miss_m)} -> Post ${formatMiss(sol.post_miss_m)} (Δv ${sol.dv_mag_ms.toFixed(3)} m/s). Processed locally.`);
    await loadEncounterBundleOnGlobe(encounter, sol, { preserveOffset: false });
  }
}

function clearEncounter({ userDismissed = false } = {}) {
  if (userDismissed) state.sampleDismissed = true;
  state.activeEncounter = null;
  state.activeEncounterSource = null;
  state.activeTradeSpace = null;
  state.activeSolution = null;
  state.activeReceipt = null;
  renderConsistencyAndSolver();
  renderBPlanePanel();
  renderAuditStream();
}

function renderOmmSelectorPanel(catalog) {
  if (!dom.ommSelectorPanel || !dom.ommObjASelect || !dom.ommObjBSelect) return;
  if (!catalog || !Array.isArray(catalog.objects) || catalog.objects.length < 2) {
    dom.ommSelectorPanel.classList.add("hidden");
    return;
  }
  const makeOpts = () => {
    const frag = document.createDocumentFragment();
    catalog.objects.forEach((obj, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = `${obj.OBJECT_NAME || obj.NORAD_CAT_ID} (${obj.NORAD_CAT_ID})`;
      frag.appendChild(opt);
    });
    return frag;
  };
  dom.ommObjASelect.replaceChildren(makeOpts());
  dom.ommObjBSelect.replaceChildren(makeOpts());
  dom.ommObjASelect.value = "0";
  dom.ommObjBSelect.value = "1";
  if (dom.ommCatalogTag) {
    dom.ommCatalogTag.textContent = `${catalog.source_format} · ${catalog.objects.length} OBJ`;
  }
  if (dom.ommWarnTag) {
    dom.ommWarnTag.textContent = catalog.warnings && catalog.warnings.length ? `${catalog.warnings.length} WARN` : "";
    dom.ommWarnTag.title = (catalog.warnings || []).join(" | ");
  }
  dom.ommSelectorPanel.classList.remove("hidden");
}

async function handleOrbitalText(text, filename = "") {
  showError("");
  try {
    const parsed = parseOrbitalFile(text, filename);
    if (parsed.kind === "encounter") {
      state.activeOmmCatalog = null;
      renderOmmSelectorPanel(null);
      await activateEncounter(parsed, { source: "custom", keepCurrentGlobe: false });
      showToast(`LOADED ${filename || parsed.source_format}`, "info");
      return;
    }
    if (parsed.kind === "omm_catalog") {
      if (parsed.objects.length < 2) {
        showError(`Catalog "${filename || "file"}" has only ${parsed.objects.length} object. Provide at least 2 objects to screen a conjunction.`);
        return;
      }
      state.activeOmmCatalog = parsed;
      renderOmmSelectorPanel(parsed);
      const enc = pairOmmEncounter(parsed.objects[0], parsed.objects[1]);
      enc.filename = filename || "";
      enc.data_origin = "USER_FILE";
      await activateEncounter(enc, { source: "custom", keepCurrentGlobe: false });
      if (parsed.warnings && parsed.warnings.length) {
        showNotice(`USER CATALOG (${parsed.warnings[0]}) · Screened ${enc.title}.`);
      }
      showToast(`SCREENED ${parsed.objects[0].OBJECT_NAME} VS ${parsed.objects[1].OBJECT_NAME}`, "info");
    }
  } catch (err) {
    showError(`Orbital file error: ${err.message || err}`);
    showToast("INVALID ORBITAL FILE", "alert");
  }
}

async function loadSyntheticSampleCdm({ keepCurrentGlobe = false, silent = false } = {}) {
  const sample = createSampleCdmBundle();
  state.activeOmmCatalog = null;
  if (!keepCurrentGlobe) state.sampleDismissed = false;
  renderOmmSelectorPanel(null);
  await activateEncounter(sample.encounter, {
    source: keepCurrentGlobe ? "sample_preview" : "custom",
    keepCurrentGlobe,
  });
  if (!silent) {
    showToast("SYNTHETIC SAMPLE CDM LOADED", "info");
  }
}

function formatFreqMhz(hz) {
  const n = Number(hz);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `${(n / 1e6).toFixed(3)} MHz`;
}

function renderLiveCatalog() {
  if (dom.liveCatalogTag) {
    dom.liveCatalogTag.textContent = state.liveCatalogGroup
      ? state.liveCatalogGroup.toUpperCase()
      : "IDLE";
  }
  document.querySelectorAll(".catalog-btn[data-gp-group]").forEach((btn) => {
    const active = btn.dataset.gpGroup === state.liveCatalogGroup;
    btn.classList.toggle("active", active);
  });
  if (dom.liveCatalogStatus) {
    dom.liveCatalogStatus.textContent = state.liveCatalogStatus || "Select a group to query CelesTrak GP feed.";
    dom.liveCatalogStatus.classList.toggle("warn", Boolean(state.liveCatalogWarn));
  }
  if (dom.liveCatalogList) {
    const objects = Array.isArray(state.liveCatalogObjects) ? state.liveCatalogObjects : [];
    if (!objects.length) {
      dom.liveCatalogList.classList.add("hidden");
      dom.liveCatalogList.innerHTML = "";
    } else {
      dom.liveCatalogList.classList.remove("hidden");
      const frag = document.createDocumentFragment();
      objects.slice(0, 16).forEach((obj) => {
        const name = String(obj.OBJECT_NAME || obj.NORAD_CAT_ID || "UNKNOWN");
        const norad = String(obj.NORAD_CAT_ID ?? "--");
        const inc = Number.isFinite(Number(obj.INCLINATION)) ? `${Number(obj.INCLINATION).toFixed(1)}°` : "--";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "live-catalog-item mono";
        btn.innerHTML = `<b>${escapeHtml(name)}</b><span>NORAD ${escapeHtml(norad)} · INC ${escapeHtml(inc)}</span>`;
        btn.addEventListener("click", () => selectCatalogObject(obj));
        frag.appendChild(btn);
      });
      dom.liveCatalogList.replaceChildren(frag);
    }
  }
  if (dom.liveSatnogsBox) {
    if (!state.liveSatnogsTarget) {
      dom.liveSatnogsBox.classList.add("hidden");
      dom.liveSatnogsBox.innerHTML = "";
    } else {
      dom.liveSatnogsBox.classList.remove("hidden");
      const header = `<b>${escapeHtml(state.liveSatnogsTarget)} RF</b>`;
      const txList = Array.isArray(state.liveSatnogsData) ? state.liveSatnogsData : [];
      if (state.liveSatnogsData === "LOADING") {
        dom.liveSatnogsBox.innerHTML = `${header}<span>Querying SatNOGS...</span>`;
      } else if (!txList.length) {
        dom.liveSatnogsBox.innerHTML = `${header}<span>NO SATNOGS DATA</span>`;
      } else {
        const lines = txList.slice(0, 5).map((tx) => {
          const dl = formatFreqMhz(tx.downlink_low);
          const ul = formatFreqMhz(tx.uplink_low);
          const freq = dl ? `DL ${dl}` : (ul ? `UL ${ul}` : "RF --");
          const mode = tx.mode || tx.description || "UNKNOWN";
          return `<div>${escapeHtml(`${freq} · ${mode}`)}</div>`;
        });
        dom.liveSatnogsBox.innerHTML = `${header}${lines.join("")}`;
      }
    }
  }
}

async function loadCatalogGroup(group) {
  if (state.dataMode !== "live") return;
  state.liveCatalogGroup = group;
  state.liveCatalogObjects = [];
  state.liveCatalogStatus = `Querying ${group}...`;
  state.liveCatalogWarn = false;
  state.liveSatnogsData = null;
  state.liveSatnogsTarget = null;
  renderLiveCatalog();

  const res = await fetchSpaceFeed({ feed: "gp", group });
  if (state.dataMode !== "live" || state.liveCatalogGroup !== group) return;
  if (res.status === "UNAVAILABLE") {
    state.liveCatalogStatus = "EDGE PROXY UNAVAILABLE (STATIC DEV)";
    state.liveCatalogWarn = true;
    state.liveCatalogObjects = [];
    renderLiveCatalog();
    return;
  }
  const items = Array.isArray(res.data) ? res.data : [];
  state.liveCatalogObjects = items;
  state.liveCatalogWarn = items.length === 0;
  state.liveCatalogStatus = items.length
    ? `${items.length} objects loaded (${res.source || "CelesTrak GP"}). Click for SatNOGS RF.`
    : "0 objects returned.";
  renderLiveCatalog();
}

async function selectCatalogObject(obj) {
  if (state.dataMode !== "live" || !obj) return;
  const noradId = obj.NORAD_CAT_ID;
  const label = String(obj.OBJECT_NAME || noradId || "OBJECT");
  state.liveSatnogsTarget = `${label} (${noradId})`;
  state.liveSatnogsData = "LOADING";
  renderLiveCatalog();

  const res = await fetchSpaceFeed({ feed: "satnogs", norad_cat_id: noradId });
  if (state.dataMode !== "live") return;
  if (res.status === "UNAVAILABLE" || !Array.isArray(res.data) || !res.data.length) {
    state.liveSatnogsData = [];
  } else {
    state.liveSatnogsData = res.data;
  }
  renderLiveCatalog();
}

function renderLiveOrbitPanel() {
  const w = state.liveWeather;
  const c = state.liveConjunctions;
  const eonet = Array.isArray(state.liveEonetEvents) ? state.liveEonetEvents : [];
  if (dom.swpcStatusTag) {
    if (!w) {
      dom.swpcStatusTag.textContent = "FETCHING...";
    } else if (w.status === "OFFLINE") {
      dom.swpcStatusTag.textContent = "OFFLINE";
    } else if (w.status === "PARTIAL") {
      dom.swpcStatusTag.textContent = `PARTIAL${w.storm_scale ? ` · ${w.storm_scale}` : ""}`;
    } else {
      dom.swpcStatusTag.textContent = `LIVE SWPC · ${w.storm_scale || "--"} Kp ${w.kp_index !== null ? w.kp_index : "--"}`;
    }
  }
  if (dom.liveKpVal) dom.liveKpVal.textContent = w && w.kp_index !== null ? String(w.kp_index) : "--";
  if (dom.liveScaleVal) {
    dom.liveScaleVal.textContent = w && w.storm_scale ? w.storm_scale : "--";
    dom.liveScaleVal.className = w && w.storm_scale && w.storm_scale !== "G0" ? (w.storm_scale >= "G3" ? "alert" : "warn") : (w && w.storm_scale === "G0" ? "ok" : "");
  }
  if (dom.liveDragVal) dom.liveDragVal.textContent = w && w.drag_multiplier !== null ? `${w.drag_multiplier.toFixed(2)}×` : "--";
  if (dom.liveFlareVal) {
    const fc = w && w.latest_flare ? (w.latest_flare.max_class || w.latest_flare.current_class || "--") : "--";
    dom.liveFlareVal.textContent = fc;
  }
  if (dom.liveAuroraVal) dom.liveAuroraVal.textContent = w ? String((w.aurora_points || []).length) : "0";
  if (dom.liveSrcVal) dom.liveSrcVal.textContent = w ? (w.status === "OFFLINE" ? "OFFLINE" : w.status) : "--";
  if (dom.liveImfBzVal) {
    const bz = w && w.imf && Number.isFinite(Number(w.imf.bz_gsm_nt)) ? Number(w.imf.bz_gsm_nt) : null;
    dom.liveImfBzVal.textContent = bz !== null ? `${bz.toFixed(1)} nT` : "--";
    dom.liveImfBzVal.className = bz !== null ? (bz <= -10 ? "alert" : bz <= -5 ? "warn" : "ok") : "";
  }
  if (dom.liveWindVal) {
    const spd = w && w.solar_wind && Number.isFinite(Number(w.solar_wind.speed_kms))
      ? Number(w.solar_wind.speed_kms)
      : null;
    dom.liveWindVal.textContent = spd !== null ? `${Math.round(spd)} km/s` : "--";
    dom.liveWindVal.className = spd !== null && spd >= 600 ? "warn" : "";
  }
  if (dom.liveGoes6hVal) {
    dom.liveGoes6hVal.textContent = w && w.xray_6h && w.xray_6h.latest_class ? w.xray_6h.latest_class : "--";
  }

  if (dom.liveEonetCount) dom.liveEonetCount.textContent = String(eonet.length);
  if (dom.liveEonetList) {
    if (!eonet.length) {
      dom.liveEonetList.innerHTML = `<div class="live-eonet-empty">${w ? "No open EONET events loaded." : "Fetching NASA EONET..."}</div>`;
    } else {
      const frag = document.createDocumentFragment();
      eonet.slice(0, 12).forEach((ev) => {
        const severe = /wildfire|volcano|storm|cyclone|flood|extreme/i.test(String(ev.category || ""));
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `live-eonet-item mono${severe ? " severe" : ""}`;
        btn.innerHTML = `<b>${escapeHtml(ev.title)}</b><span>${escapeHtml(ev.category || "Event")} · ${escapeHtml(`${Number(ev.lat_deg).toFixed(1)}°, ${Number(ev.lon_deg).toFixed(1)}°`)}</span>`;
        btn.addEventListener("click", () => {
          setLayerState("boresight", false);
          globe.layers3d?.selectEonet?.(ev.id);
          globe.flyToLatLon(ev.lat_deg, ev.lon_deg, 2_800_000);
          globe.forceRender?.();
          showToast(String(ev.title || "EONET EVENT").slice(0, 40), severe ? "alert" : "warn");
        });
        frag.appendChild(btn);
      });
      dom.liveEonetList.replaceChildren(frag);
    }
  }

  renderLiveCatalog();

  if (dom.swpcAlertsWrap && dom.swpcAlertsList) {
    const alerts = (w && Array.isArray(w.alerts)) ? w.alerts : [];
    if (!alerts.length) {
      dom.swpcAlertsWrap.classList.add("hidden");
      dom.swpcAlertsList.innerHTML = "";
    } else {
      dom.swpcAlertsWrap.classList.remove("hidden");
      dom.swpcAlertsList.innerHTML = alerts
        .map((a) => {
          const head = a.product_id ? `<b>${escapeHtml(a.product_id)}</b> ` : "";
          const dt = a.issue_datetime ? `(${escapeHtml(a.issue_datetime.slice(5, 16).replace("T", " "))}Z) ` : "";
          const snippet = String(a.message || "").replace(/\s+/g, " ").slice(0, 140);
          return `<li>${head}${dt}${escapeHtml(snippet)}</li>`;
        })
        .join("");
    }
  }

  if (dom.liveConjList) {
    if (!c) {
      dom.liveConjList.innerHTML = `<div class="live-conj-pending">Checking cached conjunction feed...</div>`;
    } else if (c.status === "LIVE_CACHE" && c.conjunctions.length) {
      dom.liveConjList.innerHTML = c.conjunctions
        .slice(0, 8)
        .map((item) => {
          const rangeStr = formatMiss(item.min_range_m);
          const pcStr = item.max_probability !== null && item.max_probability !== undefined
            ? formatPc(item.max_probability)
            : "--";
          return `
            <div class="live-conj-item">
              <b>${escapeHtml(item.obj1.name)} vs ${escapeHtml(item.obj2.name)}</b>
              <span>TCA ${escapeHtml(item.tca_utc.slice(5, 19).replace("T", " "))}Z · ${escapeHtml(rangeStr)} · Pc ${escapeHtml(pcStr)}</span>
            </div>
          `;
        })
        .join("");
    } else {
      const pendingCron = c.status === "PENDING_CRON";
      const emptyCount = c.conjunctions.length === 0 || Number(c.count) === 0;
      const statusText = pendingCron
        ? "SCHEDULED FEED AWAITING FIRST CRON SYNC"
        : emptyCount
          ? "LIVE FEED CONNECTED · 0 ACTIVE CONJUNCTIONS"
          : "LIVE CONJUNCTION FEED UNAVAILABLE";
      dom.liveConjList.innerHTML = `
        <div class="live-conj-pending">
          <span>${escapeHtml(statusText)} · Offline fixture/sandbox conjunctions remain active.</span>
          <button type="button" id="liveSampleCdmBtn" class="ops-btn ops-btn-cyan mono">LOAD SYNTHETIC SAMPLE</button>
        </div>
      `;
      const btn = document.getElementById("liveSampleCdmBtn");
      if (btn) btn.addEventListener("click", () => loadSyntheticSampleCdm());
    }
  }
}

async function enterLiveOrbitMode() {
  state.dataMode = "live";
  globe.setDataMode("live");
  state.layers = globe.getLayerState();
  syncLayersPopover();
  if (dom.modeReplayBtn) {
    dom.modeReplayBtn.classList.remove("active");
    dom.modeReplayBtn.setAttribute("aria-pressed", "false");
  }
  if (dom.modeLiveBtn) {
    dom.modeLiveBtn.classList.add("active");
    dom.modeLiveBtn.setAttribute("aria-pressed", "true");
  }
  if (dom.liveOrbitPanel) dom.liveOrbitPanel.classList.remove("hidden");
  renderLiveOrbitPanel();

  const [weather, conj, eonet] = await Promise.all([
    fetchLiveSpaceWeather(),
    fetchLiveConjunctions("../data/live-conjunctions.json"),
    fetchLiveEonetEvents(),
  ]);
  if (state.dataMode !== "live") return;

  state.liveWeather = weather;
  state.liveConjunctions = conj;
  state.liveEonetEvents = eonet && Array.isArray(eonet.events) ? eonet.events : [];
  state.dragScale = weather && Number.isFinite(weather.drag_multiplier) ? weather.drag_multiplier : 1.0;

  globe.setEonetEvents(state.liveEonetEvents);
  renderLiveOrbitPanel();
  await globe.setAuroraPoints(weather ? weather.aurora_points : []);
  updateOverlayHud();

  if (state.activeEncounter) {
    const ts = computeTradeSpace(state.activeEncounter, { dragScale: state.dragScale });
    const sol = solveAvoidanceBurn(state.activeEncounter, {
      leadOrbits: state.leadOrbits,
      dragScale: state.dragScale,
    });
    state.activeTradeSpace = ts;
    state.activeSolution = sol;
    renderBPlanePanel();
    renderConsistencyAndSolver();
    refreshEncounterReceipt(state.activeEncounter, sol);
    if (state.activeEncounterSource === "custom") {
      scheduleEncounterGlobeReload(true);
    }
  }
  const toastLbl = weather.status === "OFFLINE" ? "SWPC OFFLINE" : `LIVE SWPC · ${weather.storm_scale || "--"}`;
  showToast(toastLbl, weather.status === "OFFLINE" ? "warn" : "info");
}

function enterReplayMode() {
  state.dataMode = "replay";
  state.dragScale = 1.0;
  state.liveEonetEvents = [];
  state.liveCatalogGroup = null;
  state.liveCatalogObjects = [];
  state.liveCatalogStatus = "Select a group to query CelesTrak GP feed.";
  state.liveCatalogWarn = false;
  state.liveSatnogsData = null;
  state.liveSatnogsTarget = null;
  globe.setEonetEvents([]);
  globe.setDataMode("replay");
  state.layers = globe.getLayerState();
  syncLayersPopover();
  if (dom.modeReplayBtn) {
    dom.modeReplayBtn.classList.add("active");
    dom.modeReplayBtn.setAttribute("aria-pressed", "true");
  }
  if (dom.modeLiveBtn) {
    dom.modeLiveBtn.classList.remove("active");
    dom.modeLiveBtn.setAttribute("aria-pressed", "false");
  }
  if (dom.liveOrbitPanel) dom.liveOrbitPanel.classList.add("hidden");
  globe.setAuroraPoints([]);
  renderLiveCatalog();
  updateOverlayHud();

  if (state.activeEncounter) {
    const ts = computeTradeSpace(state.activeEncounter, { dragScale: 1.0 });
    const sol = solveAvoidanceBurn(state.activeEncounter, {
      leadOrbits: state.leadOrbits,
      dragScale: 1.0,
    });
    state.activeTradeSpace = ts;
    state.activeSolution = sol;
    renderBPlanePanel();
    renderConsistencyAndSolver();
    refreshEncounterReceipt(state.activeEncounter, sol);
    if (state.activeEncounterSource === "custom") {
      scheduleEncounterGlobeReload(true);
    }
  }
}

function readCustomSwarmInputs() {
  const alt = clampNum(dom.csAltInput && dom.csAltInput.value, 160, 36000, 550);
  const inc = clampNum(dom.csIncInput && dom.csIncInput.value, 0, 180, 53);
  const sats = Math.round(clampNum(dom.csSatsInput && dom.csSatsInput.value, 2, 36, 8));
  const fov = clampNum(dom.csFovInput && dom.csFovInput.value, 2, 120, 20);
  const gsLat = clampNum(dom.csGsLatInput && dom.csGsLatInput.value, -90, 90, 1.35);
  const gsLon = clampNum(dom.csGsLonInput && dom.csGsLonInput.value, -180, 180, 103.82);
  const gsPreset = (dom.csGsPreset && dom.csGsPreset.value) || "Custom";
  state.customSwarm = {
    altitudeKm: alt,
    inclinationDeg: inc,
    numSats: sats,
    fovDeg: fov,
    gsPreset,
    gsLatDeg: gsLat,
    gsLonDeg: gsLon,
  };
  if (dom.csAltInput) dom.csAltInput.value = String(alt);
  if (dom.csIncInput) dom.csIncInput.value = String(inc);
  if (dom.csSatsInput) dom.csSatsInput.value = String(sats);
  if (dom.csFovInput) dom.csFovInput.value = String(fov);
  if (dom.csGsLatInput) dom.csGsLatInput.value = String(gsLat);
  if (dom.csGsLonInput) dom.csGsLonInput.value = String(gsLon);
  return state.customSwarm;
}

function syncCustomSwarmInputs() {
  const cfg = state.customSwarm;
  if (dom.csAltInput) dom.csAltInput.value = String(cfg.altitudeKm);
  if (dom.csIncInput) dom.csIncInput.value = String(cfg.inclinationDeg);
  if (dom.csSatsInput) dom.csSatsInput.value = String(cfg.numSats);
  if (dom.csFovInput) dom.csFovInput.value = String(cfg.fovDeg);
  if (dom.csGsPreset) dom.csGsPreset.value = cfg.gsPreset || "Custom";
  if (dom.csGsLatInput) dom.csGsLatInput.value = String(cfg.gsLatDeg);
  if (dom.csGsLonInput) dom.csGsLonInput.value = String(cfg.gsLonDeg);
}

function buildCustomSwarmBundle(sim, cfg) {
  const timeline = sim.timeline || [];
  const startIso = timeline.length ? timeline[0].epoch_utc : "2026-06-01T00:00:00Z";
  const endIso = timeline.length ? timeline[timeline.length - 1].epoch_utc : "2026-06-02T00:00:00Z";
  const interval = `${startIso}/${endIso}`;
  const durationS = timeline.length ? timeline[timeline.length - 1].t_s : 86400;

  const czml = [
    {
      id: "document",
      name: `Sovrelt Custom Swarm (${cfg.numSats} SC @ ${cfg.altitudeKm} km)`,
      version: "1.0",
      clock: {
        interval,
        currentTime: startIso,
        multiplier: 120,
        range: "LOOP_STOP",
        step: "SYSTEM_CLOCK_MULTIPLIER",
      },
    },
  ];

  const gmstTable = timeline.map((f) => gmstFromDate(f.epoch_utc));
  for (const spec of sim.sat_specs) {
    const isScout = spec.role !== "OPTICAL_IMAGER";
    const cartesian = [];
    for (let i = 0; i < timeline.length; i += 1) {
      const f = timeline[i];
      const st = f.sats[spec.sat_id];
      if (!st) continue;
      const lat = (st.lat_deg * Math.PI) / 180;
      const lon = (st.lon_deg * Math.PI) / 180;
      const altM = st.alt_km * 1000;
      const sinL = Math.sin(lat);
      const cosL = Math.cos(lat);
      const nVal = RE_EARTH_M / Math.sqrt(1 - WGS84_E2 * sinL * sinL);
      const xE = (nVal + altM) * cosL * Math.cos(lon);
      const yE = (nVal + altM) * cosL * Math.sin(lon);
      const zE = (nVal * (1 - WGS84_E2) + altM) * sinL;
      const gmst = gmstTable[i];
      const cg = Math.cos(gmst);
      const sg = Math.sin(gmst);
      cartesian.push(
        f.t_s,
        Math.round((cg * xE - sg * yE) * 10) / 10,
        Math.round((sg * xE + cg * yE) * 10) / 10,
        Math.round(zE * 10) / 10
      );
    }
    czml.push({
      id: spec.sat_id,
      name: spec.sat_id,
      availability: interval,
      properties: { role: spec.role, brandColor: isScout ? "#06B6D4" : "#FFFFFF" },
      position: {
        epoch: startIso,
        referenceFrame: "INERTIAL",
        interpolationAlgorithm: "LAGRANGE",
        interpolationDegree: 5,
        cartesian,
      },
      point: {
        color: { rgba: isScout ? [6, 182, 212, 255] : [255, 255, 255, 255] },
        pixelSize: isScout ? 7 : 6,
      },
      path: {
        material: { solidColor: { color: { rgba: isScout ? [6, 182, 212, 160] : [212, 212, 216, 120] } } },
        width: 1.2,
        leadTime: 0,
        trailTime: Math.min(durationS, 3600),
      },
      label: {
        text: spec.sat_id,
        fillColor: { rgba: isScout ? [6, 182, 212, 255] : [255, 255, 255, 255] },
        scale: 0.65,
        pixelOffset: { cartesian2: [10, -10] },
      },
    });
  }

  const lastFleet = timeline.length ? timeline[timeline.length - 1].fleet : { usable_captures: 0, captures_attempted: 0, wasted_downlink_mb: 0 };
  const gs = {
    station_id: sim.ground_station.station_id,
    name: sim.ground_station.name,
    lat_deg: sim.ground_station.lat_deg,
    lon_deg: sim.ground_station.lon_deg,
    min_elevation_deg: sim.ground_station.min_el_deg || 10,
  };

  return {
    czml,
    timeline,
    sat_specs: sim.sat_specs,
    ground_stations: [gs],
    envelope: { ...DEFAULT_ENVELOPE, envelope_id: `walker-${cfg.numSats}sc-${cfg.altitudeKm}km` },
    events: [],
    cues: [],
    verdicts: [],
    cloud_grid: null,
    backend: "js-walker-j2",
    arm: "CUSTOM",
    seed: state.seed,
    faults: [],
    custom_metrics: sim.metrics,
    report: {
      seed: state.seed,
      arm_id: "CUSTOM_SWARM",
      total_captures_attempted: lastFleet.captures_attempted,
      usable_captures: lastFleet.usable_captures,
      usable_imagery_ratio: sim.metrics.est_cloud_yield_pct / 100,
      unique_events_captured: lastFleet.usable_captures,
      cue_to_capture_median_s: 0,
      cue_to_capture_p95_s: 0,
      wasted_downlink_mb: lastFleet.wasted_downlink_mb,
      total_dv_ms: 0,
      slew_energy_wh: 0,
      invariant_violations: 0,
      watchdog_recoveries: 0,
      shield_approved: 0,
      shield_clamped: 0,
      shield_rejected: 0,
      shield_p99_ms: 0,
      time_to_isolate_s: null,
      false_positive_abort_rate: 0,
      delta_v_overhead_ms: 0,
      fdir_mode_counts: {},
      bogus_avoidance_burns: 0,
      consensus_enabled: false,
      stale_packets_dropped: 0,
    },
  };
}

function renderCustomSwarmMetrics(metrics) {
  if (!dom.customSwarmMetrics || !metrics) return;
  const dl = metrics.downlink_bottleneck || "--";
  const dlCls = dl === "CRITICAL" ? "alert" : (dl === "HIGH" || dl === "MODERATE" ? "warn" : "ok");
  const ce = Number(metrics.conjunction_exposure_idx || 0);
  const ceCls = ce >= 65 ? "alert" : (ce >= 35 ? "warn" : "ok");
  dom.customSwarmMetrics.innerHTML = `
    <div class="cs-kv"><span>MAX REV</span><b>${escapeHtml(`${metrics.max_revisit_gap_min}m`)}</b></div>
    <div class="cs-kv"><span>MED REV</span><b>${escapeHtml(`${metrics.median_revisit_min}m`)}</b></div>
    <div class="cs-kv"><span>GS CNT</span><b>${escapeHtml(`${metrics.gs_contact_pct}%`)}</b></div>
    <div class="cs-kv"><span>CLD YLD</span><b class="ok">${escapeHtml(`${metrics.est_cloud_yield_pct}%`)}</b></div>
    <div class="cs-kv"><span>DOWNLINK</span><b class="${dlCls}">${escapeHtml(dl)}</b></div>
    <div class="cs-kv"><span>CONJ EXP</span><b class="${ceCls}">${escapeHtml(ce.toFixed(1))}</b></div>
  `;
  if (dom.customSwarmTag) {
    dom.customSwarmTag.textContent = `${metrics.total_sats} SC · ${metrics.orbital_period_min}m`;
  }
}

async function buildAndLoadCustomSwarm({ initialT = null } = {}) {
  const cfg = readCustomSwarmInputs();
  dom.loadingOverlay.classList.remove("hidden");
  showError("");
  try {
    const sim = simulateCustomSwarm({
      altitudeKm: cfg.altitudeKm,
      inclinationDeg: cfg.inclinationDeg,
      numSats: cfg.numSats,
      fovDeg: cfg.fovDeg,
      gsLatDeg: cfg.gsLatDeg,
      gsLonDeg: cfg.gsLonDeg,
      durationHours: 24,
      stepS: 120,
      seed: state.seed,
    });
    const bundle = buildCustomSwarmBundle(sim, cfg);
    state.scenario = "custom_swarm";
    state.bundle = bundle;
    state.playing = false;
    closeAuditDetail();
    ensureDefaultSelectedSat(bundle);
    dom.playPauseBtn.textContent = "PLAY";
    dom.playPauseBtn.classList.remove("playing");
    syncToggleControls();
    clearEncounter();
    renderCustomSwarmMetrics(sim.metrics);
    if (dom.customSwarmPanel) dom.customSwarmPanel.classList.remove("hidden");
    showNotice(`CUSTOM SWARM: ${cfg.numSats} SC @ ${cfg.altitudeKm} km, ${cfg.inclinationDeg}° inc, FOV ${cfg.fovDeg}° · GS (${cfg.gsLatDeg.toFixed(2)}°, ${cfg.gsLonDeg.toFixed(2)}°).`);
    dom.envIdTag.textContent = bundle.envelope.envelope_id;
    updateFdirHud(bundle);
    syncScenarioUi(bundle);
    renderScrubberTicks(bundle);
    await globe.loadBundle(bundle);
    refreshGanttWindows();
    state.referenceFrame = "FIXED";
    state.relativeTargetId = bundle.sat_specs[0].sat_id;
    syncRelativeTargetOptions(bundle);
    syncFrameButtons();
    globe.setReferenceFrame("FIXED", state.relativeTargetId);
    const maxT = bundle.timeline.length ? bundle.timeline[bundle.timeline.length - 1].t_s : 0;
    state.t_s = initialT !== null ? Math.max(0, Math.min(maxT, initialT)) : 0;
    globe.centerOnConstellation(state.t_s, { instant: true });
    state.lastFrameIdx = -1;
    updateHudAndTime(true);
    showToast(`BUILT ${cfg.numSats}-SC WALKER SWARM`, "info");
  } catch (err) {
    showError(`Custom swarm build failed: ${err.message || err}`);
  } finally {
    dom.loadingOverlay.classList.add("hidden");
  }
}

function serializeHashState() {
  const params = new URLSearchParams();
  params.set("v", "1");
  params.set("scenario", state.scenario);
  params.set("arm", state.arm);
  params.set("seed", String(state.seed));
  if (state.faults.size) {
    params.set("faults", Array.from(state.faults).sort().join(","));
  }
  if (state.fdirReplay && state.fdirReplay !== "nominal") {
    params.set("fdir", state.fdirReplay);
  }
  params.set("frame", state.referenceFrame);
  params.set("target", state.relativeTargetId);
  params.set("t", String(Math.round(state.t_s)));
  params.set("clouds", state.cloudsVisible ? "1" : "0");
  params.set("view", state.viewPreset);
  params.set("mode", state.dataMode);
  params.set("lead", String(state.leadOrbits));
  if (state.scenario === "custom_swarm") {
    const c = state.customSwarm;
    params.set("cs_alt", String(c.altitudeKm));
    params.set("cs_inc", String(c.inclinationDeg));
    params.set("cs_sats", String(c.numSats));
    params.set("cs_fov", String(c.fovDeg));
    params.set("cs_lat", String(c.gsLatDeg));
    params.set("cs_lon", String(c.gsLonDeg));
    params.set("cs_gs", c.gsPreset || "Custom");
  }
  return `#${params.toString()}`;
}

const numericRollRafs = new WeakMap();
const SHARE_ICON_MARKUP = '<circle cx="12" cy="3.5" r="2" /><circle cx="4" cy="8" r="2" /><circle cx="12" cy="12.5" r="2" /><path d="M5.7 7l4.6-2.5M5.7 9l4.6 2.5" />';
const CHECK_ICON_MARKUP = '<path d="M3 8.5l3.2 3.2L13 4.8" />';
let shareResetTimer = 0;

function rollNumericText(el, nextText) {
  if (!el) return;
  const target = String(nextText);
  const prev = el.textContent || "";
  if (prev === target) return;
  const prevRaf = numericRollRafs.get(el);
  if (prevRaf) {
    cancelAnimationFrame(prevRaf);
    numericRollRafs.delete(el);
  }
  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduceMotion || !prev.trim() || typeof requestAnimationFrame !== "function") {
    el.textContent = target;
    return;
  }
  const numPattern = /^([^0-9-]*)(-?\d+(?:\.\d+)?)(.*)$/;
  const fromMatch = numPattern.exec(prev);
  const toMatch = numPattern.exec(target);
  if (!fromMatch || !toMatch || fromMatch[1] !== toMatch[1] || fromMatch[3] !== toMatch[3]) {
    el.textContent = target;
    return;
  }
  const fromVal = Number(fromMatch[2]);
  const toVal = Number(toMatch[2]);
  if (!Number.isFinite(fromVal) || !Number.isFinite(toVal) || fromVal === toVal) {
    el.textContent = target;
    return;
  }
  const decimals = toMatch[2].includes(".") ? toMatch[2].split(".")[1].length : 0;
  const prefix = toMatch[1];
  const suffix = toMatch[3];
  const durationMs = 280;
  const startTime = performance.now();
  const step = (now) => {
    const progress = Math.min(1, (now - startTime) / durationMs);
    const eased = 1 - Math.pow(1 - progress, 3);
    const val = fromVal + (toVal - fromVal) * eased;
    el.textContent = progress >= 1 ? target : `${prefix}${val.toFixed(decimals)}${suffix}`;
    if (progress < 1) {
      numericRollRafs.set(el, requestAnimationFrame(step));
    } else {
      numericRollRafs.delete(el);
    }
  };
  numericRollRafs.set(el, requestAnimationFrame(step));
}

async function copyTextToClipboard(text) {
  let copied = false;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      copied = false;
    }
  }
  if (!copied) {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      copied = document.execCommand("copy");
      ta.remove();
    } catch {
      copied = false;
    }
  }
  return copied;
}

async function copyShareLink() {
  const hash = serializeHashState();
  try {
    window.history.replaceState(null, "", hash);
  } catch {
    window.location.hash = hash;
  }
  const copied = await copyTextToClipboard(window.location.href);
  if (dom.shareLinkBtn) {
    if (shareResetTimer) clearTimeout(shareResetTimer);
    const btn = dom.shareLinkBtn;
    const svg = btn.querySelector("svg");
    const label = btn.querySelector(".btn-label");
    btn.classList.add("copied");
    if (svg) {
      svg.innerHTML = CHECK_ICON_MARKUP;
      svg.classList.remove("is-icon-pop");
      void svg.getBoundingClientRect();
      svg.classList.add("is-icon-pop");
      setTimeout(() => svg.classList.remove("is-icon-pop"), 220);
    }
    if (label) {
      label.textContent = "COPIED";
    } else if (!svg) {
      btn.textContent = "COPIED";
    }
    shareResetTimer = setTimeout(() => {
      btn.classList.remove("copied");
      if (svg) svg.innerHTML = SHARE_ICON_MARKUP;
      if (label) {
        label.textContent = "SHARE";
      } else if (!svg) {
        btn.textContent = "SHARE";
      }
      shareResetTimer = 0;
    }, 2000);
  }
  showToast(copied ? "PERMALINK COPIED" : "HASH UPDATED IN URL", "info");
}

function recordSixSecondClip() {
  if (state.isRecording) return;
  const canvas = globe.getCanvas ? globe.getCanvas() : dom.globeContainer.querySelector("canvas");
  if (!canvas || typeof canvas.captureStream !== "function" || typeof window.MediaRecorder !== "function") {
    showToast("RECORDING UNSUPPORTED IN THIS BROWSER", "warn", 3200);
    return;
  }
  const mimeCandidates = [
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  const mimeType = mimeCandidates.find((m) => {
    try {
      return window.MediaRecorder.isTypeSupported(m);
    } catch {
      return false;
    }
  });
  let stream;
  let recorder;
  try {
    stream = canvas.captureStream(60);
    recorder = mimeType
      ? new window.MediaRecorder(stream, { mimeType })
      : new window.MediaRecorder(stream);
  } catch (err) {
    showToast("RECORDING BLOCKED BY BROWSER", "alert", 3200);
    showError(`Canvas recording unavailable: ${err.message || err}`);
    return;
  }

  const chunks = [];
  let active = true;
  state.isRecording = true;
  if (dom.recClipBtn) {
    dom.recClipBtn.classList.add("recording");
    dom.recClipBtn.textContent = "REC 6s";
    dom.recClipBtn.disabled = true;
  }

  let secsLeft = 6;
  const countdown = setInterval(() => {
    secsLeft -= 1;
    if (secsLeft > 0 && dom.recClipBtn) {
      dom.recClipBtn.textContent = `REC ${secsLeft}s`;
    }
  }, 1000);

  const nudgeRender = () => {
    if (!active) return;
    try {
      if (globe.forceRender) globe.forceRender();
    } catch {
      // ignore transient render errors during stop
    }
    requestAnimationFrame(nudgeRender);
  };
  requestAnimationFrame(nudgeRender);

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };
  recorder.onerror = () => {
    active = false;
    clearInterval(countdown);
    state.isRecording = false;
    stream.getTracks().forEach((tr) => tr.stop());
    if (dom.recClipBtn) {
      dom.recClipBtn.classList.remove("recording");
      dom.recClipBtn.textContent = "REC 6S";
      dom.recClipBtn.disabled = false;
    }
    showToast("RECORDING FAILED", "alert", 3000);
  };
  recorder.onstop = () => {
    active = false;
    clearInterval(countdown);
    state.isRecording = false;
    stream.getTracks().forEach((tr) => tr.stop());
    if (dom.recClipBtn) {
      dom.recClipBtn.classList.remove("recording");
      dom.recClipBtn.textContent = "REC 6S";
      dom.recClipBtn.disabled = false;
    }
    if (!chunks.length) {
      showToast("EMPTY RECORDING", "warn", 2800);
      return;
    }
    const blob = new Blob(chunks, { type: recorder.mimeType || "video/webm" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "sovrelt-console-6s.webm";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("SAVED sovrelt-console-6s.webm", "info", 2600);
  };

  recorder.start(250);
  setTimeout(() => {
    if (recorder.state === "recording") {
      recorder.stop();
    }
  }, 6000);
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
    opt.title = spec.sat_id;
    frag.appendChild(opt);
  }
  dom.relativeTargetSelect.replaceChildren(frag);
  if (bundle.sat_specs.some((s) => s.sat_id === state.relativeTargetId)) {
    dom.relativeTargetSelect.value = state.relativeTargetId;
  } else if (bundle.sat_specs.length) {
    state.relativeTargetId = bundle.sat_specs[0].sat_id;
    dom.relativeTargetSelect.value = state.relativeTargetId;
  }
  dom.relativeTargetSelect.title = dom.relativeTargetSelect.value || "RIC target spacecraft";
}

function syncScenarioUi(bundle) {
  const tcas = Boolean(bundle && bundle.tcas_meta && state.activeEncounterSource !== "custom");
  const isCustomSwarm = state.scenario === "custom_swarm";
  if (dom.customSwarmPanel) {
    dom.customSwarmPanel.classList.toggle("hidden", !isCustomSwarm);
  }
  if (dom.scenarioTag) {
    dom.scenarioTag.textContent = tcas ? "TCAS · 2 OP" : (isCustomSwarm ? "CUSTOM" : "SWARM · 5 SC");
  }
  if (dom.fleetPanelTag) {
    const count = bundle && Array.isArray(bundle.sat_specs) ? bundle.sat_specs.length : tcas ? 2 : 5;
    const altKm = bundle && bundle.sat_specs && bundle.sat_specs[0] ? Math.round(bundle.sat_specs[0].alt_km || 550) : 550;
    dom.fleetPanelTag.textContent = tcas ? `${count} OP · ${altKm} KM` : `${count} SC · ${altKm} KM`;
  }
  if (dom.fdirReplayPanel) {
    dom.fdirReplayPanel.classList.toggle("hidden", tcas || isCustomSwarm || state.activeEncounterSource === "custom");
    if (tcas || isCustomSwarm) dom.fdirReplayPanel.open = false;
  }
  if (dom.fdirReplaySelect) {
    dom.fdirReplaySelect.disabled = tcas || isCustomSwarm;
  }
  if (dom.tcasHandshakePanel) {
    const hasPackets = Boolean(bundle && bundle.tcas_meta && Array.isArray(bundle.wire_packets) && bundle.wire_packets.length);
    dom.tcasHandshakePanel.classList.toggle("hidden", !hasPackets);
  }
  if (bundle && bundle.tcas_meta && Array.isArray(bundle.wire_packets) && bundle.wire_packets.length) {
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
    dom.apiModeBadge.classList.remove("hidden");
  } else {
    dom.apiModeBadge.textContent = "STATIC REPLAY";
    dom.apiModeBadge.classList.remove("live");
    dom.apiModeBadge.classList.add("hidden");
  }
}

const globe = new GlobeController(dom.globeContainer, {
  onSelectSatellite: (satId) => {
    state.selectedSatId = satId;
    state.expandedSatId = satId;
    const idx = currentFrameIndex(state.t_s);
    renderSatCards(idx);
    renderSatInspector(idx, true);
  },
  onEngineReady: (engine, viewMode) => {
    const label = engine === "cesium" ? `CESIUM ${viewMode.toUpperCase()}` : `TACTICAL ${viewMode.toUpperCase()}`;
    dom.rendererBadge.textContent = label;
    dom.toggleDimBtn.textContent = viewMode === "3d" ? "3D/2D" : "2D/3D";
  },
  onSelectEonet: (eventId) => {
    const ev = (state.liveEonetEvents || []).find((item) => item.id === eventId);
    if (ev) {
      setLayerState("boresight", false);
      globe.layers3d?.selectEonet?.(ev.id);
      globe.flyToLatLon(ev.lat_deg, ev.lon_deg, 2_800_000);
      globe.forceRender?.();
      showToast(String(ev.title || "EONET EVENT").slice(0, 40), "warn");
    }
  },
});

const gantt = dom.ganttHost
  ? new GanttStrip(dom.ganttHost, { onSeek: (t) => seekTo(t) })
  : null;
if (gantt) {
  gantt.setCollapsed(window.innerWidth <= 1024);
}

function refreshGanttWindows() {
  if (!gantt || !state.bundle) return;
  const refStations = state.layers.refStations ? REFERENCE_GROUND_STATIONS : [];
  const windows = computeTimelineWindows(state.bundle, refStations);
  const tl = state.bundle.timeline || [];
  const durationS = tl.length ? Number(tl[tl.length - 1].t_s) || 21600 : 21600;
  gantt.setWindows(windows, { durationS, currentT: state.t_s });
}

function syncLayersPopover() {
  if (!dom.layersPopover) return;
  const isLive = state.dataMode === "live";
  const rows = Object.entries(LAYER_REGISTRY).map(([key, cfg]) => {
    const disabled = Boolean(cfg.requiresLive && !isLive);
    const checked = !disabled && Boolean(state.layers[key]);
    const liveBadge = cfg.requiresLive ? `<span class="layer-live-badge">LIVE</span>` : "";
    return `
      <label class="layer-row${disabled ? " is-disabled" : ""}">
        <input type="checkbox" data-layer-key="${escapeHtml(key)}"${checked ? " checked" : ""}${disabled ? " disabled" : ""} />
        <span>${escapeHtml(cfg.label)}</span>
        ${liveBadge}
      </label>
    `;
  });
  dom.layersPopover.innerHTML = `<div class="layers-popover-head">OVERLAY LAYERS</div>${rows.join("")}`;
  dom.layersPopover.querySelectorAll("input[data-layer-key]").forEach((input) => {
    input.addEventListener("change", () => {
      setLayerState(input.dataset.layerKey, input.checked);
    });
  });
}

function syncFaultsBadge() {
  if (!dom.faultsToggleBtn) return;
  const count = state.faults.size;
  dom.faultsToggleBtn.textContent = count > 0 ? `FAULTS (${count})` : "FAULTS";
  dom.faultsToggleBtn.classList.toggle("has-active", count > 0);
}

function positionFaultsPopover() {
  if (!dom.faultsPopover || dom.faultsPopover.hidden || !dom.faultsToggleBtn || !dom.hudTopStack) return;
  if (window.innerWidth <= 1024) {
    dom.faultsPopover.style.top = "";
    dom.faultsPopover.style.left = "";
    dom.faultsPopover.style.right = "";
    return;
  }
  const btnRect = dom.faultsToggleBtn.getBoundingClientRect();
  const stackRect = dom.hudTopStack.getBoundingClientRect();
  const popW = dom.faultsPopover.offsetWidth || 176;
  const top = Math.max(28, Math.round(btnRect.bottom - stackRect.top + 5));
  const desiredLeft = Math.round(btnRect.left - stackRect.left);
  const maxLeft = Math.max(0, Math.round(stackRect.width - popW));
  dom.faultsPopover.style.top = `${top}px`;
  dom.faultsPopover.style.left = `${Math.max(0, Math.min(desiredLeft, maxLeft))}px`;
  dom.faultsPopover.style.right = "auto";
}

function setFaultsPopoverOpen(open) {
  if (!dom.faultsPopover || !dom.faultsToggleBtn) return;
  const next = Boolean(open);
  if (next && dom.layersPopover && !dom.layersPopover.hidden) {
    setLayersPopoverOpen(false);
  }
  dom.faultsPopover.hidden = !next;
  dom.faultsToggleBtn.setAttribute("aria-expanded", next ? "true" : "false");
  dom.faultsToggleBtn.classList.toggle("active", next);
  if (next) positionFaultsPopover();
}

function positionLayersPopover() {
  if (!dom.layersPopover || dom.layersPopover.hidden || !dom.layersBtn || !dom.hudTopStack) return;
  if (window.innerWidth <= 1024) {
    dom.layersPopover.style.top = "";
    dom.layersPopover.style.left = "";
    dom.layersPopover.style.right = "";
    return;
  }
  const btnRect = dom.layersBtn.getBoundingClientRect();
  const stackRect = dom.hudTopStack.getBoundingClientRect();
  const stageRect = dom.viewportStage ? dom.viewportStage.getBoundingClientRect() : stackRect;
  const popW = dom.layersPopover.offsetWidth || 184;
  const popH = dom.layersPopover.offsetHeight || 220;
  const maxTop = Math.max(36, Math.round(stageRect.height - popH - 44));
  const top = Math.max(36, Math.min(Math.round(btnRect.top - stackRect.top), maxTop));
  const leftOfDock = Math.round(btnRect.left - stackRect.left - popW - 8);
  const maxLeft = Math.max(0, Math.round(stackRect.width - popW));
  dom.layersPopover.style.top = `${top}px`;
  dom.layersPopover.style.left = `${Math.max(0, Math.min(leftOfDock, maxLeft))}px`;
  dom.layersPopover.style.right = "auto";
}

function setLayersPopoverOpen(open) {
  if (!dom.layersPopover || !dom.layersBtn) return;
  const next = Boolean(open);
  if (next && dom.faultsPopover && !dom.faultsPopover.hidden) {
    setFaultsPopoverOpen(false);
  }
  if (next) syncLayersPopover();
  dom.layersPopover.hidden = !next;
  dom.layersBtn.setAttribute("aria-expanded", next ? "true" : "false");
  dom.layersBtn.classList.toggle("active", next);
  if (next) positionLayersPopover();
}

function setLayerState(key, enabled) {
  const actual = globe.setLayerState(key, enabled);
  state.layers = globe.getLayerState();
  syncLayersPopover();
  if (key === "refStations") {
    refreshGanttWindows();
  }
  updateOverlayHud();
  syncInspectorBoresightBtn();
  return actual;
}

function updateViewPresetButtons(preset) {
  document.querySelectorAll(".view-btn[data-view]").forEach((b) => {
    const active = b.dataset.view === preset;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", active ? "true" : "false");
  });
}

function handleCameraHotkey(hotkeyId) {
  if (hotkeyId === "global") {
    state.referenceFrame = "FIXED";
    state.viewPreset = "equatorial";
    syncFrameButtons();
    updateViewPresetButtons("equatorial");
    globe.applyCameraHotkey("global");
    state.layers = globe.getLayerState();
    syncLayersPopover();
    updateOverlayHud();
    return;
  }
  if (hotkeyId === "asean") {
    state.referenceFrame = "FIXED";
    state.viewPreset = "singapore";
    syncFrameButtons();
    updateViewPresetButtons("singapore");
    globe.applyCameraHotkey("asean");
    state.layers = globe.getLayerState();
    syncLayersPopover();
    updateOverlayHud();
    return;
  }
  if (hotkeyId === "boresight") {
    if (state.layers.boresight) {
      setLayerState("boresight", false);
      globe.setViewPreset(state.viewPreset || "equatorial");
    } else {
      state.referenceFrame = "FIXED";
      syncFrameButtons();
      globe.applyCameraHotkey("boresight");
      state.layers = globe.getLayerState();
      syncLayersPopover();
      updateOverlayHud();
    }
    return;
  }
  if (hotkeyId === "ric") {
    state.referenceFrame = "RIC";
    syncFrameButtons();
    globe.applyCameraHotkey("ric");
    state.layers = globe.getLayerState();
    syncLayersPopover();
    updateOverlayHud();
    return;
  }
  if (hotkeyId === "terminator") {
    state.referenceFrame = "FIXED";
    syncFrameButtons();
    globe.applyCameraHotkey("terminator");
    state.layers = globe.getLayerState();
    syncLayersPopover();
    updateOverlayHud();
  }
}

function handleEscapeFallback() {
  if (dom.faultsPopover && !dom.faultsPopover.hidden) {
    setFaultsPopoverOpen(false);
    if (dom.faultsToggleBtn) dom.faultsToggleBtn.focus();
    return;
  }
  if (dom.layersPopover && !dom.layersPopover.hidden) {
    setLayersPopoverOpen(false);
    if (dom.layersBtn) dom.layersBtn.focus();
    return;
  }
  if (dom.auditDetailDrawer && !dom.auditDetailDrawer.hidden) {
    closeAuditDetail();
    return;
  }
  if (dom.mobileConsoleNav && !dom.mobileConsoleNav.hidden) {
    setMobileNavOpen(false);
    if (dom.mobileNavToggle) dom.mobileNavToggle.focus();
    return;
  }
  if (state.layers.boresight) {
    setLayerState("boresight", false);
    globe.setViewPreset(state.viewPreset || "equatorial");
    return;
  }
  if (state.focusMode) {
    setFocusMode(false);
    if (dom.focusModeBtn) dom.focusModeBtn.focus();
  }
}

function buildPaletteItems() {
  const items = [];
  if (state.bundle && Array.isArray(state.bundle.sat_specs)) {
    for (const spec of state.bundle.sat_specs) {
      items.push({
        id: `sat-${spec.sat_id}`,
        group: "SAT",
        title: spec.sat_id,
        subtitle: `${spec.role || "SPACECRAFT"} · ${Math.round(spec.alt_km || 550)} km`,
        badge: "FOCUS",
        action: () => {
          setLayerState("boresight", false);
          state.selectedSatId = spec.sat_id;
          state.expandedSatId = spec.sat_id;
          globe.focusSatellite(spec.sat_id);
          const idx = currentFrameIndex(state.t_s);
          renderSatCards(idx);
          renderSatInspector(idx, true);
        },
      });
    }
  }

  const bundleStations = (state.bundle && Array.isArray(state.bundle.ground_stations))
    ? state.bundle.ground_stations
    : [];
  for (const gs of bundleStations) {
    items.push({
      id: `gs-${gs.station_id}`,
      group: "STATION",
      title: gs.name || gs.station_id,
      subtitle: `${Number(gs.lat_deg).toFixed(2)}°, ${Number(gs.lon_deg).toFixed(2)}°`,
      badge: gs.station_id,
      action: () => {
        setLayerState("boresight", false);
        globe.flyToLatLon(gs.lat_deg, gs.lon_deg, 3_200_000);
      },
    });
  }
  for (const gs of REFERENCE_GROUND_STATIONS) {
    items.push({
      id: `ref-${gs.station_id}`,
      group: "STATION",
      title: `${gs.name} [PARTNER REF]`,
      subtitle: `${gs.lat_deg.toFixed(2)}°, ${gs.lon_deg.toFixed(2)}°`,
      badge: gs.station_id,
      action: () => {
        setLayerState("boresight", false);
        setLayerState("refStations", true);
        globe.flyToLatLon(gs.lat_deg, gs.lon_deg, 3_200_000);
      },
    });
  }

  for (const ev of state.liveEonetEvents || []) {
    items.push({
      id: `eonet-${ev.id}`,
      group: "EVENT",
      title: ev.title,
      subtitle: `${ev.category || "EONET"} · ${Number(ev.lat_deg).toFixed(1)}°, ${Number(ev.lon_deg).toFixed(1)}°`,
      badge: "EONET",
      action: () => {
        setLayerState("boresight", false);
        globe.layers3d?.selectEonet?.(ev.id);
        globe.flyToLatLon(ev.lat_deg, ev.lon_deg, 2_800_000);
        globe.forceRender?.();
      },
    });
  }

  const faultLabels = [
    ["GROUND_BLACKOUT", "Ground Station Blackout"],
    ["OPTICAL_DROPOUT", "Optical Payload Dropout"],
    ["ADVERSARIAL_PROPOSAL", "Adversarial Planner Proposal"],
    ["SEU_WATCHDOG", "SEU Watchdog Reset"],
  ];
  for (const [faultId, label] of faultLabels) {
    const active = state.faults.has(faultId);
    items.push({
      id: `fault-${faultId}`,
      group: "FAULT",
      title: label,
      subtitle: faultId,
      badge: active ? "ON" : "OFF",
      action: () => {
        const wasTcas = isTcasScenario();
        const nextFaults = new Set(state.faults);
        if (nextFaults.has(faultId)) nextFaults.delete(faultId);
        else nextFaults.add(faultId);
        runSimulation({
          nextScenario: wasTcas ? "swarm" : state.scenario,
          nextFaults,
          nextFdirReplay: "nominal",
          resetToFixed: wasTcas,
        });
      },
    });
  }

  for (const hk of CAMERA_HOTKEYS) {
    items.push({
      id: `hk-${hk.id}`,
      group: "VIEW",
      title: hk.label,
      subtitle: "Camera preset",
      badge: hk.key,
      action: () => handleCameraHotkey(hk.id),
    });
  }

  for (const [key, cfg] of Object.entries(LAYER_REGISTRY)) {
    const needsLive = Boolean(cfg.requiresLive && state.dataMode !== "live");
    items.push({
      id: `layer-${key}`,
      group: "ACTION",
      title: `Toggle ${cfg.label}`,
      subtitle: needsLive ? "Requires LIVE ORBIT mode" : "Overlay layer",
      badge: needsLive ? "LIVE" : (state.layers[key] ? "ON" : "OFF"),
      action: () => {
        if (needsLive) {
          showToast(`${cfg.label} REQUIRES LIVE ORBIT`, "warn");
          return;
        }
        setLayerState(key, !state.layers[key]);
      },
    });
  }

  for (const obj of (state.liveCatalogObjects || []).slice(0, 20)) {
    items.push({
      id: `cat-${obj.NORAD_CAT_ID}`,
      group: "SAT",
      title: String(obj.OBJECT_NAME || obj.NORAD_CAT_ID),
      subtitle: `NORAD ${obj.NORAD_CAT_ID} · CelesTrak GP`,
      badge: "RF",
      action: () => selectCatalogObject(obj),
    });
  }

  items.push({
    id: "act-play",
    group: "ACTION",
    title: state.playing ? "Pause Simulation" : "Play Simulation",
    subtitle: "Transport control",
    badge: "SPACE",
    action: () => togglePlay(),
  });
  items.push({
    id: "act-focus",
    group: "ACTION",
    title: state.focusMode ? "Exit Focus Mode" : "Enter Focus Mode",
    subtitle: "Hide or show side rails",
    badge: "UI",
    action: () => setFocusMode(!state.focusMode),
  });
  items.push({
    id: "act-mode",
    group: "ACTION",
    title: state.dataMode === "live" ? "Switch to Static Replay" : "Switch to Live Orbit",
    subtitle: "NOAA SWPC / NASA EONET live feeds",
    badge: state.dataMode === "live" ? "REPLAY" : "LIVE",
    action: () => (state.dataMode === "live" ? enterReplayMode() : enterLiveOrbitMode()),
  });

  return items;
}

const palette = new CommandPalette({
  getItems: buildPaletteItems,
  onHotkey: handleCameraHotkey,
  onEscapeFallback: handleEscapeFallback,
});
if (document.body) {
  palette.mount(document.body);
  palette.attach(document);
}

function updateOverlayHud() {
  const summary = globe.getOverlaySummary ? globe.getOverlaySummary() : null;
  if (!summary) return;

  if (dom.overlayTelemetryChips) {
    const rawCues = Array.isArray(summary.activeCues) ? summary.activeCues : [];
    const curT = Number(state.t_s) || 0;
    const dedupMap = new Map();
    for (const c of rawCues) {
      const src = c.source_sat_id || "SRC";
      const primaryTarget = Array.isArray(c.target_sat_ids) && c.target_sat_ids.length
        ? c.target_sat_ids[0]
        : "PEER";
      const key = `${src}->${primaryTarget}`;
      const existing = dedupMap.get(key);
      if (!existing) {
        dedupMap.set(key, c);
      } else {
        const curDist = Math.abs((Number(c.t_s) || 0) - curT);
        const prevDist = Math.abs((Number(existing.t_s) || 0) - curT);
        if (curDist < prevDist || (curDist === prevDist && (Number(c.t_s) || 0) > (Number(existing.t_s) || 0))) {
          dedupMap.set(key, c);
        }
      }
    }
    const cues = [...dedupMap.values()];
    const links = Array.isArray(summary.activeLinks) ? summary.activeLinks : [];
    const bestLink = links.length
      ? links.reduce((best, cur) => (cur.elevation_deg > best.elevation_deg ? cur : best), links[0])
      : null;

    const sig = JSON.stringify({
      c: cues.map((c) => [c.cue_id, c.source_sat_id, c.target_sat_ids, c.t_s]),
      l: bestLink
        ? [
            bestLink.station_id,
            Math.round(bestLink.elevation_deg),
            Math.round(bestLink.slant_range_km),
            Math.round(bestLink.doppler_khz * 10),
            Math.round(bestLink.downlink_mbps),
            links.length,
          ]
        : null,
    });
    if (sig !== state.lastOverlayChipsSig) {
      state.lastOverlayChipsSig = sig;
      if (!cues.length && !bestLink) {
        dom.overlayTelemetryChips.hidden = true;
        dom.overlayTelemetryChips.replaceChildren();
      } else {
        dom.overlayTelemetryChips.hidden = false;
        const frag = document.createDocumentFragment();
        cues.slice(0, 3).forEach((cue) => {
          const src = cue.source_sat_id || "SRC";
          const dst = Array.isArray(cue.target_sat_ids) && cue.target_sat_ids.length
            ? cue.target_sat_ids[0]
            : "PEER";
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "overlay-chip cue-chip mono";
          chip.textContent = `256B CUE · ${src}→${dst}`;
          chip.addEventListener("click", () => {
            seekTo(Number(cue.t_s) || 0);
            if (dst !== "PEER") {
              state.selectedSatId = dst;
              state.expandedSatId = dst;
              globe.focusSatellite(dst);
              const idx = currentFrameIndex(state.t_s);
              renderSatCards(idx);
              renderSatInspector(idx, true);
            }
          });
          frag.appendChild(chip);
        });
        if (bestLink) {
          const sign = bestLink.doppler_khz >= 0 ? "+" : "";
          const extra = links.length > 1 ? ` +${links.length - 1}` : "";
          const chip = document.createElement("span");
          chip.className = "overlay-chip rf-chip mono";
          chip.textContent = `${bestLink.station_id} · EL ${Math.round(bestLink.elevation_deg)}° · ${Math.round(bestLink.slant_range_km)} km · ${sign}${bestLink.doppler_khz.toFixed(1)} kHz · ${Math.round(bestLink.downlink_mbps)} Mbps${extra}`;
          frag.appendChild(chip);
        }
        dom.overlayTelemetryChips.replaceChildren(frag);
      }
    }
  }

  if (dom.boresightHud) {
    const bt = state.layers.boresight ? summary.boresightTelemetry : null;
    const bsSig = bt
      ? `${bt.sat_id}|${bt.alt_km}|${bt.gsd_m}|${bt.off_nadir_deg}|${bt.cloud_frac}|${bt.shadow_state}|${bt.solar_w}|${bt.shutter_flash}`
      : "OFF";
    if (bsSig !== state.lastBoresightSig) {
      state.lastBoresightSig = bsSig;
      if (!bt) {
        dom.boresightHud.hidden = true;
        dom.boresightHud.classList.remove("shutter-flash");
      } else {
        dom.boresightHud.hidden = false;
        dom.boresightHud.classList.toggle("shutter-flash", Boolean(bt.shutter_flash));
        if (dom.bsSatId) dom.bsSatId.textContent = String(bt.sat_id || "--");
        if (dom.bsAlt) dom.bsAlt.textContent = `${Number(bt.alt_km).toFixed(1)} km`;
        if (dom.bsGsd) dom.bsGsd.textContent = `${Number(bt.gsd_m).toFixed(2)} m`;
        if (dom.bsOffNadir) dom.bsOffNadir.textContent = `${Number(bt.off_nadir_deg).toFixed(1)}°`;
        if (dom.bsCloud) {
          dom.bsCloud.textContent = bt.cloud_frac !== null && bt.cloud_frac !== undefined
            ? `${Math.round(Number(bt.cloud_frac) * 100)}%`
            : "--";
        }
        if (dom.bsPower) dom.bsPower.textContent = `${bt.shadow_state} / ${bt.solar_w} W`;
      }
    }
  }
  syncInspectorBoresightBtn();
}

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

function getInspectedSatId() {
  const specs = state.bundle && Array.isArray(state.bundle.sat_specs) ? state.bundle.sat_specs : [];
  if (!specs.length) return state.selectedSatId || "OPT-1";
  if (state.selectedSatId && specs.some((s) => s.sat_id === state.selectedSatId)) {
    return state.selectedSatId;
  }
  if (specs.some((s) => s.sat_id === "OPT-1")) return "OPT-1";
  return specs[0].sat_id;
}

function ensureDefaultSelectedSat(bundle) {
  const specs = bundle && Array.isArray(bundle.sat_specs) ? bundle.sat_specs : [];
  if (!specs.length) return;
  if (!state.selectedSatId || !specs.some((s) => s.sat_id === state.selectedSatId)) {
    state.selectedSatId = specs.some((s) => s.sat_id === "OPT-1") ? "OPT-1" : specs[0].sat_id;
  }
  state.lastInspectorSig = "";
}

function formatRoleBadge(role) {
  const raw = String(role || "SPACECRAFT").toUpperCase();
  if (raw === "OPTICAL_IMAGER") return "OPTICAL";
  if (raw === "SAR_SCOUT") return "SAR SCOUT";
  if (raw === "RF_SCOUT") return "RF SCOUT";
  if (raw === "COMPUTE_NODE") return "COMPUTE";
  return raw.replaceAll("_", " ");
}

function formatModeShort(mode) {
  if (mode === "NOMINAL") return "NOM";
  if (mode === "SLEWING") return "SLW";
  if (mode === "IMAGING") return "IMG";
  if (mode === "SAFE_HOLD") return "HOLD";
  return String(mode || "--");
}

function interpolateSatTelemetry(bundle, satId, t_s, frameIdx) {
  const tl = bundle && Array.isArray(bundle.timeline) ? bundle.timeline : [];
  if (!tl.length) return null;
  const f0 = tl[frameIdx];
  const s0 = f0 && f0.sats ? f0.sats[satId] : null;
  if (!s0) return null;
  const f1 = tl[frameIdx + 1];
  const s1 = f1 && f1.sats ? f1.sats[satId] : null;
  if (!s1 || !Number.isFinite(f1.t_s) || f1.t_s <= f0.t_s) return s0;
  const alpha = Math.max(0, Math.min(1, (t_s - f0.t_s) / (f1.t_s - f0.t_s)));
  if (alpha <= 0.001) return s0;
  let dLon = s1.lon_deg - s0.lon_deg;
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  let lon = s0.lon_deg + dLon * alpha;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  return {
    ...s0,
    lat_deg: s0.lat_deg + (s1.lat_deg - s0.lat_deg) * alpha,
    lon_deg: lon,
    alt_km: s0.alt_km + (s1.alt_km - s0.alt_km) * alpha,
    soc_pct: s0.soc_pct + (s1.soc_pct - s0.soc_pct) * alpha,
    dv_remaining_ms: s0.dv_remaining_ms + (s1.dv_remaining_ms - s0.dv_remaining_ms) * alpha,
    off_nadir_deg: s0.off_nadir_deg + (s1.off_nadir_deg - s0.off_nadir_deg) * alpha,
    sun_angle_deg: s0.sun_angle_deg + (s1.sun_angle_deg - s0.sun_angle_deg) * alpha,
    temp_c: s0.temp_c + (s1.temp_c - s0.temp_c) * alpha,
  };
}

function syncInspectorBoresightBtn() {
  if (!dom.inspBoresightBtn) return;
  const satId = getInspectedSatId();
  const active = Boolean(state.layers.boresight && state.relativeTargetId === satId);
  dom.inspBoresightBtn.classList.toggle("active", active);
  dom.inspBoresightBtn.setAttribute("aria-pressed", active ? "true" : "false");
  dom.inspBoresightBtn.textContent = active ? "EXIT POV" : "SENSOR POV";
}

function renderSatInspector(frameIdx, force = false) {
  if (!dom.satInspectorPanel || !state.bundle || !state.bundle.timeline.length) return;
  const bundle = state.bundle;
  const satId = getInspectedSatId();
  if (!satId) return;
  const spec = (bundle.sat_specs || []).find((s) => s.sat_id === satId);
  const st = interpolateSatTelemetry(bundle, satId, state.t_s, frameIdx);
  if (!st) return;

  const env = bundle.envelope || DEFAULT_ENVELOPE;
  const latStr = `${Math.abs(st.lat_deg).toFixed(2)}°${st.lat_deg >= 0 ? "N" : "S"}`;
  const lonStr = `${Math.abs(st.lon_deg).toFixed(1)}°${st.lon_deg >= 0 ? "E" : "W"}`;
  const altStr = `${Number(st.alt_km).toFixed(1)} km`;
  const coordsStr = `${latStr} ${lonStr}`;
  const socPct = Math.max(0, Math.min(100, Number(st.soc_pct)));
  const socStr = `${socPct.toFixed(1)}%`;
  const maxDv = Number(spec && spec.propellant_dv_ms) > 0 ? Number(spec.propellant_dv_ms) : 15;
  const dvVal = Math.max(0, Number(st.dv_remaining_ms));
  const dvPct = Math.max(0, Math.min(100, (dvVal / maxDv) * 100));
  const dvStr = `${dvVal.toFixed(1)} m/s`;
  const conjStr =
    st.min_conjunction_dist_m >= 1e7
      ? "CLR"
      : `${Math.round(st.min_conjunction_dist_m).toLocaleString("en-US")} m`;
  const sunPart = st.in_eclipse ? "ECL" : `${Math.round(st.sun_angle_deg)}°`;
  const modeShort = formatModeShort(st.mode);
  const sunModeStr = `${sunPart} · ${modeShort}`;
  const pwrStr = st.in_eclipse ? "0W ECL" : `${estSolarInputW(st)}W`;
  const nadirStr = `${Number(st.off_nadir_deg).toFixed(1)}°`;
  const tempStr = `${Number(st.temp_c).toFixed(1)}°C`;

  const sig = `${satId}|${altStr}|${coordsStr}|${socStr}|${dvStr}|${conjStr}|${sunModeStr}|${pwrStr}|${nadirStr}|${tempStr}`;
  if (!force && sig === state.lastInspectorSig) return;
  state.lastInspectorSig = sig;

  const roleLabel = formatRoleBadge(spec && spec.role);
  if (dom.inspSatId) dom.inspSatId.textContent = `${satId} · ${roleLabel}`;
  if (dom.inspAlt) dom.inspAlt.textContent = altStr;
  if (dom.inspCoords) dom.inspCoords.textContent = coordsStr;

  const socClass = socPct <= env.min_soc_pct + 5 ? "critical" : socPct < 45 ? "low" : "";
  if (dom.inspSocVal) {
    dom.inspSocVal.textContent = socStr;
    dom.inspSocVal.className = `insp-val${socClass === "critical" ? " alert" : socClass === "low" ? " warn" : " ok"}`;
  }
  if (dom.inspSocBar) {
    dom.inspSocBar.style.width = `${socPct.toFixed(1)}%`;
    dom.inspSocBar.className = `insp-bar-fill${socClass ? ` ${socClass}` : ""}`;
  }

  const dvClass = dvVal <= env.min_dv_reserve_ms ? "critical" : dvVal <= env.min_dv_reserve_ms * 1.5 ? "low" : "cyan";
  if (dom.inspDvVal) {
    dom.inspDvVal.textContent = dvStr;
    dom.inspDvVal.className = `insp-val${dvClass === "critical" ? " alert" : dvClass === "low" ? " warn" : ""}`;
  }
  if (dom.inspDvBar) {
    dom.inspDvBar.style.width = `${dvPct.toFixed(1)}%`;
    dom.inspDvBar.className = `insp-bar-fill ${dvClass}`;
  }

  const conjClass =
    st.min_conjunction_dist_m < env.conjunction_floor_m
      ? "alert"
      : st.min_conjunction_dist_m < env.conjunction_floor_m * 1.8
        ? "warn"
        : "ok";
  if (dom.inspConj) {
    dom.inspConj.textContent = conjStr;
    dom.inspConj.className = `insp-val ${conjClass}`;
  }

  const sunClass =
    st.mode === "SAFE_HOLD"
      ? "alert"
      : st.in_eclipse || st.sun_angle_deg < env.sun_keepout_half_angle_deg + 8
        ? "warn"
        : st.mode === "IMAGING"
          ? "cyan"
          : "";
  if (dom.inspSunMode) {
    dom.inspSunMode.textContent = sunModeStr;
    dom.inspSunMode.className = `insp-val${sunClass ? ` ${sunClass}` : ""}`;
  }
  if (dom.inspPwr) {
    dom.inspPwr.textContent = pwrStr;
    dom.inspPwr.className = st.in_eclipse ? "warn" : "";
  }
  if (dom.inspNadir) dom.inspNadir.textContent = nadirStr;
  if (dom.inspTemp) dom.inspTemp.textContent = tempStr;
  syncInspectorBoresightBtn();
}

function renderSatCards(frameIdx) {
  const bundle = state.bundle;
  if (!bundle || !bundle.timeline.length) return;
  const frame = bundle.timeline[frameIdx];
  const env = bundle.envelope;
  const activeSatId = getInspectedSatId();

  const frag = document.createDocumentFragment();
  for (const spec of bundle.sat_specs) {
    const st = frame.sats[spec.sat_id];
    if (!st) continue;
    const isScout = spec.role !== "OPTICAL_IMAGER";
    const isSelected = spec.sat_id === activeSatId;
    const card = document.createElement("div");
    card.className = "sat-card";
    card.setAttribute("role", "button");
    card.setAttribute("aria-pressed", isSelected ? "true" : "false");
    card.tabIndex = 0;
    if (isSelected) card.classList.add("selected");
    if (st.mode === "SAFE_HOLD" || st.seu_active) card.classList.add("safe-hold");

    const socClass = st.soc_pct <= env.min_soc_pct + 5 ? "critical" : st.soc_pct < 45 ? "low" : "";
    const conjStr =
      st.min_conjunction_dist_m >= 1e7
        ? "CLR"
        : st.min_conjunction_dist_m >= 10000
          ? `${Math.round(st.min_conjunction_dist_m / 1000)}km`
          : `${Math.round(st.min_conjunction_dist_m)}m`;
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
    const modeShort = formatModeShort(st.mode);

    const modeBadgeHtml = st.in_eclipse
      ? (st.mode === "NOMINAL"
          ? `<span class="mode-badge ECLIPSE">ECLIPSE</span>`
          : `<span class="mode-badge ECLIPSE">ECLIPSE</span><span class="mode-badge ${escapeHtml(st.mode)}">${escapeHtml(modeShort)}</span>`)
      : `<span class="mode-badge ${escapeHtml(st.mode)}">${escapeHtml(modeShort)}</span>`;

    card.innerHTML = `
      <div class="sat-line1">
        <div class="sat-id-wrap">
          <span class="sat-dot ${escapeHtml(st.mode)}" aria-hidden="true"></span>
          <span class="sat-id mono">${escapeHtml(spec.sat_id)}</span>
          <span class="role-chip mono">${escapeHtml(roleShort)}</span>
        </div>
        <div class="sat-right-meta mono">
          ${modeBadgeHtml}
          <span class="soc-pct">${st.soc_pct.toFixed(1)}%</span>
        </div>
      </div>
      <div class="sat-line2 mono">
        <div class="soc-track"><div class="soc-fill ${socClass}" style="width:${Math.max(0, Math.min(100, st.soc_pct)).toFixed(1)}%"></div></div>
        <span class="sat-inline-kv">dV <b>${st.dv_remaining_ms.toFixed(1)}</b></span>
        <span class="sat-inline-kv">CONJ <b class="${conjClass}">${escapeHtml(conjStr)}</b></span>
        <span class="sat-inline-kv"><b class="${sunClass}">${escapeHtml(sunText)}</b></span>
      </div>
    `;
    const activateCard = () => {
      state.selectedSatId = spec.sat_id;
      state.expandedSatId = spec.sat_id;
      globe.focusSatellite(spec.sat_id);
      const idx = currentFrameIndex(state.t_s);
      renderSatCards(idx);
      renderSatInspector(idx, true);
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

function isSameVerdict(a, b) {
  if (!a || !b) return false;
  if (a.proposal_id && b.proposal_id) return a.proposal_id === b.proposal_id;
  return a.audit_hash_sha256 === b.audit_hash_sha256 && a.t_s === b.t_s && a.sat_id === b.sat_id;
}

function closeAuditDetail() {
  state.selectedAuditVerdict = null;
  if (dom.auditDetailDrawer) {
    dom.auditDetailDrawer.hidden = true;
    dom.auditDetailDrawer.innerHTML = "";
  }
  if (dom.auditPanel) {
    dom.auditPanel.classList.remove("has-drawer");
  }
  if (dom.auditList) {
    dom.auditList.querySelectorAll(".audit-row.is-inspected").forEach((el) => {
      el.classList.remove("is-inspected");
    });
  }
}

function openAuditDetail(verdict) {
  if (!verdict || !dom.auditDetailDrawer) return;
  state.selectedAuditVerdict = verdict;
  const fullHash = String(verdict.audit_hash_sha256 || "");
  const codes = Array.isArray(verdict.violated_codes) ? verdict.violated_codes : [];
  const codesMarkup = codes.length
    ? `<div class="audit-codes">${codes
        .map((c) => {
          const severe = c === "WATCHDOG_SEU_SAFE_HOLD" || c === "CONJUNCTION_CORRIDOR" || c === "SUN_KEEPOUT_CONE";
          return `<span class="code-pill ${severe ? "severe" : ""}">${escapeHtml(c)}</span>`;
        })
        .join("")}</div>`
    : `<b class="ok">NONE</b>`;
  const dvMs = Number.isFinite(Number(verdict.issued_dv_ms)) ? `${Number(verdict.issued_dv_ms).toFixed(3)} m/s` : "--";
  const solveMs = Number.isFinite(Number(verdict.solve_ms)) ? `${Number(verdict.solve_ms).toFixed(4)} ms` : "--";
  const tLabel = Number.isFinite(Number(verdict.t_s)) ? formatElapsed(verdict.t_s) : "TCA";

  dom.auditDetailDrawer.innerHTML = `
    <div class="audit-drawer-head">
      <span class="audit-drawer-title">VERDICT INSPECTOR</span>
      <span class="dec-badge ${escapeHtml(verdict.decision || "APPROVED")}">${escapeHtml(verdict.decision || "--")}</span>
      <button type="button" id="auditDetailCloseBtn" class="audit-drawer-close" aria-label="Close verdict inspector">&times;</button>
    </div>
    <div class="audit-drawer-grid">
      <div class="audit-drawer-kv">
        <span>PROPOSAL ID</span>
        <b title="${escapeHtml(verdict.proposal_id || "--")}">${escapeHtml(verdict.proposal_id || "LOCAL-BPLANE")}</b>
      </div>
      <div class="audit-drawer-kv">
        <span>SPACECRAFT · TIME</span>
        <b>${escapeHtml(`${verdict.sat_id || "--"} · ${tLabel}`)}</b>
      </div>
      <div class="audit-drawer-kv">
        <span>ISSUED MODE</span>
        <b>${escapeHtml(verdict.issued_mode || "--")}</b>
      </div>
      <div class="audit-drawer-kv">
        <span>ISSUED ΔV · SOLVE</span>
        <b>${escapeHtml(`${dvMs} · ${solveMs}`)}</b>
      </div>
      <div class="audit-drawer-kv full">
        <span>VIOLATED CODES</span>
        ${codesMarkup}
      </div>
    </div>
    <div class="audit-drawer-hash-row">
      <span class="audit-drawer-hash" title="${escapeHtml(fullHash || "Unavailable")}">${escapeHtml(fullHash ? `SHA256 ${fullHash.slice(0, 22)}…` : "SHA256 UNAVAILABLE")}</span>
      <button type="button" id="copyVerdictHashBtn" class="audit-copy-btn mono"${fullHash ? "" : " disabled"}>COPY SHA-256</button>
    </div>
  `;
  dom.auditDetailDrawer.hidden = false;
  if (dom.auditPanel) {
    dom.auditPanel.classList.add("has-drawer");
  }
  const closeBtn = document.getElementById("auditDetailCloseBtn");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => closeAuditDetail());
  }
  const copyBtn = document.getElementById("copyVerdictHashBtn");
  if (copyBtn && fullHash) {
    copyBtn.addEventListener("click", async () => {
      const ok = await copyTextToClipboard(fullHash);
      copyBtn.textContent = ok ? "COPIED" : "COPY FAILED";
      copyBtn.classList.toggle("copied", ok);
      showToast(ok ? `COPIED SHA-256 ${fullHash.slice(0, 10)}…` : "CLIPBOARD UNAVAILABLE", ok ? "info" : "warn");
      setTimeout(() => {
        if (copyBtn.isConnected) {
          copyBtn.textContent = "COPY SHA-256";
          copyBtn.classList.remove("copied");
        }
      }, 1800);
    });
  }
}

function renderAuditStream() {
  const bundle = state.bundle;
  if (!bundle) return;
  const rep = bundle.report;
  rollNumericText(dom.cntApproved, String(rep.shield_approved));
  rollNumericText(dom.cntClamped, String(rep.shield_clamped));
  rollNumericText(dom.cntRejected, String(rep.shield_rejected));
  rollNumericText(dom.cntP99, `${rep.shield_p99_ms.toFixed(2)}ms`);
  dom.shieldBackendTag.textContent = bundle.backend || "qoco-socp";

  let rows = bundle.verdicts || [];
  if (state.auditFilter === "FLAGGED") {
    rows = rows.filter((v) => v.decision === "CLAMPED" || v.decision === "REJECTED");
  } else if (state.auditFilter === "CONJ") {
    rows = rows.filter((v) => v.violated_codes.includes("CONJUNCTION_CORRIDOR"));
  }

  if (!rows.length) {
    if (state.auditFilter === "ALL" && state.activeEncounter && state.activeSolution) {
      const rawTca = state.bundle.tcas_meta && state.bundle.tcas_meta.tca_s;
      const tcaS = rawTca !== null && rawTca !== undefined ? Number(rawTca) : NaN;
      const hasTca = Number.isFinite(tcaS);
      const timeLabel = hasTca ? formatElapsed(tcaS).slice(2) : "TCA";
      const satId = String(
        (state.activeEncounter.obj1 && state.activeEncounter.obj1.name) ||
        (state.bundle.sat_specs && state.bundle.sat_specs[0] && state.bundle.sat_specs[0].sat_id) ||
        "OP-A"
      );
      const decision = state.activeSolution.cleared ? "APPROVED" : "REJECTED";
      const codeLabel = state.activeSolution.cleared ? "BPLANE_CLEARED" : "BPLANE_BELOW_TARGET";
      const fullHash =
        state.activeReceipt && state.activeReceipt.digest_sha256_hex
          ? String(state.activeReceipt.digest_sha256_hex)
          : "";
      const hashLabel = fullHash ? fullHash.slice(0, 12) : "LOCAL";
      const syntheticVerdict = {
        proposal_id: "BPLANE-SOCP-LOCAL",
        sat_id: satId,
        t_s: hasTca ? tcaS : 0,
        decision,
        issued_mode: state.activeSolution.cleared ? "AVOIDANCE_BURN" : "ALERT",
        issued_dv_ms: state.activeSolution.dv_mag_ms,
        solve_ms: state.activeSolution.solve_ms ?? 0,
        violated_codes: [codeLabel],
        audit_hash_sha256: fullHash,
      };
      const row = document.createElement("div");
      row.className = "audit-row";
      row.setAttribute("role", "button");
      row.tabIndex = 0;
      if (hasTca && Math.abs(tcaS - state.t_s) <= 30) row.classList.add("current");
      if (isSameVerdict(syntheticVerdict, state.selectedAuditVerdict)) row.classList.add("is-inspected");
      row.innerHTML = `
        <div class="audit-row-top">
          <span class="audit-t">${escapeHtml(timeLabel)}</span>
          <span class="audit-sat" title="${escapeHtml(satId)}">${escapeHtml(satId)}</span>
          <span class="dec-badge ${escapeHtml(decision)}">${escapeHtml(decision)}</span>
          <span class="audit-hash" title="${escapeHtml(fullHash || "Client-side B-plane verdict")}">${escapeHtml(hashLabel)}</span>
        </div>
        <div class="audit-codes"><span class="code-pill ${state.activeSolution.cleared ? "" : "severe"}">${escapeHtml(codeLabel)}</span></div>
      `;
      const activateRow = () => {
        openAuditDetail(syntheticVerdict);
        if (hasTca) seekTo(tcaS);
        else renderAuditStream();
      };
      row.addEventListener("click", activateRow);
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.code === "Space") {
          e.preventDefault();
          e.stopPropagation();
          activateRow();
        }
      });
      dom.auditList.replaceChildren(row);
      return;
    }
    if (state.auditFilter === "ALL" && state.scenario === "custom_swarm") {
      dom.auditList.innerHTML = '<div class="audit-empty">Custom Walker swarm preview (unshielded).</div>';
      return;
    }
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
    if (isSameVerdict(v, state.selectedAuditVerdict)) row.classList.add("is-inspected");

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
      openAuditDetail(v);
      seekTo(v.t_s);
      globe.focusSatellite(v.sat_id);
      renderSatInspector(currentFrameIndex(state.t_s), true);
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

  renderSatInspector(fIdx, force);
  syncTcasHandshakeHighlight();
  if (gantt) gantt.updateTime(state.t_s);
  globe.setTime(state.t_s);
  updateOverlayHud();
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
  syncFaultsBadge();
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
  initialT = null,
  initialFrame = null,
  initialTarget = null,
  initialLead = null,
} = {}) {
  if (nextScenario === "custom_swarm") {
    await buildAndLoadCustomSwarm({ initialT });
    return;
  }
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
    closeAuditDetail();
    ensureDefaultSelectedSat(bundle);
    dom.playPauseBtn.textContent = "PLAY";
    dom.playPauseBtn.classList.remove("playing");
    dom.envIdTag.textContent = bundle.envelope.envelope_id;
    updateFdirHud(bundle);

    state.activeOmmCatalog = null;
    renderOmmSelectorPanel(null);
    if (bundle.tcas_meta) {
      const tcasEnc = extractEncounterFromTcasBundle(bundle);
      if (tcasEnc) {
        await activateEncounter(tcasEnc, {
          source: "tcas",
          keepCurrentGlobe: true,
          initialLeadOrbits: initialLead,
        });
      } else {
        clearEncounter();
      }
    } else if (state.activeEncounterSource !== "sample_preview") {
      clearEncounter();
    }
    syncScenarioUi(bundle);

    renderScrubberTicks(bundle);
    await globe.loadBundle(bundle);
    refreshGanttWindows();
    if (initialFrame === "FIXED" || initialFrame === "RIC") {
      state.referenceFrame = initialFrame;
      state.relativeTargetId =
        initialTarget && bundle.sat_specs.some((s) => s.sat_id === initialTarget)
          ? initialTarget
          : (bundle.sat_specs[0] ? bundle.sat_specs[0].sat_id : globe.relativeTargetId);
      syncRelativeTargetOptions(bundle);
      syncFrameButtons();
      globe.setReferenceFrame(state.referenceFrame, state.relativeTargetId);
    } else if (bundle.tcas_meta) {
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
    const maxT = bundle.timeline.length ? bundle.timeline[bundle.timeline.length - 1].t_s : 0;
    state.t_s = initialT !== null ? Math.max(0, Math.min(maxT, initialT)) : pickInterestingStartT(bundle);
    if (state.referenceFrame !== "RIC") {
      if (state.viewPreset === "singapore") {
        globe.setViewPreset("singapore", { instant: true });
      } else {
        globe.centerOnConstellation(state.t_s, { instant: true });
      }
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
  if (dom.cmdPaletteBtn) {
    dom.cmdPaletteBtn.addEventListener("click", () => palette.toggle());
  }

  if (dom.faultsToggleBtn && dom.faultsPopover) {
    dom.faultsToggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setFaultsPopoverOpen(dom.faultsPopover.hidden);
    });
    document.addEventListener("click", (e) => {
      if (dom.faultsPopover.hidden) return;
      if (dom.faultsPopover.contains(e.target) || dom.faultsToggleBtn.contains(e.target)) return;
      setFaultsPopoverOpen(false);
    });
  }

  if (dom.layersBtn && dom.layersPopover) {
    dom.layersBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setLayersPopoverOpen(dom.layersPopover.hidden);
    });
    document.addEventListener("click", (e) => {
      if (dom.layersPopover.hidden) return;
      if (dom.layersPopover.contains(e.target) || dom.layersBtn.contains(e.target)) return;
      setLayersPopoverOpen(false);
    });
  }

  if (dom.inspFocusBtn) {
    dom.inspFocusBtn.addEventListener("click", () => {
      const satId = getInspectedSatId();
      if (!satId) return;
      if (state.layers.boresight) setLayerState("boresight", false);
      state.selectedSatId = satId;
      globe.focusSatellite(satId);
      const idx = currentFrameIndex(state.t_s);
      renderSatCards(idx);
      renderSatInspector(idx, true);
    });
  }

  if (dom.inspBoresightBtn) {
    dom.inspBoresightBtn.addEventListener("click", () => {
      const satId = getInspectedSatId();
      if (!satId) return;
      const alreadyActiveForSat = Boolean(state.layers.boresight && state.relativeTargetId === satId);
      if (alreadyActiveForSat) {
        setLayerState("boresight", false);
        globe.setViewPreset(state.viewPreset || "equatorial");
      } else {
        state.selectedSatId = satId;
        state.relativeTargetId = satId;
        if (
          dom.relativeTargetSelect &&
          Array.from(dom.relativeTargetSelect.options).some((opt) => opt.value === satId)
        ) {
          dom.relativeTargetSelect.value = satId;
          dom.relativeTargetSelect.title = satId;
        }
        if (state.referenceFrame === "RIC") {
          state.referenceFrame = "FIXED";
          syncFrameButtons();
          globe.setReferenceFrame("FIXED", satId);
        } else {
          globe.relativeTargetId = satId;
        }
        setLayerState("boresight", true);
      }
      syncInspectorBoresightBtn();
    });
  }

  if (dom.clearEncounterBtn) {
    dom.clearEncounterBtn.addEventListener("click", () => {
      clearEncounter({ userDismissed: true });
      showToast("CONJUNCTION CLEARED", "info");
    });
  }

  if (dom.exitBoresightBtn) {
    dom.exitBoresightBtn.addEventListener("click", () => {
      setLayerState("boresight", false);
      globe.setViewPreset(state.viewPreset || "equatorial");
    });
  }

  document.querySelectorAll(".catalog-btn[data-gp-group]").forEach((btn) => {
    btn.addEventListener("click", () => loadCatalogGroup(btn.dataset.gpGroup));
  });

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
      if (state.layers.boresight) setLayerState("boresight", false);
      state.referenceFrame = "FIXED";
      syncFrameButtons();
      globe.setReferenceFrame("FIXED", state.relativeTargetId);
    });
  }

  if (dom.frameRicBtn) {
    dom.frameRicBtn.addEventListener("click", () => {
      if (state.layers.boresight) setLayerState("boresight", false);
      state.referenceFrame = "RIC";
      state.relativeTargetId = (dom.relativeTargetSelect && dom.relativeTargetSelect.value) || "OPT-1";
      syncFrameButtons();
      globe.setReferenceFrame("RIC", state.relativeTargetId);
    });
  }

  if (dom.relativeTargetSelect) {
    dom.relativeTargetSelect.addEventListener("change", () => {
      state.relativeTargetId = dom.relativeTargetSelect.value || "OPT-1";
      dom.relativeTargetSelect.title = state.relativeTargetId || "RIC target spacecraft";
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
    if (palette.isOpen) return;
    const tag = (e.target && e.target.tagName) || "";
    const editable = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(e.target && e.target.isContentEditable);
    if (e.code === "Space" && !editable) {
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
      if (state.layers.boresight) setLayerState("boresight", false);
      state.viewPreset = btn.dataset.view;
      document.querySelectorAll(".view-btn[data-view]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      globe.setViewPreset(btn.dataset.view);
    });
  });

  if (dom.modeReplayBtn) {
    dom.modeReplayBtn.addEventListener("click", () => enterReplayMode());
  }
  if (dom.modeLiveBtn) {
    dom.modeLiveBtn.addEventListener("click", () => enterLiveOrbitMode());
  }
  if (dom.refreshLiveBtn) {
    dom.refreshLiveBtn.addEventListener("click", () => enterLiveOrbitMode());
  }

  const triggerImport = () => {
    if (dom.orbitalFileInput) dom.orbitalFileInput.click();
  };
  if (dom.importOrbitalBtn) dom.importOrbitalBtn.addEventListener("click", triggerImport);
  if (dom.bplaneImportBtn) dom.bplaneImportBtn.addEventListener("click", triggerImport);
  if (dom.orbitalFileInput) {
    dom.orbitalFileInput.addEventListener("change", async () => {
      const file = dom.orbitalFileInput.files && dom.orbitalFileInput.files[0];
      dom.orbitalFileInput.value = "";
      if (!file) return;
      if (file.size > MAX_ORBITAL_FILE_BYTES) {
        showError(`File "${file.name}" exceeds 5 MB client-side analysis limit.`);
        return;
      }
      const text = await file.text();
      await handleOrbitalText(text, file.name);
    });
  }

  if (dom.sampleCdmBtn) dom.sampleCdmBtn.addEventListener("click", () => loadSyntheticSampleCdm());
  if (dom.bplaneSampleBtn) dom.bplaneSampleBtn.addEventListener("click", () => loadSyntheticSampleCdm());

  if (dom.exportReceiptBtn) {
    dom.exportReceiptBtn.addEventListener("click", () => {
      if (!state.activeReceipt) return;
      const slug = String((state.activeEncounter && state.activeEncounter.obj1 && state.activeEncounter.obj1.name) || "encounter")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 32) || "encounter";
      const blob = new Blob([JSON.stringify(state.activeReceipt, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `sovrelt-receipt-${slug}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`SAVED RECEIPT ${state.activeReceipt.digest_sha256_hex.slice(0, 10)}…`, "info");
    });
  }

  if (dom.exportDossierBtn) {
    dom.exportDossierBtn.addEventListener("click", async () => {
      try {
        const dossier = await buildComplianceDossier();
        const blob = new Blob([JSON.stringify(dossier, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = "sovrelt-verify-compliance-dossier-v1.json";
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        const tag = String(dossier.payload_sha256 || "").startsWith("UNAVAILABLE")
          ? "HASH UNAVAILABLE"
          : dossier.payload_sha256.slice(0, 10);
        showToast(`SAVED DOSSIER ${tag}…`, "info");
      } catch (err) {
        showError(`Compliance dossier export failed: ${err.message || err}`);
      }
    });
  }

  if (dom.ommAnalyzeBtn) {
    dom.ommAnalyzeBtn.addEventListener("click", async () => {
      const cat = state.activeOmmCatalog;
      if (!cat || cat.objects.length < 2) return;
      const idxA = parseInt(dom.ommObjASelect.value, 10) || 0;
      const idxB = parseInt(dom.ommObjBSelect.value, 10) || 1;
      if (idxA === idxB) {
        showError("Select two distinct catalog objects to screen a conjunction.");
        return;
      }
      try {
        const enc = pairOmmEncounter(cat.objects[idxA], cat.objects[idxB]);
        enc.filename = cat.filename || "";
        enc.data_origin = "USER_FILE";
        await activateEncounter(enc, { source: "custom", keepCurrentGlobe: false });
        showToast(`SCREENED ${cat.objects[idxA].OBJECT_NAME} VS ${cat.objects[idxB].OBJECT_NAME}`, "info");
      } catch (err) {
        showError(`Pair screening failed: ${err.message || err}`);
      }
    });
  }

  if (dom.viewportStage && dom.dropOverlay) {
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    dom.viewportStage.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      dom.dropOverlay.classList.remove("hidden");
    });
    dom.viewportStage.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });
    dom.viewportStage.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dom.dropOverlay.classList.add("hidden");
    });
    dom.viewportStage.addEventListener("drop", async (e) => {
      e.preventDefault();
      dragDepth = 0;
      dom.dropOverlay.classList.add("hidden");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file) return;
      if (file.size > MAX_ORBITAL_FILE_BYTES) {
        showError(`File "${file.name}" exceeds 5 MB client-side analysis limit.`);
        return;
      }
      const text = await file.text();
      await handleOrbitalText(text, file.name);
    });
  }

  if (dom.leadTimeSlider) {
    dom.leadTimeSlider.addEventListener("input", () => {
      setLeadOrbits(Number(dom.leadTimeSlider.value), { immediate3d: false });
    });
    dom.leadTimeSlider.addEventListener("change", () => {
      setLeadOrbits(Number(dom.leadTimeSlider.value), { immediate3d: true });
    });
  }

  document.querySelectorAll(".tab-pill[data-audit-view]").forEach((tab) => {
    tab.addEventListener("click", () => {
      const mode = tab.dataset.auditView || "split";
      state.auditViewMode = mode;
      if (dom.auditPanel) dom.auditPanel.dataset.auditView = mode;
      document.querySelectorAll(".tab-pill[data-audit-view]").forEach((t) => {
        const active = t === tab;
        t.classList.toggle("active", active);
        t.setAttribute("aria-pressed", active ? "true" : "false");
      });
    });
  });

  if (dom.csGsPreset) {
    dom.csGsPreset.addEventListener("change", () => {
      const preset = GS_PRESETS[dom.csGsPreset.value];
      if (preset) {
        if (dom.csGsLatInput) dom.csGsLatInput.value = String(preset.lat);
        if (dom.csGsLonInput) dom.csGsLonInput.value = String(preset.lon);
      }
    });
  }
  const markCustomGs = () => {
    if (dom.csGsPreset) dom.csGsPreset.value = "Custom";
  };
  if (dom.csGsLatInput) dom.csGsLatInput.addEventListener("input", markCustomGs);
  if (dom.csGsLonInput) dom.csGsLonInput.addEventListener("input", markCustomGs);
  if (dom.buildCustomSwarmBtn) {
    dom.buildCustomSwarmBtn.addEventListener("click", () => buildAndLoadCustomSwarm());
  }

  if (dom.shareLinkBtn) {
    dom.shareLinkBtn.addEventListener("click", () => copyShareLink());
  }
  if (dom.recClipBtn) {
    dom.recClipBtn.addEventListener("click", () => recordSixSecondClip());
  }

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

  window.addEventListener("resize", () => {
    globe.resize();
    positionLayersPopover();
    positionFaultsPopover();
  });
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

const hashState = parseHashState();
const initialSelection = parseInitialScenario();
if (hashState) {
  if (hashState.arm) state.arm = hashState.arm;
  if (hashState.seed !== undefined) state.seed = hashState.seed;
  if (hashState.faults) state.faults = new Set(hashState.faults);
  if (hashState.fdirReplay) state.fdirReplay = hashState.fdirReplay;
  if (hashState.cloudsVisible !== undefined) {
    state.cloudsVisible = hashState.cloudsVisible;
    dom.toggleCloudsBtn.classList.toggle("active", state.cloudsVisible);
    dom.toggleCloudsBtn.setAttribute("aria-pressed", state.cloudsVisible ? "true" : "false");
    globe.setCloudsVisible(state.cloudsVisible);
  }
  if (hashState.viewPreset) {
    state.viewPreset = hashState.viewPreset;
    document.querySelectorAll(".view-btn[data-view]").forEach((b) => {
      const active = b.dataset.view === state.viewPreset;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }
  if (hashState.leadOrbits !== undefined) state.leadOrbits = hashState.leadOrbits;
  if (hashState.customSwarm) {
    state.customSwarm = hashState.customSwarm;
    syncCustomSwarmInputs();
  }
}
if (dom.auditPanel) dom.auditPanel.dataset.auditView = state.auditViewMode;
syncLayersPopover();
syncFaultsBadge();
updateApiModeBadge();
bindEvents();
fetchBenchmark();
const startScenario = (hashState && hashState.scenario) || initialSelection.scenario;
const startFdir = (hashState && hashState.fdirReplay) || initialSelection.fdirReplay;
runSimulation({
  useEnvelopeInputs: false,
  nextScenario: startScenario,
  nextFdirReplay: startFdir,
  nextArm: hashState && hashState.arm ? hashState.arm : (startFdir !== "nominal" ? "C" : state.arm),
  nextFaults: hashState && hashState.faults ? new Set(hashState.faults) : state.faults,
  resetToFixed: !hashState && startScenario === "swarm",
  initialT: hashState && hashState.t_s !== undefined ? hashState.t_s : null,
  initialFrame: hashState && hashState.referenceFrame ? hashState.referenceFrame : null,
  initialTarget: hashState && hashState.relativeTargetId ? hashState.relativeTargetId : null,
  initialLead: hashState && hashState.leadOrbits !== undefined ? hashState.leadOrbits : null,
}).then(() => {
  if (state.scenario === "swarm" && !state.activeEncounter && !state.sampleDismissed) {
    loadSyntheticSampleCdm({ keepCurrentGlobe: true, silent: true });
  }
});
if (hashState && hashState.dataMode === "live") {
  enterLiveOrbitMode();
}
requestAnimationFrame(tick);
