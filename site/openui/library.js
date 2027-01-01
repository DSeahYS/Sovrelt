import {
  createLibrary,
  defineComponent,
  generateSystemPrompt,
  z,
} from "../vendor/openui/openui-core.mjs";

export const ARM_KEYS = Object.freeze(["A", "B", "C"]);
export const SCENARIO_KEYS = Object.freeze([
  "nominal",
  "conjunction",
  "adversarial",
  "seu",
]);
export const PRESET_KEYS = Object.freeze([
  "ephemeris_bias",
  "star_tracker_blind_90s",
  "thruster_loe_40",
  "solar_storm_g4",
  "dual_operator_tcas",
  "orbital_compute_g4_storm",
]);
export const PROOF_LAYER_KEYS = Object.freeze([
  "cbmc",
  "static_memory",
  "fprime_topology",
  "hardware_pil",
]);
export const STANDARD_KEYS = Object.freeze([
  "astm_f3269",
  "ecss_40c",
  "eu_space_act",
  "lloyds_asia",
]);
export const SECTION_IDS = Object.freeze([
  "sandbox",
  "verifier",
  "wasm-shield",
  "assurance",
  "fdir",
  "benchmarks",
  "socp-wcet",
  "wave2-gnc",
  "methodology",
]);
export const BRIEF_INTENTS = Object.freeze([
  "active_fault",
  "underwriter_summary",
  "arm_comparison",
  "kkt_constraints",
  "proof_scope",
]);
export const ACTION_KINDS = Object.freeze([
  "select_arm",
  "select_scenario",
  "select_preset",
  "open_verifier",
  "scroll_section",
  "apply_kkt",
]);
export const TONE_KEYS = Object.freeze([
  "nominal",
  "warning",
  "violation",
  "neutral",
]);
export const PROVENANCE_MODES = Object.freeze([
  "offline",
  "ai_untrusted",
  "user_edited",
]);

export const METRIC_KEYS = Object.freeze([
  "arm_usable_imagery_pct",
  "arm_unique_events",
  "arm_wasted_dl_mb",
  "arm_total_dv_ms",
  "arm_violations",
  "arm_shield_p99_ms",
  "active_decision",
  "active_issued_mode",
  "active_dv_norm_ms",
  "active_solve_ms",
  "active_pre_miss_m",
  "active_post_miss_m",
  "active_violations",
  "active_usable_captures",
  "active_audit_hash_short",
  "fdir_ephem_bogus_prevented",
  "fdir_ephem_dv_saved_ms",
  "fdir_ephem_captures_delta",
  "fdir_ephem_naive_bogus",
  "fdir_ephem_consensus_bogus",
  "fdir_ephem_naive_dv_ms",
  "fdir_ephem_consensus_dv_ms",
  "fdir_actuator_tti_s",
  "wcet_qoco_p99_ms",
  "wcet_qoco_max_ms",
  "wcet_slsqp_p99_ms",
  "wcet_speedup_p99",
  "kkt_decision",
  "kkt_dv_max_ms",
  "kkt_koz_b0_ms",
  "kkt_l2_delta_ms",
  "kkt_dv_safe_norm_ms",
  "env_conjunction_floor_m",
  "env_max_dv_per_orbit_ms",
  "env_sun_keepout_deg",
  "env_max_slew_deg_s",
  "tcas_dv_a_ms",
  "tcas_dv_b_ms",
  "tcas_wire_bytes",
  "g4_temp_unshielded_c",
  "g4_temp_shielded_c",
  "g4_alt_saved_m",
]);

export const BRIEF_LIMITS = Object.freeze({
  MAX_STREAM_BYTES: 24576,
  MAX_NODES: 48,
  MAX_TREE_DEPTH: 6,
  MAX_TEXT_LEN: 600,
  MAX_PROMPT_LEN: 400,
  STREAM_TIMEOUT_MS: 15000,
  PROGRESS_THRESHOLD_MS: 400,
});

export const INTENT_META = Object.freeze({
  active_fault: Object.freeze({
    label: "Active Fault",
    description: "Verdict, delta-v, miss margin, and audit hash for the selected sandbox run.",
  }),
  underwriter_summary: Object.freeze({
    label: "Underwriter Summary",
    description: "Non-certification log integrity, WCET, FDIR savings, and scope boundaries.",
  }),
  arm_comparison: Object.freeze({
    label: "Arm Comparison",
    description: "Selected autonomy arm metrics alongside FDIR naive vs consensus deltas.",
  }),
  kkt_constraints: Object.freeze({
    label: "KKT Constraints",
    description: "Closed-form L2 ball and KOZ half-space gate on a proposed delta-v vector.",
  }),
  proof_scope: Object.freeze({
    label: "Proof Scope",
    description: "What CBMC, static-memory checks, F Prime topology, and PIL prove or exclude.",
  }),
});

const CLAIM_LINT_REGEX = /\b(certified|accredited|guaranteed|flight-proven|qoco-wasm-ready)\b/gi;

