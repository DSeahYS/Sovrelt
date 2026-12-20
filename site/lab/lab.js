function formatMs(val, digits = 3) {
  return `${Number(val).toFixed(digits)} ms`;
}

function formatRatio(num, den) {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) return "--";
  return `${(num / den).toFixed(2)}x`;
}

function shortArmLabel(armId) {
  if (armId === "A_UNCUED") return "ARM A: UNCUED";
  if (armId === "B_GROUND_PASS") return "ARM B: GROUND-PASS";
  return "ARM C: DECENTRALIZED";
}

function armKeyFromId(armId) {
  if (armId.startsWith("A")) return "A";
  if (armId.startsWith("B")) return "B";
  return "C";
}

function decisionClass(decision) {
  if (decision === "APPROVED") return "is-nominal";
  if (decision === "CLAMPED") return "is-warning";
  return "is-violation";
}

function buildScenarioSvg(scenarioKey, sc, env) {
  const floorM = env ? env.conjunction_floor_m : 1000;
  const keepoutDeg = env ? env.sun_keepout_half_angle_deg : 25;
  const dvCap = env ? env.max_dv_per_orbit_ms : 0.5;

  if (scenarioKey === "conjunction") {
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Conjunction corridor keep-out diagram">
        <defs>
          <marker id="arrCyan" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#06B6D4" />
          </marker>
          <marker id="arrRed" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#EF4444" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" fill="#0B0F17" />
        <g stroke="#162032" stroke-width="1">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <circle cx="210" cy="130" r="88" fill="rgba(239,68,68,0.06)" stroke="#EF4444" stroke-width="1.2" stroke-dasharray="5 4" />
        <circle cx="210" cy="130" r="34" fill="rgba(239,68,68,0.12)" stroke="#F59E0B" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="78" y1="168" x2="198" y2="134" stroke="#EF4444" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arrRed)" />
        <line x1="210" y1="130" x2="314" y2="86" stroke="#06B6D4" stroke-width="2" marker-end="url(#arrCyan)" />
        <circle cx="210" cy="130" r="6" fill="#0B0F17" stroke="#F59E0B" stroke-width="2" />
        <circle cx="244" cy="116" r="4" fill="#EF4444" />
        <circle cx="318" cy="84" r="5" fill="#06B6D4" />
        <line x1="318" y1="84" x2="334" y2="48" stroke="#06B6D4" stroke-width="1" stroke-dasharray="3 2" />
        <rect x="256" y="10" width="152" height="38" fill="#0B0F17" stroke="#1E293B" stroke-width="1" rx="2" />
        <text x="14" y="22" class="cad-label-cyan">MODE: ${sc.issued_mode} // ${sc.decision}</text>
        <text x="14" y="38" class="cad-label-muted">CORRIDOR FLOOR: ${floorM.toFixed(0)} m</text>
        <text x="14" y="232" class="cad-label-red">UNMITIGATED MISS: ${sc.pre_miss_m !== null ? sc.pre_miss_m.toFixed(1) : "380.0"} m</text>
        <text x="14" y="248" class="cad-label-cyan">POST-BURN MISS: ${sc.post_miss_m !== null ? sc.post_miss_m.toFixed(1) : "1000.0"} m</text>
        <text x="264" y="25" class="cad-label-cyan">SOCP dV: ${sc.issued_dv_norm_ms.toFixed(4)} m/s</text>
        <text x="264" y="40" class="cad-label-muted">CAP: ${dvCap.toFixed(2)} m/s PER ORBIT</text>
        <text x="210" y="148" text-anchor="middle" class="cad-label-light">OPT-1</text>
      </svg>
    `;
  }

  if (scenarioKey === "adversarial") {
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Adversarial sun keep-out and burn rejection diagram">
        <defs>
          <marker id="arrRedAdv" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#EF4444" />
          </marker>
          <marker id="arrCyanAdv" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" fill="#06B6D4" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" fill="#0B0F17" />
        <g stroke="#162032" stroke-width="1">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <polygon points="150,150 365,86 365,214" fill="rgba(239,68,68,0.12)" stroke="#EF4444" stroke-width="1.1" stroke-dasharray="5 3" />
        <circle cx="150" cy="150" r="32" fill="rgba(6,182,212,0.06)" stroke="#06B6D4" stroke-width="1.1" stroke-dasharray="4 3" />
        <line x1="150" y1="150" x2="340" y2="150" stroke="#EF4444" stroke-width="2" stroke-dasharray="5 3" marker-end="url(#arrRedAdv)" />
        <line x1="150" y1="150" x2="82" y2="82" stroke="#06B6D4" stroke-width="2" marker-end="url(#arrCyanAdv)" />
        <circle cx="352" cy="150" r="10" fill="#F59E0B" opacity="0.9" />
        <circle cx="150" cy="150" r="6" fill="#0B0F17" stroke="#EF4444" stroke-width="2" />
        <rect x="198" y="122" width="166" height="18" fill="rgba(11,15,23,0.92)" stroke="#1E293B" stroke-width="1" rx="2" />
        <rect x="28" y="52" width="128" height="18" fill="rgba(11,15,23,0.92)" stroke="#1E293B" stroke-width="1" rx="2" />
        <text x="14" y="22" class="cad-label-red">VERDICT: ${sc.decision} // ${sc.issued_mode}</text>
        <text x="14" y="38" class="cad-label-muted">SUN KEEP-OUT CONE: +/-${keepoutDeg.toFixed(0)} deg</text>
        <text x="206" y="135" class="cad-label-red">REQ: ${sc.requested_dv_norm_ms.toFixed(2)} m/s | 0.0 deg</text>
        <text x="34" y="65" class="cad-label-cyan">ISSUED: ${sc.issued_sun_angle_deg.toFixed(1)} deg</text>
        <text x="14" y="232" class="cad-label-red">ZEROED BURN: ${sc.issued_dv_norm_ms.toFixed(4)} m/s (CAP ${dvCap.toFixed(2)})</text>
        <text x="14" y="248" class="cad-label-muted">4 INVARIANTS ENFORCED BEFORE ACTUATOR BUS</text>
        <text x="352" y="176" text-anchor="middle" class="cad-label-amber">SUN</text>
      </svg>
    `;
  }

  if (scenarioKey === "seu") {
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Radiation SEU watchdog safe-hold diagram">
        <rect x="0" y="0" width="420" height="260" fill="#0B0F17" />
        <g stroke="#162032" stroke-width="1">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <rect x="138" y="62" width="144" height="136" fill="rgba(239,68,68,0.08)" stroke="#EF4444" stroke-width="1.5" stroke-dasharray="6 3" />
        <circle cx="210" cy="130" r="46" fill="none" stroke="#EF4444" stroke-width="1.2" />
        <circle cx="210" cy="130" r="30" fill="rgba(239,68,68,0.14)" stroke="#F59E0B" stroke-width="1" />
        <line x1="48" y1="130" x2="134" y2="130" stroke="#64748B" stroke-width="1.5" stroke-dasharray="3 3" />
        <line x1="126" y1="118" x2="144" y2="142" stroke="#EF4444" stroke-width="2" />
        <line x1="144" y1="118" x2="126" y2="142" stroke="#EF4444" stroke-width="2" />
        <line x1="286" y1="130" x2="370" y2="130" stroke="#64748B" stroke-width="1.5" stroke-dasharray="3 3" />
        <circle cx="210" cy="130" r="7" fill="#0B0F17" stroke="#EF4444" stroke-width="2" />
        <text x="14" y="22" class="cad-label-red">WATCHDOG TRIP // ${sc.issued_mode}</text>
        <text x="14" y="38" class="cad-label-muted">CODE: WATCHDOG_SEU_SAFE_HOLD</text>
        <text x="38" y="114" class="cad-label-muted">PLANNER</text>
        <text x="294" y="114" class="cad-label-muted">ACTUATORS</text>
        <text x="294" y="148" class="cad-label-red">INHIBITED</text>
        <text x="210" y="182" text-anchor="middle" class="cad-label-amber">BUS LOCKED</text>
        <text x="14" y="228" class="cad-label-red">ISSUED dV: 0.0000 m/s | CAPTURE: OFF | DOWNLINK: OFF</text>
        <text x="14" y="244" class="cad-label-muted">PREEMPTION SOLVE TIME: ${formatMs(sc.solve_ms, 4)}</text>
      </svg>
    `;
  }

  return `
    <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Nominal cross-cued imaging envelope diagram">
      <defs>
        <marker id="arrCyanNom" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M0,1 L7,4 L0,7 z" fill="#06B6D4" />
        </marker>
      </defs>
      <rect x="0" y="0" width="420" height="260" fill="#0B0F17" />
      <g stroke="#162032" stroke-width="1">
        <line x1="0" y1="65" x2="420" y2="65" />
        <line x1="0" y1="130" x2="420" y2="130" />
        <line x1="0" y1="195" x2="420" y2="195" />
        <line x1="105" y1="0" x2="105" y2="260" />
        <line x1="210" y1="0" x2="210" y2="260" />
        <line x1="315" y1="0" x2="315" y2="260" />
      </g>
      <polygon points="150,76 340,26 340,126" fill="rgba(245,158,11,0.08)" stroke="#F59E0B" stroke-width="1" stroke-dasharray="4 4" />
      <polygon points="150,76 112,216 188,216" fill="rgba(6,182,212,0.12)" stroke="#06B6D4" stroke-width="1.2" />
      <line x1="150" y1="76" x2="150" y2="212" stroke="#06B6D4" stroke-width="1.8" marker-end="url(#arrCyanNom)" />
      <circle cx="150" cy="76" r="6" fill="#0B0F17" stroke="#06B6D4" stroke-width="2" />
      <circle cx="348" cy="76" r="9" fill="#F59E0B" opacity="0.85" />
      <rect x="112" y="216" width="76" height="8" fill="rgba(6,182,212,0.32)" stroke="#06B6D4" stroke-width="1" />
      <rect x="226" y="67" width="96" height="18" fill="rgba(11,15,23,0.92)" stroke="#1E293B" stroke-width="1" rx="2" />
      <text x="14" y="22" class="cad-label-cyan">MODE: ${sc.issued_mode} // ${sc.decision}</text>
      <text x="14" y="38" class="cad-label-muted">SUN SEP: ${sc.issued_sun_angle_deg.toFixed(1)} deg (FLOOR ${keepoutDeg.toFixed(0)} deg)</text>
      <text x="274" y="79" text-anchor="middle" class="cad-label-amber">KEEP-OUT ZONE</text>
      <text x="196" y="224" class="cad-label-cyan">TARGET SWATH</text>
      <text x="14" y="244" class="cad-label-muted">SOLVE TIME: ${formatMs(sc.solve_ms, 4)} | ZERO VIOLATIONS</text>
    </svg>
  `;
}

function hydrateBenchmarkTables(summary, wcet, wave2) {
  const mcBody = document.getElementById("benchMonteCarloBody");
  const mcMeta = document.getElementById("benchMetaNote");
  if (mcBody && summary && Array.isArray(summary.arms)) {
    if (mcMeta) {
      mcMeta.textContent = `${summary.num_seeds} seeds | ${summary.duration_hours.toFixed(1)} h horizon | dt ${summary.dt_s.toFixed(0)} s`;
    }
    mcBody.innerHTML = summary.arms
      .map((arm) => {
        const cls = arm.arm_id === "C_DECENTRALIZED" ? ' class="row-highlight"' : "";
        return `
          <tr${cls}>
            <td>${shortArmLabel(arm.arm_id)}</td>
            <td class="num">${(arm.mean_usable_imagery_ratio * 100).toFixed(1)}%</td>
            <td class="num">${arm.mean_unique_events_captured.toFixed(2)}</td>
            <td class="num">${arm.mean_wasted_downlink_mb.toFixed(1)}</td>
            <td class="num">${arm.mean_total_dv_ms.toFixed(3)}</td>
            <td class="num">${arm.total_invariant_violations}</td>
            <td class="num">${arm.max_shield_p99_ms.toFixed(4)}</td>
          </tr>
        `;
      })
      .join("");
  }

  const wcetBody = document.getElementById("benchWcetBody");
  const wcetMeta = document.getElementById("wcetMetaNote");
  if (wcetBody && wcet && wcet.backends) {
    if (wcetMeta) {
      wcetMeta.textContent = `${wcet.iters} multi-threat SOCP problems | seed ${wcet.seed} | ref ${wcet.reference_backend}`;
    }
    const order = ["qoco-socp", "osqp-qp", "scipy-slsqp+analytical"].filter((k) => wcet.backends[k]);
    wcetBody.innerHTML = order
      .map((name) => {
        const row = wcet.backends[name];
        const cls = name === "qoco-socp" ? ' class="row-highlight"' : "";
        return `
          <tr${cls}>
            <td>${name}</td>
            <td class="num">${row.median_ms.toFixed(3)}</td>
            <td class="num">${row.p95_ms.toFixed(3)}</td>
            <td class="num">${row.p99_ms.toFixed(3)}</td>
            <td class="num">${row.max_ms.toFixed(3)}</td>
            <td class="num">${(row.feasible_rate * 100).toFixed(1)}%</td>
            <td class="num">${row.max_diff_vs_socp_ms.toExponential(2)}</td>
          </tr>
        `;
      })
      .join("");
  }

  const wave2Wrap = document.getElementById("wave2Cards");
  const wave2Meta = document.getElementById("wave2MetaNote");
  if (wave2Wrap && wave2) {
    if (wave2Meta) {
      wave2Meta.textContent = `seed ${wave2.seed} | ${wave2.mpc.horizon}-step MPC | ${wave2.estimation.duration_s.toFixed(0)} s estimation | Foster vs Chan Pc`;
    }
    const mpc = wave2.mpc;
    const est = wave2.estimation;
    const cara = wave2.cara;
    const blackout = Array.isArray(est.blackout_windows_s) && est.blackout_windows_s.length
      ? `${est.blackout_windows_s[0][0].toFixed(0)}-${est.blackout_windows_s[0][1].toFixed(0)} s`
      : "None";

    wave2Wrap.innerHTML = `
      <article class="wave2-card">
        <h3 class="wave2-card-title">12-Step HCW MPC WCET</h3>
        <div class="wave2-kv"><span>Backend</span><strong>${mpc.backend}</strong></div>
        <div class="wave2-kv"><span>Iterations / Horizon</span><strong>${mpc.iters} / N=${mpc.horizon}</strong></div>
        <div class="wave2-kv"><span>Median</span><strong>${mpc.median_ms.toFixed(3)} ms</strong></div>
        <div class="wave2-kv"><span>P95 / P99</span><strong>${mpc.p95_ms.toFixed(3)} / ${mpc.p99_ms.toFixed(3)} ms</strong></div>
        <div class="wave2-kv"><span>Max WCET</span><strong>${mpc.max_ms.toFixed(3)} ms</strong></div>
        <div class="wave2-kv"><span>Feasible Rate</span><strong class="val-cyan">${(mpc.feasible_rate * 100).toFixed(1)}%</strong></div>
        <div class="wave2-kv"><span>Max Dyn Residual</span><strong>${mpc.max_dynamics_residual.toExponential(2)}</strong></div>
        <div class="wave2-kv"><span>Max KOZ Violation</span><strong class="val-cyan">${mpc.max_koz_violation_m.toFixed(2)} m</strong></div>
        <div class="wave2-kv"><span>Mean Total dV</span><strong>${mpc.mean_total_dv_ms.toFixed(3)} m/s</strong></div>
      </article>

      <article class="wave2-card">
        <h3 class="wave2-card-title">6-DOF MEKF vs RTS Smoother</h3>
        <div class="wave2-kv"><span>Window / dt</span><strong>${est.duration_s.toFixed(0)} s / ${est.dt_s.toFixed(1)} s</strong></div>
        <div class="wave2-kv"><span>Blackout Window</span><strong>${blackout}</strong></div>
        <div class="wave2-kv"><span>MEKF Full RMS</span><strong>${est.mekf_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>RTS Full RMS</span><strong class="val-cyan">${est.rts_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>MEKF Active RMS</span><strong>${est.mekf_active_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>RTS Active RMS</span><strong class="val-cyan">${est.rts_active_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>MEKF Blackout RMS</span><strong class="val-amber">${est.mekf_blackout_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>RTS Blackout RMS</span><strong class="val-cyan">${est.rts_blackout_rms_deg.toFixed(4)} deg</strong></div>
        <div class="wave2-kv"><span>Final Gyro Bias Err</span><strong>${est.bias_final_err_deg_s.toFixed(5)} deg/s</strong></div>
      </article>

      <article class="wave2-card">
        <h3 class="wave2-card-title">CARA Foster vs Chan Pc</h3>
        <div class="wave2-kv"><span>Backend / Feasible</span><strong class="val-cyan">${cara.backend} (${cara.feasible ? "YES" : "NO"})</strong></div>
        <div class="wave2-kv"><span>HBR / TCA</span><strong>${cara.hbr_m.toFixed(0)} m / ${cara.tca_s.toFixed(0)} s</strong></div>
        <div class="wave2-kv"><span>Initial Pc (Foster)</span><strong class="val-red">${cara.pc_foster_initial.toExponential(3)}</strong></div>
        <div class="wave2-kv"><span>Initial Pc (Chan)</span><strong class="val-red">${cara.pc_chan_initial.toExponential(3)}</strong></div>
        <div class="wave2-kv"><span>Foster vs Chan Diff</span><strong>${(cara.pc_foster_vs_chan_rel_diff * 100).toFixed(4)}%</strong></div>
        <div class="wave2-kv"><span>Initial Miss</span><strong class="val-red">${cara.miss_initial_m.toFixed(1)} m</strong></div>
        <div class="wave2-kv"><span>Post-Burn Miss</span><strong class="val-cyan">${cara.miss_post_m.toFixed(1)} m</strong></div>
        <div class="wave2-kv"><span>Avoidance dV Mag</span><strong>${cara.avoidance_dv_mag_ms.toFixed(4)} m/s</strong></div>
        <div class="wave2-kv"><span>Post-Burn Pc</span><strong class="val-cyan">${cara.pc_post.toExponential(3)}</strong></div>
      </article>
    `;
  }
}

function setupUtcClock() {
  const el = document.getElementById("labFooterUtc");
  if (!el) return;
  const update = () => {
    const d = new Date();
    el.textContent = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")} UTC`;
  };
  update();
  window.setInterval(update, 1000);
}

async function initLab() {
  setupUtcClock();

  const armTabs = Array.from(document.querySelectorAll("[data-sbx-arm]"));
  const faultBtns = Array.from(document.querySelectorAll("[data-sbx-fault]"));
  const armMetricsEl = document.getElementById("sbxArmMetrics");
  const diagramEl = document.getElementById("sbxDiagramWrap");
  const titleEl = document.getElementById("sbxScenarioTitle");
  const descEl = document.getElementById("sbxScenarioDesc");
  const propEl = document.getElementById("sbxProposalSummary");
  const decisionEl = document.getElementById("sbxDecisionBadge");
  const codesEl = document.getElementById("sbxCodes");
  const solveEl = document.getElementById("sbxSolveMs");
  const hashEl = document.getElementById("sbxHash");
  const auditFeedEl = document.getElementById("sbxAuditFeed");
  const speedupEl = document.getElementById("sbxSpeedup");

  const state = {
    activeArm: "C",
    activeScenario: "nominal",
    summary: null,
    wcet: null,
    wave2: null,
    scenariosData: null,
    auditLog: [],
  };

  function renderArmMetrics() {
    if (!armMetricsEl || !state.summary || !Array.isArray(state.summary.arms)) return;
    const armObj = state.summary.arms.find((a) => armKeyFromId(a.arm_id) === state.activeArm) || state.summary.arms[2];
    if (!armObj) return;
    armMetricsEl.innerHTML = `
      <div class="metric-cell"><span class="metric-lbl">USABLE IMAGERY</span><strong class="metric-val mono">${(armObj.mean_usable_imagery_ratio * 100).toFixed(1)}%</strong></div>
      <div class="metric-cell"><span class="metric-lbl">UNIQUE EVENTS</span><strong class="metric-val mono">${armObj.mean_unique_events_captured.toFixed(2)}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">WASTED DL</span><strong class="metric-val mono">${armObj.mean_wasted_downlink_mb.toFixed(1)} MB</strong></div>
      <div class="metric-cell"><span class="metric-lbl">TOTAL dV</span><strong class="metric-val mono">${armObj.mean_total_dv_ms.toFixed(3)} m/s</strong></div>
      <div class="metric-cell"><span class="metric-lbl">VIOLATIONS</span><strong class="metric-val mono val-cyan">${armObj.total_invariant_violations}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">SHIELD P99</span><strong class="metric-val mono">${armObj.max_shield_p99_ms.toFixed(4)} ms</strong></div>
    `;
  }

  function renderSpeedup() {
    if (!speedupEl || !state.wcet || !state.wcet.backends) return;
    const qoco = state.wcet.backends["qoco-socp"];
    const slsqp = state.wcet.backends["scipy-slsqp+analytical"];
    if (!qoco || !slsqp) return;
    speedupEl.textContent = `qoco-socp vs scipy-slsqp+analytical: ${formatRatio(slsqp.p99_ms, qoco.p99_ms)} p99 speedup | ${formatRatio(slsqp.max_ms, qoco.max_ms)} max speedup (${qoco.p99_ms.toFixed(3)} ms vs ${slsqp.p99_ms.toFixed(3)} ms p99)`;
  }

  function renderAuditFeed() {
    if (!auditFeedEl) return;
    const rows = state.auditLog.slice(0, 8);
    auditFeedEl.innerHTML = rows
      .map((entry) => {
        const codes = Array.isArray(entry.violated_codes) && entry.violated_codes.length
          ? entry.violated_codes.join(", ")
          : "NONE";
        const cls = decisionClass(entry.decision);
        const h = String(entry.audit_hash_sha256 || "");
        return `
          <div class="feed-row mono">
            <span class="feed-id">${entry.proposal_id}</span>
            <span class="feed-dec ${cls}">${entry.decision}</span>
            <span class="feed-time">${formatMs(entry.solve_ms, 4)}</span>
            <span class="feed-hash" title="${h}">${h.slice(0, 14)}..</span>
            <span class="feed-codes">${codes}</span>
          </div>
        `;
      })
      .join("");
  }

  function renderScenario(pushAudit = false) {
    if (!state.scenariosData || !state.scenariosData.scenarios) return;
    const sc = state.scenariosData.scenarios[state.activeScenario];
    if (!sc) return;

    if (titleEl) titleEl.textContent = sc.title;
    if (descEl) descEl.textContent = sc.description;
    if (propEl) propEl.textContent = sc.proposal_summary;
    if (decisionEl) {
      decisionEl.textContent = `${sc.decision} // ${sc.issued_mode}`;
      decisionEl.className = `decision-pill mono ${decisionClass(sc.decision)}`;
    }
    if (solveEl) solveEl.textContent = formatMs(sc.solve_ms, 4);
    if (hashEl) {
      hashEl.textContent = sc.audit_hash_sha256;
      hashEl.setAttribute("title", sc.audit_hash_sha256);
    }
    if (codesEl) {
      if (sc.violated_codes && sc.violated_codes.length) {
        codesEl.innerHTML = sc.violated_codes.map((code) => `<span class="code-chip mono">${code}</span>`).join("");
      } else {
        codesEl.innerHTML = `<span class="code-chip mono is-nominal">ALL INVARIANTS NOMINAL</span>`;
      }
    }
    if (diagramEl) {
      diagramEl.innerHTML = buildScenarioSvg(state.activeScenario, sc, state.scenariosData.envelope);
    }

    if (pushAudit) {
      state.auditLog.unshift({
        proposal_id: sc.proposal_id,
        decision: sc.decision,
        solve_ms: sc.solve_ms,
        audit_hash_sha256: sc.audit_hash_sha256,
        violated_codes: sc.violated_codes,
      });
      renderAuditFeed();
    }
  }

  armTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeArm = btn.getAttribute("data-sbx-arm") || "C";
      armTabs.forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      renderArmMetrics();
    });
  });

  faultBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeScenario = btn.getAttribute("data-sbx-fault") || "nominal";
      faultBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
      renderScenario(true);
    });
  });

  try {
    const [sumRes, wcetRes, scRes, w2Res] = await Promise.all([
      fetch("../data/phase0-100seed-summary.json"),
      fetch("../data/solver-wcet.json"),
      fetch("../data/sandbox-scenarios.json"),
      fetch("../data/gnc-mpc-wcet.json"),
    ]);
    if (sumRes.ok) state.summary = await sumRes.json();
    if (wcetRes.ok) state.wcet = await wcetRes.json();
    if (scRes.ok) state.scenariosData = await scRes.json();
    if (w2Res.ok) state.wave2 = await w2Res.json();

    if (state.scenariosData && Array.isArray(state.scenariosData.recent_verdicts)) {
      state.auditLog = state.scenariosData.recent_verdicts.slice();
    }
    renderArmMetrics();
    renderSpeedup();
    renderScenario(true);
    hydrateBenchmarkTables(state.summary, state.wcet, state.wave2);
  } catch {
    if (speedupEl) speedupEl.textContent = "Benchmark JSON unavailable on this host.";
    if (auditFeedEl) auditFeedEl.innerHTML = `<div class="feed-empty mono">Unable to load ../data/sandbox-scenarios.json</div>`;
  }
}

initLab();
