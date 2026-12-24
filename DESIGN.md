# DESIGN.md

Canonical design system for **Sovrelt** web surfaces (`site/` and synced `products/twin/viewer/`). Clean-room Vantablack aerospace instrument specification derived from `site/tokens.css` (ADR-010), pairing high-contrast dark telemetry surfaces with a light editorial architecture band (`#F4F4F6`) and strict Von Restorff CTA hierarchy.

## Color System (60-30-10)

- **60% Primary surfaces (void & charcoal)**
  - `--bg-void`: `#000000` (primary page canvas, deep void)
  - `--bg-charcoal`: `#050507` (alternating section bands, header backing)
- **Editorial light contrast band (`#systems`)**
  - Surface: `#F4F4F6` (high-contrast architectural section cadence)
  - Hover / active cell surface: `#FFFFFF`
  - Structural hairlines: `rgba(9, 9, 11, 0.12)`
- **30% Secondary surfaces (elevated panels & borders)**
  - `--bg-surface`: `#0A0A0E` (cards, instrument panels, console rails)
  - `--bg-elevated`: `#121218` (active rows, hover states, popovers)
  - `--border-grid`: `rgba(255, 255, 255, 0.10)` (1px crisp structural hairlines)
  - `--border-subtle`: `rgba(255, 255, 255, 0.06)` (table row dividers)
- **10% Accent (Von Restorff)**
  - `--btn-primary-bg`: `#22D3EE` (primary CTA fill, active focus indicator)
  - `--btn-primary-hover`: `#06B6D4` (hover fill)
  - `--btn-primary-fg`: `#000000` (text on cyan primary button)
  - `--accent-primary`: `#06B6D4`
  - `--accent-bright`: `#22D3EE`
  - `--accent-secondary`: `#0E7490` (cyan accent on light `#F4F4F6` band)
- **Status semantics**
  - Nominal / info: `#06B6D4`
  - Verified / ok (console): `#10B981`
  - Warning / clamped: `#F59E0B`
  - Violation / rejected: `#EF4444`

### Strict 1-CTA Von Restorff Rule (Above the Fold)

- Above the fold on `/`, the **only** filled `#22D3EE` cyan CTA is the hero's primary button (`Launch Safety Lab`).
- The header `LAUNCH LAB` control (`.btn-nav`) uses a quiet hairline ghost treatment (`background: transparent; color: #FFFFFF; border: 1px solid rgba(255, 255, 255, 0.22)`).
- Below the fold, reserve `#22D3EE` filled buttons strictly for the recommended evaluation stage (`Track 02 // Shadow-Mode TRL-7`) and the closing briefing CTA.

## Text Contrast Ladder (WCAG AA >= 4.5:1)

### Dark surfaces (`#000000` / `#050507` / `#0A0A0E` / `#121218`)

| Role | Token | Hex | Min contrast vs `#121218` |
|---|---|---|---|
| Strong / heading | `--fg-strong` | `#FFFFFF` | 18.7:1 |
| Body copy | `--fg-body` | `#E4E4E7` | 14.8:1 |
| Subtle / secondary | `--fg-subtle` | `#B4B4BE` | 9.2:1 |
| Muted / metadata | `--fg-muted` | `#8A8A94` | 5.4:1 |

Never use `#71717A` or `#64748B` for readable text on dark surfaces (both fail 4.5:1).

### Light editorial band (`#F4F4F6` / `#FFFFFF`)

| Role | Hex | Min contrast vs `#F4F4F6` |
|---|---|---|
| Primary / heading | `#09090B` | 18.2:1 |
| Secondary / body | `#3F3F46` | 9.5:1 |
| Muted / metadata | `#52525B` | 7.1:1 |
| Cyan accent / index | `#0E7490` | 4.8:1 |

## Typography

- **Display / editorial headings**: `Space Grotesk` (weights `400`, `500`, `600`, `700`).
  - Hero `<h1>`: weight `500`, `clamp(2.4rem, 4.1vw, 3.6rem)`, `letter-spacing: -0.03em`, `line-height: 1.04`.
  - Section headings: weight `500`, tight editorial tracking (`-0.03em` to `-0.035em`).
  - KPI strip numerals (`#mission`): weight `400`, `clamp(2.1rem, 3.2vw, 2.75rem)`, `tabular-nums`.
- **Body / UI**: `IBM Plex Sans` (weights `400`, `500`, `600`).
- **Telemetry / code / numerals**: `JetBrains Mono` (weights `400`, `500`, `600`; always `font-variant-numeric: tabular-nums`).
- **Sizing floor**:
  - Standard pages (`/`, `/lab/`, `/bench/`, `/rfc/001/`, `/who/`): body and form fields >= `16px`.
  - Mobile (`<= 1024px`): all `<input>`, `<select>`, and `<textarea>` >= `16px` to prevent iOS auto-zoom.
  - Dense console (`/console/` desktop): metadata >= `10px`, interactive controls >= `11px`, body >= `12px`.

