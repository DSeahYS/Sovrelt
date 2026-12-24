import { initHeroWebGL } from "./hero-webgl.js";

const CAP_LABELS = [
  "INSTRUMENT // 01 CONVEX RTA CHOKEPOINT",
  "INSTRUMENT // 02 COMPLIANCE READINESS DOSSIER",
  "INSTRUMENT // 03 UPSTREAM CDM + SOVRELT-ROW",
];

const MISSION_PROFILES = {
  rta: {
    code: "RUNTIME ASSURANCE (RTA)",
    title: "F' v4.4.1 Runtime Assurance Chokepoint",
    summary:
      "Isolates untrusted AI or autonomy planners at Priority 40 behind a static-memory C11 qoco_custom SOCP SafetyShield at Priority 90, enforcing ASTM F3269-21 (adapted from UAS RTA) constraints before any actuatorOut command fires.",
    metric: "0.41 MS P99 // 0 B DYNAMIC HEAP",
    defaultLayer: "core",
    labHref: "./lab/",
  },
  verify: {
    code: "VERIFICATION & COMPLIANCE",
    title: "HIL Replay & Readiness Dossier Workbench",
    summary:
      "Compiles 300-run seeded Monte Carlo CI, nm -u heap audits, and tamper-evident receipts into EU Space Act, ESA Zero Debris 2030, and ECSS-E-ST-40C readiness packs (distinct from accredited Cat A/B ISVV).",
    metric: "300 SEEDED RUNS // 0 SHIELD-ACTIVE VIOLATIONS",
    defaultLayer: "verify",
    labHref: "./lab/#benchmarks",
  },
  row: {
    code: "MULTI-OPERATOR ROW",
    title: "RFC-001 Mutual Right-of-Way Negotiation",
    summary:
      "Uses Apache-2.0 256-byte Ed25519 negotiation frames across independent operators during ground blackout, scored deterministically under Sovrelt Bench v0.1.",
    metric: "256 B ED25519 // SOVRELT BENCH V0.1",
    defaultLayer: "row",
    labHref: "./lab/?preset=dual_operator_tcas",
  },
  guardrail: {
    code: "CDM SANITY-CHECK GUARDRAIL",
    title: "External SSA Ingestion & Audit Ledger",
    summary:
      "Checks covariance, epoch, and geometry consistency on external Digantara, Space-Track, and Neuraspace CDMs before maneuver execution. Zero rival SDA catalog.",
    metric: "SHA-256 RECEIPTS // EXTERNAL CDM CHECKS",
    defaultLayer: "guardrail",
    labHref: "./console/",
  },
};

const FLEET_NOTES = {
  single: {
    label: "Single Bus (1–4)",
    note: "Single-bus missions typically qualify in Verify Workbench before moving to passive Virtual Mission shadow mode.",
    trackIdx: 0,
  },
  swarm: {
    label: "Regional Fleet (5–24)",
    note: "Regional fleets pair containerized Virtual Mission shadow mode with deterministic CDM sanity-checks.",
    trackIdx: 1,
  },
  constellation: {
    label: "Constellation (25+)",
    note: "Multi-plane constellations standardize on Core Prio 90 isolation and Apache-2.0 Sovrelt-ROW negotiation.",
    trackIdx: 2,
  },
};

const LAYER_META = {
  core: { idx: 0, label: "Sovrelt Core", role: "Deterministic RTA Hypervisor" },
  verify: { idx: 1, label: "Sovrelt Verify", role: "Mission Verification & Compliance Workbench" },
  row: { idx: 2, label: "Sovrelt-ROW", role: "Apache-2.0 Open Standard" },
  guardrail: { idx: 3, label: "Audit & Guardrail", role: "Compliance Ledger & Upstream SSA Sanity-Check" },
};

const TRACK_LABELS = [
  "Track 01 // Verify Workbench",
  "Track 02 // Virtual Mission Shadow Mode",
  "Track 03 // Active RTA Chokepoint",
];

