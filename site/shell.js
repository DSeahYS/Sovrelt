export async function copyTextWithFallback(text) {
  const value = String(text ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to execCommand when Clipboard API is unavailable or denied.
    }
  }
  if (typeof document === "undefined" || !document.body) return false;
  const area = document.createElement("textarea");
  try {
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-9999px";
    area.style.left = "-9999px";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    return Boolean(document.execCommand("copy"));
  } catch {
    return false;
  } finally {
    if (area.parentNode) area.parentNode.removeChild(area);
  }
}

function setupHeaderScroll() {
  const header = document.getElementById("siteHeader");
  if (!header) return;
  const sync = () => {
    header.classList.toggle("is-scrolled", (window.scrollY || 0) > 40);
  };
  sync();
  window.addEventListener("scroll", sync, { passive: true });
}

function setupMobileDrawer() {
  const header = document.getElementById("siteHeader");
  const toggle = document.getElementById("menuToggle");
  const drawer = document.getElementById("mobileDrawer");
  if (!toggle || !drawer) return;

  const setOpen = (open) => {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    drawer.hidden = !open;
  };

  toggle.addEventListener("click", () => {
    setOpen(toggle.getAttribute("aria-expanded") !== "true");
  });

  drawer.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => setOpen(false));
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && !drawer.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });

  document.addEventListener("click", (ev) => {
    if (drawer.hidden) return;
    const target = ev.target;
    if ((header && header.contains(target)) || drawer.contains(target)) return;
    setOpen(false);
  });

  if (typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(min-width: 901px)");
    const onChange = (ev) => {
      if (ev.matches && !drawer.hidden) setOpen(false);
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
    }
  }
}

function setupUtcClocks() {
  const heroUtc = document.getElementById("heroLiveUtc");
  const footerUtc = document.getElementById("footerUtcClock");
  if (!heroUtc && !footerUtc) return;

  const render = () => {
    const now = new Date();
    const hh = String(now.getUTCHours()).padStart(2, "0");
    const mm = String(now.getUTCMinutes()).padStart(2, "0");
    const ss = String(now.getUTCSeconds()).padStart(2, "0");
    const stamp = `${hh}:${mm}:${ss} UTC`;
    if (heroUtc) heroUtc.textContent = stamp;
    if (footerUtc) footerUtc.textContent = stamp;
  };

  render();
  let timer = window.setInterval(render, 1000);

  window.addEventListener("pagehide", () => {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  });

  window.addEventListener("pageshow", () => {
    if (timer === null) {
      render();
      timer = window.setInterval(render, 1000);
    }
  });
}

function initShell() {
  setupHeaderScroll();
  setupMobileDrawer();
  setupUtcClocks();
}

if (typeof window !== "undefined") {
  window.SovreltShell = { copyText: copyTextWithFallback };
  if (!window.__sovreltShellBound) {
    window.__sovreltShellBound = true;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", initShell, { once: true });
    } else {
      initShell();
    }
  }
}
