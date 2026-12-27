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
- **Anti-AI-slop**: zero indigo/violet/purple gradients, zero `bg-clip-text`, zero reflexive `backdrop-blur` on flat cards, zero colored glow shadows, zero emoji icons, zero arrows in UI copy.
- **Density & scale**: use `--space-*` (4px base grid) and `--ctrl-h-*` (`24 / 28 / 32 / 36px`); apply `font-mono tabular-nums` to all timers, tokens, costs, percentages, and counts.
- **Container queries**: inside resizable panels (`WorkspaceRail`), prefer `@container/rail` utilities over window media queries.
- **Interactive completeness**: every button/input/row needs `hover`, `focus-visible`, `active`, `disabled`; data views need `loading`, `error`, `empty`.
- **Motion & Tailwind v4**: use `--ease-out` / `--ease-in-out` / `--ease-drawer` and `--dur-press` / `--dur-fast` / `--dur-base` / `--dur-panel` (never `transition: all`, never `scale(0)` starts). Pair every `active:scale-*` with `:disabled` exclusion (`disabled:active:scale-100` or `enabled:active:scale-*`) and `motion-reduce:scale-100 motion-reduce:transform-none motion-reduce:transition-none`.
- **Fluid desktop transitions**: use `usePresence(open, exitMs)` for low-frequency drawers/modals (enter 200–240ms, exit 150–160ms with `inert`), keep `position: fixed` overlays outside `.spatial-stage`, keep keyboard overlays (`Ctrl+K`) zero-delay, and use `.parallax-base` / `.parallax-detail` for list-to-detail drill-in.
- **Component ratchet**: keep new/edited components under 650 lines (`check-ui-tokens.js`).

## 3. Interface Engineering Polish Checks

Distilled from `jakubkrehel/skills` (interface craft) and `aiuxplayground.com` (agentic UX):

- **Concentric radius**: when a padded parent and child share an even inset (up to ~24px padding), set `outerRadius = innerRadius + padding`.
- **Scroll containment**: give scrollable dialogs, drawers, menus, and side panels `overscroll-behavior: contain` so scrolling past their end does not move the backdrop.
- **Flex shrink & truncation safety (15-language i18n)**: pair `min-w-0` on text containers (and `minmax(0, 1fr)` on grid tracks) with `shrink-0` on icons, avatars, and icon buttons. Every truncated value needs a way back (tooltip, detail view, or expand). Avoid fixed widths/heights on translated labels.
- **Accessibility & announcements**: use native `<button>`/`<a href>` instead of clickable `<div>`/`<span>`; icon-only buttons need verb-first `aria-label` (action, never glyph name). Keep polite live regions (`role="status"`) mounted before updating text; use `role="alert"` only for urgent untied errors. Do not put `select-none` on readable text roots or disable submit solely to block validation.
- **Optical & theme-switch polish**: icons use `currentColor` (no hardcoded SVG hex fills). Popovers scale from their trigger origin (`popover-enter-tr` / `popover-scale-up`). Theme switches run under `.theme-switching` transition suppression in `theme.ts` so colors do not smear.
- **Dual state machine for agent UI**: render message state (`queued` / `thinking` / `streaming` / `complete` / `error`) and nested tool-call state (`input-streaming` / `running` / `approval-requested` / `output` / `error`) inline and independently. Permission gates must expose exact payload/target args with explicit approve/deny controls.
- **Diff-audit workflow (for major redesigns)**: before rewriting a complex screen, audit current defects against `DESIGN.md` tokens first, then propose 3 distinct structural directions explaining the trade-offs before editing code.

## 4. Motion Physics & Agent-UI Critique

Distilled from `motiondivision/motion`, `flohoeller/affectui` (Clean variant), `pbakaus/impeccable`, and `LottieFiles/motion-design-skill`:

- **Shared spring physics (`app/src/utils/motion.ts`)**: wrap the app root in `<MotionConfig reducedMotion="user"><LazyMotion features={domMax}>`. Use `m.*` with `SPRING_PILL` (`layoutId`) on small static segmented controls, `SPRING_SNAPPY` / `FAST_EXIT` (`AnimatePresence`) on popovers and floating buttons, and `SPRING_SOFT` on disclosures. Never attach `layout` to `@tanstack/react-virtual` rows.
- **Clean agent UI cards**: keep tool rows hairline-flat with a single-line summary (`N tools · Worked for Xs`), a horizontal process-to-answer elapsed divider, compact diffs with line-number gutters and a soft-wrap toggle, and bottom-fade `Expand all N lines` for long outputs.
- **Pre-ship critique pass**: verify visual hierarchy at a glance (no nested border soup), purposeful timing choreography (fast exits ≤ 150ms, zero overshoot flicker), zero dead clicks or truncated labels without recovery, WCAG AA contrast across light/dark themes, and zero motion under `prefers-reduced-motion: reduce`.

## 5. Verification Loop

```bash
cd app
npm run check
npx vite build
npm run audit:ui -- --out /tmp/aether-ui-audit
```

Open and visually inspect the generated PNGs (`01-atelier-light-1440x900.png`, `02-foundry-dark-1440x900.png`, `03-drafting-postdigital-1440x900.png`, `04-atelier-narrow-1024x720.png`). Check alignment, spacing, contrast, wrapping, and zero runtime errors. Fix visual defects before finalizing. Never commit temporary `.png` screenshots to git.
