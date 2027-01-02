# Spec 003: Offline Single-File HTML Viewer (`cog-audit.html`) & Modular UI Architecture

- **Spec ID:** `003`
- **Status:** Implemented (updated for `v0.2.0` Lens 5)
- **Target Version:** `v0.2.0`
- **Date:** 2027-01-01
- **Related ADRs:** ADR-006, ADR-007, ADR-008, ADR-013
- **Depends On:** [Spec 001](001-core-pipeline-and-schemas.md), [Spec 006](006-execution-flows-and-multi-subagent-orchestration.md)

---

## 1. Purpose & Core Constraints

This specification defines the complete user experience, visual grammar, interactive synchronization, offline exporters, and modular front-end code architecture for **`cog-audit.html`**—the single-file deliverable produced by Stage 3 (`src/bundler.ts`).

### Non-Negotiable Constraints
1. **100% Offline & `file://` Native:** Opening `cog-audit.html` directly from disk via `file://` in Chromium, Firefox, Edge, or Safari MUST work with zero local HTTP server, zero external `<script>`/`<link>` tags, zero web fonts (system UI + monospace stacks only), and zero network requests.
2. **Modular Authored Source (`<= 500L` per file):** Front-end assets live cleanly separated under `ui/` and are inlined by `src/bundler.ts`:
   - `ui/template.html` (`<= 500` lines) — Semantic layout shell, `<meta name="generator" content="cog-audit vX.Y.Z">`, and embedded `<script id="cog-audit-data" type="application/json">` mount.
   - `ui/styles.css` (`<= 320` lines, split in `v0.1.3`) — Design tokens (Dark default + Light theme), reset, topbar, lens toolbar, graph canvas, banners, badges, and responsive rules.
   - `ui/styles_panels.css` (`<= 320` lines, added in `v0.1.3`) — Right-panel tabs, executive summary, KPIs, finding cards, copy buttons, inspector, inventory, diff tab, modals, and tooltips.
   - `ui/tooltip.js` (`<= 280` lines) — Viewport-clamped floating hover tooltips (including Lens 5 step/artifact tooltips) and inline node/group/edge legend explanations.
   - `ui/layouts.js` (`<= 500` lines, added in `v0.1.1`) — Dedicated deterministic graph layout engines (Lens 2 non-overlapping partitioned compound grid, Lens 4 concentric/radial-by-depth from anchors, and helper geometry).
   - `ui/graph.js` (`<= 500` lines) — Cytoscape initialization, 4 visual lenses, compound clusters, search, layout dispatch, Blast Radius, PNG export, and Lens 5 handoff.
   - `ui/flows.js` (`<= 440` lines, added in `v0.2.0`) — Dedicated Lens 5 (`5 · Execution Flows`) viewer rendered in `#cy-flows` (isolating Lenses 1–4 state), deterministic phase-column layout, runtime state artifacts, `isolation_boundary` boxes, `Understand` / `Debug Overlay (N)` modes, step inspector renderer, and flow Markdown formatter.
   - `ui/inspector.js` (`<= 240` lines, extracted from `ui/panels.js` in `v0.1.3`) — Node Inspector (delegating flow step/artifact views to `C.flows.renderStepInspector`) and Budgets & Inventory tab renderers.
   - `ui/panels.js` (`<= 360` lines) — Header identity/KPI rendering, `audit_scope` startup & banner, Findings report (with per-card `Copy`), bidirectional sync, `localStorage` triage, and app bootstrap.
   - `ui/diff_engine.js` (`<= 240` lines, added in `v0.1.2`) — Client-side HTML payload extraction (`DOMParser`), deterministic snapshot diff (including `baseline_meta.cog_audit_version` and `baseline_meta.audit_scope`), and 1-to-N `likely_ongoing` pairing heuristic (100% parity with `src/diff.ts` + `src/diff_matching.ts`).
   - `ui/diff_export.js` (`<= 500` lines) — Diff panel renderer (with auditor version & scope-mismatch notices), client-side `Compare HTML...` (`FileReader`), full-report (including `Audit Scope` and `## Execution Flows (N)`) & single-finding Markdown and JSON exporters.
   - `ui/vendor/cytoscape.min.js` — Vendored Cytoscape.js library (sole exception to the 500-line rule).