export function lintClaimText(text) {
  const safeText = String(text ?? "");
  const matches = [];
  const seen = new Set();
  for (const match of safeText.matchAll(CLAIM_LINT_REGEX)) {
    const token = match[0];
    const lower = token.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      matches.push(token);
    }
  }
  return {
    flagged: matches.length > 0,
    matches,
    warning:
      matches.length > 0
        ? `Unverified claim language detected (${matches.join(", ")}). Sovrelt Verify reports software readiness artifacts only.`
        : null,
  };
}

const ToneEnum = z.enum(TONE_KEYS);
const MetricKeyEnum = z.enum(METRIC_KEYS);
const ProofLayerKeyEnum = z.enum(PROOF_LAYER_KEYS);
const StandardKeyEnum = z.enum(STANDARD_KEYS);
const ActionKindEnum = z.enum(ACTION_KINDS);

export const BoundMetric = defineComponent({
  name: "BoundMetric",
  props: z.object({
    ref: MetricKeyEnum,
  }),
  description: "Displays one host-verified metric looked up strictly by closed MetricKey enum.",
});

export const MetricStrip = defineComponent({
  name: "MetricStrip",
  props: z.object({
    items: z.array(BoundMetric.ref).min(1).max(6),
  }),
  description: "Displays 1 to 6 host-bound metrics across a single hairline-divided row.",
});

export const VerdictHeader = defineComponent({
  name: "VerdictHeader",
  props: z.object({
    title: z.string().min(1).max(120),
    tone: ToneEnum,
    scopeLabel: z.string().min(1).max(120),
  }),
  description: "Brief title, verdict tone badge, and concise scope label with zero telemetry numbers.",
});

export const ComparisonRow = defineComponent({
  name: "ComparisonRow",
  props: z.object({
    label: z.string().min(1).max(120),
    leftRef: MetricKeyEnum,
    rightRef: MetricKeyEnum,
    note: z.string().max(200),
  }),
  description: "Compares two host-bound metrics side-by-side with a short explanatory note.",
});

export const KktProbeCard = defineComponent({
  name: "KktProbeCard",
  props: z.object({
    dvX: z.number().min(-1).max(1),
    dvY: z.number().min(-1).max(1),
    dvZ: z.number().min(-1).max(1),
    dvMax: z.number().min(0).max(1),
    kozB0: z.number().min(-0.7).max(1),
  }),
  description: "Proposes a 3D delta-v vector and bounds; host runs solveAnalyticalKktProjection to clamp or reject.",
});

export const ProseNote = defineComponent({
  name: "ProseNote",
  props: z.object({
    text: z.string().min(1).max(BRIEF_LIMITS.MAX_TEXT_LEN),
    tone: ToneEnum,
  }),
  description: "Plain text assurance note rendered via textContent and checked by lintClaimText.",
});

export const ProofScopeCard = defineComponent({
  name: "ProofScopeCard",
  props: z.object({
    layer: ProofLayerKeyEnum,
  }),
  description: "Renders one host-bound row from the Sovrelt Verify proof boundary matrix.",
});

export const StandardsCard = defineComponent({
  name: "StandardsCard",
  props: z.object({
    standard: StandardKeyEnum,
  }),
  description: "Renders one host-bound row from the Sovrelt Verify standards crosswalk.",
});

export const ActionButton = defineComponent({
  name: "ActionButton",
  props: z.object({
    label: z.string().min(1).max(48),
    kind: ActionKindEnum,
    target: z.string().max(64),
  }),
  description: "Read-only navigation or sandbox control mapped to an allowlisted ActionKind and target.",
});

export const ActionBar = defineComponent({
  name: "ActionBar",
  props: z.object({
    actions: z.array(ActionButton.ref).min(1).max(5),
  }),
  description: "Row of 1 to 5 allowlisted ActionButton controls.",
});

const BriefBlockRef = z.union([
  MetricStrip.ref,
  ComparisonRow.ref,
  KktProbeCard.ref,
  ProseNote.ref,
  ProofScopeCard.ref,
  StandardsCard.ref,
  ActionBar.ref,
]);

export const BriefSection = defineComponent({
  name: "BriefSection",
  props: z.object({
    header: VerdictHeader.ref,
    blocks: z.array(BriefBlockRef).min(1).max(12),
  }),
  description: "Root container for a Sovrelt Verify assurance brief.",
});

export const sovreltLibrary = createLibrary({
  id: "sovrelt-verify-brief-v1",
  root: "BriefSection",
  components: [
    BriefSection,
    VerdictHeader,
    MetricStrip,
    BoundMetric,
    ComparisonRow,
    KktProbeCard,
    ProseNote,
    ProofScopeCard,
    StandardsCard,
    ActionBar,
    ActionButton,
  ],
  componentGroups: [
    {
      name: "Structure",
      components: ["BriefSection", "VerdictHeader", "ProseNote"],
    },
    {
      name: "Host-Bound Evidence",
      components: ["MetricStrip", "BoundMetric", "ComparisonRow", "KktProbeCard"],
    },
    {
      name: "Assurance Scope",
      components: ["ProofScopeCard", "StandardsCard"],
    },
    {
      name: "Actions",
      components: ["ActionBar", "ActionButton"],
    },
  ],
});

