---
name: ui-design
description: Design, modify, or audit frontend UI components with Aether's Fluent 2 + IBM Carbon design system, anti-AI-slop rules, and headless Chrome screenshot verification. Use when creating or restyling React components, panels, themes, CSS, or motion.
---

# Aether UI Design & Visual Audit Skill

Apply this workflow whenever creating, restyling, or reviewing files under `app/src/`.

## 1. Core System Summary (Read Before Editing)

- **Spacing & grid (Fluent 2 / Carbon)**: 4px base grid (`--space-1`..`--space-8`, 2px micro-step `--space-0-5`). Keep compact control heights on the `--ctrl-h-xs/sm/md/lg` ladder (`24 / 28 / 32 / 36px`).
- **Responsive panels**: inside resizable side rails (`WorkspaceRail`), use `@container/rail` breakpoints (e.g. `@[360px]/rail:grid-cols-2`, `@[440px]/rail:inline`) instead of viewport media queries.
- **Themes (6 built-in + `auto`)**: `light` (Atelier warm archival paper), `dark` (Foundry charcoal + brass), `blue` (calm slate), `retro` (classical parchment + antique gold), `metalheart` (brushed industrial), and `postdigital` (Drafting Swiss ledger). Always read the active CSS tokens rather than hardcoding colors.

When working inside an Aether source checkout, also consult [`DESIGN.md`](../../../DESIGN.md), [`docs/ui-design.md`](../../../docs/ui-design.md), and `app/src/utils/theme.ts` for full tables and rationale.

## 2. Hard Rules Checklist

- **Theme tokens only**: use `--bg-primary`, `--bg-secondary`, `--elevated-bg`, `--content-bg`, `--border`, `--text-*`, `--accent`, `--accent-fg`, `--success`, `--warning`, `--error`, `--code-*`. Never hardcode hex values or Tailwind color palettes (`bg-red-500`, `text-amber-600`, `text-white` on `var(--accent)`).
- **Anti-AI-slop**: zero indigo/violet/purple gradients, zero `bg-clip-text`, zero reflexive `backdrop-blur` on flat cards, zero colored glow shadows, zero emoji icons, zero `→`/`←` arrows in UI copy.
- **Density & scale**: use `--space-*` (4px base grid) and `--ctrl-h-*` (`24 / 28 / 32 / 36px`); apply `font-mono tabular-nums` to all timers, tokens, costs, percentages, and counts.
- **Container queries**: inside resizable panels (`WorkspaceRail`), prefer `@container/rail` utilities over window media queries.
- **Interactive completeness**: every button/input/row needs `hover`, `focus-visible`, `active`, `disabled`; data views need `loading`, `error`, `empty`.
- **Motion & Tailwind v4**: use `--ease-out` / `--ease-in-out` / `--ease-drawer` and `--dur-press` / `--dur-fast` / `--dur-base` / `--dur-panel` (never `transition: all`, never `scale(0)` starts). Pair every `active:scale-*` with `motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none`.
- **Fluid desktop transitions**: use `usePresence(open, exitMs)` for low-frequency drawers/modals (enter 200–240ms, exit 150–160ms with `inert`), keep `position: fixed` overlays outside `.spatial-stage`, keep keyboard overlays (`Ctrl+K`) zero-delay, and use `.parallax-base` / `.parallax-detail` for list-to-detail drill-in.
- **Component ratchet**: keep new/edited components under 650 lines (`check-ui-tokens.js`).

## 3. Verification Loop

```bash
cd app
npm run check
npx vite build
npm run audit:ui -- --out /tmp/aether-ui-audit
```

Open and visually inspect the generated PNGs (`01-atelier-light-1440x900.png`, `02-foundry-dark-1440x900.png`, `03-drafting-postdigital-1440x900.png`, `04-atelier-narrow-1024x720.png`). Check alignment, spacing, contrast, wrapping, and zero runtime errors. Fix visual defects before finalizing. Never commit temporary `.png` screenshots to git.