3. **`en-US` UI Chrome:** Every header, tab label, lens name, button, tooltip, badge, empty state, and column heading MUST be strictly `en-US`. Finding prose renders as provided in `payload.findings[]` (honoring `report_lang`), and quotes render verbatim.
4. **Safe Embedded Payload:** JSON inside `<script id="cog-audit-data" type="application/json">` MUST escape `<` as `\u003c` and MUST NOT leak host-absolute paths.

---

## 2. Page Layout & Theme System

```text
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ HEADER: [cog-audit] Profile • branch@commit • timestamp • lang  [Theme] [Actions...] │
│ KPI STRIP: [Crit N][High N][Med N][Low N] | [Det N · Cog N] | [Grounding Trust Badge]│
├──────────────────────────────────────────────┬───────────────────────────────────────┤
│ CANVAS TOOLBAR:                              │ PANEL TABS:                           │
│ Lenses: [1·Risk*][2·Iso][3·Budget][4·Topo][5·Flows] [Search (/)] [Layout ▾] [Fit]    │
│ [Search (/)] [Layout ▾] [Fit] [Blast Radius] ├───────────────────────────────────────┤
│                                              │                                       │
│            Interactive Cytoscape             │        Synchronized Side Panel        │
│             Cognitive Graph                  │     (Scrollable Cards / Tables)       │
│                                              │                                       │
│   [Floating Legend Toggle] [Zoom + / -]      │                                       │
└──────────────────────────────────────────────┴───────────────────────────────────────┘
                         ▲ Draggable Resizable Split-Pane Divider
```

### Theme Tokens (`ui/styles.css`)
- **Default Theme:** Dark (`data-theme="dark"`) — slate/charcoal canvas background (`#0f172a` / `#111827`), elevated panels (`#1e293b`), crisp borders (`#334155`), high-contrast text (`#f1f5f9` / `#94a3b8`).
- **Light Theme:** Toggleable via header button (`data-theme="light"`, persisted in `localStorage` under `cog-audit:theme`) — clean white/slate palette suitable for screenshots, RFCs, and PDF printing.
- **Semantic Status Palette (consistent across Dark/Light with accessible contrast):**
  - `critical`: `#ef4444` (crimson)
  - `high`: `#f97316` (orange-red)
  - `medium`: `#eab308` / `#d97706` (amber)
  - `low`: `#38bdf8` / `#0284c7` (sky blue)
  - `ok` / `verified` / `resolved`: `#22c55e` / `#16a34a` (emerald)
  - `drift` (purple): `#a855f7`
- **Resizable Split Pane:** Default width `60%` graph canvas / `40%` side panel (min `320px` each), adjustable via mouse drag on the vertical divider, calling `cy.resize()` smoothly on release.

---

## 3. Executive Header & Grounding Trust Strip