const DEFAULT_PROOF_LAYERS = Object.freeze({
  cbmc: Object.freeze({
    key: "cbmc",
    layer: "CBMC Bounded Model Checking",
    artifact: "cbmc_harness.c",
    proven: "Header bounds and shield_sanitize.h NaN/Inf/finite input sanitization.",
    boundary: "Does NOT verify inner qoco_custom solver loops or full SafetyShield.cpp C++ STL.",
    status: "SCOPED",
  }),
  static_memory: Object.freeze({
    key: "static_memory",
    layer: "Power-of-10 & Static Memory",
    artifact: "nm -u / CI gate",
    proven: "Zero heap allocation calls, bounded loops, static-memory FIPS 180-4 SHA-256.",
    boundary: "ARM target size/WCET build pending Linux/ARM CI runner.",
    status: "SCOPED",
  }),
  fprime_topology: Object.freeze({
    key: "fprime_topology",
    layer: "F Prime v4.4.1 Actuator Isolation",
    artifact: "topology.fpp",
    proven: "SafetyShield (Prio 90) is sole component routed to actuatorOut.",
    boundary: "Host-level topology check does not substitute for physical bus fault injection.",
    status: "VERIFIED_STRUCTURAL",
  }),
  hardware_pil: Object.freeze({
    key: "hardware_pil",
    layer: "Hardware PIL & External Review",
    artifact: "PENDING",
    proven: "Software verification artifacts staged for external review handoff.",
    boundary: "Status: PENDING. Physical ARM PREEMPT_RT 72h soak and target qualification are not executed.",
    status: "PENDING",
  }),
});

const DEFAULT_STANDARDS = Object.freeze({
  astm_f3269: Object.freeze({
    key: "astm_f3269",
    standard: "ASTM F3269-21 (Adapted from UAS RTA)",
    artifacts: "Monitor/switch architecture, recovery boundaries, unprivileged planner separation.",
    clarification: "Adapted architectural analogy for orbital run-time assurance; not aviation qualification.",
  }),
  ecss_40c: Object.freeze({
    key: "ecss_40c",
    standard: "ECSS-E-ST-40C Rev. 1 / Q-ST-80C",
    artifacts: "Verification readiness artifacts (static memory, deterministic seeds, CBMC IDs).",
    clarification: "Distinct from external Cat A/B ISVV and target-processor qualification.",
  }),
  eu_space_act: Object.freeze({
    key: "eu_space_act",
    standard: "EU Space Act (Draft) & ESA Zero Debris 2030",
    artifacts: "Conjunction clearance proofs, upstream CDM ingestion audit, tamper-evident trail.",
    clarification: "Tracks draft regulatory and voluntary guideline themes; compliance depends on mission filing.",
  }),
  lloyds_asia: Object.freeze({
    key: "lloyds_asia",
    standard: "Lloyd's Asia / Underwriter Review",
    artifacts: "Tamper-evident software log format only (canonical JSON + SHA-256 receipts).",
    clarification: "Software log format only; does not establish hardware reliability or premium discounts.",
  }),
});

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function fmtFixed(v, digits, unit = "") {
  if (!isFiniteNum(v)) return "--";
  return `${v.toFixed(digits)}${unit}`;
}

function toneForDecision(decision) {
  if (decision === "APPROVED") return "nominal";
  if (decision === "CLAMPED") return "warning";
  if (decision === "REJECTED") return "violation";
  return "neutral";
}

function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child && typeof child === "object" && !Object.isFrozen(child)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeMetric(key, label, value, unit, tone, sourcePath) {
  return {
    key,
    label,
    value: value === undefined || value === null || value === "" ? "--" : String(value),
    unit,
    tone: TONE_KEYS.includes(tone) ? tone : "neutral",
    sourcePath,
  };
}

function normalizeProofLayers(input) {
  const out = {};
  if (Array.isArray(input)) {
    const idxMap = ["cbmc", "static_memory", "fprime_topology", "hardware_pil"];
    for (let i = 0; i < idxMap.length; i += 1) {
      const k = idxMap[i];
      const item = input[i];
      out[k] = item && typeof item === "object"
        ? {
            key: k,
            layer: String(item.layer ?? DEFAULT_PROOF_LAYERS[k].layer),
            artifact: String(item.artifact ?? DEFAULT_PROOF_LAYERS[k].artifact),
            proven: String(item.proven ?? DEFAULT_PROOF_LAYERS[k].proven),
            boundary: String(item.boundary ?? DEFAULT_PROOF_LAYERS[k].boundary),
            status: String(item.status ?? DEFAULT_PROOF_LAYERS[k].status),
          }
        : { ...DEFAULT_PROOF_LAYERS[k] };
    }
    return out;
  }
  for (const k of PROOF_LAYER_KEYS) {
    const item = input && typeof input === "object" ? input[k] : null;
    out[k] = item && typeof item === "object"
      ? {
          key: k,
          layer: String(item.layer ?? DEFAULT_PROOF_LAYERS[k].layer),
          artifact: String(item.artifact ?? DEFAULT_PROOF_LAYERS[k].artifact),
          proven: String(item.proven ?? DEFAULT_PROOF_LAYERS[k].proven),
          boundary: String(item.boundary ?? DEFAULT_PROOF_LAYERS[k].boundary),
          status: String(item.status ?? DEFAULT_PROOF_LAYERS[k].status),
        }
      : { ...DEFAULT_PROOF_LAYERS[k] };
  }
  return out;
}