## Spacing & Matched Corners

- Base spacing unit: `4px` grid.
- Section vertical padding on landing page: `clamp(56px, 6.5vw, 92px)`.
- Matched corner radii (`inner = outer - padding`):
  - Outer panel / instrument frame: `8px` (`--p-radius-outer`)
  - Inner button / nested control: `4px` (`--p-radius-inner`)
  - Dense console panels: `4px`, inner controls `2px` (`--p-radius-xs`)
  - Hairline architectural matrices (`#mission`, `#systems`): `0px` border-collapsed cross hairlines
  - Pills / floating navbar: `999px`
  - Mobile bottom sheets: `12px 12px 0 0`

## Surface Discipline

- Zero decorative radial or linear ambient glows.
- Zero neon `box-shadow` halos or heavy drop shadows; separate planes with crisp `1px` borders and flat surface shifts.
- Zero `-webkit-text-stroke` hollow display text and zero `text-shadow`.
- Zero infinite looping CSS animations (`pulse`, `dashFlow`, `spin` on idle screens); animate only real state transitions (`<= 320ms` ease-out) and respect `prefers-reduced-motion: reduce`.
- Avoid nested bordered cards inside bordered cards; separate sub-regions inside instrument panels with `1px` hairline dividers and whitespace.
- Use one consistent inline SVG icon style (`16px` / `14px`, `stroke="currentColor"`, `stroke-width="1.6"`, round caps/joins). Never use ASCII arrows (`->`, `<-`) or emoji as UI icons.
- Never display unverified badges (`NEW`, `HOT`, `RECOMMENDED`, `LIVE` pulse noise) or fake countdown timers.
- Keep `meta[name="flatsat-metrics"]` and `meta[name="sovrelt-wasm"]` as `pending` until real hardware/CI artifacts exist.

## Product-in-Hero Instrument Pattern

- The `/` hero replaces generic dropdown configurators with a live split-column `SAFETYSHIELD // PRIO 90` instrument panel (`#heroShieldDemo`) showing 4 verified scenarios (`Adversarial Burn`, `Conjunction 380m`, `G4 Solar Storm`, `SEU Watchdog`), inline SVG keep-out-zone projection scope, tabular readouts, invariant codes, and full SHA-256 copy control.
- Background imagery (`#heroStage`) is attenuated (`opacity: 0.22`) behind a flat dark scrim so depth supports rather than competes with the live product surface.

## Signature Micro-Interactions

1. **Rolling numbers**: When telemetry counters or hero readouts switch scenarios, roll numeric tokens over `<= 300ms` ease-out. Skip immediately when `prefers-reduced-motion: reduce` is active.
2. **Reactive icons**: Copy buttons swap their inline SVG icon to a checkmark with a subtle bounce (`220ms`) and revert cleanly (`1.4s`) without shifting button width.
3. **Navbar-to-pill**: On scrollable content pages (`min-width: 901px`), the top header transitions into a centered floating pill once `window.scrollY > 80`.
4. **Hamburger-to-X**: On mobile (`<= 900px`), the `44px x 44px` menu toggle rotates its two bars `45deg` / `-45deg` into a centered `X`.
5. **Command palette push-back & bottom sheet**: Opening the console palette scales `#consoleShell` subtly (`0.985`). On narrow viewports (`<= 640px`), the palette and mobile nav drawer slide up as bottom sheets.
6. **Tactile press**: Buttons compress lightly (`transform: scale(0.98)`) on `:active`.

## 19 UX Rules

1. Every tap target is at least `44px` on touch/mobile and primary interactive controls.
2. Body text and form fields are at least `16px` (and console mobile inputs at least `16px`).
3. Keep labels tight to their fields, more space between fields, and the most space between groups.
4. Any operation taking longer than `400ms` shows structured progress right away.
5. Group lists, nav bars, and HUD toolbars so no flat run exceeds ~7 ungrouped items.
6. All readable text maintains at least `4.5:1` contrast against its background.
7. Related settings and controls sit together inside one shared container.
8. Put the most important items first or last in groups and menus.
9. Handle complexity in code with smart defaults and zero busywork.
10. Multi-step flows and evaluation tracks clearly show progression.
11. Show behavior instead of explaining it with filler instructions.
12. Reserve muted gray for dates and metadata; keep metrics and instructions bright.
13. Keep the primary action one tap from home or top navigation.
14. Buttons react immediately on press (`scale(0.98)` or loading state).
15. Keep the primary button style (`#22D3EE` fill, `#000000` ink, `4px` radius) identical across every screen.
16. Never gate exploration behind an account or notification prompt.
17. State specific errors right next to the relevant control, never generic failure copy.
18. Provide clear undo or reset controls after destructive or tamper actions.
19. Make buttons look like buttons with clear borders or fills, not bare text links.
