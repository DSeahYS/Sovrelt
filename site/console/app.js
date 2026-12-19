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
};

const DEFAULT_ENVELOPE = {
  min_dv_reserve_ms: 3.0,
  conjunction_floor_m: 1000,
  sun_keepout_half_angle_deg: 25,
  min_soc_pct: 20,
  max_slew_deg_s: 2.5,
};

const state = {
  arm: "C",
  seed: 42,
  hours: 6.0,
  faults: new Set(),
  bundle: null,
  benchmark: null,
  t_s: 0,
  playing: false,
  speed: 60,
  selectedSatId: null,
  auditFilter: "ALL",
  cloudsVisible: true,
  lastFrameIdx: -1,
  lastRafMs: 0,
};

const dom = {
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
  rendererBadge: document.getElementById("rendererBadge"),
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

function resolveStaticBundlePath() {
  if (state.arm === "C") {
    const hasFaultBundle =
      state.faults.has("ADVERSARIAL_PROPOSAL") || state.faults.has("SEU_WATCHDOG");
    return hasFaultBundle ? STATIC_BUNDLE_PATHS.C_FAULTS : STATIC_BUNDLE_PATHS.C;
  }
  return STATIC_BUNDLE_PATHS[state.arm] || STATIC_BUNDLE_PATHS.C;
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
    const card = document.createElement("div");
    card.className = "sat-card";
    if (spec.sat_id === state.selectedSatId) card.classList.add("selected");
    if (st.mode === "SAFE_HOLD" || st.seu_active) card.classList.add("safe-hold");

    const socClass = st.soc_pct <= env.min_soc_pct + 5 ? "critical" : st.soc_pct < 45 ? "low" : "";
    const conjStr =
      st.min_conjunction_dist_m >= 1e7 ? "CLEAR" : `${Math.round(st.min_conjunction_dist_m)}m`;
    const conjClass =
      st.min_conjunction_dist_m < env.conjunction_floor_m
        ? "alert"
        : st.min_conjunction_dist_m < env.conjunction_floor_m * 1.8
          ? "warn"
          : "";
    const sunClass = !st.in_eclipse && st.sun_angle_deg < env.sun_keepout_half_angle_deg + 8 ? "warn" : "";

    card.innerHTML = `
      <div class="sat-top">
        <div class="sat-id-wrap">
          <span class="sat-id mono">${spec.sat_id}</span>
          <span class="role-chip ${isScout ? "scout" : ""}">${isScout ? spec.role.replace("_SCOUT", "") : "OPTICAL"}</span>
        </div>
        <span class="mode-badge mono ${st.mode}">${st.mode}</span>
      </div>
      <div class="soc-row mono">
        <span style="color:#64748B">SOC</span>
        <div class="soc-track"><div class="soc-fill ${socClass}" style="width:${Math.max(0, Math.min(100, st.soc_pct)).toFixed(1)}%"></div></div>
        <span style="color:#F1F5F9;min-width:34px;text-align:right">${st.soc_pct.toFixed(1)}%</span>
      </div>
      <div class="sat-grid mono">
        <div class="sat-metric"><span>dV REM</span><b>${st.dv_remaining_ms.toFixed(2)} m/s</b></div>
        <div class="sat-metric"><span>OFF-NADIR</span><b>${st.off_nadir_deg.toFixed(1)}°</b></div>
        <div class="sat-metric"><span>SUN ANG</span><b class="${sunClass}">${st.in_eclipse ? "ECL" : `${st.sun_angle_deg.toFixed(0)}°`}</b></div>
        <div class="sat-metric"><span>TEMP</span><b>${st.temp_c.toFixed(1)}°C</b></div>
        <div class="sat-metric"><span>MIN CONJ</span><b class="${conjClass}">${conjStr}</b></div>
        <div class="sat-metric"><span>POS</span><b>${st.lat_deg.toFixed(1)}°,${st.lon_deg.toFixed(0)}°</b></div>
      </div>
    `;
    card.addEventListener("click", () => {
      state.selectedSatId = spec.sat_id;
      globe.focusSatellite(spec.sat_id);
      renderSatCards(currentFrameIndex(state.t_s));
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
    dom.auditList.innerHTML = `<div class="audit-empty">No verdicts match filter "${state.auditFilter}".</div>`;
    return;
  }

  const near = rows.filter((v) => v.t_s <= state.t_s + 120);
  const display = (near.length ? near : rows).slice(-80).reverse();

  const frag = document.createDocumentFragment();
  for (const v of display) {
    const row = document.createElement("div");
    row.className = "audit-row";
    if (Math.abs(v.t_s - state.t_s) <= 30) row.classList.add("current");

    const codesHtml = v.violated_codes
      .map((c) => {
        const severe = c === "WATCHDOG_SEU_SAFE_HOLD" || c === "CONJUNCTION_CORRIDOR" || c === "SUN_KEEPOUT_CONE";
        return `<span class="code-pill ${severe ? "severe" : ""}">${c}</span>`;
      })
      .join("");

    row.innerHTML = `
      <div class="audit-row-top">
        <span class="audit-t">${formatElapsed(v.t_s).slice(2)}</span>
        <span class="audit-sat">${v.sat_id}</span>
        <span class="dec-badge ${v.decision}">${v.decision}</span>
        <span class="audit-hash">${v.audit_hash_sha256.slice(0, 10)}</span>
      </div>
      ${codesHtml ? `<div class="audit-codes">${codesHtml}</div>` : ""}
    `;
    row.addEventListener("click", () => {
      state.selectedSatId = v.sat_id;
      seekTo(v.t_s);
      globe.focusSatellite(v.sat_id);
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
          <td>${short}</td>
          <td>${(100 * arm.mean_usable_imagery_ratio).toFixed(1)}%</td>
          <td>${arm.mean_unique_events_captured.toFixed(1)}</td>
          <td>${arm.mean_wasted_downlink_mb.toFixed(0)}</td>
          <td>${arm.total_invariant_violations}</td>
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

  const fIdx = currentFrameIndex(state.t_s);
  if (force || fIdx !== state.lastFrameIdx) {
    state.lastFrameIdx = fIdx;
    const frame = bundle.timeline[fIdx];
    const cloudPct = bundle.cloud_grid ? Math.round(bundle.cloud_grid.mean_t0 * 100) : 70;
    const capEv = bundle.events.filter((e) => e.status === "CAPTURED").length;
    dom.hudArm.textContent = state.arm;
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

async function runSimulation({ useEnvelopeInputs = true } = {}) {
  state.seed = Math.max(0, parseInt(dom.seedInput.value, 10) || 0);
  dom.seedInput.value = String(state.seed);
  dom.runSimBtn.disabled = true;
  dom.applyEnvBtn.disabled = true;
  dom.loadingOverlay.classList.remove("hidden");
  showError("");

  try {
    let bundle;
    if (!USE_LIVE_API) {
      const envChanged = useEnvelopeInputs && envelopeModified(getEnvelopePayload());
      showNotice(staticReplayNoticeMessage({ envChanged }));
      const staticUrl = resolveStaticBundlePath();
      const res = await fetch(staticUrl);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} loading ${staticUrl}`);
      }
      bundle = await res.json();
    } else {
      showNotice("");
      const payload = {
        seed: state.seed,
        arm: state.arm,
        hours: state.hours,
        faults: Array.from(state.faults),
      };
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
    state.bundle = bundle;
    state.playing = false;
    dom.playPauseBtn.textContent = "PLAY";
    dom.playPauseBtn.classList.remove("playing");
    dom.envIdTag.textContent = bundle.envelope.envelope_id;

    renderScrubberTicks(bundle);
    await globe.loadBundle(bundle);
    state.t_s = pickInterestingStartT(bundle);
    globe.centerOnConstellation(state.t_s, { instant: true });
    state.lastFrameIdx = -1;
    updateHudAndTime(true);
  } catch (err) {
    showError(`Simulation request failed: ${err.message || err}`);
  } finally {
    dom.runSimBtn.disabled = false;
    dom.applyEnvBtn.disabled = false;
    dom.loadingOverlay.classList.add("hidden");
  }
}

function togglePlay() {
  state.playing = !state.playing;
  dom.playPauseBtn.textContent = state.playing ? "PAUSE" : "PLAY";
  dom.playPauseBtn.classList.toggle("playing", state.playing);
  state.lastRafMs = performance.now();
}

function bindEvents() {
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.arm = btn.dataset.arm;
      runSimulation();
    });
  });

  document.querySelectorAll(".fault-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const fault = btn.dataset.fault;
      if (state.faults.has(fault)) {
        state.faults.delete(fault);
        btn.classList.remove("active");
      } else {
        state.faults.add(fault);
        btn.classList.add("active");
      }
      runSimulation();
    });
  });

  dom.runSimBtn.addEventListener("click", () => runSimulation());
  dom.applyEnvBtn.addEventListener("click", () => runSimulation({ useEnvelopeInputs: true }));
  dom.seedInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runSimulation();
  });

  dom.playPauseBtn.addEventListener("click", togglePlay);
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (e.code === "Space" && tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
      e.preventDefault();
      togglePlay();
    }
  });

  document.querySelectorAll(".speed-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".speed-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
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
      document.querySelectorAll(".filter-pill").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      state.auditFilter = pill.dataset.filter;
      renderAuditStream();
    });
  });

  document.querySelectorAll(".view-btn[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".view-btn[data-view]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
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
    globe.setCloudsVisible(state.cloudsVisible);
  });

  dom.exportCzmlBtn.addEventListener("click", () => {
    if (!state.bundle) return;
    const blob = new Blob([JSON.stringify(state.bundle.czml)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sovrelt-seed${state.seed}-arm${state.arm}.czml`;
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

updateApiModeBadge();
bindEvents();
fetchBenchmark();
runSimulation({ useEnvelopeInputs: false });
requestAnimationFrame(tick);