function normalizeStandards(input) {
  const out = {};
  if (Array.isArray(input)) {
    const idxMap = ["astm_f3269", "ecss_40c", "eu_space_act", "lloyds_asia"];
    for (let i = 0; i < idxMap.length; i += 1) {
      const k = idxMap[i];
      const item = input[i];
      out[k] = item && typeof item === "object"
        ? {
            key: k,
            standard: String(item.standard ?? DEFAULT_STANDARDS[k].standard),
            artifacts: String(item.artifacts ?? DEFAULT_STANDARDS[k].artifacts),
            clarification: String(item.clarification ?? DEFAULT_STANDARDS[k].clarification),
          }
        : { ...DEFAULT_STANDARDS[k] };
    }
    return out;
  }
  for (const k of STANDARD_KEYS) {
    const item = input && typeof input === "object" ? input[k] : null;
    out[k] = item && typeof item === "object"
      ? {
          key: k,
          standard: String(item.standard ?? DEFAULT_STANDARDS[k].standard),
          artifacts: String(item.artifacts ?? DEFAULT_STANDARDS[k].artifacts),
          clarification: String(item.clarification ?? DEFAULT_STANDARDS[k].clarification),
        }
      : { ...DEFAULT_STANDARDS[k] };
  }
  return out;
}

function fallbackSolveKkt() {
  return {
    dvSafe: [0, 0, 0],
    decision: "REJECTED",
    l2Delta: 0,
    activeConstraints: ["SOLVER_UNAVAILABLE"],
    constraintsSatisfied: false,
    ballOk: false,
    hsOk: false,
    solveUs: 0,
  };
}

