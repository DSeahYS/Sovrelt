import { initHeroGlobe } from "./hero-globe.js";
import { initSandbox } from "./sandbox.js";

function setupMobileMenu() {
  const toggle = document.getElementById("menuToggle");
  const drawer = document.getElementById("mobileDrawer");
  if (!toggle || !drawer) return;

  function setOpen(open) {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    drawer.hidden = !open;
  }

  toggle.addEventListener("click", () => {
    const expanded = toggle.getAttribute("aria-expanded") === "true";
    setOpen(!expanded);
  });

  drawer.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => setOpen(false));
  });
}

function setupAccordion() {
  const triggers = Array.from(document.querySelectorAll(".acc-trigger"));
  triggers.forEach((btn) => {
    btn.addEventListener("click", () => {
      const panelId = btn.getAttribute("aria-controls");
      const panel = panelId ? document.getElementById(panelId) : null;
      const icon = btn.querySelector(".acc-icon");
      const expanded = btn.getAttribute("aria-expanded") === "true";
      const nextState = !expanded;
      btn.setAttribute("aria-expanded", nextState ? "true" : "false");
      if (panel) panel.hidden = !nextState;
      if (icon) icon.textContent = nextState ? "-" : "+";
    });
  });
}

function setActiveArchLayer(index) {
  document.querySelectorAll("[data-arch-node]").forEach((node) => {
    node.classList.toggle("is-active", Number(node.getAttribute("data-arch-node")) === index);
  });
  document.querySelectorAll("[data-arch-step]").forEach((step) => {
    step.classList.toggle("is-active", Number(step.getAttribute("data-arch-step")) === index);
  });
}

function setupArchitectureInteractions() {
  document.querySelectorAll("[data-arch-step]").forEach((step) => {
    const idx = Number(step.getAttribute("data-arch-step"));
    step.addEventListener("mouseenter", () => setActiveArchLayer(idx));
    step.addEventListener("click", () => setActiveArchLayer(idx));
  });
  document.querySelectorAll("[data-arch-node]").forEach((node) => {
    const idx = Number(node.getAttribute("data-arch-node"));
    node.style.cursor = "pointer";
    node.addEventListener("click", () => setActiveArchLayer(idx));
  });
}

function setupOptionalScrollMotion() {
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
      // Ignore optional smooth-scroll errors if CDN script behaves unexpectedly.
    }
  }

  if (!window.gsap || !window.ScrollTrigger || !isDesktop) return;

  try {
    window.gsap.registerPlugin(window.ScrollTrigger);
    const section = document.getElementById("architecture");
    if (!section) return;

    window.ScrollTrigger.create({
      trigger: section,
      start: "top top+=56",
      end: "+=1100",
      pin: true,
      scrub: 0.4,
      onUpdate: (self) => {
        const idx = Math.min(3, Math.floor(self.progress * 4));
        setActiveArchLayer(idx);
      },
    });
  } catch {
    // Keep architecture fully visible and unpinned if ScrollTrigger fails.
  }
}

setupMobileMenu();
setupAccordion();
setupArchitectureInteractions();
initHeroGlobe("heroGlobe");
initSandbox();

if (document.readyState === "complete") {
  setupOptionalScrollMotion();
} else {
  window.addEventListener("load", setupOptionalScrollMotion, { once: true });
}
