# CLAUDE.md

Read `DESIGN.md` before any UI work.

## Core Design & UX Rules

Every screen built or modified in `site/` and `products/twin/viewer/` must follow `DESIGN.md` and these 19 rules:

1. Every tap target is at least 44px (44px minimum on web touch/mobile and primary actions).
2. Body text and text fields are at least 16px on standard pages and all mobile viewports.
3. A label sits close over its own field, fields have more space between them, and groups more again.
4. Anything that takes longer than 400ms shows structured progress right away (skeleton bar or progress state).
5. No list, menu, or HUD bar over about seven items without grouping it.
6. Text contrast is at least 4.5:1 against its background (use `#8A8A94` or brighter on dark Vantablack surfaces).
7. Related settings sit together in one container without nested bordered cards inside cards.
8. The most important items go first or last.
9. The app handles the complexity: smart defaults, zero busywork.
10. Flows with steps show how close people are to done.
11. Show, don't explain: let affordances speak instead of filler hints.
12. Keep muted gray for dates and metadata; keep metrics, prices, and instructions bright.
13. Put the main feature one tap from home. Don't bury it in a menu.
14. Buttons react immediately on tap (`scale(0.98)` or loading state).
15. Keep the main button the same color (`#22D3EE` fill, `#000000` text), shape (`4px` radius), and style on every screen.
16. Don't ask for an account or notifications before people have used the app.
17. Say exactly what's wrong, right under the field. Never "something went wrong" or "invalid input".
18. After a destructive or tamper action, offer an explicit reset or undo control.
19. Make buttons look like buttons, not plain text links.

## Canonical Tokens & Console Viewer Sync

- `site/tokens.css` is the single source of truth for flagship Vantablack web tokens (always retain `#000000` in `tokens.css` and `var(--bg-void, #000000)` in `site/console/styles.css`).
- Never edit `products/twin/viewer/*` directly. Edit `site/console/*` and `site/tokens.css`, then run:
  ```bash
  python products/twin/scripts/sync_viewer.py
  python products/twin/scripts/sync_viewer.py --check
  ```
- Keep `products/twin/viewer/` strictly limited to its 14 expected viewer files. Do not add new files inside `site/console/` or `products/twin/viewer/`.
- Keep `meta[name="flatsat-metrics"]` (`site/index.html`) and `meta[name="sovrelt-wasm"]` (`site/lab/index.html`) as `pending` until verified hardware/CI artifacts are present.