### Row 1 — Identity & Actions
- **Left:** `cog-audit` wordmark, discrete muted engine version chip (`#meta-engine-version`, e.g., `v0.1.3`, `11px` monospace without loud accent styling so it never visually competes with the audited repository's Git badge; paired with `<meta name="generator" content="cog-audit vX.Y.Z">` in HTML `<head>`), case-preserving repository title (`#meta-profile`, resolved by precedence `meta.display_name || meta.repo_name || meta.profile_name`, with `title` tooltip `Profile slug: <profile_name>` when it differs from the displayed title; HTML `<title>` uses `cog-audit — <DisplayRepoName>`), **prominent Git ref / tag badge (`v1.2.0`)** (`#meta-branch-commit` at `13px`, semibold, high-contrast pill showing `branch@commit_ref` or `@commit_ref` when detached, plus a dedicated accent `#meta-git-tag` pill when `meta.git_tag` is non-null; full branch, SHA, tag, and `meta.commit_subject` in `title` hover tooltip), formatted `generated_at`, and `report_lang` pill. Legacy `v0.1.0`–`v0.1.2` HTML snapshots lacking `repo_name`, `display_name`, or `cog_audit_version` fall back cleanly.
- **Right (Quick Actions):**
  1. **`Compare HTML...`** — Triggers hidden `<input type="file" accept=".html,text/html">` to load any previous `cog-audit.html` offline via `FileReader` and immediately compute/render the `Diff` tab without re-running the CLI.
  2. **`Copy Report (MD)`** — Copies clean Markdown executive report (respecting `localStorage` triage).
  3. **`Download JSON`** — Downloads the embedded snapshot JSON (`<profile_slug>-<commit>.json`).
  4. **`Export PNG`** — Exports the current Cytoscape lens view as `<profile_slug>-<lens>.png`.
  5. **`Dark / Light`** — Theme toggle button.

### Row 2 — Interactive Health KPI Strip
- **Clickable Severity Pills:** `Critical (N)`, `High (N)`, `Medium (N)`, `Low (N)`. Clicking any pill switches to the `Findings` tab and toggles filtering by that severity (active ring indicator; click again to clear).
- **Origin Breakdown Pills:** `Deterministic (N)` and `Cognitive (N)` — clickable origin filters.
- **Grounding Trust Badge:** Computed directly from `meta.grounding_summary`:
  - **Green (`100% Grounded`):** `unverified === 0 && auto_shifted === 0`.
  - **Amber (`Grounded · N Auto-shifted`):** `unverified === 0 && auto_shifted > 0`.
  - **Red (`N Unverified Evidence`):** `unverified > 0`.
  - Hovering or clicking opens a compact breakdown popover: `Verified: X | Auto-shifted: Y | Unverified: Z | Pruned Virtual Nodes: W`.
- **Active Diff Pill (when `--compare` or `Compare HTML...` is loaded):** Shows `+N New · ~L Likely Ongoing · ✓R Resolved · =P Persistent` (omitting `~L` when `0` if desired, or compact summary); clicking jumps directly to the `Diff` tab.

---

## 4. Left Canvas — 4 Visual Lenses & Graph Grammar (`ui/graph.js`)

### 4.1 The 4 One-Click Lenses

| Lens | Default? | Visible Nodes | Visible Edges | Primary Layout |
| :--- | :---: | :--- | :--- | :--- |
| **1 · Risk** | **YES** | Only nodes with `health != "ok"` + anchored `gap_virtual` / `state_artifact` nodes + endpoints of risk edges; default filter includes **semantic risks + `high`/`critical` deterministic findings only**, with an opt-in checkbox toggle (`Include low/medium deterministic`) | Only `origin === "semantic"` risk edges (`contradicts`, `overlaps`, `drifts_from`, `missing_coverage`, `quarantined_from`, `writes_conflict`) | `cose` / `breadthfirst` (compact) |
| **2 · Isolation & Context** | No | All concrete nodes in `context_groups` wrapped inside **Cytoscape Compound Parent Boxes** (`CO-LOADED` solid blue-border container vs. `MUTUALLY EXCLUSIVE` dashed slate container; hover tooltip surfaces `anchor_inheritance`: `inherited` / `isolated` when explicitly set) + involved `state_artifact` nodes | `quarantined_from`, `overlaps`, `writes_conflict`, `contradicts` | Non-overlapping partitioned compound grid (`ui/layouts.js`) |
| **3 · Budget Heatmap** | No | All concrete nodes; node size scaled linearly between `28px` and `68px` by `bytes_crlf`; fill color mapped by `budget.utilization_pct` (`<70%` green, `70–84%` sky, `85–100%` amber, `>100%` crimson). When no budget rules are configured, render a clean fallback banner and apply a raw-size (`bytes_crlf`) shading ramp | Background edges **hidden by default**; show incident neighborhood edges only on hover/select | `concentric` (sorted by utilization/bytes) |
| **4 · Full Topology** | No | All concrete and virtual nodes (filterable by hop depth from anchors: `All | Depth 1 | Depth 2 | Depth 3`) | All `structural` + `semantic` edges (with individual edge-type toggle chips); muted (`opacity <= 0.12`) until hover/select | Concentric/radial-by-depth from anchors (`ui/layouts.js`) |

- **Zero-Risk Empty State (Lens 1):** If a repository has `0` risk nodes/edges, render a clean centered overlay inside the canvas: *"No cognitive risk edges detected in this snapshot."* with quick buttons to switch to **Full Topology** or **Budget Heatmap**.

### 4.2 Visual Encoding Grammar (Accessible Without Memorization)

**Node Shapes & Badges (Type Encoding):**
- `architecture_rule` → **Hexagon** (bold border if `is_anchor: true`)
- `persona` → **Round-Rectangle**
- `skill` → **Round-Tag** (or pill rectangle)
- `playbook` / `workflow` → **Cut-Rectangle**
- `spec` → **Rectangle** (displays `[RO]` / lock glyph in label or corner badge whenever `read_only: true`)
- `tool_dep` → **Octagon**
- `state_artifact` → **Diamond**
- `gap_virtual` → **Round-Rectangle with Dashed Crimson Border**
- `doc` → **Ellipse**

**Edge Styles (Relation Encoding):**
- `contradicts` → Solid crimson (`#ef4444`), width `3px`, triangle arrow
- `writes_conflict` → Double/thick dark-red (`#dc2626`), width `3.5px`, triangle arrow
- `quarantined_from` → Dashed orange (`#f97316`), width `2.5px`, tee/bar target arrow
- `overlaps` → Solid amber (`#eab308`), width `2.5px`, bidirectional arrows
- `drifts_from` → Dotted purple (`#a855f7`), width `2.5px`, triangle arrow
- `missing_coverage` → Dotted crimson (`#ef4444`), width `2.5px`, hollow arrow
- `depends_on` / `triggers` / `references` → Thin muted slate (`#64748b`), width `1.2px`, low opacity (`0.45`)

A compact collapsible **Legend** sits in the bottom-left corner of the canvas.

### 4.3 Interactive Canvas Controls
- **Quick Search (`/` or `Ctrl+K`):** Input box filtering nodes by `label`, `path`, or `id`; pressing `Enter` selects the top match, pans/zooms smoothly to it, and opens `Node Inspector`.
- **Layout Switcher:** `Hierarchical DAG` (`breadthfirst`), `Concentric` (`concentric`), `Clustered` (`cose`).
- **Blast Radius Mode:** Whenever a node is selected, a floating action bar appears at the bottom-center of the canvas: `Blast Radius: [1-hop] [2-hop] [All] [Reset (Esc)]`. Activating dims all nodes/edges outside the selected node's directed + undirected neighborhood (`opacity: 0.12`) and highlights upstream (`incomers`) and downstream (`outgoers`) impact cleanly.
- **Keyboard Shortcuts:** `/` or `Ctrl+K` focuses search; `Esc` clears active selection, Blast Radius isolation, and open popovers; `1`–`5` switches lenses (when not typing in an input).

### 4.4 Lens 5 (`5 · Execution Flows`) & `audit_scope` UX (`ui/flows.js`, `v0.2.0`)
- **Dedicated Canvas (`#cy-flows`):** Renders in a separate Cytoscape container alongside `#cy` (shown exclusively when Lens 5 is active while `#cy` is hidden) so Lenses 1–4 graph state remains untouched. Zoom/fit controls (`+`, `-`, `Fit`), theme toggle (`Dark`/`Light`), and PNG export forward cleanly to `#cy-flows` when active, with zero custom `wheelSensitivity`.
- **Lens 5 Sub-Toolbar (visible only on Lens 5):**
  1. Flow selector `<select id="flow-selector">` (`FLOW-XX · <name>`);
  2. Mode toggle **`Understand`** *(default)* | **`Debug Overlay (N)`** where `N` is the exact count of distinct `related_finding_ids` across the selected flow;
  3. Discrete `Flow evidence` trust pill reading `meta.flows_grounding` (strictly separate from the findings trust badge driven by `meta.grounding_summary`).
- **Deterministic Layout & Visual Grammar:** Steps arranged left-to-right by sorted unique `phase` columns (parallel steps stacked vertically). Unique runtime state artifacts (`reads_artifacts[]`/`writes_artifacts[]`) sit in a lower lane aligned near producer/consumer phases. Solid arrows connect consecutive phase steps (`P -> P+1`); dashed arrows encode `writes` (`step -> artifact`) and `reads` (`artifact -> step`). Non-null `isolation_boundary` values group steps inside dashed compound container boxes.
- **Modes:** `Understand` opens step/artifact details (including `loads_node_ids[]`, artifacts, boundary, clickable `related_finding_ids[]`, and disk-verified `routing_evidence[]`) in `Node Inspector`. `Debug Overlay` highlights affected steps/connected artifacts with highest-severity badges (`CRIT`/`HIGH`/`MED`/`LOW`) and jumps directly to the linked finding card on click.
- **Scope UX States (`payload.meta.audit_scope || "defects_only"`):**
  - `flows_only`: auto-opens on Lens 5 with `#scope-banner` displaying **`Flows-Only Run · Cognitive defect audit skipped`**.
  - `defects_only` (and legacy `v0.1.x` payloads without `audit_scope`): opens on Lens 1; Lens 5 shows empty state **`Execution flow mapping skipped for this run`**.
  - `full` with `execution_flows: []`: Lens 5 displays `payload.flows_summary` cleanly with zero errors.

---

## 5. Right Panel — 4 Synchronized Tabs (`ui/panels.js`, `ui/inspector.js` & `ui/diff_export.js`)

### Tab 1: `Findings` (Interactive Audit Report)
- **Quick-Focus Pills & Onboarding Hint (`v0.1.1`):** Compact one-click focus pills (`All` / `Cognitive High+` / `Deterministic`) alongside a subtle onboarding hint explaining bidirectional graph-to-finding sync.
- **Filter Bar:** Multi-criteria inline filters for `Severity`, `Category`, `Origin (Deterministic / Cognitive)`, `Grounding (All / Auto-shifted / Unverified)`, `Triage Status`, and (when diff is active) `Diff Status (New / Persistent / Resolved)`. Includes a `Reset Filters` link and match count (`Showing X of Y`).
- **Collapsible Executive Summary Box (`v0.1.1`):** Displays `meta.audit_summary` collapsed to 3–4 lines by default with a `Show full summary` toggle.
- **Finding Card Structure:**
  1. **Header Row:** Severity pill, Category tag, Origin badge (`Deterministic` vs `Cognitive`), Finding ID (`F-001` / `D-001`), optional Diff badge (`NEW` / `PERSISTENT`), Grounding status pill (`Verified` / `Auto-shifted` / `[UNVERIFIED_EVIDENCE]`), and a compact **`Copy` action button (`v0.1.2`)** (`stopPropagation()` so it does not trigger graph zoom) that copies clean Markdown for that single finding with brief `Copied!` confirmation and modal fallback when clipboard access is blocked under `file://`.
  2. **Title & Summary:** Clear prose in `report_lang`.
  3. **Node Chips:** Clickable chips for each `node_id` in `finding.node_ids`. Clicking a chip pans/zooms the graph to that node (auto-switching lens if hidden) and opens `Node Inspector`.
  4. **Read-Only Guardrail Banner (`v0.1.3`):** If `finding.read_only_warning === true`, display an epistemically neutral amber callout: *"Involves read-only synced spec(s) — verify upstream source of truth before editing referencing instruction files or regenerating specs."*
  5. **Collapsible Evidence List (expanded by default for `critical`/`high`):** For each evidence entry:
     - Monospace citation header: `path:Lstart-Lend` (plus `(originally Lx-Ly)` if `auto_shifted`, or `[UNVERIFIED_EVIDENCE]` badge if `unverified`).
     - Verbatim `quote` inside a styled `<pre><code>` block.
  6. **Recommendation Block:** Distinct callout containing `finding.recommendation`.
  7. **Offline Triage Selector:** Compact `<select>` with options `Open`, `Accepted Risk`, `False Positive`, `Fixed`.
     - Persisted in `localStorage` under key `cog-audit:triage:${profile_slug}` as `{ [fingerprint]: { status, updated_at } }` (wrapped in `try/catch` so strict browser `file://` storage policies degrade gracefully in-memory without throwing).
     - Cards marked `False Positive` dim subtly (`opacity: 0.55`) and show a strikethrough badge.
- **Bidirectional Graph Sync:**
  - Clicking anywhere on a Finding card body highlights all its `node_ids` and any incident risk edges in Cytoscape and animates `cy.fit(selection, 60)`.
  - Clicking a risk edge in Cytoscape switches to `Findings`, scrolls to the matching finding card(s), and pulses a highlight border.

### Tab 2: `Node Inspector`
- Automatically activates when a concrete or virtual node is clicked on the canvas or in `Budgets & Inventory`.
- **Metadata Block:** `label`, `id`, `path` (or `Virtual Node` badge + `description`), `type`, `is_anchor`, `read_only` lock badge, `context_groups[]` pills (showing `co_loaded` vs `mutually_exclusive`), and short `sha256` (12 chars).
- **Metrics & Budget Bar (concrete nodes):** `bytes_crlf`, `bytes_lf`, `lines`, `estimated_tokens`, and a horizontal color-coded progress bar showing `budget.utilization_pct` against configured ceilings (or `Exempt` / `No budget rule`).
- **Action Button:** `Isolate Blast Radius (1-hop)` directly from the inspector.
- **Connections:** Clickable `Incoming — Referenced By (N)` and `Outgoing — References (M)` node lists (clicking navigates immediately to that node).
- **Node Findings:** Filtered list of all findings referencing this `node_id`.

### Tab 3: `Budgets & Inventory`
- **Top Insight Strip (3–4 compact summary cards):**
  1. **`Co-loaded Context Groups`:** Lists each `mode === "co_loaded"` group with member count, summed `bytes_crlf`, and summed `estimated_tokens` (exposing real startup window consumption).
  2. **`Orphan Nodes`:** Count + clickable chip list of concrete nodes with `in_degree === 0` (excluding anchors).
  3. **`Read-Only Files`:** Count + clickable chip list of `read_only: true` nodes.
  4. **`Coupling Hotspots`:** Top 5 nodes ranked by `in_degree + out_degree`.
- **Sortable Inventory Table:** Columns: `File` (`path`), `Type`, `Bytes (CRLF)`, `Lines`, `Est. Tokens`, `% Budget`, `In / Out`, `Findings`, `Health`. Clicking any column header toggles ascending/descending sort; clicking any row selects and centers the node in the graph and opens `Node Inspector`.

### Tab 4: `Diff`
- **Empty State (when no baseline is loaded):** Concise explanation + prominent **`Load Previous cog-audit.html...`** button invoking the same offline `FileReader` comparator as the header action.
- **Populated State (from CLI `--compare` OR client-side `Compare HTML...`):**
  - **Comparison Header (`v0.1.2` / `v0.1.3` / `v0.2.0`):** Human-friendly Git labels showing `git_tag (commit_ref)` when tagged (or `branch@commit_ref`) for **Baseline → Current** plus truncated `commit_subject` (`<= 72` chars, full subject in `title` tooltip), degrading cleanly for legacy `v0.1.0`–`v0.1.2` snapshots where `git_tag`, `commit_subject`, or `cog_audit_version` are absent/`null`, alongside `Clear Comparison` (for client-side loads). Whenever `baseline_meta.cog_audit_version` differs from `meta.cog_audit_version`, display a subtle notice line (`Auditor version: v0.1.2 → v0.1.3`, or `legacy → v0.1.3` when baseline omitted it) reminding readers that deltas may reflect auditor upgrades or bugfixes. Whenever `baseline_meta.audit_scope` differs from current `meta.audit_scope` (treating missing legacy scope as `"defects_only"`), display a prominent amber scope-mismatch warning banner: **`Audit scope changed: <baseScope> -> <currScope> — Resolved/New defect counts are not directly comparable.`**
  - **Clickable Summary Filter Pills (`v0.1.2`):** 4 pills — `Resolved (N)` (green) | `Likely Ongoing (N)` (amber/purple) | `New (N)` (red) | `Persistent (N)` (slate). Clicking filters or expands/scrolls cleanly to the corresponding section.
  - **Finding Delta Lists:**
    - `Resolved Findings` (rendered cleanly from baseline metadata so engineers confirm what disappeared);
    - **`Likely Ongoing / Renamed (N)` (`v0.1.2`):** Collapsed-by-default `<details>` block positioned **directly below `Resolved`**, explaining probable carryover under renamed `topic_key` or split cards. Each paired row is compact (1 line, no duplicated evidence walls): `F-007 (prev) · drift → F-002, F-003 (1→2 split · Jaccard 0.67)` plus a severity delta badge when `severity_changed`. Clicking any current finding chip switches to `Findings`, scrolls to that card, and zooms the graph to its nodes;
    - `New Findings` (clickable cards jumping straight to the Finding & Graph);
    - `Persistent Findings` (noting any severity escalation/de-escalation).
  - **Node Metric Deltas Table:** Lists concrete files whose `bytes_crlf` or `lines` changed between snapshots (`+1,240 B` red / `-420 B` green) plus `Nodes Added` and `Nodes Removed`.
  - **Topology Delta Summary:** Lists `Semantic & Structural Edges Added / Removed`.

---

## 6. Offline Exporters & Client-Side Diff Parity (`ui/diff_engine.js` & `ui/diff_export.js`)

### 6.1 Client-Side `Compare HTML...` Parity (`ui/diff_engine.js`)
- Reads the selected `.html` file via `FileReader.readAsText()`.
- Extracts `<script id="cog-audit-data" type="application/json">...</script>` via DOMParser (never `eval()` or `innerHTML` script execution).
- Validates `schema_version === 1`.
- Computes `resolved`, `likely_ongoing`, `new`, `persistent`, `baseline_meta` (including `cog_audit_version`, `audit_scope`, `commit_subject`, and `git_tag`), `node_metric_deltas`, `nodes_added/removed`, and `edges_added/removed` using the **exact same `fingerprint` and 1-to-N `likely_ongoing` matching rules** (Jaccard `>= 0.5`, strict-subset split rule, stopwords) implemented in `src/diff.ts` + `src/diff_matching.ts`, guaranteeing 100% parity between CLI `--compare` and browser-loaded comparisons.

### 6.2 `Copy Report (MD)` Format
Generates a clean Markdown summary ready to paste into Pull Requests, Issues, or RFCs:
- Header: `# Cognitive Architecture Audit — <DisplayRepoName> (<commit_ref>)` (where `<DisplayRepoName>` follows `meta.display_name || meta.repo_name || meta.profile_name`)
- Metadata header includes `- **Auditor:** cog-audit vX.Y.Z` (when `meta.cog_audit_version` is present), `- **Audit Scope:** <auditScope>`, and `- **Flow Evidence:** ...` (when `meta.flows_grounding` is present).
- Appends a concise `## Execution Flows (N)` section (delegated to `C.flows.formatFlowsMarkdown(payload)`) containing `flows_summary` and each flow's ID/name/trigger plus ordered steps (phase, actor, action, artifacts, isolation boundary).
- Executive summary table: Severity counts, Origin split, Grounding Trust status, and Diff summary (if active).
- Triage filter behavior:
  - Findings triaged as **`False Positive`** in `localStorage` are **omitted** from the main findings list (with a 1-line footer count: `*N findings suppressed as False Positive during local triage.*`).
  - Findings triaged as **`Accepted Risk`** or **`Fixed`** include an inline `[Accepted Risk]` / `[Fixed]` tag beside their title.
- Grouped findings (`Critical` → `High` → `Medium` → `Low`) with affected paths, `path:Lstart-Lend` citations, blockquote verbatim quotes, and recommendations.
- **Per-Card Single-Finding Markdown (`v0.1.2` / `v0.1.3`):** Each finding card header `Copy` button copies clean Markdown for that single finding (ID, severity, category, origin, title, triage status if not `Open`, affected nodes, neutral read-only warning if set, summary, verbatim evidence block with paths/lines, and recommendation), reusing the same clipboard + modal `<textarea>` fallback under `file://`. Per-card `Copy` **MUST remain clean** and omit the `cog-audit` engine version.
- **Clipboard Fallback:** Uses `navigator.clipboard.writeText()`. If unavailable under restricted `file://` origins, opens a lightweight built-in modal with a pre-selected `<textarea>` (`Ctrl+C` ready) and a `Download .md` fallback button.

### 6.3 `Download JSON` & `Export PNG`
- **`Download JSON`:** Creates a `Blob` of the embedded payload JSON (attaching a non-destructive `local_triage` map if any triage statuses were set) and triggers browser download as `<profile_slug>-<commit_ref>.json`.
- **`Export PNG`:** Calls `cy.png({ full: true, scale: 2, bg })` using the active theme's canvas background color and downloads `<profile_slug>-<active_lens>.png`.

---

## 7. Bundler Assembly & Acceptance Criteria (`src/bundler.ts`)

### Assembly Rules
- `src/bundler.ts` reads `ui/template.html` and replaces exact deterministic placeholders (`__COG_AUDIT_TITLE__`, `__COG_AUDIT_GENERATOR__`, `/*__COG_AUDIT_CSS__*/`, `/*__COG_AUDIT_CYTOSCAPE__*/`, `/*__COG_AUDIT_JS__*/`, `__COG_AUDIT_JSON__`)—never concatenating arbitrary untrusted HTML. Both `ui/styles.css` + `ui/styles_panels.css` are concatenated into `/*__COG_AUDIT_CSS__*/`, and `ui/inspector.js` + `ui/flows.js` are bundled alongside `ui/panels.js` in `/*__COG_AUDIT_JS__*/`.
- Escape every `<` inside serialized JSON as `\u003c` and `-->` as `--\u003e` inside script blocks.
- Post-bundle self-check in `bundler.ts` asserts:
  1. No unreplaced `/*__COG_AUDIT_*__*/` placeholders remain.
  2. Zero external `http://` or `https://` URLs appear in `<script src=...>` or `<link href=...>`.
  3. `<script id="cog-audit-data" type="application/json">` round-trips cleanly back through `JSON.parse`.

### Acceptance Criteria (Spec 003)
Before Spec 003 moves from `Approved` to `Implemented`:
1. Every authored file in `ui/` (`template.html`, `styles.css`, `styles_panels.css`, `tooltip.js`, `layouts.js`, `graph.js`, `flows.js`, `inspector.js`, `panels.js`, `diff_engine.js`, `diff_export.js`) is **`<= 500` lines**.
2. Bundled `cog-audit.html` opens cleanly via `file://` with **zero console errors** and **zero network requests** in browser DevTools.
3. All 4 lenses render cleanly on a 30–50 node graph (including compound clusters in Lens 2 and Budget Heatmap in Lens 3) without hub-node overlap in default Lens 1 (`Risk`).
4. Bidirectional sync works in both directions (Finding ↔ Graph, Node Inspector ↔ Graph, Inventory Row ↔ Graph).
5. `localStorage` triage persists across page reloads and is honored by `Copy Report (MD)`.
6. Client-side `Compare HTML...` produces identical `Resolved | Likely Ongoing | New | Persistent` counts to CLI `cog-audit bundle --compare`.
