// Sovrelt // Twin Mission Ops Console — Command Palette & Camera Hotkeys

export const CAMERA_HOTKEYS = Object.freeze([
  Object.freeze({ key: "1", id: "global", label: "Global Orbit" }),
  Object.freeze({ key: "2", id: "asean", label: "ASEAN Focus (1.35°N 103.82°E)" }),
  Object.freeze({ key: "3", id: "boresight", label: "Nadir Sensor Boresight POV" }),
  Object.freeze({ key: "4", id: "ric", label: "RIC Relative Chase Cam" }),
  Object.freeze({ key: "5", id: "terminator", label: "Terminator Horizon" }),
]);

const HOTKEY_BY_KEY = new Map(CAMERA_HOTKEYS.map((entry) => [entry.key, entry]));
const GROUP_ORDER = ["SAT", "STATION", "EVENT", "FAULT", "VIEW", "ACTION"];
const MAX_VISIBLE_RESULTS = 24;
const STYLE_ELEMENT_ID = "sv-command-palette-styles";

const PALETTE_CSS = `
.sv-palette-backdrop {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: min(12vh, 96px) 16px 24px;
  background: rgba(0, 0, 0, 0.78);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}
.sv-palette-backdrop[hidden] {
  display: none;
}
.sv-palette-dialog {
  width: min(640px, 100%);
  max-height: min(72vh, 580px);
  display: flex;
  flex-direction: column;
  background: var(--c-panel, #09090c);
  color: var(--c-text, #ffffff);
  border: 1px solid var(--c-border-strong, rgba(255, 255, 255, 0.18));
  border-radius: 4px;
  font-family: var(--c-font-sans, "IBM Plex Sans", system-ui, -apple-system, sans-serif);
  overflow: hidden;
}
.sv-palette-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  background: var(--c-charcoal, #050507);
  border-bottom: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
}
.sv-palette-prompt {
  color: var(--c-cyan, #06b6d4);
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 13px;
  font-weight: 600;
  user-select: none;
}
.sv-palette-input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 4px 2px;
  background: transparent;
  border: none;
  color: var(--c-text, #ffffff);
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 13px;
  outline: none;
}
.sv-palette-input::placeholder {
  color: var(--c-muted, #8a8a94);
}
.sv-palette-close {
  flex: 0 0 auto;
  padding: 3px 7px;
  background: var(--c-void, #000000);
  color: var(--c-subtle, #b4b4be);
  border: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
  border-radius: 2px;
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 10px;
  letter-spacing: 0.06em;
  cursor: pointer;
}
.sv-palette-close:hover,
.sv-palette-close:focus-visible {
  color: var(--c-text, #ffffff);
  border-color: var(--c-border-strong, rgba(255, 255, 255, 0.18));
  background: var(--c-elevated, #111116);
}
.sv-palette-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 6px;
  margin: 0;
  list-style: none;
}
.sv-palette-group {
  padding: 6px 8px 3px;
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--c-muted, #8a8a94);
}
.sv-palette-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 2px;
  cursor: pointer;
}
.sv-palette-item.is-active {
  background: var(--c-elevated, #111116);
  border-color: rgba(6, 182, 212, 0.45);
}
.sv-palette-tag {
  flex: 0 0 auto;
  min-width: 60px;
  padding: 2px 5px;
  text-align: center;
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 2px;
  border: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
  color: var(--c-subtle, #b4b4be);
  background: var(--c-charcoal, #050507);
}
.sv-palette-tag[data-group="SAT"],
.sv-palette-tag[data-group="VIEW"] {
  color: var(--c-cyan, #06b6d4);
  border-color: rgba(6, 182, 212, 0.28);
}
.sv-palette-tag[data-group="STATION"] {
  color: var(--c-ok, #10b981);
  border-color: rgba(16, 185, 129, 0.28);
}
.sv-palette-tag[data-group="EVENT"] {
  color: var(--c-warn, #f59e0b);
  border-color: rgba(245, 158, 11, 0.28);
}
.sv-palette-tag[data-group="FAULT"] {
  color: var(--c-alert, #ef4444);
  border-color: rgba(239, 68, 68, 0.35);
}
.sv-palette-copy {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sv-palette-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--c-text, #ffffff);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sv-palette-subtitle {
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--c-subtle, #b4b4be);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sv-palette-badge {
  flex: 0 0 auto;
  padding: 2px 6px;
  border-radius: 2px;
  border: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
  background: var(--c-void, #000000);
  color: var(--c-body, #d4d4d8);
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 10px;
}
.sv-palette-empty {
  padding: 24px 12px;
  text-align: center;
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--c-muted, #8a8a94);
}
.sv-palette-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 12px;
  background: var(--c-charcoal, #050507);
  border-top: 1px solid var(--c-border, rgba(255, 255, 255, 0.08));
  font-family: var(--c-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--c-muted, #8a8a94);
}
.sv-palette-hints {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
@media (max-width: 640px) {
  .sv-palette-backdrop {
    align-items: flex-end;
    padding: 0;
  }
  .sv-palette-dialog {
    width: 100%;
    max-height: 82vh;
    border-radius: 12px 12px 0 0;
    border-bottom: 0;
  }
  .sv-palette-input {
    font-size: 16px;
    min-height: 44px;
  }
  .sv-palette-item {
    min-height: 44px;
  }
  .sv-palette-close {
    min-height: 44px;
    min-width: 44px;
  }
}
`;

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeGroup(group) {
  const normalized = String(group ?? "ACTION").trim().toUpperCase();
  return normalized || "ACTION";
}

