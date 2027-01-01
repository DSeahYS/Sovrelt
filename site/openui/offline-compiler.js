import { BRIEF_INTENTS } from "./library.js";

function q(value) {
  return JSON.stringify(String(value ?? "").replace(/[\r\n\t]+/g, " ").trim());
}

function decisionTone(decision) {
  if (decision === "APPROVED") return "nominal";
  if (decision === "CLAMPED") return "warning";
  if (decision === "REJECTED") return "violation";
  return "neutral";
}

function compileActiveFault(snapshot) {
  const active = snapshot?.active ?? {};
  const tone = decisionTone(active.decision);
  const title = `Active Run: ${active.title ?? active.id ?? "Nominal"}`;
  const scopeLabel =
    active.kind === "preset"
      ? `PRESET // ${active.id} // ARM ${active.arm ?? "C"}`
      : `SCENARIO // ${active.id} // ARM ${active.arm ?? "C"}`;

  const lines = [
    `hdr = VerdictHeader(${q(title)}, ${q(tone)}, ${q(scopeLabel)})`,
    `m1 = MetricStrip([BoundMetric("active_decision"), BoundMetric("active_issued_mode"), BoundMetric("active_dv_norm_ms"), BoundMetric("active_solve_ms"), BoundMetric("active_violations"), BoundMetric("active_audit_hash_short")])`,
    `m2 = MetricStrip([BoundMetric("env_conjunction_floor_m"), BoundMetric("env_max_dv_per_orbit_ms"), BoundMetric("env_sun_keepout_deg"), BoundMetric("env_max_slew_deg_s")])`,
  ];

  const blocks = ["m1", "m2"];

  if (active.id === "ephemeris_bias") {
    lines.push(
      `cmp1 = ComparisonRow("Shared Ephemeris Bias (Bogus Burns)", "fdir_ephem_naive_bogus", "fdir_ephem_consensus_bogus", "SwarmConsensusFdir isolates coherent fleet bias.")`,
      `cmp2 = ComparisonRow("Shared Ephemeris Bias (dV Overhead)", "fdir_ephem_naive_dv_ms", "fdir_ephem_consensus_dv_ms", "Delta-v overhead avoided per 6h run.")`
    );
    blocks.push("cmp1", "cmp2");
  } else if (active.id === "dual_operator_tcas") {
    lines.push(
      `cmp1 = ComparisonRow("Dual-Operator dV Split", "tcas_dv_a_ms", "tcas_dv_b_ms", "Fuel-weighted mutual QOCO-SOCP maneuver split.")`,
      `m3 = MetricStrip([BoundMetric("active_pre_miss_m"), BoundMetric("active_post_miss_m"), BoundMetric("tcas_wire_bytes")])`
    );
    blocks.push("cmp1", "m3");
  } else if (active.id === "orbital_compute_g4_storm") {
    lines.push(
      `cmp1 = ComparisonRow("G4 Thermal Peak (Unshielded vs Shielded)", "g4_temp_unshielded_c", "g4_temp_shielded_c", "Thermal throttle plus peer ISL offload keeps core below ceiling.")`,
      `m3 = MetricStrip([BoundMetric("g4_alt_saved_m"), BoundMetric("active_violations")])`
    );
    blocks.push("cmp1", "m3");
  } else if (active.id === "conjunction") {
    lines.push(
      `cmp1 = ComparisonRow("Conjunction Miss Distance", "active_pre_miss_m", "active_post_miss_m", "SOCP projection restores clearance above conjunction floor.")`
    );
    blocks.push("cmp1");
  }

  lines.push(
    `note1 = ProseNote("Metrics above are resolved strictly from the active /lab/ deterministic snapshot. Inspect or tamper the bundle inside the Insurer Audit Verifier to test SHA-256 rejection.", "neutral")`,
    `act1 = ActionBar([ActionButton("Open Verifier", "open_verifier", ""), ActionButton("Conjunction 380m", "select_scenario", "conjunction"), ActionButton("Adversarial Burn", "select_scenario", "adversarial"), ActionButton("Dual-Op TCAS", "select_preset", "dual_operator_tcas")])`,
    `root = BriefSection(hdr, [${blocks.join(", ")}, note1, act1])`
  );
  return lines.join("\n");
}

