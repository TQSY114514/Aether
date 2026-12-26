---
name: diagram-design
description: Generate self-contained HTML and inline SVG architecture, workflow, sequence, data-flow, and state diagrams with editorial flat styling, typed structure first, and layout validation. Use when visualizing system designs, PR diffs, agent flows, or technical docs.
---

# Diagram Design & Interactive Architecture Skill

Synthesizes deterministic structure-before-geometry (inspired by `tt-a1i/archify`) and flat editorial SVG craftsmanship (inspired by `cathrynlavery/diagram-design`), aligned with Aether's semantic theme tokens.

## 1. Pick the Right Diagram Type

- **Architecture**: services, boundaries, IPC/storage layers, trust zones.
- **Workflow / Pipeline**: multi-step processes, approval gates, CI/CD, agent tool loops.
- **Sequence**: synchronous request/response chains, streaming events, async handoffs.
- **Data-flow**: ingestion, redaction/truncation middleware, persistence, lineage.
- **State / Lifecycle**: message states, tool-call states, retries, terminal outcomes.

Prefer one clear question per diagram. Split dense systems into an overview diagram plus focused drill-down diagrams rather than cramming 30+ nodes into one canvas.

## 2. Structure First (Typed IR Before SVG)

Before writing any `<svg>` coordinates, draft a compact structured spec (JSON or Markdown list) with:
- `nodes`: stable `id`, short `label` (max ~3 words), optional `sublabel`, `group`/`layer`, `role` (`primary` | `neutral` | `gate` | `external` | `error`).
- `edges`: `from`, `to`, short verb `label`, `style` (`solid` | `dashed` | `sync` | `async`).
- `groups`: logical containers/boundaries ordered left-to-right or top-to-bottom.

Verify connectivity, orphans, and label length against the spec before laying out pixels.

## 3. Editorial Visual System (Zero "Mermaid Slop")

Deliver a **single self-contained `.html` file** with embedded `<svg>` and inline CSS (no external CDNs, no build step).

- **Palette discipline**: restrained neutrals plus **one** semantic accent color (plus muted danger/success only when encoding real failure/pass semantics). Default to Aether's theme tokens when embedding in docs or previews:
  - Light (`Atelier`): ground `#F6F2E9`, surface `#FAF7F1`, border `#D8D0C3`, ink `#1F1C18`, muted `#595047`, accent `#8B572A`.
  - Dark (`Foundry`): ground `#141311`, surface `#23201C`, border `#302C26`, ink `#EDE8DF`, secondary label ink `#B1A89B` (use for 12px–14px text; muted `#7E7569` is decorative/borders only), accent `#C79A4B`.
  - Drafting (`postdigital`): ground `#F2F3EE`, surface `#FAFAF7`, border `#BFC5BC`, ink `#171B19`, secondary label ink `#4A524E` (use for 12px–14px text; muted `#6D7570` is decorative/borders only), accent `#B83A24`.
- **Flat depth**: no drop shadows, no neon/purple/indigo gradients, no glossy glass cards. Express hierarchy through border weight (`1px` standard, `1.5px–2px` focus/accent), subtle surface tint steps, typography weight, and generous whitespace.
- **Typography**: clean sans for labels (`12px–14px`), monospace + `tabular-nums` for protocols, ports, latencies, and IDs. Use `<title>` and `<desc>` inside `<svg>` for accessibility.
- **Routing**: orthogonal or clean quadratic connectors on an explicit 8px grid; arrowheads sized proportionally (`6px–8px`); avoid diagonal spaghetti crossing node boxes.
- **No decorative noise**: keep icons minimal (`currentColor` only) and avoid emojis inside technical diagrams.

## 4. Optional Interactive Viewer Affordances

When the user asks for an interactive architecture explainer (single standalone `.html`), include lightweight zero-dependency JS for:
- Light/dark theme toggle (matching the token pairs above).
- Pan & zoom (`wheel` with cursor anchor + `Reset` button).
- Node search/filter and click-to-highlight upstream/downstream edges.
- `prefers-reduced-motion: reduce` respected on all highlight/focus transitions.

## 5. Geometry & Legibility Self-Check

Before finalizing any diagram, inspect the rendered HTML (or SVG coordinates carefully if headless browser is unavailable):
1. **Zero text clipping**: every `<text>` fits inside its `<rect>` with at least `12px` horizontal and `8px` vertical padding.
2. **Zero overlap**: no node boxes overlap; no edge labels sit on top of boxes or other labels (add an opaque ground `<rect>` pill behind labels sitting on lines).
3. **Readable aspect & viewport**: `viewBox` matches content bounds with outer margin (`24px–32px`); `width: 100%; height: auto` scales cleanly at `1024px` and `1440px`.
4. **Honest verification**: report whether you actually opened/screenshotted the rendered HTML or only checked structure/coordinates statically.