export function parseLabSnapshot(raw = {}, deps = {}) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const activeArm = ARM_KEYS.includes(safeRaw.activeArm) ? safeRaw.activeArm : "C";
  const activeKind = safeRaw.activeKind === "preset" ? "preset" : "scenario";
  const activeScenario = SCENARIO_KEYS.includes(safeRaw.activeScenario)
    ? safeRaw.activeScenario
    : "nominal";
  const activePreset = PRESET_KEYS.includes(safeRaw.activePreset)
    ? safeRaw.activePreset
    : null;

  const summaryArms = Array.isArray(safeRaw.summary?.arms) ? safeRaw.summary.arms : [];
  const armObj =
    summaryArms.find((a) => String(a?.arm_id ?? "").startsWith(activeArm)) ??
    summaryArms[0] ??
    null;

  const scenariosData =
    safeRaw.scenariosData && typeof safeRaw.scenariosData === "object"
      ? safeRaw.scenariosData
      : null;
  const env =
    scenariosData?.envelope && typeof scenariosData.envelope === "object"
      ? scenariosData.envelope
      : {};
  const activeRecord =
    activeKind === "preset" && activePreset
      ? scenariosData?.adversarial_presets?.[activePreset] ?? null
      : scenariosData?.scenarios?.[activeScenario] ?? null;
  const activeReport =
    activeRecord?.report && typeof activeRecord.report === "object"
      ? activeRecord.report
      : {};
  const activeId = activeKind === "preset" && activePreset ? activePreset : activeScenario;
  const activeBasePath =
    activeKind === "preset" && activePreset
      ? `scenariosData.adversarial_presets.${activePreset}`
      : `scenariosData.scenarios.${activeScenario}`;

  const fdir = scenariosData?.fdir_comparison ?? {};
  const ephem = fdir.shared_ephemeris_bias ?? {};
  const ephemNaive = ephem.naive ?? {};
  const ephemCons = ephem.consensus ?? {};
  const ephemDelta = ephem.delta ?? {};
  const actuatorCons = fdir.single_node_actuator_fault?.consensus ?? {};

  const wcetBackends = safeRaw.wcet?.backends ?? {};
  const qoco = wcetBackends["qoco-socp"] ?? {};
  const slsqp = wcetBackends["scipy-slsqp+analytical"] ?? {};
  const speedupP99 =
    isFiniteNum(qoco.p99_ms) && qoco.p99_ms > 0 && isFiniteNum(slsqp.p99_ms)
      ? slsqp.p99_ms / qoco.p99_ms
      : null;

  const proj =
    safeRaw.lastProjection && typeof safeRaw.lastProjection === "object"
      ? safeRaw.lastProjection
      : null;
  const dvSafeVec = Array.isArray(proj?.dv_safe_ms) ? proj.dv_safe_ms : null;
  const dvSafeNorm =
    dvSafeVec && dvSafeVec.length === 3 && dvSafeVec.every(isFiniteNum)
      ? Math.hypot(dvSafeVec[0], dvSafeVec[1], dvSafeVec[2])
      : null;

  const tcas = scenariosData?.adversarial_presets?.dual_operator_tcas ?? {};
  const g4 = scenariosData?.adversarial_presets?.orbital_compute_g4_storm ?? {};

  const modeKeys = Object.keys(activeReport.fdir_mode_counts ?? {});
  const primaryMode =
    modeKeys.find((m) => m !== "NOMINAL") ??
    activeRecord?.issued_mode ??
    "--";
  const violationsVal = isFiniteNum(activeReport.invariant_violations)
    ? activeReport.invariant_violations
    : activeRecord
      ? 0
      : null;
  const usableStr =
    isFiniteNum(activeReport.usable_captures) && isFiniteNum(activeReport.total_captures_attempted)
      ? `${activeReport.usable_captures}/${activeReport.total_captures_attempted}`
      : "--";
  const hashStr =
    typeof activeRecord?.audit_hash_sha256 === "string"
      ? `${activeRecord.audit_hash_sha256.slice(0, 12)}..`
      : "--";

  const metrics = {
    arm_usable_imagery_pct: makeMetric(
      "arm_usable_imagery_pct",
      "Usable Imagery",
      isFiniteNum(armObj?.mean_usable_imagery_ratio)
        ? (armObj.mean_usable_imagery_ratio * 100).toFixed(1)
        : "--",
      "%",
      "nominal",
      `summary.arms[${activeArm}].mean_usable_imagery_ratio`
    ),
    arm_unique_events: makeMetric(
      "arm_unique_events",
      "Unique Events",
      fmtFixed(armObj?.mean_unique_events_captured, 2),
      "events",
      "nominal",
      `summary.arms[${activeArm}].mean_unique_events_captured`
    ),
    arm_wasted_dl_mb: makeMetric(
      "arm_wasted_dl_mb",
      "Wasted Downlink",
      fmtFixed(armObj?.mean_wasted_downlink_mb, 1),
      "MB",
      isFiniteNum(armObj?.mean_wasted_downlink_mb) && armObj.mean_wasted_downlink_mb > 100
        ? "warning"
        : "nominal",
      `summary.arms[${activeArm}].mean_wasted_downlink_mb`
    ),
    arm_total_dv_ms: makeMetric(
      "arm_total_dv_ms",
      "Total dV",
      fmtFixed(armObj?.mean_total_dv_ms, 3),
      "m/s",
      "neutral",
      `summary.arms[${activeArm}].mean_total_dv_ms`
    ),
    arm_violations: makeMetric(
      "arm_violations",
      "Arm Violations",
      isFiniteNum(armObj?.total_invariant_violations)
        ? String(armObj.total_invariant_violations)
        : "--",
      "count",
      armObj?.total_invariant_violations === 0 ? "nominal" : "violation",
      `summary.arms[${activeArm}].total_invariant_violations`
    ),
    arm_shield_p99_ms: makeMetric(
      "arm_shield_p99_ms",
      "Shield P99",
      fmtFixed(armObj?.max_shield_p99_ms, 4),
      "ms",
      "nominal",
      `summary.arms[${activeArm}].max_shield_p99_ms`
    ),
    active_decision: makeMetric(
      "active_decision",
      "Shield Decision",
      activeRecord?.decision ?? "--",
      "",
      toneForDecision(activeRecord?.decision),
      `${activeBasePath}.decision`
    ),
    active_issued_mode: makeMetric(
      "active_issued_mode",
      "Issued Mode",
      primaryMode,
      "",
      primaryMode === "SAFE_HOLD"
        ? "violation"
        : primaryMode === "LOCAL_ISOLATED"
          ? "warning"
          : "nominal",
      `${activeBasePath}.issued_mode`
    ),
    active_dv_norm_ms: makeMetric(
      "active_dv_norm_ms",
      "Issued dV",
      fmtFixed(activeRecord?.issued_dv_norm_ms, 4),
      "m/s",
      "neutral",
      `${activeBasePath}.issued_dv_norm_ms`
    ),
    active_solve_ms: makeMetric(
      "active_solve_ms",
      "Solve Latency",
      fmtFixed(activeRecord?.solve_ms, 4),
      "ms",
      "nominal",
      `${activeBasePath}.solve_ms`
    ),
    active_pre_miss_m: makeMetric(
      "active_pre_miss_m",
      "Pre-Burn Miss",
      fmtFixed(activeRecord?.pre_miss_m, 1),
      "m",
      isFiniteNum(activeRecord?.pre_miss_m) && activeRecord.pre_miss_m < 1000
        ? "violation"
        : "neutral",
      `${activeBasePath}.pre_miss_m`
    ),
    active_post_miss_m: makeMetric(
      "active_post_miss_m",
      "Post-Burn Miss",
      fmtFixed(activeRecord?.post_miss_m, 1),
      "m",
      isFiniteNum(activeRecord?.post_miss_m) && activeRecord.post_miss_m >= 1000
        ? "nominal"
        : "neutral",
      `${activeBasePath}.post_miss_m`
    ),
    active_violations: makeMetric(
      "active_violations",
      "Violations",
      violationsVal === null ? "--" : String(violationsVal),
      "",
      violationsVal === 0 ? "nominal" : "warning",
      `${activeBasePath}.report.invariant_violations`
    ),
    active_usable_captures: makeMetric(
      "active_usable_captures",
      "Usable Captures",
      usableStr,
      "",
      "nominal",
      `${activeBasePath}.report.usable_captures`
    ),
    active_audit_hash_short: makeMetric(
      "active_audit_hash_short",
      "Audit SHA-256",
      hashStr,
      "",
      "neutral",
      `${activeBasePath}.audit_hash_sha256`
    ),
    fdir_ephem_bogus_prevented: makeMetric(
      "fdir_ephem_bogus_prevented",
      "Bogus Burns Prevented",
      isFiniteNum(ephemDelta.bogus_avoidance_burns_prevented)
        ? String(ephemDelta.bogus_avoidance_burns_prevented)
        : "--",
      "burns",
      "nominal",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.delta.bogus_avoidance_burns_prevented"
    ),
    fdir_ephem_dv_saved_ms: makeMetric(
      "fdir_ephem_dv_saved_ms",
      "FDIR dV Saved",
      fmtFixed(ephemDelta.dv_overhead_saved_ms, 2),
      "m/s",
      "nominal",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.delta.dv_overhead_saved_ms"
    ),
    fdir_ephem_captures_delta: makeMetric(
      "fdir_ephem_captures_delta",
      "Captures Preserved",
      isFiniteNum(ephemDelta.usable_captures_delta)
        ? `+${ephemDelta.usable_captures_delta}`
        : "--",
      "frames",
      "nominal",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.delta.usable_captures_delta"
    ),
    fdir_ephem_naive_bogus: makeMetric(
      "fdir_ephem_naive_bogus",
      "Naive Bogus Burns",
      isFiniteNum(ephemNaive.bogus_avoidance_burns)
        ? String(ephemNaive.bogus_avoidance_burns)
        : "--",
      "burns",
      "violation",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.naive.bogus_avoidance_burns"
    ),
    fdir_ephem_consensus_bogus: makeMetric(
      "fdir_ephem_consensus_bogus",
      "Consensus Bogus Burns",
      isFiniteNum(ephemCons.bogus_avoidance_burns)
        ? String(ephemCons.bogus_avoidance_burns)
        : "--",
      "burns",
      "nominal",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.consensus.bogus_avoidance_burns"
    ),
    fdir_ephem_naive_dv_ms: makeMetric(
      "fdir_ephem_naive_dv_ms",
      "Naive dV Overhead",
      fmtFixed(ephemNaive.delta_v_overhead_ms, 2),
      "m/s",
      "warning",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.naive.delta_v_overhead_ms"
    ),
    fdir_ephem_consensus_dv_ms: makeMetric(
      "fdir_ephem_consensus_dv_ms",
      "Consensus dV Overhead",
      fmtFixed(ephemCons.delta_v_overhead_ms, 2),
      "m/s",
      "nominal",
      "scenariosData.fdir_comparison.shared_ephemeris_bias.consensus.delta_v_overhead_ms"
    ),
    fdir_actuator_tti_s: makeMetric(
      "fdir_actuator_tti_s",
      "Isolation Time",
      fmtFixed(actuatorCons.time_to_isolate_s, 1),
      "s",
      "nominal",
      "scenariosData.fdir_comparison.single_node_actuator_fault.consensus.time_to_isolate_s"
    ),
    wcet_qoco_p99_ms: makeMetric(
      "wcet_qoco_p99_ms",
      "QOCO-SOCP P99",
      fmtFixed(qoco.p99_ms, 3),
      "ms",
      "nominal",
      "wcet.backends.qoco-socp.p99_ms"
    ),
    wcet_qoco_max_ms: makeMetric(
      "wcet_qoco_max_ms",
      "QOCO-SOCP Max",
      fmtFixed(qoco.max_ms, 3),
      "ms",
      "nominal",
      "wcet.backends.qoco-socp.max_ms"
    ),
    wcet_slsqp_p99_ms: makeMetric(
      "wcet_slsqp_p99_ms",
      "SLSQP P99",
      fmtFixed(slsqp.p99_ms, 3),
      "ms",
      "warning",
      "wcet.backends.scipy-slsqp+analytical.p99_ms"
    ),
    wcet_speedup_p99: makeMetric(
      "wcet_speedup_p99",
      "P99 Speedup",
      isFiniteNum(speedupP99) ? `${speedupP99.toFixed(2)}x` : "--",
      "",
      "nominal",
      "wcet.backends.scipy-slsqp+analytical.p99_ms / qoco-socp.p99_ms"
    ),
    kkt_decision: makeMetric(
      "kkt_decision",
      "KKT Decision",
      proj?.decision ?? "--",
      "",
      toneForDecision(proj?.decision),
      "lastProjection.decision"
    ),
    kkt_dv_max_ms: makeMetric(
      "kkt_dv_max_ms",
      "dv_max Cap",
      fmtFixed(proj?.dv_max_ms, 3),
      "m/s",
      "neutral",
      "lastProjection.dv_max_ms"
    ),
    kkt_koz_b0_ms: makeMetric(
      "kkt_koz_b0_ms",
      "KOZ b0 Limit",
      fmtFixed(proj?.koz_b0_ms, 3),
      "m/s",
      "neutral",
      "lastProjection.koz_b0_ms"
    ),
    kkt_l2_delta_ms: makeMetric(
      "kkt_l2_delta_ms",
      "L2 Clamp Delta",
      fmtFixed(proj?.l2_delta_ms, 4),
      "m/s",
      isFiniteNum(proj?.l2_delta_ms) && proj.l2_delta_ms > 0 ? "warning" : "nominal",
      "lastProjection.l2_delta_ms"
    ),
    kkt_dv_safe_norm_ms: makeMetric(
      "kkt_dv_safe_norm_ms",
      "Safe ||dv||",
      fmtFixed(dvSafeNorm, 4),
      "m/s",
      "nominal",
      "lastProjection.dv_safe_ms"
    ),
    env_conjunction_floor_m: makeMetric(
      "env_conjunction_floor_m",
      "Conjunction Floor",
      fmtFixed(env.conjunction_floor_m, 0),
      "m",
      "neutral",
      "scenariosData.envelope.conjunction_floor_m"
    ),
    env_max_dv_per_orbit_ms: makeMetric(
      "env_max_dv_per_orbit_ms",
      "Orbit dV Cap",
      fmtFixed(env.max_dv_per_orbit_ms, 2),
      "m/s",
      "neutral",
      "scenariosData.envelope.max_dv_per_orbit_ms"
    ),
    env_sun_keepout_deg: makeMetric(
      "env_sun_keepout_deg",
      "Sun Keep-Out",
      fmtFixed(env.sun_keepout_half_angle_deg, 0),
      "deg",
      "neutral",
      "scenariosData.envelope.sun_keepout_half_angle_deg"
    ),
    env_max_slew_deg_s: makeMetric(
      "env_max_slew_deg_s",
      "Max Slew Rate",
      fmtFixed(env.max_slew_deg_s, 1),
      "deg/s",
      "neutral",
      "scenariosData.envelope.max_slew_deg_s"
    ),
    tcas_dv_a_ms: makeMetric(
      "tcas_dv_a_ms",
      "TCAS Op-A dV",
      fmtFixed(tcas.dv_a_norm_ms, 3),
      "m/s",
      "nominal",
      "scenariosData.adversarial_presets.dual_operator_tcas.dv_a_norm_ms"
    ),
    tcas_dv_b_ms: makeMetric(
      "tcas_dv_b_ms",
      "TCAS Op-B dV",
      fmtFixed(tcas.dv_b_norm_ms, 3),
      "m/s",
      "nominal",
      "scenariosData.adversarial_presets.dual_operator_tcas.dv_b_norm_ms"
    ),
    tcas_wire_bytes: makeMetric(
      "tcas_wire_bytes",
      "ROW Wire Frame",
      isFiniteNum(tcas.wire_byte_size) ? String(tcas.wire_byte_size) : "--",
      "bytes",
      "neutral",
      "scenariosData.adversarial_presets.dual_operator_tcas.wire_byte_size"
    ),
    g4_temp_unshielded_c: makeMetric(
      "g4_temp_unshielded_c",
      "Unshielded Peak Temp",
      fmtFixed(g4.max_temp_c_unshielded, 2),
      "C",
      "violation",
      "scenariosData.adversarial_presets.orbital_compute_g4_storm.max_temp_c_unshielded"
    ),
    g4_temp_shielded_c: makeMetric(
      "g4_temp_shielded_c",
      "Shielded Peak Temp",
      fmtFixed(g4.max_temp_c_shielded, 1),
      "C",
      "nominal",
      "scenariosData.adversarial_presets.orbital_compute_g4_storm.max_temp_c_shielded"
    ),
    g4_alt_saved_m: makeMetric(
      "g4_alt_saved_m",
      "Altitude Saved",
      fmtFixed(g4.alt_saved_m, 1),
      "m",
      "nominal",
      "scenariosData.adversarial_presets.orbital_compute_g4_storm.alt_saved_m"
    ),
  };

  const activeData = deepFreeze({
    active: {
      arm: activeArm,
      kind: activeKind,
      scenario: activeScenario,
      preset: activePreset,
      id: activeId,
      title: String(activeRecord?.title ?? activeId),
      decision: String(activeRecord?.decision ?? "PENDING"),
      issuedMode: String(primaryMode),
      hasProjection: Boolean(proj),
      projectionDvProp: Array.isArray(proj?.dv_prop_ms) ? [...proj.dv_prop_ms] : null,
      projectionDvMax: isFiniteNum(proj?.dv_max_ms) ? proj.dv_max_ms : 0.5,
      projectionKozB0: isFiniteNum(proj?.koz_b0_ms) ? proj.koz_b0_ms : 0.25,
    },
    metrics,
    proofLayers: normalizeProofLayers(deps.proofLayers),
    standards: normalizeStandards(deps.standards),
    fdirComparison: {
      bogusPrevented: ephemDelta.bogus_avoidance_burns_prevented ?? null,
      dvSavedMs: ephemDelta.dv_overhead_saved_ms ?? null,
      capturesDelta: ephemDelta.usable_captures_delta ?? null,
    },
  });

  const solveKkt = typeof deps.solveKkt === "function" ? deps.solveKkt : fallbackSolveKkt;

  return Object.freeze({
    ...activeData,
    solveKkt,
  });
}