const RTA_COMPONENTS = [
  {
    name: "TaskPlanner (Prio 40)",
    readout: "ACTIVE: TASKPLANNER (PRIO 40)",
    spec: "UNTRUSTED · 0 DIRECT ROUTES",
    copy: "Emits candidate maneuver proposals only. Topology wiring enforces zero direct port connection from TaskPlanner to thrusterOut or actuatorOut.",
  },
  {
    name: "NavFilter & FdirConsensus (Prio 80 / 70)",
    readout: "ACTIVE: NAVFILTER & FDIR (PRIO 80/70)",
    spec: "ESTIMATION · CONSENSUS_FREEZE",
    copy: "Decouples inertial biases and checks peer/sensor quorum. Asserts CONSENSUS_FREEZE when disagreement exceeds safety bounds so stale estimates cannot command thrusters.",
  },
  {
    name: "SafetyShield (Prio 90)",
    readout: "ACTIVE: SAFETYSHIELD (PRIO 90)",
    spec: "SOLE ACTUATOROUT OWNER · 0 B HEAP",
    copy: "Sole F' component wired to actuatorOut. Projects proposed commands through static-memory qoco_custom C11 SOCP and shield_sanitize.h, logging a static SHA-256 audit hash.",
  },
  {
    name: "Sovrelt Verify",
    readout: "ACTIVE: SOVRELT VERIFY (GROUND HIL)",
    spec: "ECSS / EU SPACE ACT READINESS",
    copy: "Replays flight receipts in ground HIL to build ECSS-E-ST-40C and EU Space Act readiness dossiers with Lloyd's Asia-aligned tamper-evident receipt verification.",
  },
];

function resolveTrackIdx(fleetKey, layerKey) {
  if (fleetKey === "constellation" || layerKey === "row") return 2;
  if (fleetKey === "single" && layerKey === "verify") return 0;
  return FLEET_NOTES[fleetKey]?.trackIdx ?? 1;
}

function setupMobileMenu() {
  const toggle = document.getElementById("menuToggle");
  const drawer = document.getElementById("mobileDrawer");
  if (!toggle || !drawer) return;

  function setOpen(open) {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    drawer.hidden = !open;
  }

  toggle.addEventListener("click", () => {
    setOpen(toggle.getAttribute("aria-expanded") !== "true");
  });

  drawer.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => setOpen(false));
  });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !drawer.hidden) setOpen(false);
  });
}

function setupLiveClocks() {
  const heroUtc = document.getElementById("heroLiveUtc");
  const footerUtc = document.getElementById("footerUtcClock");
  if (!heroUtc && !footerUtc) return null;

  function renderClock() {
    const now = new Date();
    const hh = String(now.getUTCHours()).padStart(2, "0");
    const mm = String(now.getUTCMinutes()).padStart(2, "0");
    const ss = String(now.getUTCSeconds()).padStart(2, "0");
    const stamp = `${hh}:${mm}:${ss} UTC`;
    if (heroUtc) heroUtc.textContent = stamp;
    if (footerUtc) footerUtc.textContent = stamp;
  }

  renderClock();
  return window.setInterval(renderClock, 1000);
}

const numericAnimFrames = new WeakMap();