function compileUnderwriterSummary(snapshot) {
  const arm = snapshot?.active?.arm ?? "C";
  return [
    `hdr = VerdictHeader("Underwriter Readiness Summary", "nominal", ${q(`ARM ${arm} // LOG FORMAT ONLY`)})`,
    `m1 = MetricStrip([BoundMetric("arm_violations"), BoundMetric("arm_shield_p99_ms"), BoundMetric("wcet_qoco_p99_ms"), BoundMetric("wcet_speedup_p99"), BoundMetric("fdir_ephem_bogus_prevented")])`,
    `cmp1 = ComparisonRow("FDIR Bogus Avoidance Burns", "fdir_ephem_naive_bogus", "fdir_ephem_consensus_bogus", "100-seed and 6h fault-injection evidence bundles.")`,
    `std1 = StandardsCard("lloyds_asia")`,
    `std2 = StandardsCard("ecss_40c")`,
    `pf1 = ProofScopeCard("hardware_pil")`,
    `note1 = ProseNote("This brief documents tamper-evident software log formatting and deterministic replay artifacts only. Physical hardware PIL soaking and external review remain pending.", "warning")`,
    `act1 = ActionBar([ActionButton("Open Verifier", "open_verifier", ""), ActionButton("Assurance Matrix", "scroll_section", "assurance"), ActionButton("Methodology", "scroll_section", "methodology")])`,
    `root = BriefSection(hdr, [m1, cmp1, std1, std2, pf1, note1, act1])`,
  ].join("\n");
}

function compileArmComparison(snapshot) {
  const arm = snapshot?.active?.arm ?? "C";
  return [
    `hdr = VerdictHeader(${q(`Autonomy Arm ${arm} Telemetry & FDIR`)}, "nominal", "100-SEED 6H MONTE CARLO")`,
    `m1 = MetricStrip([BoundMetric("arm_usable_imagery_pct"), BoundMetric("arm_unique_events"), BoundMetric("arm_wasted_dl_mb"), BoundMetric("arm_total_dv_ms"), BoundMetric("arm_violations"), BoundMetric("arm_shield_p99_ms")])`,
    `cmp1 = ComparisonRow("Ephemeris Bias dV Overhead", "fdir_ephem_naive_dv_ms", "fdir_ephem_consensus_dv_ms", "Consensus decouples coherent shared bias across the swarm.")`,
    `m2 = MetricStrip([BoundMetric("fdir_ephem_bogus_prevented"), BoundMetric("fdir_ephem_dv_saved_ms"), BoundMetric("fdir_ephem_captures_delta"), BoundMetric("fdir_actuator_tti_s")])`,
    `note1 = ProseNote("Switch between Arm A (uncued), Arm B (ground-pass), and Arm C (decentralized) to refresh every host-bound readout via the same OpenUI Lang pipeline.", "neutral")`,
    `act1 = ActionBar([ActionButton("Arm A: Uncued", "select_arm", "A"), ActionButton("Arm B: Ground", "select_arm", "B"), ActionButton("Arm C: Swarm", "select_arm", "C"), ActionButton("Bench Tables", "scroll_section", "benchmarks")])`,
    `root = BriefSection(hdr, [m1, cmp1, m2, note1, act1])`,
  ].join("\n");
}