export function serializeSnapshotForPrompt(snapshot) {
  const active = snapshot?.active ?? {};
  const metrics = snapshot?.metrics ?? {};
  const scalarMetrics = {};
  for (const key of METRIC_KEYS) {
    const entry = metrics[key];
    if (!entry) continue;
    scalarMetrics[key] = entry.unit ? `${entry.value} ${entry.unit}` : String(entry.value);
  }
  const compact = {
    arm: String(active.arm ?? "C"),
    kind: String(active.kind ?? "scenario"),
    id: String(active.id ?? "nominal"),
    decision: String(active.decision ?? "PENDING"),
    mode: String(active.issuedMode ?? "--"),
    metrics: scalarMetrics,
  };
  let json = JSON.stringify(compact);
  if (json.length > 4096) {
    delete compact.metrics.tcas_wire_bytes;
    delete compact.metrics.g4_temp_unshielded_c;
    delete compact.metrics.g4_temp_shielded_c;
    delete compact.metrics.g4_alt_saved_m;
    json = JSON.stringify(compact);
  }
  if (json.length > 4096) {
    compact.metrics = {
      active_decision: scalarMetrics.active_decision ?? "--",
      active_solve_ms: scalarMetrics.active_solve_ms ?? "--",
      arm_usable_imagery_pct: scalarMetrics.arm_usable_imagery_pct ?? "--",
      arm_violations: scalarMetrics.arm_violations ?? "--",
      wcet_qoco_p99_ms: scalarMetrics.wcet_qoco_p99_ms ?? "--",
      fdir_ephem_bogus_prevented: scalarMetrics.fdir_ephem_bogus_prevented ?? "--",
    };
  }
  return compact;
}