function animateNumericText(el, nextText) {
  if (!el) return;
  const prevId = numericAnimFrames.get(el);
  if (prevId) {
    window.cancelAnimationFrame(prevId);
    numericAnimFrames.delete(el);
  }
  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const prevText = el.textContent || "";
  if (prefersReduced || !prevText || prevText === nextText) {
    el.textContent = nextText;
    return;
  }
  const numPattern = /-?\d[\d,]*(?:\.\d+)?/g;
  const prevMatches = Array.from(prevText.matchAll(numPattern));
  const nextMatches = Array.from(nextText.matchAll(numPattern));
  if (!nextMatches.length || prevMatches.length !== nextMatches.length) {
    el.textContent = nextText;
    return;
  }
  const pairs = nextMatches.map((match, i) => {
    const endRaw = match[0];
    const startRaw = prevMatches[i][0];
    const endVal = Number(endRaw.replace(/,/g, ""));
    const startVal = Number(startRaw.replace(/,/g, ""));
    const decimals = (endRaw.split(".")[1] || "").length;
    const hasComma = endRaw.includes(",");
    return {
      start: match.index,
      length: endRaw.length,
      startVal,
      endVal,
      decimals,
      hasComma,
      valid: Number.isFinite(startVal) && Number.isFinite(endVal),
    };
  });
  if (!pairs.some((p) => p.valid && p.startVal !== p.endVal)) {
    el.textContent = nextText;
    return;
  }

  const duration = 320;
  const t0 = performance.now();

  function formatValue(val, decimals, hasComma) {
    const fixed = val.toFixed(decimals);
    if (!hasComma) return fixed;
    const parts = fixed.split(".");
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return parts.join(".");
  }

  function step(now) {
    const elapsed = Math.min(1, (now - t0) / duration);
    const eased = 1 - Math.pow(1 - elapsed, 3);
    if (elapsed >= 1) {
      el.textContent = nextText;
      numericAnimFrames.delete(el);
      return;
    }
    let out = "";
    let cursor = 0;
    for (const p of pairs) {
      out += nextText.slice(cursor, p.start);
      if (p.valid) {
        out += formatValue(p.startVal + (p.endVal - p.startVal) * eased, p.decimals, p.hasComma);
      } else {
        out += nextText.slice(p.start, p.start + p.length);
      }
      cursor = p.start + p.length;
    }
    out += nextText.slice(cursor);
    el.textContent = out;
    numericAnimFrames.set(el, window.requestAnimationFrame(step));
  }

  numericAnimFrames.set(el, window.requestAnimationFrame(step));
}

