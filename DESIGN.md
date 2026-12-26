# DESIGN.md — Aether Quantitative Design System

Aether is a **Windows desktop high-density AI engineering workbench**, not a marketing site or mobile app.
This document pairs quantitative layout/spacing rules adapted from **Microsoft Fluent 2** (4px grid & Windows desktop ergonomics) and **IBM Carbon** (2px–64px high-density rhythm & tabular telemetry) with the anti-AI-slop rules in [`docs/ui-design.md`](./docs/ui-design.md).

> Precedence: Read **this file** for spacing, sizing, typography, container breakpoints, and verification workflow; read **[`docs/ui-design.md`](./docs/ui-design.md)** for banned AI-slop patterns, color discipline, and copy rules; read **[`app/src/utils/theme.ts`](./app/src/utils/theme.ts)** before judging any theme color.

---

## 1. Core Theme Trio (Do Not Hardcode Hex Colors)

All UI surfaces consume CSS variables injected by `app/src/utils/theme.ts` (`--bg-primary`, `--bg-secondary`, `--elevated-bg`, `--content-bg`, `--border`, `--text-primary`, `--text-secondary`, `--text-muted`, `--accent`, `--accent-hover`, `--accent-fg`, `--success`, `--warning`, `--error`, `--code-*`).

| Theme ID | Display Name | Character |
| :--- | :--- | :--- |
| `light` | Archival Atelier (暖纸墨稿) | Warm paper ground, espresso ink, burnished copper accent |
| `dark` | Obsidian Foundry (暖炭黄铜) | Warm charcoal ground, parchment text, brushed brass accent |
| `postdigital` | Drafting Ledger (瑞士工图) | Architectural white sheet, crisp 1px hairlines, drafting blue accent |

Additional legacy/specialty themes (`blue`, `retro`, `metalheart`, `auto`) must stay legible through the same semantic variables. Never put `text-white` on `var(--accent)` — always use `var(--accent-fg)`.

---

## 2. Spacing Scale (Fluent 2 4px Grid + Carbon Micro-Step)

Defined in `:root` inside `app/src/index.css`. Avoid arbitrary ad-hoc spacing when a scale step fits.

| Token | Value | Tailwind Equivalent | Typical Usage |
| :--- | :--- | :--- | :--- |
| `--space-0-5` | `2px` | `gap-0.5` / `p-0.5` | Inline badge/indicator micro-gaps only (Carbon step) |
| `--space-1` | `4px` | `gap-1` / `p-1` | Icon-to-text inside dense chips, compact nav padding |
| `--space-2` | `8px` | `gap-2` / `p-2` | Default row/toolbar padding, list item spacing |
| `--space-3` | `12px` | `gap-3` / `p-3` | Panel body horizontal gutter, card padding |
| `--space-4` | `16px` | `gap-4` / `p-4` | Settings cards, modal inner padding, section separation |
| `--space-5` | `20px` | `gap-5` / `p-5` | Dialog body vertical rhythm |
| `--space-6` | `24px` | `gap-6` / `p-6` | Page section gutters |
| `--space-8` | `32px` | `gap-8` / `p-8` | Major empty-state vertical breathing room |

---

## 3. Control Height Ladder

| Token | Height | Typical Controls |
| :--- | :--- | :--- |
| `--ctrl-h-xs` | `24px` | Rail header icon buttons (`24x24`), inline compact pills |
| `--ctrl-h-sm` | `28px` | Activity Rail tab buttons (`28x28`), dense filter chips, secondary inline buttons |
| `--ctrl-h-md` | `32px` | Primary form buttons, single-line inputs, dropdown triggers |
| `--ctrl-h-lg` | `36px` | Composer bar primary actions, standalone modal submit buttons |

---

## 4. Typography Scale & Tabular Numerals