function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (typeof target.closest === "function") {
    return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
  }
  return false;
}

function buildSearchText(item) {
  const keywords = Array.isArray(item?.keywords)
    ? item.keywords.filter(Boolean).join(" ")
    : item?.keywords;
  return [item?.title, item?.subtitle, item?.group, item?.badge, keywords]
    .filter(Boolean)
    .join(" ");
}

/**
 * Computes a fuzzy match score between `query` and `text`.
 * Returns `>= 0` on match (boosting exact, prefix, and word-boundary matches), or `-1` on mismatch.
 */
export function scoreFuzzyMatch(query, text) {
  const qRaw = String(query ?? "").trim();
  if (!qRaw) return 0;
  const tRaw = String(text ?? "");
  if (!tRaw) return -1;

  const q = qRaw.toLowerCase();
  const t = tRaw.toLowerCase();

  if (q.length > t.length) return -1;
  if (t === q) return 2000 + q.length * 10;

  if (t.startsWith(q)) {
    return 1200 + q.length * 10 - Math.min(200, t.length - q.length);
  }

  const isBoundary = (index) => {
    if (index === 0) return true;
    const prev = tRaw[index - 1];
    const curr = tRaw[index];
    if (/[\s\-_./:()[\]{},|]/.test(prev)) return true;
    if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(curr)) return true;
    return false;
  };

  let bestSubstrScore = -1;
  let searchFrom = 0;
  while (searchFrom <= t.length - q.length) {
    const idx = t.indexOf(q, searchFrom);
    if (idx === -1) break;
    const boundaryBonus = isBoundary(idx) ? 350 : 0;
    const positionPenalty = Math.min(250, idx * 2);
    const candidate = 700 + boundaryBonus + q.length * 10 - positionPenalty;
    if (candidate > bestSubstrScore) {
      bestSubstrScore = candidate;
    }
    searchFrom = idx + 1;
  }
  if (bestSubstrScore >= 0) {
    return bestSubstrScore;
  }

  let qi = 0;
  let score = 100;
  let lastMatchIdx = -1;
  let streak = 0;

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      if (isBoundary(ti)) {
        score += 40;
      }
      if (lastMatchIdx === ti - 1) {
        streak += 1;
        score += 25 + streak * 10;
      } else {
        streak = 0;
        if (lastMatchIdx !== -1) {
          score -= Math.min(20, (ti - lastMatchIdx - 1) * 2);
        } else {
          score -= Math.min(30, ti);
        }
      }
      lastMatchIdx = ti;
      qi += 1;
    }
  }

  if (qi < q.length) return -1;
  return Math.max(1, score);
}