function setupMissionConfigurator() {
  const form = document.getElementById("missionBar");
  const missionSel = document.getElementById("cfgMission");
  const fleetSel = document.getElementById("cfgFleet");
  const layerSel = document.getElementById("cfgLayer");
  const applyBtn = document.getElementById("cfgApplyBtn");
  const copyBtn = document.getElementById("copySpecBtn");
  const banner = document.getElementById("missionProfileBanner");

  const fitTitle = document.getElementById("fitTitle");
  const fitProduct = document.getElementById("fitProduct");
  const fitTrack = document.getElementById("fitTrack");
  const fitSummary = document.getElementById("fitSummary");
  const fitMetric = document.getElementById("fitMetric");
  const fitLabLink = document.getElementById("fitLabLink");

  const productCards = Array.from(document.querySelectorAll("[data-product-card]"));
  const trackCards = Array.from(document.querySelectorAll("[data-track-card]"));

  if (!missionSel || !fleetSel || !layerSel || !banner) {
    return () => {};
  }

  let copyResetTimer = null;
  let iconPopTimer = null;
  let currentSpecText = "";

  const COPY_ICON_PATHS = '<rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5"/>';
  const CHECK_ICON_PATHS = '<path d="M3.5 8.5l3 3 6-6.5"/>';

  function applySelection(shouldScroll) {
    const missionKey = MISSION_PROFILES[missionSel.value] ? missionSel.value : "rta";
    const fleetKey = FLEET_NOTES[fleetSel.value] ? fleetSel.value : "swarm";
    const layerKey = LAYER_META[layerSel.value] ? layerSel.value : "core";

    const profile = MISSION_PROFILES[missionKey];
    const fleet = FLEET_NOTES[fleetKey];
    const layer = LAYER_META[layerKey];
    const trackIdx = resolveTrackIdx(fleetKey, layerKey);
    const trackLabel = TRACK_LABELS[trackIdx];

    const labHref = profile.labHref || "./lab/";
    if (fitTitle) fitTitle.textContent = profile.title;
    if (fitProduct) fitProduct.textContent = `${layer.label} // ${layer.role}`;
    if (fitTrack) fitTrack.textContent = trackLabel;
    if (fitSummary) fitSummary.textContent = `${profile.summary} ${fleet.note}`;
    if (fitMetric) animateNumericText(fitMetric, profile.metric);
    if (fitLabLink) fitLabLink.setAttribute("href", labHref);

    productCards.forEach((card) => {
      card.classList.toggle("is-matched", Number(card.getAttribute("data-product-card")) === layer.idx);
    });

    trackCards.forEach((card) => {
      card.classList.toggle("is-matched", Number(card.getAttribute("data-track-card")) === trackIdx);
    });

    currentSpecText = [
      "SOVRELT ASSURANCE BRIEFING SPEC",
      `Workload: ${profile.code}`,
      `Fleet Scale: ${fleet.label}`,
      `Entry Layer: ${layer.label} (${layer.role})`,
      `Recommended Track: ${trackLabel}`,
      `Architecture: ${profile.title}`,
      `Evidence Baseline: ${profile.metric}`,
      "Compliance Posture: Export-Transparent · Non-US-Origin · SGCA-Compliant",
      `Interactive Verification: https://sovrelt-site.vercel.app/${labHref.replace(/^\.\//, "")}`,
    ].join("\n");

    if (shouldScroll) {
      const systemsEl = document.getElementById("systems");
      if (systemsEl) {
        const reduced =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        systemsEl.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
      }
    }
  }

  [missionSel, fleetSel, layerSel].forEach((sel) => {
    sel.addEventListener("change", () => applySelection(false));
  });

  if (form && form.tagName === "FORM") {
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      applySelection(true);
    });
  } else if (applyBtn) {
    applyBtn.addEventListener("click", () => applySelection(true));
  }

  if (copyBtn) {
    const labelEl = copyBtn.querySelector(".btn-label");
    const iconEl = copyBtn.querySelector(".btn-icon");
    const defaultLabel = labelEl ? labelEl.textContent : copyBtn.textContent;
    copyBtn.addEventListener("click", async () => {
      const lockedWidth = Math.ceil(copyBtn.getBoundingClientRect().width);
      if (lockedWidth > 0) copyBtn.style.minWidth = `${lockedWidth}px`;
      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
          await navigator.clipboard.writeText(currentSpecText);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied) {
        try {
          const area = document.createElement("textarea");
          area.value = currentSpecText;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.appendChild(area);
          area.select();
          copied = document.execCommand("copy");
          document.body.removeChild(area);
        } catch {
          copied = false;
        }
      }
      if (copyResetTimer) window.clearTimeout(copyResetTimer);
      if (iconPopTimer) window.clearTimeout(iconPopTimer);
      if (labelEl) labelEl.textContent = copied ? "SPEC COPIED" : "COPY UNAVAILABLE";
      else copyBtn.textContent = copied ? "SPEC COPIED" : "COPY UNAVAILABLE";
      if (iconEl && copied) {
        iconEl.innerHTML = CHECK_ICON_PATHS;
        iconEl.classList.remove("is-icon-pop");
        void iconEl.getBoundingClientRect();
        iconEl.classList.add("is-icon-pop");
        iconPopTimer = window.setTimeout(() => {
          iconEl.classList.remove("is-icon-pop");
        }, 220);
      }
      copyBtn.classList.toggle("is-copied", copied);
      copyResetTimer = window.setTimeout(() => {
        if (labelEl) labelEl.textContent = defaultLabel;
        else copyBtn.textContent = defaultLabel;
        if (iconEl) {
          iconEl.innerHTML = COPY_ICON_PATHS;
          iconEl.classList.remove("is-icon-pop");
        }
        copyBtn.classList.remove("is-copied");
        copyBtn.style.minWidth = "";
      }, 2200);
    });
  }

  applySelection(false);

  return () => {
    if (copyResetTimer) window.clearTimeout(copyResetTimer);
    if (iconPopTimer) window.clearTimeout(iconPopTimer);
  };
}

