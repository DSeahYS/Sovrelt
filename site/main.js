import { initHeroWebGL } from "./hero-webgl.js";

const CAP_LABELS = [
  "INSTRUMENT // 01 CONVEX KEEP-OUT",
  "INSTRUMENT // 02 SAR-TO-OPTICAL CROSS-CUE",
  "INSTRUMENT // 03 STAR-FIELD TRIANGLE LOCK",
];

const MISSION_PROFILES = {
  eo: {
    code: "EQUATORIAL EO",
    title: "Clear-Sky Equatorial Imaging Stack",
    summary:
      "Pairs cloud-aware optical filtering with 256-byte inter-satellite cues so imagers capture sunlit targets inside brief clear-sky breaks across Southeast Asia.",
    metric: "83.8% USABLE YIELD // VS 25.2% BASELINE",
    defaultLayer: "node",
  },
  maritime: {
    code: "MARITIME ISR",
    title: "Persistent Maritime Cueing Architecture",
    summary:
      "Coordinates SAR and RF scouts with downstream optical buses over low-bandwidth links to track transient vessels without waiting for the next ground pass.",
    metric: "256-BYTE ISL CUE // SUB-PASS REACTION",
    defaultLayer: "cloud",
  },
  sda: {
    code: "CONJUNCTION SDA",
    title: "Deterministic Conjunction Shielding",
    summary:
      "Places a sole-authority convex SOCP safety shield ahead of actuators to enforce keep-out corridors, slew envelopes, fuel floors, and auditable maneuver logs.",
    metric: "0.41 MS P99 SOLVE // 0 VIOLATIONS",
    defaultLayer: "core",
  },
};

const FLEET_NOTES = {
  single: {
    label: "Single Bus (1-4)",
    note: "Single-bus missions typically qualify envelopes in Twin V&V before running Core in shadow mode.",
    trackIdx: 0,
  },
  swarm: {
    label: "Regional Swarm (5-24)",
    note: "Regional swarms combine passive onboard qualification with low-bandwidth scout-to-imager cross-cueing.",
    trackIdx: 1,
  },
  constellation: {
    label: "Constellation (25+)",
    note: "Large constellations deploy fleet orchestration, drop-in optical edge kits, and sovereign SDA governance.",
    trackIdx: 2,
  },
};

const LAYER_META = {
  twin: { idx: 0, label: "Sovrelt Twin", role: "Pre-Launch Verification Suite" },
  core: { idx: 1, label: "Sovrelt Core", role: "Deterministic Flight Autonomy Middleware" },
  node: { idx: 2, label: "Sovrelt Node", role: "Low-SWaP Optical Edge Avionics Kit" },
  cloud: { idx: 3, label: "Sovrelt Cloud", role: "Fleet Orchestration & Orbital SDA Plane" },
};

const TRACK_LABELS = [
  "Track 01 // Twin Evaluation",
  "Track 02 // Shadow-Mode Flight",
  "Track 03 // Fleet Autonomy",
];

function resolveTrackIdx(fleetKey, layerKey) {
  if (fleetKey === "constellation" || layerKey === "cloud") return 2;
  if (fleetKey === "single" && layerKey === "twin") return 0;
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
  if (!heroUtc && !footerUtc) return;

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

  const productCards = Array.from(document.querySelectorAll("[data-product-card]"));
  const trackCards = Array.from(document.querySelectorAll("[data-track-card]"));

  if (!missionSel || !fleetSel || !layerSel || !banner) {
    return () => {};
  }

  let copyResetTimer = null;
  let currentSpecText = "";

  function applySelection(shouldScroll) {
    const missionKey = MISSION_PROFILES[missionSel.value] ? missionSel.value : "eo";
    const fleetKey = FLEET_NOTES[fleetSel.value] ? fleetSel.value : "swarm";
    const layerKey = LAYER_META[layerSel.value] ? layerSel.value : "core";

    const profile = MISSION_PROFILES[missionKey];
    const fleet = FLEET_NOTES[fleetKey];
    const layer = LAYER_META[layerKey];
    const trackIdx = resolveTrackIdx(fleetKey, layerKey);
    const trackLabel = TRACK_LABELS[trackIdx];

    if (fitTitle) fitTitle.textContent = profile.title;
    if (fitProduct) fitProduct.textContent = `${layer.label} // ${layer.role}`;
    if (fitTrack) fitTrack.textContent = trackLabel;
    if (fitSummary) fitSummary.textContent = `${profile.summary} ${fleet.note}`;
    if (fitMetric) fitMetric.textContent = profile.metric;

    productCards.forEach((card) => {
      card.classList.toggle("is-matched", Number(card.getAttribute("data-product-card")) === layer.idx);
    });

    trackCards.forEach((card) => {
      card.classList.toggle("is-matched", Number(card.getAttribute("data-track-card")) === trackIdx);
    });

    currentSpecText = [
      "SOVRELT MISSION BRIEFING SPEC",
      `Mission: ${profile.code}`,
      `Fleet Scale: ${fleet.label}`,
      `Entry Layer: ${layer.label} (${layer.role})`,
      `Recommended Track: ${trackLabel}`,
      `Architecture: ${profile.title}`,
      `Verified Benchmark: ${profile.metric}`,
      "Interactive Verification: https://sovrelt.ai/lab/",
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
    const defaultLabel = copyBtn.textContent;
    copyBtn.addEventListener("click", async () => {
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
      copyBtn.textContent = copied ? "SPEC COPIED" : "COPY UNAVAILABLE";
      copyBtn.classList.toggle("is-copied", copied);
      copyResetTimer = window.setTimeout(() => {
        copyBtn.textContent = defaultLabel;
        copyBtn.classList.remove("is-copied");
      }, 2200);
    });
  }

  applySelection(false);

  return () => {
    if (copyResetTimer) window.clearTimeout(copyResetTimer);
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
    });
    panels.forEach((panel) => {
      const active = Number(panel.getAttribute("data-cap-panel")) === target;
      panel.classList.toggle("is-active", active);
    });
    if (stageLabel && CAP_LABELS[target]) {
      stageLabel.textContent = CAP_LABELS[target];
    }
  }

  buttons.forEach((btn) => {
    const idx = Number(btn.getAttribute("data-cap-btn"));
    btn.addEventListener("click", () => select(idx));
    btn.addEventListener("keydown", (ev) => {
      if (ev.key === "ArrowDown" || ev.key === "ArrowRight") {
        ev.preventDefault();
        const next = (idx + 1) % buttons.length;
        select(next);
        buttons[next].focus();
      } else if (ev.key === "ArrowUp" || ev.key === "ArrowLeft") {
        ev.preventDefault();
        const prev = (idx - 1 + buttons.length) % buttons.length;
        select(prev);
        buttons[prev].focus();
      }
    });
  });
}

