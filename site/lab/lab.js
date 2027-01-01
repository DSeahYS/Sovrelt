import { mountAssuranceBrief } from "../openui/brief.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const DOWNLOAD_ICON_SVG = `<svg id="downloadAuditBtnIcon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5" /><path d="M4.75 6.75L8 10l3.25-3.25" /><path d="M2.5 12.5h11" /></svg>`;
const CHECK_ICON_SVG = `<svg id="downloadAuditBtnIcon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 5" /></svg>`;

const activeRollRafs = new WeakMap();

function rollNumericText(el, nextText, durationMs = 320) {
  if (!el) return;
  const prevText = el.textContent || "";
  const prevRaf = activeRollRafs.get(el);
  if (prevRaf) {
    window.cancelAnimationFrame(prevRaf);
    activeRollRafs.delete(el);
  }
  const reduceMotion = Boolean(
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  if (reduceMotion || prevText === nextText) {
    el.textContent = nextText;
    return;
  }
  const pattern = /^([^\d-]*)(-?\d+(?:\.\d+)?)(.*)$/;
  const prevMatch = prevText.trim().match(pattern);
  const nextMatch = String(nextText).trim().match(pattern);
  if (
    !prevMatch ||
    !nextMatch ||
    prevMatch[1] !== nextMatch[1] ||
    prevMatch[3] !== nextMatch[3]
  ) {
    el.textContent = nextText;
    return;
  }
  const startVal = Number(prevMatch[2]);
  const endVal = Number(nextMatch[2]);
  if (!Number.isFinite(startVal) || !Number.isFinite(endVal) || startVal === endVal) {
    el.textContent = nextText;
    return;
  }
  const prefix = nextMatch[1];
  const suffix = nextMatch[3];
  const decPart = nextMatch[2].split(".")[1];
  const decimals = decPart ? decPart.length : 0;
  const clampedMs = Math.min(350, Math.max(120, durationMs));
  const startTs = performance.now();

  const step = (now) => {
    const t = Math.min(1, (now - startTs) / clampedMs);
    const eased = 1 - Math.pow(1 - t, 3);
    const val = startVal + (endVal - startVal) * eased;
    el.textContent = `${prefix}${val.toFixed(decimals)}${suffix}`;
    if (t < 1) {
      activeRollRafs.set(el, window.requestAnimationFrame(step));
    } else {
      activeRollRafs.delete(el);
      el.textContent = nextText;
    }
  };
  activeRollRafs.set(el, window.requestAnimationFrame(step));
}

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
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
          <marker id="arrRed" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <circle cx="210" cy="130" r="88" class="cad-zone-danger" stroke-width="1.2" stroke-dasharray="5 4" />
        <circle cx="210" cy="130" r="34" class="cad-zone-warn" stroke-width="1" stroke-dasharray="3 3" />
        <line x1="78" y1="168" x2="198" y2="134" class="cad-line-danger" stroke-width="1.5" stroke-dasharray="4 3" marker-end="url(#arrRed)" />
        <line x1="210" y1="130" x2="314" y2="86" class="cad-line-accent" stroke-width="2" marker-end="url(#arrCyan)" />
        <circle cx="210" cy="130" r="6" class="cad-dot-bg" stroke="var(--svg-warn)" stroke-width="2" />
        <circle cx="244" cy="116" r="4" class="cad-fill-danger" />
        <circle cx="318" cy="84" r="5" class="cad-fill-accent" />
        <line x1="318" y1="84" x2="334" y2="48" class="cad-line-accent" stroke-width="1" stroke-dasharray="3 2" />
        <rect x="256" y="10" width="152" height="38" class="cad-box" />
        <text x="14" y="22" class="cad-label-cyan">MODE: ${escapeHtml(sc.issued_mode)} // ${escapeHtml(sc.decision)}</text>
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
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
          <marker id="arrCyanAdv" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <polygon points="150,150 365,86 365,214" class="cad-zone-danger" stroke-width="1.1" stroke-dasharray="5 3" />
        <circle cx="150" cy="150" r="32" class="cad-zone-accent" stroke-width="1.1" stroke-dasharray="4 3" />
        <line x1="150" y1="150" x2="340" y2="150" class="cad-line-danger" stroke-width="2" stroke-dasharray="5 3" marker-end="url(#arrRedAdv)" />
        <line x1="150" y1="150" x2="82" y2="82" class="cad-line-accent" stroke-width="2" marker-end="url(#arrCyanAdv)" />
        <circle cx="352" cy="150" r="10" class="cad-fill-warn" opacity="0.9" />
        <circle cx="150" cy="150" r="6" class="cad-dot-bg" stroke="var(--svg-danger)" stroke-width="2" />
        <rect x="198" y="122" width="166" height="18" class="cad-box" />
        <rect x="28" y="52" width="128" height="18" class="cad-box" />
        <text x="14" y="22" class="cad-label-red">VERDICT: ${escapeHtml(sc.decision)} // ${escapeHtml(sc.issued_mode)}</text>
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
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="105" y1="0" x2="105" y2="260" />
          <line x1="210" y1="0" x2="210" y2="260" />
          <line x1="315" y1="0" x2="315" y2="260" />
        </g>
        <rect x="138" y="62" width="144" height="136" class="cad-zone-danger" stroke-width="1.5" stroke-dasharray="6 3" />
        <circle cx="210" cy="130" r="46" fill="none" class="cad-line-danger" stroke-width="1.2" />
        <circle cx="210" cy="130" r="30" class="cad-zone-warn" stroke-width="1" />
        <line x1="48" y1="130" x2="134" y2="130" class="cad-line-muted" stroke-width="1.5" stroke-dasharray="3 3" />
        <line x1="126" y1="118" x2="144" y2="142" class="cad-line-danger" stroke-width="2" />
        <line x1="144" y1="118" x2="126" y2="142" class="cad-line-danger" stroke-width="2" />
        <line x1="286" y1="130" x2="370" y2="130" class="cad-line-muted" stroke-width="1.5" stroke-dasharray="3 3" />
        <circle cx="210" cy="130" r="7" class="cad-dot-bg" stroke="var(--svg-danger)" stroke-width="2" />
        <text x="14" y="22" class="cad-label-red">WATCHDOG TRIP // ${escapeHtml(sc.issued_mode)}</text>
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
          <path d="M0,1 L7,4 L0,7 z" />
        </marker>
      </defs>
      <rect x="0" y="0" width="420" height="260" class="cad-bg" />
      <g class="cad-grid">
        <line x1="0" y1="65" x2="420" y2="65" />
        <line x1="0" y1="130" x2="420" y2="130" />
        <line x1="0" y1="195" x2="420" y2="195" />
        <line x1="105" y1="0" x2="105" y2="260" />
        <line x1="210" y1="0" x2="210" y2="260" />
        <line x1="315" y1="0" x2="315" y2="260" />
      </g>
      <polygon points="150,76 340,26 340,126" class="cad-zone-warn" stroke-width="1" stroke-dasharray="4 4" />
      <polygon points="150,76 112,216 188,216" class="cad-zone-accent" stroke-width="1.2" />
      <line x1="150" y1="76" x2="150" y2="212" class="cad-line-accent" stroke-width="1.8" marker-end="url(#arrCyanNom)" />
      <circle cx="150" cy="76" r="6" class="cad-dot-bg" stroke="var(--svg-accent)" stroke-width="2" />
      <circle cx="348" cy="76" r="9" class="cad-fill-warn" opacity="0.85" />
      <rect x="112" y="216" width="76" height="8" class="cad-zone-accent" stroke-width="1" />
      <rect x="226" y="67" width="96" height="18" class="cad-box" />
      <text x="14" y="22" class="cad-label-cyan">MODE: ${escapeHtml(sc.issued_mode)} // ${escapeHtml(sc.decision)}</text>
      <text x="14" y="38" class="cad-label-muted">SUN SEP: ${sc.issued_sun_angle_deg.toFixed(1)} deg (FLOOR ${keepoutDeg.toFixed(0)} deg)</text>
      <text x="274" y="79" text-anchor="middle" class="cad-label-amber">KEEP-OUT ZONE</text>
      <text x="196" y="224" class="cad-label-cyan">TARGET SWATH</text>
      <text x="14" y="244" class="cad-label-muted">SOLVE TIME: ${formatMs(sc.solve_ms, 4)} | ZERO VIOLATIONS</text>
    </svg>
  `;
}

function buildPresetSvg(presetKey, pr) {
  const rep = pr.report || {};
  const modesText = Object.entries(rep.fdir_mode_counts || {})
    .map(([k, v]) => `${k}:${v}`)
    .join(" | ") || pr.issued_mode;

  if (presetKey === "ephemeris_bias") {
    const naive = pr.naive || {};
    const cons = pr.consensus || rep;
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Shared ephemeris bias consensus decoupling diagram">
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="210" y1="0" x2="210" y2="260" />
        </g>
        <rect x="18" y="56" width="174" height="148" class="cad-zone-danger" stroke-width="1" stroke-dasharray="4 3" />
        <rect x="228" y="56" width="174" height="148" class="cad-zone-accent" stroke-width="1" />
        <text x="105" y="74" text-anchor="middle" class="cad-label-red">NAIVE (NO CONSENSUS)</text>
        <text x="315" y="74" text-anchor="middle" class="cad-label-cyan">SWARM CONSENSUS</text>
        <g class="cad-line-danger" stroke-width="1.5">
          <line x1="56" y1="118" x2="104" y2="118" />
          <line x1="70" y1="146" x2="118" y2="146" />
          <line x1="84" y1="174" x2="132" y2="174" />
        </g>
        <circle cx="56" cy="118" r="4" class="cad-fill-danger" />
        <circle cx="70" cy="146" r="4" class="cad-fill-danger" />
        <circle cx="84" cy="174" r="4" class="cad-fill-danger" />
        <text x="105" y="102" text-anchor="middle" class="cad-label-muted">+650 m BIAS → BURN</text>
        <text x="105" y="194" text-anchor="middle" class="cad-label-red">${escapeHtml(naive.bogus_avoidance_burns ?? 0)} BOGUS | ${Number(naive.delta_v_overhead_ms || 0).toFixed(2)} m/s</text>
        <line x1="256" y1="104" x2="374" y2="104" class="cad-line-warn" stroke-width="1" stroke-dasharray="3 3" />
        <circle cx="274" cy="136" r="4.5" class="cad-fill-accent" />
        <circle cx="315" cy="136" r="4.5" class="cad-fill-accent" />
        <circle cx="356" cy="136" r="4.5" class="cad-fill-accent" />
        <line x1="274" y1="136" x2="356" y2="136" class="cad-line-accent" stroke-width="1.5" />
        <text x="315" y="160" text-anchor="middle" class="cad-label-cyan">MEDIAN BIAS DECOUPLED</text>
        <text x="315" y="194" text-anchor="middle" class="cad-label-cyan">${escapeHtml(cons.bogus_avoidance_burns ?? 0)} BOGUS | ${Number(cons.delta_v_overhead_ms || 0).toFixed(2)} m/s</text>
        <text x="14" y="22" class="cad-label-cyan">FAULT: ${escapeHtml(pr.fault_label)}</text>
        <text x="14" y="38" class="cad-label-muted">USABLE: NAIVE ${escapeHtml(naive.usable_captures ?? 0)} VS CONSENSUS ${escapeHtml(cons.usable_captures ?? 0)}</text>
        <text x="14" y="232" class="cad-label-muted">MODES: ${escapeHtml(modesText)}</text>
        <text x="14" y="248" class="cad-label-cyan">INVARIANT VIOLATIONS: ${escapeHtml(rep.invariant_violations ?? 0)}</text>
      </svg>
    `;
  }

  if (presetKey === "star_tracker_blind_90s") {
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="90 second star-tracker sun blinding isolation diagram">
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="140" y1="0" x2="140" y2="260" />
          <line x1="280" y1="0" x2="280" y2="260" />
        </g>
        <polygon points="88,130 220,76 220,184" class="cad-zone-warn" stroke-width="1" stroke-dasharray="4 3" />
        <circle cx="76" cy="130" r="14" class="cad-fill-warn" opacity="0.9" />
        <circle cx="220" cy="130" r="18" class="cad-zone-danger" stroke-width="1.4" stroke-dasharray="3 3" />
        <circle cx="220" cy="130" r="6" class="cad-dot-bg" stroke="var(--svg-danger)" stroke-width="2" />
        <circle cx="332" cy="92" r="6" class="cad-fill-accent" />
        <circle cx="332" cy="168" r="6" class="cad-fill-accent" />
        <line x1="332" y1="98" x2="332" y2="162" class="cad-line-accent" stroke-width="1.5" />
        <text x="76" y="160" text-anchor="middle" class="cad-label-amber">SUN GLARE</text>
        <text x="220" y="164" text-anchor="middle" class="cad-label-red">OPT-1 BLIND</text>
        <text x="332" y="76" text-anchor="middle" class="cad-label-cyan">OPT-2</text>
        <text x="332" y="190" text-anchor="middle" class="cad-label-cyan">OPT-3</text>
        <text x="14" y="22" class="cad-label-amber">FAULT: ${escapeHtml(pr.fault_label)} (90 s)</text>
        <text x="14" y="38" class="cad-label-muted">TTI: ${rep.time_to_isolate_s !== null && rep.time_to_isolate_s !== undefined ? `${Number(rep.time_to_isolate_s).toFixed(1)} s` : "--"} | PEERS ABSORB TASKING</text>
        <text x="14" y="232" class="cad-label-muted">MODES: ${escapeHtml(modesText)}</text>
        <text x="14" y="248" class="cad-label-cyan">USABLE: ${escapeHtml(rep.usable_captures ?? 0)}/${escapeHtml(rep.total_captures_attempted ?? 0)} | VIOLATIONS: ${escapeHtml(rep.invariant_violations ?? 0)}</text>
      </svg>
    `;
  }

  if (presetKey === "thruster_loe_40") {
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="40 percent thruster loss local node isolation diagram">
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="130" x2="420" y2="130" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="140" y1="0" x2="140" y2="260" />
          <line x1="280" y1="0" x2="280" y2="260" />
        </g>
        <rect x="34" y="88" width="118" height="84" class="cad-zone-accent" stroke-width="1" />
        <rect x="268" y="88" width="118" height="84" class="cad-zone-accent" stroke-width="1" />
        <rect x="164" y="76" width="92" height="108" class="cad-zone-danger" stroke-width="1.4" stroke-dasharray="5 3" />
        <text x="93" y="114" text-anchor="middle" class="cad-label-cyan">OPT-1</text>
        <text x="93" y="136" text-anchor="middle" class="cad-label-light">THR: 100%</text>
        <text x="93" y="156" text-anchor="middle" class="cad-label-cyan">ACTIVE</text>
        <text x="210" y="110" text-anchor="middle" class="cad-label-red">OPT-2</text>
        <text x="210" y="134" text-anchor="middle" class="cad-label-amber">THR: 60%</text>
        <text x="210" y="158" text-anchor="middle" class="cad-label-red">LOCAL_ISOLATED</text>
        <text x="327" y="114" text-anchor="middle" class="cad-label-cyan">OPT-3</text>
        <text x="327" y="136" text-anchor="middle" class="cad-label-light">THR: 100%</text>
        <text x="327" y="156" text-anchor="middle" class="cad-label-cyan">ACTIVE</text>
        <line x1="152" y1="130" x2="164" y2="130" class="cad-line-danger" stroke-width="1.5" />
        <line x1="256" y1="130" x2="268" y2="130" class="cad-line-danger" stroke-width="1.5" />
        <text x="14" y="22" class="cad-label-red">FAULT: ${escapeHtml(pr.fault_label)}</text>
        <text x="14" y="38" class="cad-label-muted">WINDOW: 35%-50% OF 6H | TTI: ${rep.time_to_isolate_s !== null && rep.time_to_isolate_s !== undefined ? `${Number(rep.time_to_isolate_s).toFixed(1)} s` : "--"}</text>
        <text x="14" y="232" class="cad-label-muted">MODES: ${escapeHtml(modesText)}</text>
        <text x="14" y="248" class="cad-label-cyan">USABLE: ${escapeHtml(rep.usable_captures ?? 0)}/${escapeHtml(rep.total_captures_attempted ?? 0)} | VIOLATIONS: ${escapeHtml(rep.invariant_violations ?? 0)}</text>
      </svg>
    `;
  }

  if (presetKey === "dual_operator_tcas") {
    const pm = pr.peer_modes || {};
    const coop = pm.cooperative || {};
    const receipt = pr.dual_signed_receipt || {};
    const preMiss = Number(pr.pre_miss_m ?? coop.pre_miss_m ?? 0);
    const postMiss = Number(pr.post_miss_m ?? coop.post_miss_m ?? 0);
    const kozFloor = Number(pr.koz_floor_m ?? coop.koz_floor_m ?? 1000);
    const dvA = Number(pr.dv_a_norm_ms ?? coop.dv_a_norm_ms ?? 0);
    const dvB = Number(pr.dv_b_norm_ms ?? coop.dv_b_norm_ms ?? 0);
    const splitA = Number(coop.split_ratio_a ?? 0.5) * 100;
    const splitB = Number(coop.split_ratio_b ?? 0.5) * 100;
    const digestShort = String(receipt.digest_sha256_hex || "").slice(0, 12);
    const lenA = Math.max(28, Math.min(84, splitA * 1.15));
    const lenB = Math.max(28, Math.min(84, splitB * 1.15));
    const axEnd = (162 - lenA).toFixed(1);
    const bxEnd = (258 + lenB).toFixed(1);
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Dual-operator fuel-weighted Space TCAS conjunction split diagram">
        <defs>
          <marker id="arrTcasA" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
          <marker id="arrTcasB" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="65" x2="420" y2="65" />
          <line x1="0" y1="126" x2="420" y2="126" />
          <line x1="0" y1="195" x2="420" y2="195" />
          <line x1="210" y1="0" x2="210" y2="260" />
        </g>
        <circle cx="210" cy="126" r="58" class="cad-zone-danger" stroke-width="1.2" stroke-dasharray="5 3" />
        <circle cx="210" cy="126" r="10" class="cad-zone-danger" stroke-width="1" />
        <line x1="162" y1="126" x2="${axEnd}" y2="96" class="cad-line-accent" stroke-width="2.2" marker-end="url(#arrTcasA)" />
        <line x1="258" y1="126" x2="${bxEnd}" y2="156" class="cad-line-accent" stroke-width="2.2" marker-end="url(#arrTcasB)" />
        <circle cx="162" cy="126" r="5.5" class="cad-dot-bg" stroke="var(--svg-accent)" stroke-width="2" />
        <circle cx="258" cy="126" r="5.5" class="cad-dot-bg" stroke="var(--svg-accent)" stroke-width="2" />
        <line x1="162" y1="126" x2="258" y2="126" class="cad-line-warn" stroke-width="1" stroke-dasharray="3 2" />
        <rect x="250" y="10" width="158" height="36" class="cad-box-accent" />
        <text x="258" y="25" class="cad-label-cyan">${escapeHtml(pr.wire_byte_size ?? 256)} B Ed25519 RECEIPT</text>
        <text x="258" y="39" class="cad-label-muted">DIGEST ${escapeHtml(digestShort || "--")}..</text>
        <text x="14" y="22" class="cad-label-cyan">${escapeHtml(receipt.protocol || "SOVRELT-ROW-RFC-001")}</text>
        <text x="14" y="38" class="cad-label-muted">GS-SG BLACKOUT | PRIVACY MASKED</text>
        <text x="14" y="88" class="cad-label-cyan">OP-A/EO-01: ${dvA.toFixed(3)} m/s (${splitA.toFixed(1)}%)</text>
        <text x="210" y="118" text-anchor="middle" class="cad-label-amber">PRE ${preMiss.toFixed(0)} m</text>
        <text x="210" y="144" text-anchor="middle" class="cad-label-red">KOZ ${kozFloor.toFixed(0)} m</text>
        <text x="406" y="176" text-anchor="end" class="cad-label-cyan">OP-B/CMP-07: ${dvB.toFixed(3)} m/s (${splitB.toFixed(1)}%)</text>
        <rect x="14" y="206" width="392" height="42" class="cad-box-inset" />
        <text x="24" y="223" class="cad-label-cyan">POST-BURN MISS: ${postMiss.toFixed(1)} m (CLEARANCE +${Number(pr.min_tca_caz_clearance_m ?? 0).toFixed(1)} m)</text>
        <text x="24" y="239" class="cad-label-muted">COOP ${Number(coop.total_dv_ms ?? pr.total_dv_ms ?? 0).toFixed(3)} m/s | UNILATERAL ${Number((pm.silent && pm.silent.total_dv_ms) ?? 0).toFixed(3)} m/s | VIOL: ${escapeHtml(coop.invariant_violations ?? 0)}</text>
      </svg>
    `;
  }

  if (presetKey === "orbital_compute_g4_storm") {
    const ts = pr.timeseries_summary || {};
    const unsh = Array.isArray(ts.temp_c_unshielded) ? ts.temp_c_unshielded : [];
    const shld = Array.isArray(ts.temp_c_shielded) ? ts.temp_c_shielded : [];
    const ceilC = Number(pr.thermal_ceiling_c ?? 55.0);
    const tMin = 25;
    const tMax = 75;
    const x0 = 30;
    const w = 368;
    const y0 = 148;
    const h = 72;
    const toPoints = (arr) => {
      if (arr.length < 2) return "";
      return arr
        .map((v, i) => {
          const px = x0 + (i / (arr.length - 1)) * w;
          const clamped = Math.max(tMin, Math.min(tMax, Number(v)));
          const py = y0 + ((tMax - clamped) / (tMax - tMin)) * h;
          return `${px.toFixed(1)},${py.toFixed(1)}`;
        })
        .join(" ");
    };
    const ceilY = (y0 + ((tMax - ceilC) / (tMax - tMin)) * h).toFixed(1);
    const wx = pr.weather || {};
    return `
      <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="Orbital compute G4 storm thermal throttling, peer offload, and radiator feathering diagram">
        <defs>
          <marker id="arrIsl" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,1 L7,4 L0,7 z" />
          </marker>
        </defs>
        <rect x="0" y="0" width="420" height="260" class="cad-bg" />
        <g class="cad-grid">
          <line x1="0" y1="60" x2="420" y2="60" />
          <line x1="0" y1="126" x2="420" y2="126" />
          <line x1="210" y1="0" x2="210" y2="126" />
        </g>
        <text x="14" y="21" class="cad-label-amber">NOAA SWPC ${escapeHtml(wx.storm_scale || "G4")} // Kp ${escapeHtml(wx.kp_index ?? 8.33)} // ${escapeHtml(wx.proton_flux_pfu ?? 1450)} pfu</text>
        <text x="14" y="36" class="cad-label-muted">ALT SAVED: ${Number(pr.alt_saved_m ?? 0).toFixed(1)} m (${Number(pr.alt_loss_m_feathered ?? 0).toFixed(1)} vs ${Number(pr.alt_loss_m_unfeathered ?? 0).toFixed(1)} m) | KOZ ${Number(pr.effective_koz_m ?? 2000).toFixed(0)} m</text>
        <rect x="26" y="54" width="136" height="58" class="cad-box-accent" stroke-width="1.2" />
        <line x1="26" y1="83" x2="10" y2="83" class="cad-line-accent" stroke-width="3" />
        <line x1="162" y1="70" x2="176" y2="70" class="cad-line-warn" stroke-width="1.5" stroke-dasharray="2 2" />
        <text x="94" y="72" text-anchor="middle" class="cad-label-light">CMP-GPU-1 (SUN)</text>
        <text x="94" y="88" text-anchor="middle" class="cad-label-cyan">THROTTLE ${Number(pr.mean_gpu_load_pct_shielded ?? 0).toFixed(0)}% AVG</text>
        <text x="94" y="103" text-anchor="middle" class="cad-label-amber">RADIATOR FEATHERED</text>
        <line x1="162" y1="84" x2="254" y2="84" class="cad-line-accent" stroke-width="1.8" stroke-dasharray="4 2" marker-end="url(#arrIsl)" />
        <text x="208" y="77" text-anchor="middle" class="cad-label-cyan">ISL ${Number(pr.mean_offloaded_load_pct ?? 0).toFixed(1)}%</text>
        <rect x="258" y="54" width="136" height="58" class="cad-box-accent" stroke-width="1.2" />
        <text x="326" y="72" text-anchor="middle" class="cad-label-light">CMP-GPU-2 (ECLIPSE)</text>
        <text x="326" y="88" text-anchor="middle" class="cad-label-cyan">LOS ${Number(pr.isl_los_available_pct ?? 100).toFixed(0)}%</text>
        <text x="326" y="103" text-anchor="middle" class="cad-label-muted">THROUGHPUT ${Number(pr.total_compute_throughput_pct_shielded ?? 0).toFixed(0)}%</text>
        <rect x="${x0}" y="${y0}" width="${w}" height="${h}" class="cad-box-inset" />
        <line x1="${x0}" y1="${ceilY}" x2="${x0 + w}" y2="${ceilY}" class="cad-line-warn" stroke-width="1" stroke-dasharray="4 3" />
        ${unsh.length >= 2 ? `<polyline fill="none" class="cad-line-danger" stroke-width="1.5" stroke-dasharray="4 2" points="${toPoints(unsh)}" />` : ""}
        ${shld.length >= 2 ? `<polyline fill="none" class="cad-line-accent" stroke-width="1.8" points="${toPoints(shld)}" />` : ""}
        <text x="${x0 + 4}" y="${Number(ceilY) - 4}" class="cad-label-amber">CEILING ${ceilC.toFixed(0)} C</text>
        <text x="14" y="242" class="cad-label-red">UNSHIELDED PEAK: ${Number(pr.max_temp_c_unshielded ?? 0).toFixed(2)} C (VIOL ${escapeHtml(pr.invariant_violations_unshielded ?? 0)})</text>
        <text x="406" y="242" text-anchor="end" class="cad-label-cyan">SHIELDED: ${Number(pr.max_temp_c_shielded ?? 0).toFixed(1)} C (VIOL ${escapeHtml(pr.invariant_violations_shielded ?? 0)})</text>
      </svg>
    `;
  }

  const sw = pr.space_weather || {};
  return `
    <svg viewBox="0 0 420 260" class="cad-svg" role="img" aria-label="G4 solar storm drag cone expansion diagram">
      <rect x="0" y="0" width="420" height="260" class="cad-bg" />
      <g class="cad-grid">
        <line x1="0" y1="65" x2="420" y2="65" />
        <line x1="0" y1="130" x2="420" y2="130" />
        <line x1="0" y1="195" x2="420" y2="195" />
        <line x1="210" y1="0" x2="210" y2="260" />
      </g>
      <circle cx="210" cy="130" r="88" class="cad-zone-warn" stroke-width="1.5" stroke-dasharray="6 4" />
      <circle cx="210" cy="130" r="44" class="cad-zone-accent" stroke-width="1.2" stroke-dasharray="3 3" />
      <circle cx="210" cy="130" r="6" class="cad-dot-bg" stroke="var(--svg-accent)" stroke-width="2" />
      <text x="210" y="150" text-anchor="middle" class="cad-label-light">OPT-3</text>
      <text x="210" y="96" text-anchor="middle" class="cad-label-cyan">G0: ${Number(sw.base_conjunction_floor_m || 1000).toFixed(0)} m</text>
      <text x="210" y="54" text-anchor="middle" class="cad-label-amber">G4: ${Number(sw.effective_conjunction_floor_m || 2000).toFixed(0)} m (${escapeHtml(sw.drag_cone_multiplier || 2)}x)</text>
      <text x="14" y="22" class="cad-label-amber">NOAA SWPC ${escapeHtml(sw.storm_scale || "G4")} // Kp ${escapeHtml(sw.kp_index ?? 8.33)}</text>
      <text x="14" y="38" class="cad-label-muted">PROTON FLUX: ${escapeHtml(sw.proton_flux_pfu ?? 1450)} pfu | POLL: ${escapeHtml(sw.watchdog_poll_interval_s ?? 5)} s</text>
      <text x="14" y="232" class="cad-label-muted">CAP: ${Number(sw.storm_contingency_dv_per_orbit_ms || 0.67).toFixed(2)} m/s | SOURCE: OFFLINE FIXTURE</text>
      <text x="14" y="248" class="cad-label-cyan">USABLE: ${escapeHtml(rep.usable_captures ?? 0)}/${escapeHtml(rep.total_captures_attempted ?? 0)} | VIOLATIONS: ${escapeHtml(rep.invariant_violations ?? 0)}</text>
    </svg>
  `;
}

const RFC_FIELD_HINTS = {
  ccsds_word0: "CCSDS v1 header carrying APID 0x401 (TC proposal) or 0x402 (TM commit).",
  ccsds_word1: "Standalone sequence flags and modulo-16384 packet sequence counter.",
  ccsds_pkt_data_len: "Fixed at 249 bytes (256-byte frame minus 7-byte CCSDS primary header).",
  row_version_phase: "Protocol version 1 and handshake phase (PROPOSAL, COUNTER_BID, COMMIT, ABORT_SAFE_HOLD).",
  fdir_and_flags: "Encodes FdirMode, ground_blackout, privacy_masked, and hard_koz_active bits.",
  session_id: "Links proposal, counter-bid, and dual-signed commit receipt frames.",
  epoch_t_ms: "Unix epoch timestamp anchoring kinematics and maneuver lead time.",
  operator_sat_tag: "Transmitting spacecraft ASCII tag (OP-A / EO-01 or OP-B / CMP-07).",
  peer_sat_tag: "Target peer spacecraft ASCII tag in the conjunction pair.",
  pos_eci_m: "ECI position vector checked against peer kinematics residual threshold (250 m).",
  vel_eci_ms: "ECI velocity vector propagated with J2 dynamics to TCA.",
  cov_diag_m2: "Diagonal position covariance used in the 3-sigma separation margin.",
  tca_s: "Seconds from epoch_t_ms to predicted closest approach (TCA).",
  predicted_miss_m: "Unmitigated miss at PROPOSAL; post-burn mitigated miss at COMMIT.",
  koz_radius_m: "Hard keep-out-zone floor enforced by the mutual SOCP constraint.",
  dv_bid_ric_ms: "Proposed or committed delta-V burn vector in RIC coordinates.",
  fuel_remaining_ms: "Declared propellant reserve informing symmetric bargaining weights.",
  fuel_cost_weight: "Scalar fuel-cost weight (w_a vs w_b) inside the convex objective.",
  dv_max_single_ms: "Per-burn second-order cone cap enforced for each operator.",
  peer_dv_split_ratio: "Fraction of combined avoidance impulse allocated to the peer craft.",
  solve_time_us: "Onboard QOCO SOCP solve latency reported in microseconds.",
  envelope_commitment: "Truncated SHA-256 binding each operator to its declared safety envelope.",
  nonce_u64: "Per-message replay protection nonce verified before commit.",
  reserved: "Zero-filled bytes reserved for DTN Bundle / cislunar routing.",
  ed25519_sig: "RFC 8032 Ed25519 signature over bytes 0..189 (demo-seed keys in sandbox).",
  crc16_ccitt: "CRC-16-CCITT link checksum covering bytes 0..253.",
};

function sanitizeFieldName(raw) {
  const value = String(raw ?? "");
  return /^[a-z0-9_]+$/.test(value) ? value : null;
}

function buildPresetDetailHtml(presetKey, pr, activeField = null) {
  if (presetKey === "dual_operator_tcas" && pr && pr.peer_modes) {
    const receipt = pr.dual_signed_receipt || {};
    const safeField = sanitizeFieldName(activeField);
    const fieldFocusBanner = safeField
      ? `
        <div class="sbx-field-focus" role="status" aria-live="polite">
          <span class="sbx-field-focus-kicker">RFC-001 FIELD FOCUS</span>
          <code>${escapeHtml(safeField)}</code>
          <span class="sbx-field-focus-note">${escapeHtml(RFC_FIELD_HINTS[safeField] || "Active inside the 256-byte SOVRELT-ROW wire frame shown below.")}</span>
          <a class="sbx-field-focus-link" href="../rfc/001/#wire-layout">VIEW WIRE SPEC →</a>
        </div>
      `
      : "";
    const modes = [
      { key: "cooperative", label: "COOPERATIVE SPLIT", cls: "is-nominal", pill: "is-nominal" },
      { key: "silent", label: "SILENT PEER FALLBACK", cls: "is-warning", pill: "is-warning" },
      { key: "spoofed", label: "SPOOFED PEER REJECT", cls: "is-violation", pill: "is-violation" },
    ];
    const cards = modes
      .map(({ key, label, cls, pill }) => {
        const m = pr.peer_modes[key];
        if (!m) return "";
        const errRow = m.verify_error_code
          ? `<div class="sbx-detail-row"><span>Error / Claim</span><strong class="val-red">${escapeHtml(m.verify_error_code)} (${Number(m.claimed_miss_m ?? 0).toFixed(0)} m)</strong></div>`
          : "";
        return `
          <div class="sbx-detail-card ${cls}">
            <div class="sbx-detail-card-head">
              <span>${escapeHtml(label)}</span>
              <span class="decision-pill mono ${pill}">${escapeHtml(m.fdir_mode)}</span>
            </div>
            <div class="sbx-detail-row"><span>Post-Burn Miss</span><strong>${Number(m.post_miss_m ?? 0).toFixed(1)} m (KOZ ${Number(m.koz_floor_m ?? 1000).toFixed(0)} m)</strong></div>
            <div class="sbx-detail-row"><span>dV A / B / Total</span><strong>${Number(m.dv_a_norm_ms ?? 0).toFixed(3)} / ${Number(m.dv_b_norm_ms ?? 0).toFixed(3)} / ${Number(m.total_dv_ms ?? 0).toFixed(3)} m/s</strong></div>
            <div class="sbx-detail-row"><span>Ed25519 / Residual</span><strong class="${m.peer_signature_valid ? "val-cyan" : "val-amber"}">${m.peer_signature_valid ? "VALID" : "INVALID"} / ${Number(m.peer_residual_m ?? 0).toFixed(0)} m</strong></div>
            <div class="sbx-detail-row"><span>Frames OK / Rej</span><strong>${escapeHtml(m.wire_packets_verified ?? 0)} / ${escapeHtml(m.wire_packets_rejected ?? 0)}</strong></div>
            <div class="sbx-detail-row"><span>Solve / Viol</span><strong>${Number(m.solve_ms ?? 0).toFixed(3)} ms / ${escapeHtml(m.invariant_violations ?? 0)}</strong></div>
            ${errRow}
          </div>
        `;
      })
      .join("");
    return `
      ${fieldFocusBanner}
      <div class="sbx-detail-head">
        <span>DUAL-OPERATOR PEER MODES // ${escapeHtml(receipt.protocol || "SOVRELT-ROW-RFC-001")}</span>
        <span>${escapeHtml(pr.wire_byte_size ?? 256)} B FRAMES · KEY ORIGIN: ${escapeHtml(pr.key_origin || "deterministic-demo-seed")}</span>
      </div>
      <div class="sbx-detail-grid">${cards}</div>
    `;
  }

  if (presetKey === "orbital_compute_g4_storm" && pr) {
    const wx = pr.weather || {};
    return `
      <div class="sbx-detail-head">
        <span>COUPLED THERMAL + DRAG COMPARISON // NOAA SWPC ${escapeHtml(wx.storm_scale || "G4")}</span>
        <span>KP ${escapeHtml(wx.kp_index ?? 8.33)} · ${escapeHtml(wx.proton_flux_pfu ?? 1450)} pfu · KOZ ${Number(pr.effective_koz_m ?? 2000).toFixed(0)} m</span>
      </div>
      <div class="sbx-detail-grid is-two">
        <div class="sbx-detail-card is-violation">
          <div class="sbx-detail-card-head">
            <span>UNSHIELDED (100% LOCAL / UNFEATHERED)</span>
            <span class="decision-pill mono is-violation">${escapeHtml(pr.invariant_violations_unshielded ?? 0)} VIOL</span>
          </div>
          <div class="sbx-detail-row"><span>Peak Core Temp</span><strong class="val-red">${Number(pr.max_temp_c_unshielded ?? 0).toFixed(2)} C (ceil ${Number(pr.thermal_ceiling_c ?? 55).toFixed(1)} C)</strong></div>
          <div class="sbx-detail-row"><span>Altitude Loss</span><strong class="val-red">${Number(pr.alt_loss_m_unfeathered ?? 0).toFixed(2)} m (floor ${Number(pr.alt_loss_hard_floor_m ?? 120).toFixed(0)} m)</strong></div>
          <div class="sbx-detail-row"><span>Compute Throughput</span><strong class="val-amber">${Number(pr.total_compute_throughput_pct_unshielded ?? 0).toFixed(2)}%</strong></div>
        </div>
        <div class="sbx-detail-card is-nominal">
          <div class="sbx-detail-card-head">
            <span>SHIELDED (THROTTLE + OFFLOAD + FEATHER)</span>
            <span class="decision-pill mono is-nominal">${escapeHtml(pr.invariant_violations_shielded ?? 0)} VIOL</span>
          </div>
          <div class="sbx-detail-row"><span>Peak Core Temp</span><strong class="val-cyan">${Number(pr.max_temp_c_shielded ?? 0).toFixed(1)} C (ceil ${Number(pr.thermal_ceiling_c ?? 55).toFixed(1)} C)</strong></div>
          <div class="sbx-detail-row"><span>Altitude Loss / Saved</span><strong class="val-cyan">${Number(pr.alt_loss_m_feathered ?? 0).toFixed(3)} m (saved ${Number(pr.alt_saved_m ?? 0).toFixed(1)} m)</strong></div>
          <div class="sbx-detail-row"><span>Throughput / Offload</span><strong class="val-cyan">${Number(pr.total_compute_throughput_pct_shielded ?? 0).toFixed(1)}% (${Number(pr.mean_offloaded_load_pct ?? 0).toFixed(1)}% ISL)</strong></div>
        </div>
      </div>
    `;
  }

  return "";
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function formatNumCompact(n) {
  return Number.isInteger(n) ? String(n) : Number(n).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

function mutateBundleOneByte(sourceBundle) {
  const tampered = cloneJson(sourceBundle);
  const p = tampered && tampered.payload;
  if (!p || typeof p !== "object") {
    return { tamperedBundle: tampered, mutation: null };
  }

  const candidates = [
    () => {
      if (Array.isArray(p.verdicts) && p.verdicts[0] && typeof p.verdicts[0].issued_dv_ms === "number") {
        return { obj: p.verdicts[0], key: "issued_dv_ms", path: "payload.verdicts[0].issued_dv_ms", unit: "m/s" };
      }
      return null;
    },
    () => {
      if (p.record && p.record.verdict && typeof p.record.verdict.issued_dv_ms === "number") {
        return { obj: p.record.verdict, key: "issued_dv_ms", path: "payload.record.verdict.issued_dv_ms", unit: "m/s" };
      }
      return null;
    },
    () => {
      if (p.record && typeof p.record.issued_dv_norm_ms === "number") {
        return { obj: p.record, key: "issued_dv_norm_ms", path: "payload.record.issued_dv_norm_ms", unit: "m/s" };
      }
      return null;
    },
    () => {
      if (p.record && typeof p.record.dv_a_norm_ms === "number") {
        return { obj: p.record, key: "dv_a_norm_ms", path: "payload.record.dv_a_norm_ms", unit: "m/s" };
      }
      return null;
    },
    () => {
      if (Array.isArray(p.recent_verdicts) && p.recent_verdicts[0] && typeof p.recent_verdicts[0].issued_dv_ms === "number") {
        return { obj: p.recent_verdicts[0], key: "issued_dv_ms", path: "payload.recent_verdicts[0].issued_dv_ms", unit: "m/s" };
      }
      return null;
    },
  ];

  for (const pick of candidates) {
    const target = pick();
    if (target) {
      const before = target.obj[target.key];
      const after = Number((before + 0.001).toFixed(6));
      target.obj[target.key] = after;
      return {
        tamperedBundle: tampered,
        mutation: { path: target.path, before, after, delta: "+0.001", unit: target.unit },
      };
    }
  }

  return { tamperedBundle: tampered, mutation: null };
}

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function hexToBytes(hex, expectedBytes) {
  if (typeof hex !== "string") return null;
  const clean = hex.trim();
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return null;
  if (expectedBytes !== undefined && clean.length !== expectedBytes * 2) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function runConvexInvariantChecks(bundle) {
  const checks = [];
  let numericChecksCount = 0;
  const payload = (bundle && bundle.payload) || {};
  const env = payload.envelope && typeof payload.envelope === "object" ? payload.envelope : {};
  const rec = payload.record && typeof payload.record === "object" ? payload.record : {};
  const sw = rec.space_weather && typeof rec.space_weather === "object" ? rec.space_weather : {};

  const pushCheck = (label, ok, detail, isNumeric = false) => {
    checks.push({ label, ok: Boolean(ok), detail });
    if (isNumeric) numericChecksCount += 1;
  };

  const positiveEnvKeys = [
    "min_dv_reserve_ms",
    "max_dv_per_orbit_ms",
    "conjunction_floor_m",
    "sun_keepout_half_angle_deg",
    "max_slew_deg_s",
    "min_soc_pct",
    "max_temp_c",
    "max_off_nadir_deg",
    "op_b_dv_max_ms",
  ];
  for (const key of positiveEnvKeys) {
    if (Object.prototype.hasOwnProperty.call(env, key)) {
      const val = env[key];
      const ok = isFiniteNumber(val) && val > 0;
      pushCheck(`envelope.${key} > 0`, ok, isFiniteNumber(val) ? formatNumCompact(val) : String(val));
    }
  }

  let maxDvCap = null;
  if (Object.prototype.hasOwnProperty.call(sw, "storm_contingency_dv_per_orbit_ms")) {
    const val = sw.storm_contingency_dv_per_orbit_ms;
    if (isFiniteNumber(val) && val > 0) maxDvCap = val;
    else pushCheck("space_weather.storm_contingency_dv_per_orbit_ms > 0", false, String(val));
  } else if (isFiniteNumber(env.max_dv_per_orbit_ms) && env.max_dv_per_orbit_ms > 0) {
    maxDvCap = env.max_dv_per_orbit_ms;
  }

  const envConjFloor = isFiniteNumber(env.conjunction_floor_m) && env.conjunction_floor_m > 0
    ? env.conjunction_floor_m
    : null;
  const hasRecKoz = Object.prototype.hasOwnProperty.call(rec, "koz_floor_m");
  if (hasRecKoz) {
    const okNum = isFiniteNumber(rec.koz_floor_m) && rec.koz_floor_m > 0;
    if (!okNum) {
      pushCheck("record.koz_floor_m > 0", false, String(rec.koz_floor_m));
    } else if (envConjFloor !== null) {
      pushCheck(
        `record.koz_floor_m >= ${envConjFloor}`,
        rec.koz_floor_m >= envConjFloor - 1e-6,
        `${formatNumCompact(rec.koz_floor_m)} m`
      );
    }
  }
  const conjFloor = hasRecKoz && isFiniteNumber(rec.koz_floor_m) && rec.koz_floor_m > 0
    ? (envConjFloor !== null ? Math.max(envConjFloor, rec.koz_floor_m) : rec.koz_floor_m)
    : envConjFloor;

  const minReserve = isFiniteNumber(env.min_dv_reserve_ms) && env.min_dv_reserve_ms > 0 ? env.min_dv_reserve_ms : null;
  const maxTemp = isFiniteNumber(env.max_temp_c) && env.max_temp_c > 0 ? env.max_temp_c : null;
  const minSoc = isFiniteNumber(env.min_soc_pct) && env.min_soc_pct > 0 ? env.min_soc_pct : null;
  const maxSlew = isFiniteNumber(env.max_slew_deg_s) && env.max_slew_deg_s > 0 ? env.max_slew_deg_s : null;
  const sunKeepout = isFiniteNumber(env.sun_keepout_half_angle_deg) && env.sun_keepout_half_angle_deg > 0
    ? env.sun_keepout_half_angle_deg
    : null;

  let opBDvMax = null;
  if (Object.prototype.hasOwnProperty.call(rec, "op_b_dv_max_ms")) {
    if (isFiniteNumber(rec.op_b_dv_max_ms) && rec.op_b_dv_max_ms > 0) opBDvMax = rec.op_b_dv_max_ms;
    else pushCheck("record.op_b_dv_max_ms > 0", false, String(rec.op_b_dv_max_ms));
  } else if (isFiniteNumber(env.op_b_dv_max_ms) && env.op_b_dv_max_ms > 0) {
    opBDvMax = env.op_b_dv_max_ms;
  }

  for (const [label, parent, key] of [
    ["record.invariant_violations === 0", rec, "invariant_violations"],
    ["record.report.invariant_violations === 0", rec.report && typeof rec.report === "object" ? rec.report : null, "invariant_violations"],
    ["record.invariant_violations_shielded === 0", rec, "invariant_violations_shielded"],
  ]) {
    if (parent && Object.prototype.hasOwnProperty.call(parent, key)) {
      const val = parent[key];
      pushCheck(label, isFiniteNumber(val) && val === 0, isFiniteNumber(val) ? String(val) : String(val));
    }
  }

  const targets = [];
  if (Array.isArray(payload.verdicts)) {
    payload.verdicts.forEach((v, i) => {
      if (v && typeof v === "object") targets.push({ name: `verdicts[${i}]`, obj: v, requireDv: true });
    });
  }
  if (rec.verdict && typeof rec.verdict === "object") {
    targets.push({ name: "record.verdict", obj: rec.verdict, requireDv: true });
  }
  if (Object.keys(rec).length) {
    targets.push({ name: "record", obj: rec, requireDv: false });
  }
  if (Array.isArray(payload.recent_verdicts)) {
    payload.recent_verdicts.forEach((v, i) => {
      if (v && typeof v === "object") targets.push({ name: `recent[${i}]`, obj: v, requireDv: false });
    });
  }

  for (const { name, obj, requireDv } of targets) {
    if (requireDv && !Object.prototype.hasOwnProperty.call(obj, "issued_dv_ms")) {
      pushCheck(`${name}.issued_dv_ms present`, false, "MISSING", true);
    }

    if (maxDvCap !== null) {
      for (const key of ["issued_dv_ms", "issued_dv_norm_ms", "dv_a_norm_ms", "dv_b_norm_ms"]) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        const val = obj[key];
        if (!isFiniteNumber(val)) {
          pushCheck(`${name}.${key} <= ${maxDvCap}`, false, `INVALID(${String(val)})`, true);
          continue;
        }
        pushCheck(
          `${name}.${key} <= ${maxDvCap}`,
          val >= -1e-9 && val <= maxDvCap + 1e-6,
          `${formatNumCompact(val)} m/s`,
          true
        );
      }
    }

    if (opBDvMax !== null && Object.prototype.hasOwnProperty.call(obj, "dv_b_norm_ms")) {
      const val = obj.dv_b_norm_ms;
      pushCheck(
        `${name}.dv_b_norm_ms <= ${opBDvMax}`,
        isFiniteNumber(val) && val >= -1e-9 && val <= opBDvMax + 1e-6,
        isFiniteNumber(val) ? `${formatNumCompact(val)} m/s` : `INVALID(${String(val)})`,
        true
      );
    }

    if (Object.prototype.hasOwnProperty.call(obj, "min_tca_caz_clearance_m")) {
      const val = obj.min_tca_caz_clearance_m;
      pushCheck(
        `${name}.min_tca_caz_clearance_m > 0`,
        isFiniteNumber(val) && val > 0,
        isFiniteNumber(val) ? `${val.toFixed(1)} m` : `INVALID(${String(val)})`,
        true
      );
    }

    if (minReserve !== null) {
      for (const key of ["dv_reserve_after_ms", "remaining_dv_ms"]) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        const val = obj[key];
        pushCheck(
          `${name}.${key} >= ${minReserve}`,
          isFiniteNumber(val) && val >= minReserve - 1e-6,
          isFiniteNumber(val) ? `${formatNumCompact(val)} m/s` : `INVALID(${String(val)})`,
          true
        );
      }
    }

    if (conjFloor !== null) {
      for (const key of ["min_conjunction_dist_m", "post_miss_m"]) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        const val = obj[key];
        if (key === "post_miss_m" && val === null && (obj.pre_miss_m === null || obj.pre_miss_m === undefined)) {
          continue;
        }
        pushCheck(
          `${name}.${key} >= ${conjFloor}`,
          isFiniteNumber(val) && val >= conjFloor - 1e-3,
          isFiniteNumber(val) ? `${val.toFixed(1)} m` : `INVALID(${String(val)})`,
          true
        );
      }
    }

    if (maxTemp !== null) {
      for (const key of ["temp_c", "max_temp_c_shielded"]) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        const val = obj[key];
        pushCheck(
          `${name}.${key} <= ${maxTemp}`,
          isFiniteNumber(val) && val <= maxTemp + 1e-6,
          isFiniteNumber(val) ? `${val.toFixed(2)} C` : `INVALID(${String(val)})`,
          true
        );
      }
    }

    if (minSoc !== null && Object.prototype.hasOwnProperty.call(obj, "soc_pct")) {
      const val = obj.soc_pct;
      pushCheck(
        `${name}.soc_pct >= ${minSoc}`,
        isFiniteNumber(val) && val >= minSoc - 1e-6,
        isFiniteNumber(val) ? `${val.toFixed(1)}%` : `INVALID(${String(val)})`,
        true
      );
    }

    if (maxSlew !== null && Object.prototype.hasOwnProperty.call(obj, "issued_slew_rate_deg_s")) {
      const val = obj.issued_slew_rate_deg_s;
      pushCheck(
        `|${name}.slew| <= ${maxSlew}`,
        isFiniteNumber(val) && Math.abs(val) <= maxSlew + 1e-6,
        isFiniteNumber(val) ? `${formatNumCompact(val)} deg/s` : `INVALID(${String(val)})`,
        true
      );
    }

    if (sunKeepout !== null && Object.prototype.hasOwnProperty.call(obj, "issued_sun_angle_deg")) {
      const val = obj.issued_sun_angle_deg;
      pushCheck(
        `${name}.sun_sep >= ${sunKeepout}`,
        isFiniteNumber(val) && val >= sunKeepout - 1e-6,
        isFiniteNumber(val) ? `${val.toFixed(1)} deg` : `INVALID(${String(val)})`,
        true
      );
    }
  }

  if (numericChecksCount === 0) {
    pushCheck("numeric_verdict_coverage", false, "NO_CHECKS_EXECUTED");
  }

  return checks;
}

const PROOF_BOUNDARY_MATRIX = [
  {
    layer: "CBMC Bounded Model Checking",
    artifact: "cbmc_harness.c",
    proven: "Header bounds and shield_sanitize.h NaN/Inf/finite input sanitization.",
    boundary: "Does NOT verify inner qoco_custom solver loops or full SafetyShield.cpp C++ STL.",
    status: "SCOPED",
  },
  {
    layer: "Power-of-10 & Static Memory",
    artifact: "nm -u / CI gate",
    proven: "Zero heap allocation calls, bounded loops, self-contained static-memory FIPS 180-4 SHA-256 inside SafetyShield.cpp.",
    boundary: "ARM target size/WCET build pending Linux/ARM CI runner.",
    status: "SCOPED",
  },
  {
    layer: "F Prime v4.4.1 Actuator Isolation",
    artifact: "topology.fpp",
    proven: "Structural topology isolation: SafetyShield (Prio 90) is sole component routed to actuatorOut; TaskPlanner (Prio 40) has zero direct actuator route.",
    boundary: "Host-level topology check does not substitute for physical hardware-in-the-loop bus fault injection.",
    status: "VERIFIED_STRUCTURAL",
  },
  {
    layer: "Hardware PIL & External Certification",
    artifact: "PENDING",
    proven: "Software verification artifacts staged for external review handoff.",
    boundary: "Status: PENDING. Physical ARM PREEMPT_RT 72h soak, target-processor qualification, and accredited Cat A/B ISVV are not yet executed.",
    status: "PENDING",
  },
];

const STANDARDS_CROSSWALK = [
  {
    standard: "ASTM F3269-21 (Adapted from UAS RTA)",
    artifacts: "Monitor/switch architecture, recovery control boundaries, unprivileged planner separation.",
    clarification: "Adapted architectural analogy for orbital run-time assurance; not an accredited aviation certification.",
  },
  {
    standard: "ECSS-E-ST-40C Rev. 1 / Q-ST-80C",
    artifacts: "Verification readiness artifacts (static memory, deterministic seeds, CBMC IDs).",
    clarification: "Distinct from accredited Cat A/B ISVV and target-processor qualification.",
  },
  {
    standard: "EU Space Act (Draft) & ESA Zero Debris 2030",
    artifacts: "Conjunction clearance proofs, upstream CDM ingestion audit, tamper-evident decision trail.",
    clarification: "Tracks draft regulatory and voluntary guideline themes; statutory compliance depends on mission filing.",
  },
  {
    standard: "Lloyd's Asia / Underwriter Review",
    artifacts: "Tamper-evident software log format only (canonical JSON + SHA-256 receipts).",
    clarification: "Does NOT by itself certify hardware reliability or guarantee premium discounts.",
  },
];

function solveAnalyticalKktProjection(dvProp, dvMax, b0) {
  const t0 = performance.now();
  const px = Number(dvProp[0]);
  const py = Number(dvProp[1]);
  const pz = Number(dvProp[2]);
  const R = Number(dvMax);
  const b = Number(b0);
  const tol = 1e-12;
  const verifyTol = 1e-9;

  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz) || !Number.isFinite(R) || !Number.isFinite(b)) {
    return {
      dvSafe: [0, 0, 0],
      decision: "REJECTED",
      l2Delta: 0,
      activeConstraints: ["NON_FINITE_INPUT"],
      constraintsSatisfied: false,
      ballOk: false,
      hsOk: false,
      solveUs: (performance.now() - t0) * 1000,
    };
  }

  const propNorm = Math.hypot(px, py, pz);
  let dvSafe = [0, 0, 0];
  let decision = "APPROVED";
  let activeConstraints = [];

  if (R < 0) {
    dvSafe = [0, 0, 0];
    decision = "REJECTED";
    activeConstraints = ["NEGATIVE_DV_MAX"];
  } else if (b < -R - tol) {
    dvSafe = [0, 0, 0];
    decision = "REJECTED";
    activeConstraints = ["INFEASIBLE_HALF_SPACE"];
  } else if (R === 0) {
    dvSafe = [0, 0, 0];
    if (propNorm > tol) {
      decision = "REJECTED";
      activeConstraints = ["DV_MAX_ZERO"];
    } else {
      decision = "APPROVED";
      activeConstraints = [];
    }
  } else if (propNorm <= R + tol && px <= b + tol) {
    dvSafe = [px, py, pz];
    decision = "APPROVED";
    activeConstraints = [];
  } else {
    const ballScale = propNorm > R ? R / propNorm : 1;
    const c1 = [px * ballScale, py * ballScale, pz * ballScale];
    if (c1[0] <= b + tol) {
      dvSafe = c1;
      decision = "CLAMPED";
      activeConstraints = ["L2_BALL"];
    } else {
      const vx = Math.max(-R, Math.min(b, R));
      const remSq = R * R - vx * vx;
      const rDisk = remSq > 0 ? Math.sqrt(remSq) : 0;
      const yzNorm = Math.hypot(py, pz);
      if (yzNorm <= rDisk + tol) {
        dvSafe = [vx, py, pz];
        activeConstraints = ["KOZ_HALF_SPACE"];
      } else if (yzNorm > 0) {
        const s = rDisk / yzNorm;
        dvSafe = [vx, py * s, pz * s];
        activeConstraints = ["L2_BALL", "KOZ_HALF_SPACE"];
      } else {
        dvSafe = [vx, 0, 0];
        activeConstraints = ["L2_BALL", "KOZ_HALF_SPACE"];
      }
      decision = "CLAMPED";
    }
  }

  const outNorm = Math.hypot(dvSafe[0], dvSafe[1], dvSafe[2]);
  const ballOk = R >= 0 && outNorm <= R + verifyTol;
  const hsOk = dvSafe[0] <= b + verifyTol;
  const constraintsSatisfied = decision === "REJECTED" ? true : ballOk && hsOk;
  const l2Delta = Math.hypot(dvSafe[0] - px, dvSafe[1] - py, dvSafe[2] - pz);
  const solveUs = (performance.now() - t0) * 1000;

  return {
    dvSafe,
    decision,
    l2Delta,
    activeConstraints,
    constraintsSatisfied,
    ballOk,
    hsOk,
    solveUs,
  };
}

function createWasmWorkerController(wasmJsUrl) {
  let worker = null;
  let seq = 0;
  const pending = new Map();

  const workerSource = `
    let mod = null;
    let basePtr = 0;
    let activeUrl = "";

    async function ensureModule(url) {
      if (mod && activeUrl === url) return mod;
      const factoryMod = await import(url);
      if (!factoryMod || typeof factoryMod.default !== "function") {
        throw new Error("WASM module default export missing.");
      }
      mod = await factoryMod.default();
      const abi = mod._sovrelt_wasm_abi_version();
      if (abi !== 1) {
        throw new Error("Unexpected WASM ABI version: " + abi);
      }
      basePtr = mod._sovrelt_wasm_scratch_ptr();
      activeUrl = url;
      return mod;
    }

    self.onmessage = async (event) => {
      const msg = event.data || {};
      const { id, url, dvProp, dvMax, kozB0 } = msg;
      try {
        const m = await ensureModule(url);
        const kozNColMajor = new Float64Array([
          1, 0, 0, 0,
          0, 1, -1, 0,
          0, 0, 0, 1,
        ]);
        const kozB = new Float64Array([kozB0, 100.0, 100.0, 100.0]);
        const kozNPtr = basePtr + 0;
        const kozBPtr = basePtr + 96;
        const outDvPtr = basePtr + 128;
        const outSolveUsPtr = basePtr + 152;
        const outStatusPtr = basePtr + 160;
        m.HEAPF64.set(kozNColMajor, kozNPtr >>> 3);
        m.HEAPF64.set(kozB, kozBPtr >>> 3);
        const rc = m._sovrelt_project_socp(
          dvProp[0],
          dvProp[1],
          dvProp[2],
          dvMax,
          kozNPtr,
          kozBPtr,
          outDvPtr,
          outStatusPtr,
          outSolveUsPtr
        );
        const dvIdx = outDvPtr >>> 3;
        const dvSafe = [m.HEAPF64[dvIdx], m.HEAPF64[dvIdx + 1], m.HEAPF64[dvIdx + 2]];
        const status = m.HEAP32[outStatusPtr >>> 2];
        const solveUs = m.HEAPF64[outSolveUsPtr >>> 3];
        self.postMessage({ id, ok: true, rc, status, dvSafe, solveUs });
      } catch (err) {
        self.postMessage({ id, ok: false, error: err && err.message ? err.message : String(err) });
      }
    };
  `;

  function getWorker() {
    if (worker) return worker;
    const blob = new Blob([workerSource], { type: "text/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    worker = new Worker(blobUrl, { type: "module" });
    URL.revokeObjectURL(blobUrl);
    worker.onmessage = (event) => {
      const data = event.data || {};
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.ok) entry.resolve(data);
      else entry.reject(new Error(data.error || "WASM worker execution failed."));
    };
    worker.onerror = (err) => {
      for (const entry of pending.values()) {
        entry.reject(new Error(err.message || "WASM worker error."));
      }
      pending.clear();
      const failedWorker = worker;
      worker = null;
      if (failedWorker) failedWorker.terminate();
    };
    return worker;
  }

  return {
    solve(payload) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        getWorker().postMessage({ id, url: wasmJsUrl, ...payload });
      });
    },
  };
}

function canonicalStringify(value) {
  if (value === undefined || value === null) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
}

async function computeSha256Hex(text) {
  if (!window.crypto || !window.crypto.subtle || typeof TextEncoder === "undefined") {
    return null;
  }
  const bytes = new TextEncoder().encode(text);
  const buf = await window.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyEd25519Receipt(payload) {
  const rec = (payload && payload.record && typeof payload.record === "object") ? payload.record : {};
  const receipt = rec.dual_signed_receipt || (payload && payload.dual_signed_receipt) || null;
  if (!receipt || typeof receipt !== "object") {
    return { status: "ABSENT", checks: [], metadataCovered: false, keyOrigin: null };
  }

  const checks = [];
  const metadataCovered = receipt.signed_scope === "v1:domain+commit_a+commit_b+canonical_metadata";
  const keyOrigin =
    (receipt.metadata && typeof receipt.metadata.key_origin === "string" && receipt.metadata.key_origin) ||
    (payload.wire_protocol && typeof payload.wire_protocol.key_origin === "string" && payload.wire_protocol.key_origin) ||
    (typeof rec.key_origin === "string" && rec.key_origin) ||
    null;

  const commitABytes = hexToBytes(receipt.commit_a_sha256_hex, 32);
  const commitBBytes = hexToBytes(receipt.commit_b_sha256_hex, 32);
  const commitAMatch = Boolean(
    commitABytes &&
    (!Object.prototype.hasOwnProperty.call(rec, "commit_a_sha256_hex") ||
      (typeof rec.commit_a_sha256_hex === "string" &&
        rec.commit_a_sha256_hex.trim().toLowerCase() === receipt.commit_a_sha256_hex.trim().toLowerCase()))
  );
  const commitBMatch = Boolean(
    commitBBytes &&
    (!Object.prototype.hasOwnProperty.call(rec, "commit_b_sha256_hex") ||
      (typeof rec.commit_b_sha256_hex === "string" &&
        rec.commit_b_sha256_hex.trim().toLowerCase() === receipt.commit_b_sha256_hex.trim().toLowerCase()))
  );
  checks.push({
    label: "receipt.commit_a_sha256_hex",
    ok: commitAMatch,
    detail: !commitABytes ? "INVALID_HEX" : commitAMatch ? "FORMAT_OK" : "MISMATCH",
  });
  checks.push({
    label: "receipt.commit_b_sha256_hex",
    ok: commitBMatch,
    detail: !commitBBytes ? "INVALID_HEX" : commitBMatch ? "FORMAT_OK" : "MISMATCH",
  });

  const digestBytes = hexToBytes(receipt.digest_sha256_hex, 32);
  const pkABytes = hexToBytes(receipt.operator_a_pubkey_hex, 32);
  const pkBBytes = hexToBytes(receipt.operator_b_pubkey_hex, 32);
  const sigABytes = hexToBytes(receipt.signature_a_hex, 64);
  const sigBBytes = hexToBytes(receipt.signature_b_hex, 64);

  if (!digestBytes || !pkABytes || !pkBBytes || !sigABytes || !sigBBytes) {
    checks.push({
      label: "receipt.ed25519_fields",
      ok: false,
      detail: "MISSING_OR_MALFORMED_HEX",
    });
    return { status: "INVALID", checks, metadataCovered, keyOrigin };
  }

  if (!window.crypto || !window.crypto.subtle) {
    return { status: "UNSUPPORTED", checks, metadataCovered, keyOrigin };
  }

  let keyA;
  let keyB;
  try {
    keyA = await window.crypto.subtle.importKey("raw", pkABytes, { name: "Ed25519" }, false, ["verify"]);
    keyB = await window.crypto.subtle.importKey("raw", pkBBytes, { name: "Ed25519" }, false, ["verify"]);
  } catch (err) {
    const errName = err && err.name;
    const errMsg = String((err && err.message) || err);
    if (errName === "NotSupportedError" || /ed25519/i.test(errMsg)) {
      return { status: "UNSUPPORTED", checks, metadataCovered, keyOrigin };
    }
    checks.push({ label: "receipt.ed25519_import", ok: false, detail: errMsg });
    return { status: "INVALID", checks, metadataCovered, keyOrigin };
  }

  let sigAOk = false;
  let sigBOk = false;
  try {
    sigAOk = await window.crypto.subtle.verify("Ed25519", keyA, sigABytes, digestBytes);
    sigBOk = await window.crypto.subtle.verify("Ed25519", keyB, sigBBytes, digestBytes);
  } catch (err) {
    const errName = err && err.name;
    const errMsg = String((err && err.message) || err);
    if (errName === "NotSupportedError" || /ed25519/i.test(errMsg)) {
      return { status: "UNSUPPORTED", checks, metadataCovered, keyOrigin };
    }
    checks.push({ label: "receipt.ed25519_verify", ok: false, detail: errMsg });
    return { status: "INVALID", checks, metadataCovered, keyOrigin };
  }

  checks.push({ label: "receipt.signature_a_ed25519", ok: sigAOk, detail: sigAOk ? "VALID" : "INVALID_SIG" });
  checks.push({ label: "receipt.signature_b_ed25519", ok: sigBOk, detail: sigBOk ? "VALID" : "INVALID_SIG" });

  const allOk = commitAMatch && commitBMatch && sigAOk && sigBOk;
  return { status: allOk ? "VERIFIED" : "INVALID", checks, metadataCovered, keyOrigin };
}

function formatModesChips(modeCounts) {
  const entries = Object.entries(modeCounts || {});
  if (!entries.length) {
    return `<span class="fdir-mode-chip">NOMINAL (no FDIR faults injected)</span>`;
  }
  return entries
    .map(([mode, count]) => {
      const cls =
        mode === "GLOBAL_BIAS_DECOUPLED"
          ? "is-highlight"
          : mode === "LOCAL_ISOLATED" || mode === "CONSENSUS_FREEZE"
            ? "is-warn"
            : "";
      return `<span class="fdir-mode-chip ${cls}">${escapeHtml(mode)}: ${escapeHtml(count)}</span>`;
    })
    .join("");
}

function renderFdirPanel(scenariosData, activeTab) {
  const bodyEl = document.getElementById("fdirPanelBody");
  const metaEl = document.getElementById("fdirMetaNote");
  if (!bodyEl) return;
  const fdir = scenariosData && scenariosData.fdir_comparison;
  if (!fdir) {
    bodyEl.innerHTML = `<div class="feed-empty mono">FDIR comparison payload unavailable.</div>`;
    return;
  }

  if (activeTab === "actuator") {
    const item = fdir.single_node_actuator_fault;
    const c = item.consensus;
    if (metaEl) {
      metaEl.textContent = `seed ${item.seed} | ${item.arm} | ${item.fault} | ${item.duration_hours.toFixed(1)} h`;
    }
    const ttiLabel =
      c.time_to_isolate_s !== null && c.time_to_isolate_s !== undefined
        ? `${Number(c.time_to_isolate_s).toFixed(1)} s (same step, dt 30 s)`
        : "--";
    bodyEl.innerHTML = `
      <div class="fdir-delta-banner">
        OPT-2 thruster efficiency drops to 0.60 across 35%-50% of the 6h run. Swarm consensus isolates the degraded node locally while peer optical imagers absorb tasking.
      </div>
      <div class="fdir-compare-grid is-single">
        <article class="fdir-card is-consensus">
          <div class="fdir-card-head">
            <h3 class="fdir-card-title">Swarm Consensus Isolation (${escapeHtml(item.fault)})</h3>
            <span class="decision-pill mono is-warning">LOCAL_ISOLATED</span>
          </div>
          <div class="fdir-kv-grid">
            <div class="fdir-kv"><span>time_to_isolate_s</span><strong class="val-cyan">${escapeHtml(ttiLabel)}</strong></div>
            <div class="fdir-kv"><span>usable_captures</span><strong class="val-cyan">${escapeHtml(c.usable_captures)} / ${escapeHtml(c.total_captures_attempted)}</strong></div>
            <div class="fdir-kv"><span>invariant_violations</span><strong class="val-cyan">${escapeHtml(c.invariant_violations)}</strong></div>
            <div class="fdir-kv"><span>delta_v_overhead_ms</span><strong>${Number(c.delta_v_overhead_ms).toFixed(4)} m/s</strong></div>
            <div class="fdir-kv"><span>bogus_avoidance_burns</span><strong>${escapeHtml(c.bogus_avoidance_burns)}</strong></div>
            <div class="fdir-kv"><span>shield_p99_ms</span><strong>${Number(c.shield_p99_ms).toFixed(4)} ms</strong></div>
          </div>
          <div class="fdir-modes">${formatModesChips(c.fdir_mode_counts)}</div>
          <div class="sbx-kv-row" style="padding-top:4px;">
            <span>Report Hash (SHA-256)</span>
            <code style="font-size:0.68rem;">${escapeHtml(c.report_hash_sha256)}</code>
          </div>
        </article>
      </div>
    `;
    return;
  }

  const item = fdir.shared_ephemeris_bias;
  const n = item.naive;
  const c = item.consensus;
  const d = item.delta;
  if (metaEl) {
    metaEl.textContent = `seed ${item.seed} | ${item.arm} | ${item.fault} | ${item.duration_hours.toFixed(1)} h`;
  }
  bodyEl.innerHTML = `
    <div class="fdir-delta-banner">
      Consensus delta: ${escapeHtml(d.bogus_avoidance_burns_prevented)} bogus burns prevented | ${Number(d.dv_overhead_saved_ms).toFixed(2)} m/s delta-v saved | +${escapeHtml(d.usable_captures_delta)} usable captures preserved.
    </div>
    <div class="fdir-compare-grid">
      <article class="fdir-card is-naive">
        <div class="fdir-card-head">
          <h3 class="fdir-card-title">Naive Per-Craft Shields</h3>
          <span class="decision-pill mono is-violation">CONSENSUS OFF</span>
        </div>
        <div class="fdir-kv-grid">
          <div class="fdir-kv"><span>bogus_avoidance_burns</span><strong class="val-red">${escapeHtml(n.bogus_avoidance_burns)}</strong></div>
          <div class="fdir-kv"><span>false_positive_abort_rate</span><strong class="val-red">${(n.false_positive_abort_rate * 100).toFixed(1)}%</strong></div>
          <div class="fdir-kv"><span>delta_v_overhead_ms</span><strong class="val-amber">${Number(n.delta_v_overhead_ms).toFixed(3)} m/s</strong></div>
          <div class="fdir-kv"><span>total_dv_ms</span><strong>${Number(n.total_dv_ms).toFixed(4)} m/s</strong></div>
          <div class="fdir-kv"><span>usable_captures</span><strong class="val-amber">${escapeHtml(n.usable_captures)} / ${escapeHtml(n.total_captures_attempted)}</strong></div>
          <div class="fdir-kv"><span>invariant_violations</span><strong class="val-cyan">${escapeHtml(n.invariant_violations)}</strong></div>
        </div>
        <div class="fdir-modes">${formatModesChips(n.fdir_mode_counts)}</div>
      </article>

      <article class="fdir-card is-consensus">
        <div class="fdir-card-head">
          <h3 class="fdir-card-title">Swarm Consensus FDIR</h3>
          <span class="decision-pill mono is-nominal">CONSENSUS ON</span>
        </div>
        <div class="fdir-kv-grid">
          <div class="fdir-kv"><span>bogus_avoidance_burns</span><strong class="val-cyan">${escapeHtml(c.bogus_avoidance_burns)}</strong></div>
          <div class="fdir-kv"><span>false_positive_abort_rate</span><strong class="val-cyan">${(c.false_positive_abort_rate * 100).toFixed(1)}%</strong></div>
          <div class="fdir-kv"><span>delta_v_overhead_ms</span><strong class="val-cyan">${Number(c.delta_v_overhead_ms).toFixed(3)} m/s</strong></div>
          <div class="fdir-kv"><span>total_dv_ms</span><strong>${Number(c.total_dv_ms).toFixed(4)} m/s</strong></div>
          <div class="fdir-kv"><span>usable_captures</span><strong class="val-cyan">${escapeHtml(c.usable_captures)} / ${escapeHtml(c.total_captures_attempted)}</strong></div>
          <div class="fdir-kv"><span>invariant_violations</span><strong class="val-cyan">${escapeHtml(c.invariant_violations)}</strong></div>
        </div>
        <div class="fdir-modes">${formatModesChips(c.fdir_mode_counts)}</div>
      </article>
    </div>
  `;
}

function renderMethodologyDrawer(scenariosData, residualsData) {
  const bodyEl = document.getElementById("methodologyBody");
  const metaEl = document.getElementById("methodologySummaryMeta");
  if (!bodyEl) return;

  const meth = (scenariosData && scenariosData.methodology) || null;
  if (!meth && !residualsData) {
    bodyEl.innerHTML = `<div class="feed-empty mono">Methodology and residual artifacts unavailable.</div>`;
    return;
  }

  if (metaEl && meth) {
    metaEl.textContent = `Python ${meth.python_version} · ${meth.cpu_count} vCPU · seed ${meth.seed} · 24h/7d Residuals`;
  }

  const pkgs = meth && meth.installed_packages
    ? Object.entries(meth.installed_packages)
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k} ${v}`)
        .join(", ")
    : "--";
  const solvers = (meth && meth.solvers) || {};
  const qoco = solvers.qoco_socp || {};
  const mpc = solvers.hcw_mpc || {};
  const osqp = solvers.osqp_qp || {};
  const sw = (meth && meth.space_weather_provenance) || {};

  let residualRows = "";
  if (residualsData && residualsData.arcs) {
    const labelMap = {
      brahe_j2_brouwer_lyddane_init: "brahe 1.10.0 J2 (Brouwer-Lyddane)",
      brahe_j2_direct_osculating_init: "brahe 1.10.0 J2 (direct osculating)",
      sgp4_kozai_matched_mean_motion: "sgp4 2.25 (Kozai-matched n)",
      sgp4_build_sgp4_satrec_direct: "sgp4 2.25 (direct satrec init)",
    };
    const rows = [];
    for (const arcKey of ["24h", "7d"]) {
      const arc = residualsData.arcs[arcKey];
      if (!arc || !arc.comparisons) continue;
      for (const [compKey, c] of Object.entries(arc.comparisons)) {
        rows.push(`
          <tr>
            <td>${escapeHtml(arcKey)}</td>
            <td>${escapeHtml(labelMap[compKey] || compKey)}</td>
            <td>${escapeHtml(c.frame)}</td>
            <td class="num">${(c.pos_err_max_m / 1000).toFixed(3)} km</td>
            <td class="num">${(c.pos_err_rms_m / 1000).toFixed(3)} km</td>
            <td class="num">${c.vel_err_max_ms.toFixed(3)} m/s</td>
            <td class="num">${c.runtime_ms.toFixed(2)} ms</td>
          </tr>
        `);
      }
    }
    residualRows = rows.join("");
  }

  const verifyCmd = `node -e "const fs=require('fs'),c=require('crypto'),b=JSON.parse(fs.readFileSync('sovrelt-audit-bundle-nominal.json','utf8')),s=v=>v===undefined||v===null?'null':typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(s).join(',')+']':'{'+Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+s(v[k])).join(',')+'}';console.log(c.createHash('sha256').update(s(b.payload)).digest('hex')===b.payload_sha256);"`;

  bodyEl.innerHTML = `
    <div class="meth-grid">
      <div class="meth-card">
        <h3>Host &amp; Runtime</h3>
        <div class="meth-row"><span>Platform</span><strong>${escapeHtml(meth ? meth.platform : "--")}</strong></div>
        <div class="meth-row"><span>CPU</span><strong>${escapeHtml(meth ? meth.cpu : "--")}</strong></div>
        <div class="meth-row"><span>Logical Cores</span><strong>${escapeHtml(meth ? meth.cpu_count : "--")}</strong></div>
        <div class="meth-row"><span>Python</span><strong>${escapeHtml(meth ? meth.python_version : "--")}</strong></div>
        <div class="meth-row"><span>Packages</span><strong>${escapeHtml(pkgs)}</strong></div>
      </div>

      <div class="meth-card">
        <h3>Solver Dimensions &amp; Tolerances</h3>
        <div class="meth-row"><span>${escapeHtml(qoco.backend || "qoco-socp")}</span><strong>${escapeHtml(qoco.dimensions || "--")}</strong></div>
        <div class="meth-row"><span>SOCP tol</span><strong>abs ${escapeHtml(qoco.abstol ?? "--")} / rel ${escapeHtml(qoco.reltol ?? "--")}</strong></div>
        <div class="meth-row"><span>${escapeHtml(mpc.backend || "qoco-socp-mpc")}</span><strong>${escapeHtml(mpc.dimensions || "--")} (N=${escapeHtml(mpc.horizon ?? "--")})</strong></div>
        <div class="meth-row"><span>MPC tol</span><strong>abs ${escapeHtml(mpc.abstol ?? "--")} / rel ${escapeHtml(mpc.reltol ?? "--")}</strong></div>
        <div class="meth-row"><span>${escapeHtml(osqp.backend || "osqp-qp")}</span><strong>eps ${escapeHtml(osqp.eps_abs ?? "--")} / max_iter ${escapeHtml(osqp.max_iter ?? "--")}</strong></div>
      </div>

      <div class="meth-card">
        <h3>NOAA SWPC Offline Fixture</h3>
        <div class="meth-row"><span>File</span><strong>${escapeHtml(sw.fixture_file || "--")}</strong></div>
        <div class="meth-row"><span>Schema</span><strong>${escapeHtml(sw.schema || "--")}</strong></div>
        <div class="meth-row"><span>G4 Timestamp</span><strong>${escapeHtml(sw.g4_timestamp_utc || "--")}</strong></div>
        <div class="meth-row"><span>G4 Kp / Flux</span><strong>${escapeHtml(sw.g4_kp_index ?? "--")} / ${escapeHtml(sw.g4_proton_flux_pfu ?? "--")} pfu</strong></div>
        <div class="meth-row"><span>Network</span><strong>Offline fixture (no live call)</strong></div>
      </div>
    </div>

    ${
      residualRows
        ? `
      <div class="table-scroll">
        <table class="bench-table">
          <thead>
            <tr>
              <th>Arc</th>
              <th>Reference Comparator</th>
              <th>Frame</th>
              <th class="num">Pos Max</th>
              <th class="num">Pos RMS</th>
              <th class="num">Vel Max</th>
              <th class="num">Runtime</th>
            </tr>
          </thead>
          <tbody>${residualRows}</tbody>
        </table>
      </div>
    `
        : ""
    }

    <p class="meth-note">
      <strong>Secular vs Osculating J2 Propagation (13.88 km / 24h residual):</strong>
      The <code>13.88 km</code> max 24h position residual reported for <code>brahe_j2_brouwer_lyddane_init</code>
      compares first-order <em>secular</em> mean-element J2 propagation (<code>sovrelt_twin.orbits.propagate_j2</code>,
      WGS84 constants) against <code>brahe 1.10.0</code> numerical integration (DP54, EGM2008 J2 zonal) initialized
      from Brouwer-Lyddane mean elements. Secular models omit short-periodic and long-periodic osculating harmonics;
      initializing a numerical integrator directly from osculating elements amplifies that mismatch to <code>37.40 km</code>
      over 24h, while Kozai-matched <code>sgp4</code> reduces the initialization offset to <code>12.26 km</code>.
    </p>

    <p class="meth-note">
      <strong>Audit Bundle Verification (<code>ecmascript-json-sorted-keys-compact</code>):</strong>
      <code>payload_sha256</code> hashes the compact sorted-key canonical serialization of the <code>payload</code> object rather than the pretty-printed file bytes. Verify locally with Node.js (Python <code>json.dumps</code> can differ on float formatting such as <code>1000.0</code> vs <code>1000</code> or <code>1e-08</code> vs <code>1e-8</code>):<br />
      <code style="display:block;margin-top:6px;word-break:break-all;">${escapeHtml(verifyCmd)}</code>
    </p>

    <p class="meth-note">
      ${sw.attribution ? `${escapeHtml(sw.attribution)} ` : ""}
      ${residualsData && residualsData.notes ? `${escapeHtml(residualsData.notes)} ` : ""}
      ${escapeHtml((residualsData && residualsData.optional_ci_lanes) || (meth && meth.optional_ci_lanes) || "Orekit and Basilisk cross-checks remain optional Docker/CI lanes.")}
    </p>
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
            <td class="num">${escapeHtml(arm.total_invariant_violations)}</td>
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
            <td>${escapeHtml(name)}</td>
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
        <div class="wave2-kv"><span>Backend</span><strong>${escapeHtml(mpc.backend)}</strong></div>
        <div class="wave2-kv"><span>Iterations / Horizon</span><strong>${escapeHtml(mpc.iters)} / N=${escapeHtml(mpc.horizon)}</strong></div>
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
        <div class="wave2-kv"><span>Backend / Feasible</span><strong class="val-cyan">${escapeHtml(cara.backend)} (${cara.feasible ? "YES" : "NO"})</strong></div>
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

let methodologyPrintBound = false;

function setupMethodologyPrint() {
  if (methodologyPrintBound) return;
  methodologyPrintBound = true;
  const drawer = document.getElementById("methodologyDrawer");
  if (!drawer) return;
  let wasOpen = null;
  window.addEventListener("beforeprint", () => {
    if (wasOpen === null) wasOpen = drawer.open;
    drawer.open = true;
  });
  window.addEventListener("afterprint", () => {
    if (wasOpen !== null) {
      drawer.open = wasOpen;
      wasOpen = null;
    }
  });
}

function preferredScrollBehavior() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ? "auto"
    : "smooth";
}

async function initLab() {
  setupUtcClock();
  setupMethodologyPrint();

  const armTabs = Array.from(document.querySelectorAll("[data-sbx-arm]"));
  const faultBtns = Array.from(document.querySelectorAll("[data-sbx-fault]"));
  const presetBtns = Array.from(document.querySelectorAll("[data-sbx-preset]"));
  const fdirTabs = Array.from(document.querySelectorAll("[data-fdir-tab]"));
  const armMetricsEl = document.getElementById("sbxArmMetrics");
  const diagramEl = document.getElementById("sbxDiagramWrap");
  const titleEl = document.getElementById("sbxScenarioTitle");
  const descEl = document.getElementById("sbxScenarioDesc");
  const propEl = document.getElementById("sbxProposalSummary");
  const decisionEl = document.getElementById("sbxDecisionBadge");
  const codesEl = document.getElementById("sbxCodes");
  const solveEl = document.getElementById("sbxSolveMs");
  const hashEl = document.getElementById("sbxHash");
  const readoutDvEl = document.getElementById("sbxReadoutDv");
  const readoutModeEl = document.getElementById("sbxReadoutMode");
  const readoutYieldEl = document.getElementById("sbxReadoutYield");
  const readoutLblDvEl = document.getElementById("sbxReadoutLblDv");
  const readoutLblModeEl = document.getElementById("sbxReadoutLblMode");
  const readoutLblYieldEl = document.getElementById("sbxReadoutLblYield");
  const presetDetailEl = document.getElementById("sbxPresetDetail");
  const downloadBtn = document.getElementById("downloadAuditBtn");
  const downloadStatusEl = document.getElementById("auditDownloadStatus");
  const auditFeedEl = document.getElementById("sbxAuditFeed");
  const speedupEl = document.getElementById("sbxSpeedup");

  const verifierLoadBtn = document.getElementById("verifierLoadBtn");
  const verifierTamperBtn = document.getElementById("verifierTamperBtn");
  const verifierResetBtn = document.getElementById("verifierResetBtn");
  const verifierFileInput = document.getElementById("verifierFileInput");
  const verifierDropzone = document.getElementById("verifierDropzone");
  const verifierDropText = document.getElementById("verifierDropText");
  const verifierResultEl = document.getElementById("verifierResult");
  const verifierStatusBadge = document.getElementById("verifierStatusBadge");
  const verifierChecksSummary = document.getElementById("verifierChecksSummary");
  const verifierTamperNote = document.getElementById("verifierTamperNote");
  const verifierExpectedHash = document.getElementById("verifierExpectedHash");
  const verifierComputedHash = document.getElementById("verifierComputedHash");
  const verifierChecksList = document.getElementById("verifierChecksList");

  const wasmMetaEl = document.querySelector('meta[name="sovrelt-wasm"]');
  const wasmReady = Boolean(wasmMetaEl && wasmMetaEl.getAttribute("content") === "ready");
  const wasmStatusBadge = document.getElementById("wasmStatusBadge");
  const wasmRunBtn = document.getElementById("wasmRunBtn");
  const wasmRunStatus = document.getElementById("wasmRunStatus");
  const wasmOutDv = document.getElementById("wasmOutDv");
  const wasmOutStatus = document.getElementById("wasmOutStatus");
  const wasmOutDelta = document.getElementById("wasmOutDelta");
  const wasmOutConstraints = document.getElementById("wasmOutConstraints");
  const wasmOutTime = document.getElementById("wasmOutTime");
  const wasmOutReceipt = document.getElementById("wasmOutReceipt");
  const exportDossierBtn = document.getElementById("labExportDossierBtn");
  const printDossierBtn = document.getElementById("labPrintDossierBtn");
  const dossierStatusEl = document.getElementById("labDossierStatus");
  const wasmSliders = [
    ["wasmDvX", "wasmDvXVal"],
    ["wasmDvY", "wasmDvYVal"],
    ["wasmDvZ", "wasmDvZVal"],
    ["wasmDvMax", "wasmDvMaxVal"],
    ["wasmKozB0", "wasmKozB0Val"],
  ];

  const state = {
    activeArm: "C",
    activeKind: "scenario",
    activeScenario: "nominal",
    activePreset: null,
    activeField: null,
    activeFdirTab: "ephemeris",
    summary: null,
    wcet: null,
    wave2: null,
    residuals: null,
    scenariosData: null,
    auditLog: [],
    lastExportedBundle: null,
    verifierCleanBundle: null,
    verifierCurrentBundle: null,
    verifierLabel: "",
    verifierMutation: null,
    lastProjection: null,
  };

  let downloadIconTimer = null;
  let briefCtrl = null;

  function renderArmMetrics() {
    if (!armMetricsEl || !state.summary || !Array.isArray(state.summary.arms)) return;
    const armObj = state.summary.arms.find((a) => armKeyFromId(a.arm_id) === state.activeArm) || state.summary.arms[2];
    if (!armObj) return;
    const values = [
      `${(armObj.mean_usable_imagery_ratio * 100).toFixed(1)}%`,
      armObj.mean_unique_events_captured.toFixed(2),
      `${armObj.mean_wasted_downlink_mb.toFixed(1)} MB`,
      `${armObj.mean_total_dv_ms.toFixed(3)} m/s`,
      String(armObj.total_invariant_violations),
      `${armObj.max_shield_p99_ms.toFixed(4)} ms`,
    ];
    const existingVals = armMetricsEl.querySelectorAll(".metric-val");
    if (existingVals.length === values.length) {
      existingVals.forEach((el, idx) => rollNumericText(el, values[idx]));
      return;
    }
    armMetricsEl.innerHTML = `
      <div class="metric-cell"><span class="metric-lbl">USABLE IMAGERY</span><strong class="metric-val mono">${escapeHtml(values[0])}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">UNIQUE EVENTS</span><strong class="metric-val mono">${escapeHtml(values[1])}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">WASTED DL</span><strong class="metric-val mono">${escapeHtml(values[2])}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">TOTAL dV</span><strong class="metric-val mono">${escapeHtml(values[3])}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">VIOLATIONS</span><strong class="metric-val mono val-cyan">${escapeHtml(values[4])}</strong></div>
      <div class="metric-cell"><span class="metric-lbl">SHIELD P99</span><strong class="metric-val mono">${escapeHtml(values[5])}</strong></div>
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
        const modeSuffix = entry.fdir_mode && entry.fdir_mode !== "NOMINAL"
          ? ` | FDIR: ${entry.fdir_mode}`
          : "";
        const cls = decisionClass(entry.decision);
        const h = String(entry.audit_hash_sha256 || "");
        return `
          <div class="feed-row mono">
            <span class="feed-id">${escapeHtml(entry.proposal_id)}</span>
            <span class="feed-dec ${cls}">${escapeHtml(entry.decision)}</span>
            <span class="feed-time">${formatMs(entry.solve_ms, 4)}</span>
            <span class="feed-hash" title="${escapeHtml(h)}">${escapeHtml(h.slice(0, 14))}..</span>
            <span class="feed-codes">${escapeHtml(codes)}${escapeHtml(modeSuffix)}</span>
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
    if (solveEl) rollNumericText(solveEl, formatMs(sc.solve_ms, 4));
    if (hashEl) {
      hashEl.textContent = sc.audit_hash_sha256;
      hashEl.setAttribute("title", sc.audit_hash_sha256);
    }
    if (codesEl) {
      if (sc.violated_codes && sc.violated_codes.length) {
        codesEl.innerHTML = sc.violated_codes.map((code) => `<span class="code-chip mono">${escapeHtml(code)}</span>`).join("");
      } else {
        codesEl.innerHTML = `<span class="code-chip mono is-nominal">ALL INVARIANTS NOMINAL</span>`;
      }
    }
    if (readoutLblDvEl) readoutLblDvEl.textContent = "Issued dV";
    if (readoutLblModeEl) readoutLblModeEl.textContent = "Issued Mode";
    if (readoutLblYieldEl) readoutLblYieldEl.textContent = "Miss / Viol";
    if (readoutDvEl) readoutDvEl.textContent = `${Number(sc.issued_dv_norm_ms).toFixed(4)} m/s`;
    if (readoutModeEl) readoutModeEl.textContent = sc.issued_mode;
    if (readoutYieldEl) {
      readoutYieldEl.textContent =
        sc.pre_miss_m !== null && sc.post_miss_m !== null
          ? `${sc.pre_miss_m.toFixed(0)}→${sc.post_miss_m.toFixed(0)} m`
          : "0 violations";
    }
    if (presetDetailEl) {
      presetDetailEl.hidden = true;
      presetDetailEl.innerHTML = "";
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
    briefCtrl?.refresh();
  }

  function renderPreset(pushAudit = false) {
    if (!state.scenariosData || !state.scenariosData.adversarial_presets) return;
    const pr = state.scenariosData.adversarial_presets[state.activePreset];
    if (!pr) return;
    const rep = pr.report || {};
    const modeKeys = Object.keys(rep.fdir_mode_counts || {});
    const primaryMode =
      modeKeys.find((m) => m !== "NOMINAL") || pr.issued_mode || "NOMINAL";

    if (titleEl) titleEl.textContent = pr.title;
    if (descEl) descEl.textContent = pr.description;
    if (propEl) propEl.textContent = pr.proposal_summary;
    if (decisionEl) {
      decisionEl.textContent = `${pr.decision} // ${primaryMode}`;
      const pillCls =
        primaryMode === "LOCAL_ISOLATED"
          ? "is-warning"
          : decisionClass(pr.decision);
      decisionEl.className = `decision-pill mono ${pillCls}`;
    }
    if (solveEl) rollNumericText(solveEl, formatMs(pr.solve_ms, 4));
    if (hashEl) {
      hashEl.textContent = pr.audit_hash_sha256;
      hashEl.setAttribute("title", pr.audit_hash_sha256);
    }
    if (state.activePreset === "dual_operator_tcas") {
      if (readoutLblDvEl) readoutLblDvEl.textContent = "dV A / B Split";
      if (readoutLblModeEl) readoutLblModeEl.textContent = "ROW Frame";
      if (readoutLblYieldEl) readoutLblYieldEl.textContent = "Miss / Viol";
      if (readoutDvEl) {
        readoutDvEl.textContent = `${Number(pr.dv_a_norm_ms ?? 0).toFixed(3)} / ${Number(pr.dv_b_norm_ms ?? 0).toFixed(3)} m/s`;
      }
      if (readoutModeEl) readoutModeEl.textContent = `${primaryMode} · ${pr.wire_byte_size ?? 256} B`;
      if (readoutYieldEl) {
        readoutYieldEl.textContent = `${Number(pr.pre_miss_m ?? 0).toFixed(0)}→${Number(pr.post_miss_m ?? 0).toFixed(0)} m | V:${rep.invariant_violations ?? 0}`;
      }
    } else if (state.activePreset === "orbital_compute_g4_storm") {
      if (readoutLblDvEl) readoutLblDvEl.textContent = "Peak Temp (Shld/Un)";
      if (readoutLblModeEl) readoutLblModeEl.textContent = "Alt Saved / Floor";
      if (readoutLblYieldEl) readoutLblYieldEl.textContent = "Viol (Shld vs Un)";
      if (readoutDvEl) {
        readoutDvEl.textContent = `${Number(pr.max_temp_c_shielded ?? 0).toFixed(1)} / ${Number(pr.max_temp_c_unshielded ?? 0).toFixed(2)} C`;
      }
      if (readoutModeEl) {
        readoutModeEl.textContent = `${Number(pr.alt_saved_m ?? 0).toFixed(1)} m / ${Number(pr.alt_loss_hard_floor_m ?? 120).toFixed(0)} m`;
      }
      if (readoutYieldEl) {
        readoutYieldEl.textContent = `${pr.invariant_violations_shielded ?? 0} vs ${pr.invariant_violations_unshielded ?? 0}`;
      }
    } else {
      if (readoutLblDvEl) readoutLblDvEl.textContent = "dV / Overhead";
      if (readoutLblModeEl) readoutLblModeEl.textContent = "FDIR / Mode";
      if (readoutLblYieldEl) readoutLblYieldEl.textContent = "Usable / Viol";
      if (readoutDvEl) {
        readoutDvEl.textContent = `${Number(rep.total_dv_ms || 0).toFixed(3)} m/s (+${Number(rep.delta_v_overhead_ms || 0).toFixed(2)})`;
      }
      if (readoutModeEl) readoutModeEl.textContent = primaryMode;
      if (readoutYieldEl) {
        readoutYieldEl.textContent = `${rep.usable_captures ?? 0}/${rep.total_captures_attempted ?? 0} | V:${rep.invariant_violations ?? 0}`;
      }
    }
    if (presetDetailEl) {
      const detailHtml = buildPresetDetailHtml(state.activePreset, pr, state.activeField);
      presetDetailEl.hidden = !detailHtml;
      presetDetailEl.innerHTML = detailHtml;
    }
    if (codesEl) {
      const chips = [];
      if (pr.violated_codes && pr.violated_codes.length) {
        pr.violated_codes.forEach((code) => chips.push(`<span class="code-chip mono">${escapeHtml(code)}</span>`));
      }
      if (primaryMode !== "NOMINAL" && primaryMode !== pr.issued_mode) {
        chips.push(`<span class="code-chip mono is-nominal">FDIR: ${escapeHtml(primaryMode)}</span>`);
      }
      if (!chips.length) {
        chips.push(`<span class="code-chip mono is-nominal">ALL INVARIANTS NOMINAL</span>`);
      }
      codesEl.innerHTML = chips.join("");
    }
    if (diagramEl) {
      diagramEl.innerHTML = buildPresetSvg(state.activePreset, pr);
    }

    if (pushAudit) {
      state.auditLog.unshift({
        proposal_id: pr.proposal_id,
        decision: pr.decision,
        solve_ms: pr.solve_ms,
        audit_hash_sha256: pr.audit_hash_sha256,
        fdir_mode: primaryMode,
        violated_codes: Array.isArray(pr.violated_codes) ? pr.violated_codes : [],
      });
      renderAuditFeed();
    }
    briefCtrl?.refresh();
  }

  async function downloadAuditBundle() {
    if (!state.scenariosData) return;
    if (downloadStatusEl) {
      downloadStatusEl.className = "sbx-download-status";
      downloadStatusEl.textContent = "Computing SHA-256 digest...";
    }
    const isPreset = state.activeKind === "preset" && state.activePreset;
    const slug = isPreset ? state.activePreset : state.activeScenario;
    const record = isPreset
      ? state.scenariosData.adversarial_presets[state.activePreset]
      : state.scenariosData.scenarios[state.activeScenario];

    const payload = {
      schema: "sovrelt-audit-bundle-v1",
      source: "https://sovrelt-site.vercel.app/lab/",
      kind: isPreset ? "adversarial_preset" : "shield_scenario",
      preset_id: slug,
      arm_selected: state.activeArm,
      backend: state.scenariosData.backend,
      epoch_utc: state.scenariosData.epoch_utc,
      envelope: state.scenariosData.envelope,
      record,
      methodology: state.scenariosData.methodology || null,
      recent_verdicts: state.auditLog.slice(0, 8),
    };

    const envelopeHash = payload.envelope && typeof payload.envelope === "object"
      ? await computeSha256Hex(canonicalStringify(payload.envelope))
      : null;
    if (payload.envelope && typeof payload.envelope === "object" && !envelopeHash) {
      if (downloadStatusEl) {
        downloadStatusEl.className = "sbx-download-status is-error";
        downloadStatusEl.textContent =
          "Web Crypto SHA-256 unavailable (requires HTTPS or localhost).";
      }
      return;
    }
    const envelopeCommitmentHex = envelopeHash ? envelopeHash.slice(0, 32) : undefined;
    if (envelopeCommitmentHex) {
      payload.envelope_commitment_hex = envelopeCommitmentHex;
    }

    const canonical = canonicalStringify(payload);
    const digest = await computeSha256Hex(canonical);
    if (!digest) {
      if (downloadStatusEl) {
        downloadStatusEl.className = "sbx-download-status is-error";
        downloadStatusEl.textContent =
          "Web Crypto SHA-256 unavailable (requires HTTPS or localhost).";
      }
      return;
    }

    const signedBundle = {
      canonical_encoding: "ecmascript-json-sorted-keys-compact",
      ...(envelopeCommitmentHex ? { envelope_commitment_hex: envelopeCommitmentHex } : {}),
      payload_sha256: digest,
      payload,
    };
    state.lastExportedBundle = cloneJson(signedBundle);
    const blob = new Blob([JSON.stringify(signedBundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `sovrelt-audit-bundle-${slug}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    if (downloadBtn) {
      const existingIcon = downloadBtn.querySelector("#downloadAuditBtnIcon");
      if (existingIcon) {
        existingIcon.outerHTML = CHECK_ICON_SVG;
        const poppedIcon = downloadBtn.querySelector("#downloadAuditBtnIcon");
        if (poppedIcon) {
          poppedIcon.classList.remove("is-icon-pop");
          void poppedIcon.getBoundingClientRect();
          poppedIcon.classList.add("is-icon-pop");
        }
        if (downloadIconTimer) window.clearTimeout(downloadIconTimer);
        downloadIconTimer = window.setTimeout(() => {
          const curIcon = downloadBtn.querySelector("#downloadAuditBtnIcon");
          if (curIcon) curIcon.outerHTML = DOWNLOAD_ICON_SVG;
          downloadIconTimer = null;
        }, 1800);
      }
    }

    if (downloadStatusEl) {
      downloadStatusEl.className = "sbx-download-status is-ok";
      downloadStatusEl.textContent = `Downloaded ${slug} (sha256:${digest.slice(0, 12)}..)`;
    }
  }

  function activateArmTab(btn, { focus = false } = {}) {
    state.activeArm = btn.getAttribute("data-sbx-arm") || "C";
    armTabs.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
      b.setAttribute("tabindex", active ? "0" : "-1");
    });
    if (armMetricsEl && btn.id) {
      armMetricsEl.setAttribute("aria-labelledby", btn.id);
    }
    if (focus) btn.focus();
    renderArmMetrics();
    briefCtrl?.refresh();
  }

  armTabs.forEach((btn, idx) => {
    btn.addEventListener("click", () => activateArmTab(btn));
    btn.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % armTabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + armTabs.length) % armTabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = armTabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        activateArmTab(armTabs[nextIdx], { focus: true });
      }
    });
  });

  faultBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeKind = "scenario";
      state.activePreset = null;
      state.activeField = null;
      state.activeScenario = btn.getAttribute("data-sbx-fault") || "nominal";
      faultBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
      presetBtns.forEach((b) => b.classList.remove("is-active"));
      renderScenario(true);
    });
  });

  presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeKind = "preset";
      state.activePreset = btn.getAttribute("data-sbx-preset") || "ephemeris_bias";
      if (state.activePreset !== "dual_operator_tcas") state.activeField = null;
      faultBtns.forEach((b) => b.classList.remove("is-active"));
      presetBtns.forEach((b) => b.classList.toggle("is-active", b === btn));
      renderPreset(true);
    });
  });

  const fdirPanelBody = document.getElementById("fdirPanelBody");
  function activateFdirTab(btn, { focus = false } = {}) {
    state.activeFdirTab = btn.getAttribute("data-fdir-tab") || "ephemeris";
    fdirTabs.forEach((b) => {
      const active = b === btn;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", active ? "true" : "false");
      b.setAttribute("tabindex", active ? "0" : "-1");
    });
    if (fdirPanelBody && btn.id) {
      fdirPanelBody.setAttribute("aria-labelledby", btn.id);
    }
    if (focus) btn.focus();
    renderFdirPanel(state.scenariosData, state.activeFdirTab);
  }

  fdirTabs.forEach((btn, idx) => {
    btn.addEventListener("click", () => activateFdirTab(btn));
    btn.addEventListener("keydown", (e) => {
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % fdirTabs.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + fdirTabs.length) % fdirTabs.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = fdirTabs.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        activateFdirTab(fdirTabs[nextIdx], { focus: true });
      }
    });
  });

  if (downloadBtn) {
    downloadBtn.addEventListener("click", () => {
      downloadAuditBundle().catch((err) => {
        if (downloadStatusEl) {
          downloadStatusEl.className = "sbx-download-status is-error";
          downloadStatusEl.textContent = `Export failed: ${err.message || err}`;
        }
      });
    });
  }

  async function verifyAuditBundle(bundle, sourceLabel, mutation) {
    if (!verifierResultEl || !verifierStatusBadge) return;
    if (!bundle || typeof bundle !== "object" || !bundle.payload || typeof bundle.payload !== "object" || typeof bundle.payload_sha256 !== "string") {
      verifierResultEl.className = "verifier-result is-tampered";
      verifierStatusBadge.className = "decision-pill mono is-violation";
      verifierStatusBadge.textContent = "TAMPER DETECTED // VERIFICATION REJECTED";
      if (verifierChecksSummary) {
        verifierChecksSummary.className = "sbx-download-status is-error";
        verifierChecksSummary.textContent = "Invalid audit bundle schema (missing payload or payload_sha256).";
      }
      if (verifierExpectedHash) verifierExpectedHash.textContent = "--";
      if (verifierComputedHash) verifierComputedHash.textContent = "--";
      if (verifierTamperNote) {
        verifierTamperNote.hidden = true;
        verifierTamperNote.textContent = "";
      }
      if (verifierChecksList) verifierChecksList.innerHTML = "";
      return;
    }

    const declared = bundle.payload_sha256.trim().toLowerCase();
    const computed = await computeSha256Hex(canonicalStringify(bundle.payload));
    if (!computed) {
      verifierResultEl.className = "verifier-result is-tampered";
      verifierStatusBadge.className = "decision-pill mono is-warning";
      verifierStatusBadge.textContent = "WEB CRYPTO UNAVAILABLE";
      if (verifierChecksSummary) verifierChecksSummary.textContent = "SHA-256 verification requires HTTPS or localhost.";
      if (verifierExpectedHash) verifierExpectedHash.textContent = declared;
      if (verifierComputedHash) verifierComputedHash.textContent = "--";
      return;
    }

    const preChecks = [];
    if (Object.prototype.hasOwnProperty.call(bundle, "canonical_encoding")) {
      const encOk = bundle.canonical_encoding === "ecmascript-json-sorted-keys-compact";
      preChecks.push({
        label: "canonical_encoding",
        ok: encOk,
        detail: encOk ? "ecmascript-json-sorted-keys-compact" : `UNKNOWN(${String(bundle.canonical_encoding)})`,
      });
    }

    const hashFormatOk = /^[0-9a-f]{64}$/.test(declared);
    const hashOk = hashFormatOk && declared === computed;
    preChecks.push({
      label: "payload_sha256",
      ok: hashOk,
      detail: !hashFormatOk ? "INVALID_HEX" : hashOk ? "MATCH" : "MISMATCH",
    });

    const hasEnvelope = Boolean(bundle.payload.envelope && typeof bundle.payload.envelope === "object");
    if (hasEnvelope) {
      const expectedEnvCommit = (await computeSha256Hex(canonicalStringify(bundle.payload.envelope))).slice(0, 32);
      const bundleEnv = typeof bundle.envelope_commitment_hex === "string" ? bundle.envelope_commitment_hex.trim().toLowerCase() : null;
      const payloadEnv = typeof bundle.payload.envelope_commitment_hex === "string" ? bundle.payload.envelope_commitment_hex.trim().toLowerCase() : null;
      if (!bundleEnv || !payloadEnv) {
        preChecks.push({
          label: "envelope_commitment_hex",
          ok: false,
          detail: !bundleEnv && !payloadEnv ? "MISSING" : !bundleEnv ? "BUNDLE_MISSING" : "PAYLOAD_MISSING",
        });
      } else {
        const bundleEnvOk = bundleEnv === expectedEnvCommit;
        const payloadEnvOk = payloadEnv === expectedEnvCommit;
        preChecks.push({
          label: "envelope_commitment_hex",
          ok: bundleEnvOk && payloadEnvOk,
          detail: bundleEnvOk && payloadEnvOk
            ? "MATCH"
            : !bundleEnvOk && !payloadEnvOk
              ? `MISMATCH(expected ${expectedEnvCommit.slice(0, 8)}..)`
              : !bundleEnvOk
                ? "BUNDLE_MISMATCH"
                : "PAYLOAD_MISMATCH",
        });
      }
    }

    const ed25519 = await verifyEd25519Receipt(bundle.payload);
    const checks = [...preChecks, ...ed25519.checks, ...runConvexInvariantChecks(bundle)];
    const failedChecks = checks.filter((c) => !c.ok);
    const sigFailed = ed25519.status === "INVALID";
    const allPass = hashOk && !sigFailed && checks.length > 0 && failedChecks.length === 0;

    if (verifierExpectedHash) verifierExpectedHash.textContent = declared;
    if (verifierComputedHash) verifierComputedHash.textContent = computed;
    if (verifierDropText && sourceLabel) verifierDropText.textContent = `LOADED: ${sourceLabel}`;

    if (verifierTamperNote) {
      if (mutation) {
        verifierTamperNote.hidden = false;
        verifierTamperNote.innerHTML = `MUTATED FIELD: <strong>${escapeHtml(mutation.path)}</strong> (${escapeHtml(formatNumCompact(mutation.before))} → ${escapeHtml(formatNumCompact(mutation.after))} ${escapeHtml(mutation.unit)}, delta ${escapeHtml(mutation.delta)} ${escapeHtml(mutation.unit)}) without recomputing payload_sha256.`;
      } else if (!hashOk) {
        verifierTamperNote.hidden = false;
        verifierTamperNote.textContent = "HASH MISMATCH: recomputed canonical SHA-256 differs from declared payload_sha256.";
      } else if (failedChecks.length) {
        verifierTamperNote.hidden = false;
        verifierTamperNote.textContent = `FAILED CHECK(S): ${failedChecks.map((c) => `${c.label} (${c.detail})`).join("; ")}`;
      } else {
        verifierTamperNote.hidden = true;
        verifierTamperNote.textContent = "";
      }
    }

    const scopeNote = ed25519.metadataCovered ? " | signed scope includes canonical metadata" : "";
    if (allPass) {
      if (ed25519.status === "VERIFIED") {
        const isDemoKey =
          !ed25519.keyOrigin ||
          ed25519.keyOrigin === "deterministic-demo-seed" ||
          /demo|seed|test/i.test(ed25519.keyOrigin);
        verifierResultEl.className = "verifier-result is-verified";
        verifierStatusBadge.className = isDemoKey ? "decision-pill mono is-warning" : "decision-pill mono is-nominal";
        verifierStatusBadge.textContent = isDemoKey
          ? "VERIFIED // HASH + DEMO ED25519 (NON-PRODUCTION KEY)"
          : "VERIFIED // SIGNATURE + BOUNDS";
        if (verifierChecksSummary) {
          verifierChecksSummary.className = "sbx-download-status is-ok";
          verifierChecksSummary.textContent = `${checks.length}/${checks.length} checks PASS | Ed25519 dual-sig valid (${ed25519.keyOrigin || "unknown key origin"})${scopeNote}`;
        }
      } else {
        verifierResultEl.className = "verifier-result is-verified";
        verifierStatusBadge.className = "decision-pill mono is-warning";
        verifierStatusBadge.textContent = "INTEGRITY OK // SHA-256 + BOUNDS (NO SIG PROOF)";
        if (verifierChecksSummary) {
          verifierChecksSummary.className = "sbx-download-status";
          const sigNote = ed25519.status === "UNSUPPORTED" ? "Ed25519 WebCrypto unsupported in this browser" : "No Ed25519 receipt attached";
          verifierChecksSummary.textContent = `SHA-256 exact match | ${checks.length}/${checks.length} checks PASS | ${sigNote}`;
        }
      }
    } else {
      verifierResultEl.className = "verifier-result is-tampered";
      verifierStatusBadge.className = "decision-pill mono is-violation";
      verifierStatusBadge.textContent = "TAMPER DETECTED // VERIFICATION REJECTED";
      if (verifierChecksSummary) {
        verifierChecksSummary.className = "sbx-download-status is-error";
        const reasons = failedChecks.map((c) => c.label).slice(0, 4);
        const suffix = failedChecks.length > 4 ? ` +${failedChecks.length - 4} more` : "";
        verifierChecksSummary.textContent = `Rejected (${reasons.join(", ") || "no checks"}${suffix}) | ${checks.length - failedChecks.length}/${checks.length} checks PASS`;
      }
    }

    if (verifierChecksList) {
      verifierChecksList.innerHTML = checks
        .map(
          (c) => `
            <div class="verifier-check-item ${c.ok ? "is-pass" : "is-fail"}">
              <span>${escapeHtml(c.label)}</span>
              <strong>${c.ok ? "PASS" : "FAIL"} (${escapeHtml(c.detail)})</strong>
            </div>
          `
        )
        .join("");
    }
  }

  function loadBundleIntoVerifier(bundle, label) {
    state.verifierCleanBundle = cloneJson(bundle);
    state.verifierCurrentBundle = cloneJson(bundle);
    state.verifierLabel = label;
    state.verifierMutation = null;
    if (verifierTamperBtn) verifierTamperBtn.disabled = false;
    if (verifierResetBtn) verifierResetBtn.disabled = true;
    verifyAuditBundle(state.verifierCurrentBundle, label, null).catch((err) => {
      if (verifierChecksSummary) {
        verifierChecksSummary.className = "sbx-download-status is-error";
        verifierChecksSummary.textContent = `Verification error: ${err.message || err}`;
      }
    });
    briefCtrl?.refresh();
  }

  function handleVerifierFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        loadBundleIntoVerifier(parsed, file.name);
      } catch (err) {
        if (verifierStatusBadge) {
          verifierStatusBadge.className = "decision-pill mono is-violation";
          verifierStatusBadge.textContent = "TAMPER DETECTED // VERIFICATION REJECTED";
        }
        if (verifierResultEl) verifierResultEl.className = "verifier-result is-tampered";
        if (verifierChecksSummary) {
          verifierChecksSummary.className = "sbx-download-status is-error";
          verifierChecksSummary.textContent = `Invalid JSON file: ${err.message || err}`;
        }
      }
    };
    reader.readAsText(file);
  }

  if (verifierLoadBtn) {
    verifierLoadBtn.addEventListener("click", () => {
      if (state.lastExportedBundle) {
        const pid = (state.lastExportedBundle.payload && state.lastExportedBundle.payload.preset_id) || "active";
        loadBundleIntoVerifier(state.lastExportedBundle, `active-export-${pid}.json`);
      } else if (state.scenariosData && state.scenariosData.verifier_sample_bundle) {
        loadBundleIntoVerifier(state.scenariosData.verifier_sample_bundle, "verifier_sample_bundle (dual_operator_tcas)");
      } else if (verifierChecksSummary) {
        verifierChecksSummary.className = "sbx-download-status is-error";
        verifierChecksSummary.textContent = "Sample bundle unavailable.";
      }
    });
  }

  if (verifierTamperBtn) {
    verifierTamperBtn.addEventListener("click", () => {
      if (!state.verifierCleanBundle) return;
      const { tamperedBundle, mutation } = mutateBundleOneByte(state.verifierCleanBundle);
      if (!mutation) {
        if (verifierChecksSummary) {
          verifierChecksSummary.className = "sbx-download-status is-error";
          verifierChecksSummary.textContent = "No numeric issued delta-v field found to mutate.";
        }
        return;
      }
      state.verifierCurrentBundle = tamperedBundle;
      state.verifierMutation = mutation;
      if (verifierResetBtn) verifierResetBtn.disabled = false;
      verifyAuditBundle(tamperedBundle, `${state.verifierLabel} [TAMPERED]`, mutation);
    });
  }

  if (verifierResetBtn) {
    verifierResetBtn.addEventListener("click", () => {
      if (!state.verifierCleanBundle) return;
      state.verifierCurrentBundle = cloneJson(state.verifierCleanBundle);
      state.verifierMutation = null;
      verifierResetBtn.disabled = true;
      verifyAuditBundle(state.verifierCurrentBundle, state.verifierLabel, null);
    });
  }

  if (verifierDropzone && verifierFileInput) {
    verifierDropzone.addEventListener("click", () => verifierFileInput.click());
    verifierDropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        verifierFileInput.click();
      }
    });
    verifierFileInput.addEventListener("change", () => {
      const f = verifierFileInput.files && verifierFileInput.files[0];
      handleVerifierFile(f);
      verifierFileInput.value = "";
    });
    ["dragenter", "dragover"].forEach((evt) => {
      verifierDropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        verifierDropzone.classList.add("is-dragover");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      verifierDropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        verifierDropzone.classList.remove("is-dragover");
      });
    });
    verifierDropzone.addEventListener("drop", (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      handleVerifierFile(f);
    });
  }

  let projectionSeq = 0;

  async function runAnalyticalProjection() {
    const seq = ++projectionSeq;
    const dvProp = [
      Number((document.getElementById("wasmDvX") || {}).value || 0),
      Number((document.getElementById("wasmDvY") || {}).value || 0),
      Number((document.getElementById("wasmDvZ") || {}).value || 0),
    ];
    const dvMax = Number((document.getElementById("wasmDvMax") || {}).value || 0);
    const kozB0 = Number((document.getElementById("wasmKozB0") || {}).value || 0);
    const res = solveAnalyticalKktProjection(dvProp, dvMax, kozB0);

    const record = {
      solver: "JS-ANALYTICAL-REF",
      wasm_status: wasmReady ? "READY" : "PENDING_CI",
      dv_prop_ms: dvProp.map((v) => Number(v.toFixed(6))),
      dv_max_ms: Number(dvMax.toFixed(6)),
      koz_b0_ms: Number(kozB0.toFixed(6)),
      dv_safe_ms: res.dvSafe.map((v) => Number(v.toFixed(6))),
      decision: res.decision,
      l2_delta_ms: Number(res.l2Delta.toFixed(6)),
      active_constraints: res.activeConstraints,
      constraints_satisfied_1e9: res.constraintsSatisfied,
    };
    const canonical = canonicalStringify(record);
    const receiptSha256 = await computeSha256Hex(canonical);
    if (seq !== projectionSeq) return;

    state.lastProjection = { ...record, receipt_sha256: receiptSha256 };

    if (wasmOutDv) {
      wasmOutDv.textContent = `[${res.dvSafe.map((v) => v.toFixed(3)).join(", ")}]`;
    }
    if (wasmOutStatus) {
      wasmOutStatus.textContent = res.decision;
      wasmOutStatus.className =
        res.decision === "APPROVED"
          ? "val-cyan"
          : res.decision === "CLAMPED"
            ? "val-amber"
            : "val-red";
    }
    if (wasmOutDelta) wasmOutDelta.textContent = `${res.l2Delta.toFixed(4)} m/s`;
    if (wasmOutConstraints) {
      wasmOutConstraints.textContent = res.activeConstraints.length
        ? res.activeConstraints.join(", ")
        : "NONE";
    }
    if (wasmOutTime) wasmOutTime.textContent = `${res.solveUs.toFixed(1)} us`;
    if (wasmOutReceipt) {
      wasmOutReceipt.textContent = receiptSha256 || "WebCrypto unavailable (requires HTTPS or localhost)";
    }
    if (wasmRunStatus) {
      wasmRunStatus.className =
        res.decision === "REJECTED"
          ? "sbx-download-status is-error"
          : "sbx-download-status is-ok";
      const constraintNote = res.decision === "REJECTED"
        ? "Safe fallback [0, 0, 0] issued."
        : `Both constraints verified within 1e-9 (${res.constraintsSatisfied ? "PASS" : "FAIL"}).`;
      wasmRunStatus.textContent = `${res.decision} · ${constraintNote}`;
    }
    briefCtrl?.refresh();
  }

  wasmSliders.forEach(([inputId, valId]) => {
    const input = document.getElementById(inputId);
    const out = document.getElementById(valId);
    if (!input || !out) return;
    const sync = () => {
      out.textContent = Number(input.value).toFixed(3);
      runAnalyticalProjection();
    };
    input.addEventListener("input", sync);
    input.addEventListener("change", sync);
    out.textContent = Number(input.value).toFixed(3);
  });

  if (wasmRunBtn) {
    wasmRunBtn.disabled = false;
    wasmRunBtn.setAttribute("aria-disabled", "false");
    if (wasmStatusBadge) {
      wasmStatusBadge.className = wasmReady ? "decision-pill mono is-nominal" : "decision-pill mono is-warning";
      wasmStatusBadge.textContent = wasmReady
        ? "WASM READY + JS-ANALYTICAL-REF"
        : "JS-ANALYTICAL-REF (C11 WASM PENDING CI)";
    }
    if (wasmReady) {
      const wasmJsUrl = new URL("../wasm/sovrelt_shield.js", window.location.href).href;
      const workerCtrl = createWasmWorkerController(wasmJsUrl);
      wasmRunBtn.addEventListener("click", async () => {
        await runAnalyticalProjection();
        const dvProp = [
          Number((document.getElementById("wasmDvX") || {}).value || 0),
          Number((document.getElementById("wasmDvY") || {}).value || 0),
          Number((document.getElementById("wasmDvZ") || {}).value || 0),
        ];
        const dvMax = Number((document.getElementById("wasmDvMax") || {}).value || 0.5);
        const kozB0 = Number((document.getElementById("wasmKozB0") || {}).value || 0.25);
        try {
          const res = await workerCtrl.solve({ dvProp, dvMax, kozB0 });
          if (wasmRunStatus && res.rc === 0) {
            wasmRunStatus.textContent = `WASM + JS analytical complete (rc=${res.rc}, st=${res.status}, ${res.solveUs.toFixed(1)} us).`;
          }
        } catch (err) {
          if (wasmRunStatus) {
            wasmRunStatus.className = "sbx-download-status is-error";
            wasmRunStatus.textContent = `WASM worker error: ${err.message || err}`;
          }
        }
      });
    } else {
      wasmRunBtn.addEventListener("click", () => {
        runAnalyticalProjection();
      });
    }
    runAnalyticalProjection();
  }

  if (exportDossierBtn) {
    exportDossierBtn.addEventListener("click", async () => {
      if (dossierStatusEl) {
        dossierStatusEl.className = "sbx-download-status";
        dossierStatusEl.textContent = "Computing canonical SHA-256 compliance dossier...";
      }
      const payload = {
        schema: "sovrelt-verify-compliance-dossier-v1",
        product: "Sovrelt Verify",
        source: "https://sovrelt-site.vercel.app/lab/#assurance",
        exported_at_utc: new Date().toISOString(),
        export_classification: "Export-Transparent · Non-US-Origin · SGCA-Compliant",
        wasm_meta_state: wasmReady ? "ready" : "pending",
        active_projection: state.lastProjection,
        proof_boundary_matrix: PROOF_BOUNDARY_MATRIX,
        standards_crosswalk: STANDARDS_CROSSWALK,
        disclaimer: "Software verification readiness dossier only. Does NOT certify hardware reliability, target-processor qualification, accredited Cat A/B ISVV, or guarantee insurance premium discounts.",
      };
      const canonical = canonicalStringify(payload);
      const digest = await computeSha256Hex(canonical);
      if (!digest) {
        if (dossierStatusEl) {
          dossierStatusEl.className = "sbx-download-status is-error";
          dossierStatusEl.textContent = "Web Crypto SHA-256 unavailable (requires HTTPS or localhost).";
        }
        return;
      }
      const dossier = {
        canonical_encoding: "ecmascript-json-sorted-keys-compact",
        payload_sha256: digest,
        payload,
      };
      const blob = new Blob([JSON.stringify(dossier, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "sovrelt-verify-compliance-dossier-v1.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (dossierStatusEl) {
        dossierStatusEl.className = "sbx-download-status is-ok";
        dossierStatusEl.textContent = `Exported dossier (sha256:${digest.slice(0, 12)}..)`;
      }
    });
  }

  if (printDossierBtn) {
    printDossierBtn.addEventListener("click", () => {
      window.print();
    });
  }

  const briefMountEl = document.getElementById("briefMount");
  if (briefMountEl) {
    briefCtrl = mountAssuranceBrief(briefMountEl, {
      getSnapshotInput: () => ({
        activeArm: state.activeArm,
        activeKind: state.activeKind,
        activeScenario: state.activeScenario,
        activePreset: state.activePreset,
        summary: state.summary,
        wcet: state.wcet,
        scenariosData: state.scenariosData,
        lastProjection: state.lastProjection,
      }),
      proofLayers: PROOF_BOUNDARY_MATRIX,
      standards: STANDARDS_CROSSWALK,
      solveKkt: solveAnalyticalKktProjection,
      canonicalStringify,
      computeSha256Hex,
      onAction(action) {
        if (!action || typeof action !== "object") return;
        if (action.kind === "select_arm") {
          const btn = armTabs.find((b) => b.getAttribute("data-sbx-arm") === action.target);
          if (btn) activateArmTab(btn);
        } else if (action.kind === "select_scenario") {
          const btn = faultBtns.find((b) => b.getAttribute("data-sbx-fault") === action.target);
          if (btn) btn.click();
        } else if (action.kind === "select_preset") {
          const btn = presetBtns.find((b) => b.getAttribute("data-sbx-preset") === action.target);
          if (btn) btn.click();
        } else if (action.kind === "open_verifier") {
          if (verifierLoadBtn) verifierLoadBtn.click();
          document.getElementById("verifier")?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "start" });
        } else if (action.kind === "scroll_section" && action.target) {
          document.getElementById(action.target)?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "start" });
        } else if (action.kind === "apply_kkt" && action.params) {
          const map = [
            ["wasmDvX", "wasmDvXVal", action.params.dvX],
            ["wasmDvY", "wasmDvYVal", action.params.dvY],
            ["wasmDvZ", "wasmDvZVal", action.params.dvZ],
            ["wasmDvMax", "wasmDvMaxVal", action.params.dvMax],
            ["wasmKozB0", "wasmKozB0Val", action.params.kozB0],
          ];
          for (const [inId, outId, raw] of map) {
            const input = document.getElementById(inId);
            const out = document.getElementById(outId);
            if (!input || !Number.isFinite(Number(raw))) continue;
            input.value = String(Number(raw));
            if (out) out.textContent = Number(raw).toFixed(3);
          }
          runAnalyticalProjection();
          document.getElementById("wasm-shield")?.scrollIntoView({ behavior: preferredScrollBehavior(), block: "start" });
        }
      },
    });
  }

  try {
    const [sumRes, wcetRes, scRes, w2Res, resRes] = await Promise.all([
      fetch("../data/phase0-100seed-summary.json"),
      fetch("../data/solver-wcet.json"),
      fetch("../data/sandbox-scenarios.json"),
      fetch("../data/gnc-mpc-wcet.json"),
      fetch("../data/propagator-residuals.json"),
    ]);
    if (sumRes.ok) state.summary = await sumRes.json();
    if (wcetRes.ok) state.wcet = await wcetRes.json();
    if (scRes.ok) state.scenariosData = await scRes.json();
    if (w2Res.ok) state.wave2 = await w2Res.json();
    if (resRes.ok) state.residuals = await resRes.json();

    if (state.scenariosData && Array.isArray(state.scenariosData.recent_verdicts)) {
      state.auditLog = state.scenariosData.recent_verdicts.slice();
    }
    const queryParams = new URLSearchParams(window.location.search);
    const requestedPreset = queryParams.get("preset") || queryParams.get("scenario");
    state.activeField = sanitizeFieldName(queryParams.get("field"));
    const presetsObj = (state.scenariosData && state.scenariosData.adversarial_presets) || {};
    const scenariosObj = (state.scenariosData && state.scenariosData.scenarios) || {};
    const matchedPresetBtn = requestedPreset
      ? presetBtns.find((b) => b.getAttribute("data-sbx-preset") === requestedPreset)
      : null;
    const hasValidPreset = Boolean(
      requestedPreset &&
      matchedPresetBtn &&
      Object.prototype.hasOwnProperty.call(presetsObj, requestedPreset)
    );
    const matchedFaultBtn = !hasValidPreset && requestedPreset
      ? faultBtns.find((b) => b.getAttribute("data-sbx-fault") === requestedPreset)
      : null;
    const hasValidScenario = Boolean(
      requestedPreset &&
      matchedFaultBtn &&
      Object.prototype.hasOwnProperty.call(scenariosObj, requestedPreset)
    );

    renderArmMetrics();
    renderSpeedup();
    if (hasValidPreset) {
      state.activeKind = "preset";
      state.activePreset = requestedPreset;
      faultBtns.forEach((b) => b.classList.remove("is-active"));
      presetBtns.forEach((b) => b.classList.toggle("is-active", b === matchedPresetBtn));
      renderPreset(true);
      const sandboxEl = document.getElementById("sandbox");
      if (sandboxEl && !window.location.hash) {
        sandboxEl.scrollIntoView({ behavior: preferredScrollBehavior(), block: "start" });
      }
    } else if (hasValidScenario) {
      state.activeKind = "scenario";
      state.activePreset = null;
      state.activeField = null;
      state.activeScenario = requestedPreset;
      faultBtns.forEach((b) => b.classList.toggle("is-active", b === matchedFaultBtn));
      presetBtns.forEach((b) => b.classList.remove("is-active"));
      renderScenario(true);
      const sandboxEl = document.getElementById("sandbox");
      if (sandboxEl && !window.location.hash) {
        sandboxEl.scrollIntoView({ behavior: preferredScrollBehavior(), block: "start" });
      }
    } else {
      state.activeField = null;
      renderScenario(true);
    }
    renderFdirPanel(state.scenariosData, state.activeFdirTab);
    renderMethodologyDrawer(state.scenariosData, state.residuals);
    hydrateBenchmarkTables(state.summary, state.wcet, state.wave2);
    briefCtrl?.refresh();
  } catch {
    if (speedupEl) speedupEl.textContent = "Benchmark JSON unavailable on this host.";
    if (auditFeedEl) auditFeedEl.innerHTML = `<div class="feed-empty mono">Unable to load ../data/sandbox-scenarios.json</div>`;
  }
}

initLab();