function setupCapabilitiesShowcase() {
  const buttons = Array.from(document.querySelectorAll("[data-cap-btn]"));
  const panels = Array.from(document.querySelectorAll("[data-cap-panel]"));
  const stageLabel = document.getElementById("capStageLabel");
  if (!buttons.length || !panels.length) return;

  function select(idx) {
    const target = Math.max(0, Math.min(buttons.length - 1, idx));
    buttons.forEach((btn) => {
      const active = Number(btn.getAttribute("data-cap-btn")) === target;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.setAttribute("tabindex", active ? "0" : "-1");
    });
    panels.forEach((panel) => {
      const active = Number(panel.getAttribute("data-cap-panel")) === target;
      panel.classList.toggle("is-active", active);
      panel.inert = !active;
      panel.setAttribute("aria-hidden", active ? "false" : "true");
    });
    if (stageLabel && CAP_LABELS[target]) {
      stageLabel.textContent = CAP_LABELS[target];
    }
  }

  buttons.forEach((btn) => {
    const idx = Number(btn.getAttribute("data-cap-btn"));
    btn.addEventListener("click", () => select(idx));
    btn.addEventListener("keydown", (ev) => {
      let nextIdx = -1;
      if (ev.key === "ArrowDown" || ev.key === "ArrowRight") nextIdx = (idx + 1) % buttons.length;
      else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = buttons.length - 1;
      if (nextIdx >= 0) {
        ev.preventDefault();
        select(nextIdx);
        buttons[nextIdx].focus();
      }
    });
  });
}

function setupRtaChokepointDiagram() {
  const cards = Array.from(document.querySelectorAll("[data-stack-card]"));
  const nodes = Array.from(document.querySelectorAll("[data-rta-node]"));
  const edges = Array.from(document.querySelectorAll("[data-rta-edge]"));
  const readoutEl = document.getElementById("rtaReadout");
  const detailNameEl = document.getElementById("rtaDetailName");
  const detailSpecEl = document.getElementById("rtaDetailSpec");
  const detailCopyEl = document.getElementById("rtaDetailCopy");

  if (!cards.length && !nodes.length) return;

  function setActive(rawIdx) {
    const idx = Math.max(0, Math.min(RTA_COMPONENTS.length - 1, Number(rawIdx) || 0));
    const info = RTA_COMPONENTS[idx];

    cards.forEach((card) => {
      const active = Number(card.getAttribute("data-stack-card")) === idx;
      card.classList.toggle("is-active", active);
      card.setAttribute("aria-pressed", active ? "true" : "false");
    });

    nodes.forEach((node) => {
      const active = Number(node.getAttribute("data-rta-node")) === idx;
      node.classList.toggle("is-active", active);
      node.setAttribute("data-active", active ? "true" : "false");
      node.setAttribute("aria-pressed", active ? "true" : "false");
    });

    edges.forEach((edge) => {
      const owners = (edge.getAttribute("data-rta-edge") || "").split(/\s+/).filter(Boolean);
      const isHighlighted = owners.includes(String(idx));
      edge.classList.toggle("is-active", isHighlighted && !edge.classList.contains("is-blocked"));
    });

    if (readoutEl) readoutEl.textContent = info.readout;
    if (detailNameEl) detailNameEl.textContent = info.name;
    if (detailSpecEl) detailSpecEl.textContent = info.spec;
    if (detailCopyEl) detailCopyEl.textContent = info.copy;
  }

  cards.forEach((card) => {
    const idx = Number(card.getAttribute("data-stack-card"));
    card.addEventListener("click", () => setActive(idx));
  });

  nodes.forEach((node) => {
    const idx = Number(node.getAttribute("data-rta-node"));
    node.addEventListener("click", () => setActive(idx));
    node.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        setActive(idx);
      } else if (ev.key === "ArrowRight" || ev.key === "ArrowDown") {
        ev.preventDefault();
        const next = (idx + 1) % nodes.length;
        setActive(next);
        nodes[next]?.focus();
      } else if (ev.key === "ArrowLeft" || ev.key === "ArrowUp") {
        ev.preventDefault();
        const prev = (idx - 1 + nodes.length) % nodes.length;
        setActive(prev);
        nodes[prev]?.focus();
      }
    });
  });

  setActive(0);
}

