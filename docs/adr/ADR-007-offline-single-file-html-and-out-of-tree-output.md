# ADR-007: Offline Single-File HTML, 4-Lens UI & Out-of-Tree Output

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 003](../../.agents/spec/003-offline-html-viewer-ux.md)

---

## Context

Splitting audit outputs into separate `graph.json`, `AUDIT_REPORT.md`, and `graph.html` files creates friction: engineers must switch between files, lose click-to-focus navigation between findings and graph edges, and risk committing stray files inside the audited repository. Conversely, naive HTML graph dumps suffer from four UX/security failures:

1. **Hub-Node Hairballs:** In real agent repositories, root files (`AGENTS.md`) commonly have `50–100+` outgoing structural edges. Rendering full topology by default obscures actual contradictions and gaps.
2. **External CDN Dependencies:** Loading Cytoscape or fonts from CDNs breaks offline `file://` viewing and violates Zero Data Retention (ZDR) environments.
3. **Underutilized Telemetry:** Stage 1–3 already collect rich data (grounding status, `context_groups` co-loaded budgets, orphan nodes, read-only flags, structural diffs) that a bare graph + flat list leaves invisible.
4. **Cross-Platform Temp Path Bugs:** Writing `"%TEMP%/..."` literally fails on Linux/WSL (creating a literal `%TEMP%` directory inside the Git working tree).

---

## Decision

1. **Single-File Offline Deliverable (`cog-audit.html`):**
   - `cog-audit bundle` outputs **one self-contained HTML file** that opens directly via `file://` in any modern desktop browser with zero local HTTP server, zero CDNs, zero external fonts, and zero outbound requests.
   - All UI assets are authored modularly (`ui/template.html`, `ui/styles.css`, `ui/graph.js`, `ui/panels.js`, `ui/diff_export.js`, each `<= 500` lines) plus a single vendored graph engine (`ui/vendor/cytoscape.min.js`) and inlined deterministically by `src/bundler.ts`.
   - The complete validated merged payload is embedded verbatim inside `<script id="cog-audit-data" type="application/json">...</script>` (safely escaping `</script>` sequences), making the HTML file simultaneously the human viewer, the executive report, and the machine-readable snapshot for future `--compare` runs.
2. **Out-of-Tree Output Resolution:**
   - Default output directory is `{tmp}/cog-audit/<profile_slug>/`, where `{tmp}` is resolved programmatically via `os.tmpdir()` (never shell-specific `%TEMP%`).
   - When running inside WSL, the CLI prints both the Linux path and a browser-ready Windows path (via `wslpath -w` if available) for one-click opening.
   - Generated files MUST NOT be written into the audited repository unless the user explicitly overrides `--out`.
3. **Anti-Hairball 4-Lens Canvas (Dark Theme Default + Light Toggle):**
   - Opens by default on **Lens 1: Risk** (showing only nodes with `health != "ok"`, risk-anchored virtual nodes, and risk edges).
   - One-click lens switcher for **Lens 2: Isolation & Context** (Cytoscape compound clusters for `co_loaded` vs. `mutually_exclusive` groups + `quarantined_from`/`overlaps`/`writes_conflict`), **Lens 3: Budget Heatmap** (nodes sized/colored by `%` of budget ceiling), and **Lens 4: Full Topology** (all structural edges with depth filtering from anchors).
   - Includes quick search (`/` or `Ctrl+K`), layout selector (`Hierarchical DAG`, `Concentric`, `Clustered`), node-level **Blast Radius** isolation (`1-hop` / `2-hop` / `All`), resizable split pane, and native PNG export.
4. **Synchronized 4-Tab Side Panel & Offline Triage:**
   - **Header Strip:** Profile metadata, clickable severity KPIs, Deterministic vs. Cognitive breakdown, **Grounding Trust Badge**, theme toggle, `Copy Report (MD)`, `Download JSON`, `Export Graph (PNG)`, and client-side **`Compare HTML...`** (`FileReader` offline diffing without re-running CLI).
   - **Tabs:** `Findings` (bidirectional graph focus, expandable verbatim evidence, `read_only` guardrails, and offline `localStorage` triage `Open | Accepted Risk | False Positive | Fixed` keyed by `fingerprint` and respected by `Copy Report (MD)`), `Node Inspector` (full file telemetry, budget bar, incoming/outgoing navigation, node findings), `Budgets & Inventory` (sortable inventory + `co_loaded` group total sums + orphans/hotspots summary), and `Diff` (`Resolved | New | Persistent` + byte/token and topology deltas).

---

## Alternatives Considered

- **Emit separate `AUDIT_REPORT.md` + `cog-graph.json` + `index.html`:** Rejected due to file sprawl, loss of bidirectional navigation, and extra friction when sharing or archiving snapshots.
- **Serve a local HTTP web app (`cog-audit serve`):** Rejected because opening a static `file://` HTML file requires zero running processes and remains archivable as a single artifact.
- **Build a custom SVG/Canvas graph engine from scratch:** Rejected because Cytoscape.js provides battle-tested compound nodes (needed for Lens 2), neighborhood traversal (Blast Radius), zoom/pan, and PNG export out of the box.

---

## Consequences

### Positive
- One file delivers visual topology, executive audit report, budget analytics, offline triage, and machine-readable snapshot for future diffs.
- Default Risk View prevents hub-node clutter while keeping full topology one click away.
- Zero Git pollution in audited repositories and 100% offline ZDR compliance.

### Trade-offs & Mitigations
- **Bundled HTML file size (~350–450 KB due to vendored Cytoscape):** Negligible on local disk and vastly preferable to external CDN dependencies.
- **Rich UI complexity could risk monolithic front-end code:** Mitigated by splitting `ui/` into five cohesive authored files (`<= 500L` each) bundled cleanly at build/runtime by `src/bundler.ts`.
