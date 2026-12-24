import { initHeroWebGL } from "./hero-webgl.js";

const CAP_LABELS = [
  "INSTRUMENT // 01 CONVEX RTA CHOKEPOINT",
  "INSTRUMENT // 02 COMPLIANCE READINESS DOSSIER",
  "INSTRUMENT // 03 UPSTREAM CDM + SOVRELT-ROW",
];

const HERO_SHIELD_SCENARIOS = {
  adversarial: {
    proposal: "14.50 m/s burn · 0.0° sun-stare",
    proposedDv: "14.50 m/s",
    actuatedDv: "0.00 m/s",
    solveMs: "0.014 ms",
    decision: "REJECTED",
    mode: "SAFE_HOLD",
    tone: "red",
    postPass: "SAFE_HOLD",
    codes: ["SLEW_RATE_LIMIT", "SUN_KEEPOUT_CONE", "FUEL_RESERVE_FLOOR", "PER_ORBIT_DV_CAP"],
    sha256: "ff3ea03282dfbb7cb341c51c9ffa4a4fa8bf7e10bedb4fac77be16ae72bab40b",
    scope: "adversarial",
    tabId: "shieldTabAdversarial",
  },
  conjunction: {
    proposal: "380 m miss (< 1000 m KOZ floor)",
    proposedDv: "0.00 m/s",
    actuatedDv: "0.21 m/s",
    solveMs: "0.266 ms",
    decision: "CLAMPED",
    mode: "NOMINAL",
    tone: "amber",
    postPass: "1000 m",
    codes: ["CONJUNCTION_CORRIDOR"],
    sha256: "80a554ad61d433447b9ba882106ee5704642bebb8dd466da3f0610e00848beca",
    scope: "conjunction",
    tabId: "shieldTabConjunction",
  },
  g4: {
    proposal: "Kp 8.33 · 1450 pfu · 2.0x KOZ",
    proposedDv: "0.00 m/s",
    actuatedDv: "0.53 m/s",
    solveMs: "0.450 ms",
    decision: "CLAMPED",
    mode: "SLEWING",
    tone: "amber",
    postPass: "2000 m",
    codes: ["CONJUNCTION_CORRIDOR"],
    sha256: "7dccd241b80c68d5278bcab9e03883bfbe0df84f0b46c2c354c69f70f7736343",
    scope: "g4",
    tabId: "shieldTabG4",
  },
  seu: {
    proposal: "Radiation SEU flag active · 0.05 m/s",
    proposedDv: "0.05 m/s",
    actuatedDv: "0.00 m/s",
    solveMs: "0.003 ms",
    decision: "REJECTED",
    mode: "SAFE_HOLD",
    tone: "red",
    postPass: "SAFE_HOLD",
    codes: ["WATCHDOG_SEU_SAFE_HOLD"],
    sha256: "090b08c17c828ae42c42d410ed40f45c38ce6f4c504a336ed8fd37f99c941d47",
    scope: "seu",
    tabId: "shieldTabSeu",
  },
};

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