function setupScrollBindings(heroCtrl) {
  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const heroEl = document.getElementById("hero");
  const headerEl = document.getElementById("siteHeader");
  let heroHeight = heroEl ? Math.max(1, heroEl.offsetHeight) : Math.max(1, window.innerHeight);
  let rafPending = false;

  function syncHeroProgress() {
    rafPending = false;
    const y = window.scrollY || 0;
    if (headerEl) {
      headerEl.classList.toggle("is-scrolled", y > 80);
    }
    if (!heroCtrl || typeof heroCtrl.setScrollProgress !== "function") return;
    const progress = y <= heroHeight * 1.15 ? Math.min(1, Math.max(0, y / heroHeight)) : 1;
    heroCtrl.setScrollProgress(progress);
  }

  function handleScroll() {
    if (rafPending) return;
    rafPending = true;
    window.requestAnimationFrame(syncHeroProgress);
  }

  function handleResize() {
    heroHeight = heroEl ? Math.max(1, heroEl.offsetHeight) : Math.max(1, window.innerHeight);
    handleScroll();
  }

  function handleAnchorClick(ev) {
    const link = ev.target && ev.target.closest ? ev.target.closest('a[href^="#"]') : null;
    if (!link) return;
    const href = link.getAttribute("href");
    if (!href || href.length < 2) return;
    const target = document.getElementById(href.slice(1));
    if (!target) return;
    ev.preventDefault();
    target.scrollIntoView({ behavior: prefersReduced ? "auto" : "smooth" });
  }

  window.addEventListener("scroll", handleScroll, { passive: true });
  window.addEventListener("resize", handleResize, { passive: true });
  document.addEventListener("click", handleAnchorClick);
  syncHeroProgress();

  return () => {
    window.removeEventListener("scroll", handleScroll);
    window.removeEventListener("resize", handleResize);
    document.removeEventListener("click", handleAnchorClick);
  };
}

async function hydrateFlatSatPill() {
  const pill = document.getElementById("flatsatTelemetryPill");
  const meta = document.querySelector('meta[name="flatsat-metrics"]');
  if (!pill || !meta || meta.getAttribute("content") !== "ready") return;

  try {
    const res = await fetch("./data/flatsat-metrics.json", { cache: "no-store" });
    if (!res.ok) return;
    const payload = await res.json();
    if (!payload || payload.mode !== "HARDWARE_PIL") return;
    if (typeof payload.board !== "string" || !payload.board.trim()) return;
    if (!Number.isFinite(payload.p99_wcet_us) || !Number.isFinite(payload.heap_alloc_bytes)) return;

    const us = Number.isInteger(payload.p99_wcet_us)
      ? String(payload.p99_wcet_us)
      : payload.p99_wcet_us.toFixed(1);
    const heap = Math.round(payload.heap_alloc_bytes);
    pill.textContent = `${payload.board.trim()} // ${us} us P99 // ${heap} B heap`;
    pill.hidden = false;
  } catch {
    return;
  }
}

setupMobileMenu();
const clockTimer = setupLiveClocks();
const cleanupConfigurator = setupMissionConfigurator();
setupCapabilitiesShowcase();
setupRtaChokepointDiagram();
hydrateFlatSatPill();

const heroStage = document.getElementById("heroStage");
const heroCtrl = initHeroWebGL(heroStage || "heroGlobe");
const cleanupScroll = setupScrollBindings(heroCtrl);

window.addEventListener("pagehide", () => {
  if (clockTimer) window.clearInterval(clockTimer);
  cleanupConfigurator();
  cleanupScroll();
  if (heroCtrl && typeof heroCtrl.destroy === "function") heroCtrl.destroy();
});