function setActiveStackCard(idx) {
  document.querySelectorAll("[data-stack-card]").forEach((card) => {
    card.classList.toggle("is-active", Number(card.getAttribute("data-stack-card")) === idx);
  });
}

async function setupAnatomyStack() {
  const mountEl = document.getElementById("anatomyMount");
  const cards = Array.from(document.querySelectorAll("[data-stack-card]"));
  let anatomyCtrl = null;

  cards.forEach((card) => {
    const idx = Number(card.getAttribute("data-stack-card"));
    card.addEventListener("click", () => {
      setActiveStackCard(idx);
      if (anatomyCtrl && typeof anatomyCtrl.setActiveLayer === "function") {
        anatomyCtrl.setActiveLayer(idx);
      }
    });
  });

  if (!mountEl) return null;

  try {
    const mod = await import("./anatomy-stack.js");
    if (mod && typeof mod.mountAnatomyStack === "function") {
      mountEl.innerHTML = "";
      anatomyCtrl = mod.mountAnatomyStack(mountEl, {
        onLayerChange(idx) {
          setActiveStackCard(Number(idx));
        },
      });
      if (anatomyCtrl && typeof anatomyCtrl.setActiveLayer === "function") {
        anatomyCtrl.setActiveLayer(0);
      }
      setActiveStackCard(0);
    }
  } catch {
    mountEl.innerHTML = `
      <div class="anatomy-fallback mono">
        <strong style="color:#FFFFFF;">4-LAYER AUTONOMY STACK</strong>
        <span>01 Sovrelt Twin - Verification</span>
        <span>02 Sovrelt Core - Flight Safety Shield</span>
        <span>03 Sovrelt Node - Edge Optical Intelligence</span>
        <span>04 Sovrelt Cloud - Fleet Orchestration</span>
      </div>
    `;
  }

  return anatomyCtrl;
}

function setupOptionalScrollMotion(heroCtrl, anatomyCtrl) {
  const prefersReduced =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReduced) return;

  const isDesktop = window.innerWidth >= 1024;
  if (window.Lenis && isDesktop) {
    try {
      const lenis = new window.Lenis({ lerp: 0.1, smoothWheel: true });
      const raf = (time) => {
        lenis.raf(time);
        window.requestAnimationFrame(raf);
      };
      window.requestAnimationFrame(raf);
      if (window.ScrollTrigger) {
        lenis.on("scroll", window.ScrollTrigger.update);
      }
    } catch {
      // Optional smooth scroll disabled gracefully if CDN script fails.
    }
  }

  if (!window.gsap || !window.ScrollTrigger || !isDesktop) return;

  try {
    window.gsap.registerPlugin(window.ScrollTrigger);

    const heroEl = document.getElementById("hero");
    if (heroEl && heroCtrl && typeof heroCtrl.setScrollProgress === "function") {
      window.ScrollTrigger.create({
        trigger: heroEl,
        start: "top top",
        end: "bottom top",
        scrub: true,
        onUpdate(self) {
          heroCtrl.setScrollProgress(self.progress);
        },
      });
    }

    const stackEl = document.getElementById("stack");
    if (stackEl && anatomyCtrl && typeof anatomyCtrl.setExplode === "function") {
      window.ScrollTrigger.create({
        trigger: stackEl,
        start: "top 80%",
        end: "center 35%",
        scrub: 0.4,
        onUpdate(self) {
          anatomyCtrl.setExplode(self.progress);
        },
      });
    }
  } catch {
    // Keep all sections fully visible and interactive without ScrollTrigger.
  }
}

setupMobileMenu();
const clockTimer = setupLiveClocks();
const cleanupConfigurator = setupMissionConfigurator();
setupCapabilitiesShowcase();

const heroStage = document.getElementById("heroStage");
const heroCtrl = initHeroWebGL(heroStage || "heroGlobe");

const anatomyPromise = setupAnatomyStack();

window.addEventListener("load", async () => {
  const anatomyCtrl = await anatomyPromise;
  setupOptionalScrollMotion(heroCtrl, anatomyCtrl);
}, { once: true });

window.addEventListener("pagehide", async () => {
  if (clockTimer) window.clearInterval(clockTimer);
  cleanupConfigurator();
  if (heroCtrl && typeof heroCtrl.destroy === "function") heroCtrl.destroy();
  const anatomyCtrl = await anatomyPromise;
  if (anatomyCtrl && typeof anatomyCtrl.destroy === "function") anatomyCtrl.destroy();
});