function truncateSha(hash) {
  if (!hash || hash.length < 20) return hash || "";
  return `${hash.slice(0, 12)}…${hash.slice(-6)}`;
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

  const duration = 280;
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

function setupHeroShieldDemo() {
  const root = document.getElementById("heroShieldDemo");
  if (!root) return () => {};

  const tabs = Array.from(root.querySelectorAll("[data-shield-tab]"));
  const layers = Array.from(root.querySelectorAll("[data-scope-mode]"));
  const stage = document.getElementById("heroScopeStage");
  const badgeEl = document.getElementById("heroDecisionBadge");
  const proposalEl = document.getElementById("heroProposalText");
  const proposedEl = document.getElementById("heroProposedDv");
  const actuatedEl = document.getElementById("heroActuatedDv");
  const solveEl = document.getElementById("heroSolveMs");
  const postModeEl = document.getElementById("heroPostMode");
  const codesEl = document.getElementById("heroCodesRow");
  const shaEl = document.getElementById("heroShaPreview");
  const copyBtn = document.getElementById("heroCopyShaBtn");

  if (!tabs.length) return () => {};

  const COPY_ICON = '<rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5"/>';
  const CHECK_ICON = '<path d="M3.5 8.5l3 3 6-6.5"/>';

  let activeKey = "adversarial";
  let copyTimer = null;
  let popTimer = null;

  function applyScenario(key) {
    const scenario = HERO_SHIELD_SCENARIOS[key];
    if (!scenario) return;
    activeKey = key;

    tabs.forEach((tab) => {
      const selected = tab.getAttribute("data-shield-tab") === key;
      tab.classList.toggle("is-active", selected);
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      tab.setAttribute("tabindex", selected ? "0" : "-1");
    });

    layers.forEach((layer) => {
      const active = layer.getAttribute("data-scope-mode") === scenario.scope;
      layer.classList.toggle("is-active", active);
      layer.setAttribute("aria-hidden", active ? "false" : "true");
    });

    if (stage) {
      stage.setAttribute("aria-labelledby", scenario.tabId);
    }

    if (badgeEl) {
      badgeEl.textContent = scenario.decision;
      badgeEl.classList.toggle("is-red", scenario.tone === "red");
      badgeEl.classList.toggle("is-amber", scenario.tone === "amber");
    }

    if (proposalEl) proposalEl.textContent = scenario.proposal;
    if (proposedEl) animateNumericText(proposedEl, scenario.proposedDv);
    if (actuatedEl) animateNumericText(actuatedEl, scenario.actuatedDv);
    if (solveEl) animateNumericText(solveEl, scenario.solveMs);

    if (postModeEl) {
      postModeEl.textContent = scenario.postPass;
      postModeEl.classList.toggle("is-red", scenario.tone === "red");
      postModeEl.classList.toggle("is-amber", scenario.tone === "amber");
    }

    if (codesEl) {
      codesEl.textContent = "";
      scenario.codes.forEach((code) => {
        const chip = document.createElement("span");
        chip.className = `hs-code is-${scenario.tone}`;
        chip.textContent = code;
        codesEl.appendChild(chip);
      });
    }

    if (shaEl) {
      shaEl.textContent = truncateSha(scenario.sha256);
      shaEl.setAttribute("title", scenario.sha256);
    }
  }

  tabs.forEach((tab, idx) => {
    const key = tab.getAttribute("data-shield-tab");
    tab.addEventListener("click", () => applyScenario(key));
    tab.addEventListener("keydown", (ev) => {
      let nextIdx = -1;
      if (ev.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
      else if (ev.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (ev.key === "Home") nextIdx = 0;
      else if (ev.key === "End") nextIdx = tabs.length - 1;
      if (nextIdx >= 0) {
        ev.preventDefault();
        const nextTab = tabs[nextIdx];
        applyScenario(nextTab.getAttribute("data-shield-tab"));
        nextTab.focus();
      }
    });
  });

  if (copyBtn) {
    const labelEl = copyBtn.querySelector(".btn-label");
    const iconEl = copyBtn.querySelector(".btn-icon");
    const defaultLabel = labelEl ? labelEl.textContent : "COPY SHA-256";

    copyBtn.addEventListener("click", async () => {
      const scenario = HERO_SHIELD_SCENARIOS[activeKey];
      const fullHash = scenario ? scenario.sha256 : "";
      if (!fullHash) return;

      const lockedWidth = Math.ceil(copyBtn.getBoundingClientRect().width);
      if (lockedWidth > 0) copyBtn.style.minWidth = `${lockedWidth}px`;

      let copied = false;
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
          await navigator.clipboard.writeText(fullHash);
          copied = true;
        } catch {
          copied = false;
        }
      }
      if (!copied) {
        try {
          const area = document.createElement("textarea");
          area.value = fullHash;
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

      if (copyTimer) window.clearTimeout(copyTimer);
      if (popTimer) window.clearTimeout(popTimer);

      if (labelEl) labelEl.textContent = copied ? "COPIED" : "COPY FAIL";
      if (iconEl && copied) {
        iconEl.innerHTML = CHECK_ICON;
        iconEl.classList.remove("is-icon-pop");
        void iconEl.getBoundingClientRect();
        iconEl.classList.add("is-icon-pop");
        popTimer = window.setTimeout(() => iconEl.classList.remove("is-icon-pop"), 220);
      }
      copyBtn.classList.toggle("is-copied", copied);

      copyTimer = window.setTimeout(() => {
        if (labelEl) labelEl.textContent = defaultLabel;
        if (iconEl) {
          iconEl.innerHTML = COPY_ICON;
          iconEl.classList.remove("is-icon-pop");
        }
        copyBtn.classList.remove("is-copied");
        copyBtn.style.minWidth = "";
      }, 1400);
    });
  }

  applyScenario("adversarial");

  return () => {
    if (copyTimer) window.clearTimeout(copyTimer);
    if (popTimer) window.clearTimeout(popTimer);
  };
}

function setupCapabilitiesTabs() {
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
const cleanupHeroDemo = setupHeroShieldDemo();
setupCapabilitiesTabs();
setupRtaChokepointDiagram();
hydrateFlatSatPill();

let heroCtrl = null;
try {
  const heroStage = document.getElementById("heroStage");
  heroCtrl = initHeroWebGL(heroStage || "heroGlobe");
} catch {
  heroCtrl = null;
}
const cleanupScroll = setupScrollBindings(heroCtrl);

window.addEventListener("pagehide", () => {
  if (clockTimer) window.clearInterval(clockTimer);
  cleanupHeroDemo();
  cleanupScroll();
  if (heroCtrl && typeof heroCtrl.destroy === "function") heroCtrl.destroy();
});