export class CommandPalette {
  constructor({ getItems, onHotkey, onEscapeFallback } = {}) {
    this._getItems = typeof getItems === "function" ? getItems : () => [];
    this._onHotkey = typeof onHotkey === "function" ? onHotkey : null;
    this._onEscapeFallback = typeof onEscapeFallback === "function" ? onEscapeFallback : null;

    this._backdropEl = null;
    this._dialogEl = null;
    this._inputEl = null;
    this._listEl = null;
    this._countEl = null;
    this._previousFocusEl = null;

    this._attachedTarget = null;
    this._isOpen = false;
    this._visibleEntries = [];
    this._activeIndex = 0;

    this._handleKeyDown = this._handleKeyDown.bind(this);
    this._handleInput = this._handleInput.bind(this);
    this._handleBackdropClick = this._handleBackdropClick.bind(this);
    this._handleListClick = this._handleListClick.bind(this);
    this._handleListMove = this._handleListMove.bind(this);
  }

  get isOpen() {
    return this._isOpen;
  }

  mount(parentEl) {
    const doc = parentEl?.ownerDocument ?? globalThis.document;
    if (!doc) {
      throw new Error("CommandPalette.mount requires a DOM document");
    }
    const host = parentEl ?? doc.body;
    if (!host) {
      throw new Error("CommandPalette.mount requires a parent element or document.body");
    }

    this._ensureStyles(doc);
    if (!this._backdropEl) {
      this._buildDom(doc);
    }
    if (this._backdropEl.parentNode !== host) {
      host.appendChild(this._backdropEl);
    }
    return this;
  }

  attach(target) {
    const keyTarget = target ?? globalThis.document;
    if (!keyTarget || typeof keyTarget.addEventListener !== "function") {
      throw new Error("CommandPalette.attach requires an EventTarget");
    }
    if (this._attachedTarget === keyTarget) return this;
    this.detach();
    this._attachedTarget = keyTarget;
    keyTarget.addEventListener("keydown", this._handleKeyDown);
    return this;
  }

  detach() {
    if (this._attachedTarget) {
      this._attachedTarget.removeEventListener("keydown", this._handleKeyDown);
      this._attachedTarget = null;
    }
    return this;
  }

  open() {
    const doc = this._backdropEl?.ownerDocument ?? globalThis.document;
    if (!this._backdropEl) {
      this.mount(doc?.body);
    }
    this._previousFocusEl = doc?.activeElement ?? null;
    this._isOpen = true;
    this._activeIndex = 0;
    this._backdropEl.hidden = false;
    this._backdropEl.setAttribute("aria-hidden", "false");
    doc?.getElementById("consoleShell")?.classList.add("sv-palette-open");
    if (this._inputEl) {
      this._inputEl.value = "";
    }
    this._renderResults("");
    if (this._inputEl) {
      this._inputEl.focus();
    }
    return this;
  }

  close({ restoreFocus = true } = {}) {
    if (!this._isOpen) return this;
    this._isOpen = false;
    if (this._backdropEl) {
      this._backdropEl.hidden = true;
      this._backdropEl.setAttribute("aria-hidden", "true");
    }
    const doc = this._backdropEl?.ownerDocument ?? globalThis.document;
    doc?.getElementById("consoleShell")?.classList.remove("sv-palette-open");
    if (restoreFocus && this._previousFocusEl && typeof this._previousFocusEl.focus === "function") {
      if (this._previousFocusEl.isConnected !== false) {
        this._previousFocusEl.focus();
      }
    }
    this._previousFocusEl = null;
    return this;
  }

  toggle() {
    return this._isOpen ? this.close() : this.open();
  }

  refresh() {
    if (!this._isOpen) return this;
    this._renderResults(this._inputEl?.value ?? "");
    return this;
  }

  destroy() {
    this.close({ restoreFocus: false });
    const doc = this._backdropEl?.ownerDocument ?? globalThis.document;
    doc?.getElementById("consoleShell")?.classList.remove("sv-palette-open");
    this.detach();
    if (this._backdropEl?.parentNode) {
      this._backdropEl.parentNode.removeChild(this._backdropEl);
    }
    this._backdropEl = null;
    this._dialogEl = null;
    this._inputEl = null;
    this._listEl = null;
    this._countEl = null;
  }

  _ensureStyles(doc) {
    if (!doc.head || doc.getElementById(STYLE_ELEMENT_ID)) return;
    const style = doc.createElement("style");
    style.id = STYLE_ELEMENT_ID;
    style.textContent = PALETTE_CSS;
    doc.head.appendChild(style);
  }