export function buildEdgeSystemPrompt() {
  const example = [
    'root = BriefSection(hdr, [metrics, note, probe, actions])',
    'hdr = VerdictHeader("Active Shield Verdict", "nominal", "HOST-BOUND SNAPSHOT")',
    'metrics = MetricStrip([BoundMetric("active_decision"), BoundMetric("active_dv_norm_ms"), BoundMetric("active_solve_ms"), BoundMetric("active_violations")])',
    'note = ProseNote("Deterministic shield invariants govern actuator output. Software verification artifacts do not constitute flight qualification.", "neutral")',
    'probe = KktProbeCard(0.62, -0.35, 0.12, 0.50, 0.25)',
    'actions = ActionBar([ActionButton("Open Verifier", "open_verifier", ""), ActionButton("Proof Scope", "scroll_section", "assurance")])',
  ].join("\n");

  const rules = [
    "Output ONLY valid openui-lang statements with root = BriefSection(...). Do not wrap in markdown fences or add commentary.",
    "Never invent numeric telemetry, SHA-256 hashes, timestamps, or benchmark values in ProseNote or VerdictHeader. Reference verified numbers strictly through BoundMetric(MetricKey) or ComparisonRow(label, leftRef, rightRef, note).",
    "Do not claim flight qualification, external certification, insurance discounts, or compiled WASM readiness. Avoid the words certified, accredited, guaranteed, flight-proven, and qoco-wasm-ready.",
    "Keep meta[name=\"sovrelt-wasm\"] status as pending in prose references; describe the KKT sandbox as a JS analytical reference.",
    "Every ActionButton must use an allowlisted kind (select_arm, select_scenario, select_preset, open_verifier, scroll_section, apply_kkt) and a matching target enum.",
    "Use plain ASCII punctuation in strings. Keep the brief concise (max 12 blocks, max 48 nodes, max 600 chars per ProseNote).",
  ];

  return generateSystemPrompt({
    library: sovreltLibrary.toSpec(),
    promptOptions: {
      examples: [example],
      additionalRules: rules,
    },
    instructions: [
      "Sovrelt Verify Boundary:",
      "You propose declarative brief structure and optional KktProbeCard maneuver proposals.",
      "The browser host binds all verified metrics, proof boundaries, standards crosswalk rows, and KKT clamping deterministically.",
    ].join("\n"),
  });
}