| Role | Size / Weight | Font Token | Notes |
| :--- | :--- | :--- | :--- |
| Caption / Badge | `11px` / `500` | `--font-sans` or `--font-mono` | Minimum readable UI label; `10px` only inside compact count badges/chips |
| Dense List / Meta | `12px` / `400–500` | `--font-sans` | Sidebar rows, Overview PR/Subagent rows, tool summaries |
| Workbench Body | `13px` / `400` | `--font-sans` | Primary chat prose, panel descriptions, settings copy |
| Section Heading | `14px` / `600` | `--font-sans` | Settings domain headings, panel headers |
| Page Title | `16px` / `600` | `--heading-font` or `--font-sans` | Pure solid color (never `bg-clip-text`) |
| Telemetry / Code | `10–12px` | `--font-mono` + `tabular-nums` | **Mandatory** for timers, TTFT, token counts, costs, percentages, line numbers |

---

## 5. Radius, Border & Elevation Hierarchy

| Layer | Radius | Border | Shadow |
| :--- | :--- | :--- | :--- |
| Control (button/input/chip) | `6px` (`--radius-md`) | `1px solid var(--border)` | None |
| Card / Panel section | `10px` (`--radius-lg`) | `1px solid var(--border)` | `--shadow-card` or none |
| Modal / Popover / Lightbox | `12px` (`--radius-xl`) | `1px solid var(--border)` | `--shadow-md` / `--shadow-lg` |
| Avatar / Toggle switch | `999px` | Optional | None |

No colored glow shadows, no `border-white/10`, and no reflexive glassmorphism on cards or dialogs.

---

## 6. Resizable Panel Container Queries (`@container/rail`)

Desktop workbench side panels resize dynamically via drag handles, so media queries on `window` width are wrong inside the rail. Use CSS Container Queries on the right-rail content container (`@container/rail`):

| Container Width | Layout Mode | Behavior |
| :--- | :--- | :--- |
| `< 360px` | Compact | Quick actions stack in 1 column; verbose secondary metadata wraps cleanly without clipping |
| `>= 360px` | Standard | Quick actions use 2-column grid (`@[360px]/rail:grid-cols-2`); Git diff `+/-` counts appear at `>= 440px` (`@[440px]/rail:inline`) so the Review label stays legible |
| `>= 520px` | Wide | Comfortable multi-column inspection for diffs, subagent traces, and preview panes |

---

## 7. Interactive State Matrix & Motion Contract

Every interactive element must implement:
1. `:hover` (subtle surface/border shift)
2. `:focus-visible` (`ring-1 ring-[var(--accent)]` or ring-2 with offset on primary buttons)
3. `:active` (restrained press scale `0.95–0.985` or opacity shift)
4. `:disabled` (`opacity-40`–`opacity-45` + `cursor-not-allowed`)
5. Data containers: `loading`, `error` (with retry/action), and `empty` (with next step) states

Motion tokens (`app/src/index.css`):
- Curves: `--ease-out` (enter/press), `--ease-in-out` (on-screen move), `--ease-drawer` (panel expand)
- Durations: `--dur-press: 120ms`, `--dur-fast: 150ms`, `--dur-base: 200ms`, `--dur-panel: 240ms`
- Helper classes: `.popover-enter-tr` (`transform-origin: top right`), `.disclosure-grid` (smooth zero-dependency expand/collapse via `grid-template-rows: 0fr -> 1fr`)
- **Tailwind v4 Reduced-Motion Pitfall**: Tailwind v4 compiles `active:scale-*` to the independent CSS `scale` property. Always pair `motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none` with press scaling.

---

## 8. Visual Verification Workflow

Before declaring UI changes complete:

```bash
cd app
npm run check                  # Static gates: IPC, deps, architecture, UI tokens, hygiene, tsc
npx vite build                 # Build renderer into app/dist/
npm run audit:ui               # Headless Chrome screenshots across light / dark / postdigital / narrow
```

Then visually inspect the rendered PNGs produced by `npm run audit:ui` for:
- Zero horizontal overflow (`scrollWidth <= innerWidth`)
- Crisp contrast in `light`, `dark`, and `postdigital` (including code blocks and primary buttons)
- Clean alignment and wrapping at narrow (`1024x720`) viewport and resized rail widths
- Zero uncaught console/page errors

Static gates alone (`check-ui-tokens`) cannot verify visual hierarchy, contrast, or spacing. Always report whether rendered screenshots were actually inspected.