  _buildDom(doc) {
    const backdrop = doc.createElement("div");
    backdrop.className = "sv-palette-backdrop";
    backdrop.hidden = true;
    backdrop.setAttribute("aria-hidden", "true");

    const listId = "sv-palette-listbox";
    backdrop.innerHTML = `
      <div class="sv-palette-dialog" role="dialog" aria-modal="true" aria-label="Command palette">
        <div class="sv-palette-header">
          <span class="sv-palette-prompt" aria-hidden="true">&gt;</span>
          <input
            type="text"
            class="sv-palette-input"
            placeholder="Search satellites, stations, views, actions..."
            autocomplete="off"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="${listId}"
            aria-label="Filter commands"
          />
          <button type="button" class="sv-palette-close" data-palette-close aria-label="Close command palette">ESC</button>
        </div>
        <ul id="${listId}" class="sv-palette-list" role="listbox" aria-label="Command results"></ul>
        <div class="sv-palette-footer">
          <div class="sv-palette-hints">
            <span>↑↓ Select</span>
            <span>↵ Execute</span>
            <span>1–5 Camera</span>
            <span>Esc Close</span>
          </div>
          <span class="sv-palette-count" data-palette-count>0 / 0</span>
        </div>
      </div>
    `;

    this._backdropEl = backdrop;
    this._dialogEl = backdrop.querySelector(".sv-palette-dialog");
    this._inputEl = backdrop.querySelector(".sv-palette-input");
    this._listEl = backdrop.querySelector(".sv-palette-list");
    this._countEl = backdrop.querySelector("[data-palette-count]");

    backdrop.addEventListener("click", this._handleBackdropClick);
    this._inputEl.addEventListener("input", this._handleInput);
    this._listEl.addEventListener("click", this._handleListClick);
    this._listEl.addEventListener("mousemove", this._handleListMove);
  }

  _handleBackdropClick(event) {
    if (event.target === this._backdropEl) {
      this.close();
      return;
    }
    const closeBtn = event.target?.closest?.("[data-palette-close]");
    if (closeBtn) {
      this.close();
    }
  }

  _handleInput(event) {
    this._activeIndex = 0;
    this._renderResults(event.target?.value ?? "");
  }

  _handleListClick(event) {
    const itemEl = event.target?.closest?.("[data-palette-index]");
    if (!itemEl) return;
    const index = Number(itemEl.getAttribute("data-palette-index"));
    if (Number.isInteger(index) && index >= 0 && index < this._visibleEntries.length) {
      this._executeIndex(index);
    }
  }

  _handleListMove(event) {
    const itemEl = event.target?.closest?.("[data-palette-index]");
    if (!itemEl) return;
    const index = Number(itemEl.getAttribute("data-palette-index"));
    if (Number.isInteger(index) && index !== this._activeIndex) {
      this._setActiveIndex(index, { scroll: false });
    }
  }

  _handleKeyDown(event) {
    const key = typeof event?.key === "string" ? event.key : "";
    if (!key) return;

    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k") {
      event.preventDefault();
      this.toggle();
      return;
    }

    if (this._isOpen) {
      if (key === "Escape") {
        event.preventDefault();
        this.close();
        return;
      }
      if (key === "ArrowDown") {
        event.preventDefault();
        this._moveSelection(1);
        return;
      }
      if (key === "ArrowUp") {
        event.preventDefault();
        this._moveSelection(-1);
        return;
      }
      if (key === "Enter") {
        event.preventDefault();
        this._executeIndex(this._activeIndex);
      }
      return;
    }

    if (key === "Escape") {
      this._onEscapeFallback?.(event);
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;

    const hotkey = HOTKEY_BY_KEY.get(key);
    if (hotkey && this._onHotkey) {
      event.preventDefault();
      this._onHotkey(hotkey.id);
    }
  }

  _moveSelection(delta) {
    const count = this._visibleEntries.length;
    if (count === 0) return;
    const next = (this._activeIndex + delta + count) % count;
    this._setActiveIndex(next, { scroll: true });
  }