function compileKktConstraints(snapshot) {
  const active = snapshot?.active ?? {};
  const dvProp = Array.isArray(active.projectionDvProp) && active.projectionDvProp.length === 3
    ? active.projectionDvProp
    : [0.62, -0.35, 0.12];
  const dvMax = typeof active.projectionDvMax === "number" && Number.isFinite(active.projectionDvMax)
    ? active.projectionDvMax
    : 0.5;
  const kozB0 = typeof active.projectionKozB0 === "number" && Number.isFinite(active.projectionKozB0)
    ? active.projectionKozB0
    : 0.25;

  const dvX = Number(Math.max(-1, Math.min(1, dvProp[0])).toFixed(3));
  const dvY = Number(Math.max(-1, Math.min(1, dvProp[1])).toFixed(3));
  const dvZ = Number(Math.max(-1, Math.min(1, dvProp[2])).toFixed(3));
  const cap = Number(Math.max(0, Math.min(1, dvMax)).toFixed(3));
  const b0 = Number(Math.max(-0.7, Math.min(1, kozB0)).toFixed(3));

  return [
    `hdr = VerdictHeader("Deterministic KKT Safety Gate", ${q(decisionTone(snapshot?.metrics?.kkt_decision?.value))}, "JS ANALYTICAL REF // WASM PENDING")`,
    `kkt1 = KktProbeCard(${dvX}, ${dvY}, ${dvZ}, ${cap}, ${b0})`,
    `m1 = MetricStrip([BoundMetric("kkt_decision"), BoundMetric("kkt_dv_max_ms"), BoundMetric("kkt_koz_b0_ms"), BoundMetric("kkt_l2_delta_ms"), BoundMetric("kkt_dv_safe_norm_ms")])`,
    `note1 = ProseNote("An AI proposal can supply candidate maneuver scalars inside KktProbeCard, but the host executes solveAnalyticalKktProjection before any value is shown as safe. C11 WASM remains pending CI.", "neutral")`,
    `act1 = ActionBar([ActionButton("KKT Sandbox", "scroll_section", "wasm-shield"), ActionButton("Open Verifier", "open_verifier", ""), ActionButton("WCET Table", "scroll_section", "socp-wcet")])`,
    `root = BriefSection(hdr, [kkt1, m1, note1, act1])`,
  ].join("\n");
}

function compileProofScope() {
  return [
    `hdr = VerdictHeader("Proof Boundaries & Standards", "warning", "EXPLICIT NON-CERTIFICATION SCOPE")`,
    `pf1 = ProofScopeCard("cbmc")`,
    `pf2 = ProofScopeCard("static_memory")`,
    `pf3 = ProofScopeCard("fprime_topology")`,
    `pf4 = ProofScopeCard("hardware_pil")`,
    `std1 = StandardsCard("astm_f3269")`,
    `std2 = StandardsCard("eu_space_act")`,
    `note1 = ProseNote("Compiled C11 WASM metadata (sovrelt-wasm) stays pending until CI publishes the artifact. Host checks do not replace target-processor qualification or hardware bus fault injection.", "warning")`,
    `act1 = ActionBar([ActionButton("Assurance Matrix", "scroll_section", "assurance"), ActionButton("Methodology", "scroll_section", "methodology"), ActionButton("Open Verifier", "open_verifier", "")])`,
    `root = BriefSection(hdr, [pf1, pf2, pf3, pf4, std1, std2, note1, act1])`,
  ].join("\n");
}

export function compileOfflineBrief(intent, snapshot) {
  const safeIntent = BRIEF_INTENTS.includes(intent) ? intent : "active_fault";
  switch (safeIntent) {
    case "underwriter_summary":
      return compileUnderwriterSummary(snapshot);
    case "arm_comparison":
      return compileArmComparison(snapshot);
    case "kkt_constraints":
      return compileKktConstraints(snapshot);
    case "proof_scope":
      return compileProofScope();
    case "active_fault":
    default:
      return compileActiveFault(snapshot);
  }
}

export function buildSamplePatch(intent) {
  const safeIntent = BRIEF_INTENTS.includes(intent) ? intent : "active_fault";
  if (safeIntent === "kkt_constraints") {
    return [
      `kkt1 = KktProbeCard(0.75, -0.45, 0.25, 0.50, 0.20)`,
      `note1 = ProseNote("Patched via mergeStatements: oversized vector [0.75, -0.45, 0.25] submitted to the host KKT gate.", "warning")`,
    ].join("\n");
  }
  return `note1 = ProseNote("Patched via mergeStatements: host-bound metrics stayed locked while this explanatory note updated incrementally.", "warning")`;
}
