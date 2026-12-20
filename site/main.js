import { initHeroWebGL } from "./hero-webgl.js";

const CAP_LABELS = [
  "INSTRUMENT // 01 CONVEX KEEP-OUT",
  "INSTRUMENT // 02 SAR-TO-OPTICAL CROSS-CUE",
  "INSTRUMENT // 03 STAR-FIELD TRIANGLE LOCK",
];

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
        <strong style="color:#F8FAFC;">4-LAYER AUTONOMY STACK</strong>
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
  if (heroCtrl && typeof heroCtrl.destroy === "function") heroCtrl.destroy();
  const anatomyCtrl = await anatomyPromise;
  if (anatomyCtrl && typeof anatomyCtrl.destroy === "function") anatomyCtrl.destroy();
});