  _setActiveIndex(index, { scroll = true } = {}) {
    const count = this._visibleEntries.length;
    if (count === 0) {
      this._activeIndex = 0;
      this._inputEl?.removeAttribute("aria-activedescendant");
      return;
    }
    this._activeIndex = Math.max(0, Math.min(index, count - 1));
    if (!this._listEl) return;

    const rows = this._listEl.querySelectorAll("[data-palette-index]");
    let activeRow = null;
    for (const row of rows) {
      const isSelected = Number(row.getAttribute("data-palette-index")) === this._activeIndex;
      row.classList.toggle("is-active", isSelected);
      row.setAttribute("aria-selected", isSelected ? "true" : "false");
      if (isSelected) activeRow = row;
    }

    if (activeRow) {
      this._inputEl?.setAttribute("aria-activedescendant", activeRow.id);
      if (scroll && typeof activeRow.scrollIntoView === "function") {
        activeRow.scrollIntoView({ block: "nearest" });
      }
    }
  }

  _executeIndex(index) {
    const entry = this._visibleEntries[index];
    if (!entry) return;
    const action = entry.item?.action;
    this.close({ restoreFocus: false });
    if (typeof action === "function") {
      action();
    }
  }

  _getFilteredEntries(query) {
    const rawItems = Array.isArray(this._getItems()) ? this._getItems() : [];
    const trimmed = String(query ?? "").trim();

    const scored = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i];
      if (!item) continue;
      const score = trimmed ? scoreFuzzyMatch(trimmed, buildSearchText(item)) : 0;
      if (score < 0) continue;
      scored.push({
        item,
        group: normalizeGroup(item.group),
        score,
        order: i,
      });
    }

    if (trimmed) {
      scored.sort((a, b) => b.score - a.score || a.order - b.order);
    } else {
      scored.sort((a, b) => {
        const ga = GROUP_ORDER.indexOf(a.group);
        const gb = GROUP_ORDER.indexOf(b.group);
        const rankA = ga === -1 ? GROUP_ORDER.length : ga;
        const rankB = gb === -1 ? GROUP_ORDER.length : gb;
        if (rankA !== rankB) return rankA - rankB;
        if (a.group !== b.group) return a.group.localeCompare(b.group);
        return a.order - b.order;
      });
    }

    return {
      totalMatches: scored.length,
      visible: scored.slice(0, MAX_VISIBLE_RESULTS),
    };
  }

  _renderResults(query) {
    if (!this._listEl) return;

    const { totalMatches, visible } = this._getFilteredEntries(query);
    this._visibleEntries = visible;

    if (this._countEl) {
      this._countEl.textContent = `${visible.length} / ${totalMatches}`;
    }

    if (visible.length === 0) {
      this._activeIndex = 0;
      this._inputEl?.removeAttribute("aria-activedescendant");
      this._listEl.innerHTML = `<li class="sv-palette-empty">No matching commands</li>`;
      return;
    }

    if (this._activeIndex >= visible.length) {
      this._activeIndex = 0;
    }

    const showGroupHeaders = !String(query ?? "").trim();
    const parts = [];
    let lastGroup = null;

    for (let i = 0; i < visible.length; i++) {
      const { item, group } = visible[i];
      if (showGroupHeaders && group !== lastGroup) {
        parts.push(`<li class="sv-palette-group" role="presentation">${escapeHtml(group)}</li>`);
        lastGroup = group;
      }

      const isActive = i === this._activeIndex;
      const optionId = `sv-palette-opt-${i}`;
      const titleHtml = escapeHtml(item.title ?? item.id ?? "");
      const subtitleHtml = item.subtitle
        ? `<span class="sv-palette-subtitle">${escapeHtml(item.subtitle)}</span>`
        : "";
      const badgeHtml = item.badge
        ? `<span class="sv-palette-badge">${escapeHtml(item.badge)}</span>`
        : "";

      parts.push(`
        <li
          id="${optionId}"
          class="sv-palette-item${isActive ? " is-active" : ""}"
          role="option"
          aria-selected="${isActive ? "true" : "false"}"
          data-palette-index="${i}"
        >
          <span class="sv-palette-tag" data-group="${escapeHtml(group)}">${escapeHtml(group)}</span>
          <span class="sv-palette-copy">
            <span class="sv-palette-title">${titleHtml}</span>
            ${subtitleHtml}
          </span>
          ${badgeHtml}
        </li>
      `);
    }

    this._listEl.innerHTML = parts.join("");
    this._inputEl?.setAttribute("aria-activedescendant", `sv-palette-opt-${this._activeIndex}`);
  }
}
