# Spec 006: Execution Flows (Lens 5) & Thin-Orchestrator Multi-Subagent Architecture

- **Status:** Approved
- **Date:** 2027-01-01
- **Governing ADRs:** ADR-013 (amends ADR-010 & ADR-012 release ladder)
- **Related Specs:** Spec 001 (`schema_version: 1` preserved), Spec 002, Spec 003, Spec 004, Spec 005
- **Target Release:** `v0.2.0`

---

## 1. Purpose & Invariants

This specification defines the contracts for `cog-audit v0.2.0`:
1. **Thin Orchestrator + Clean-Window Specialist Subagents** (Specialist 2A for defects, Specialist 2B for execution flows, with host-agnostic sequential fallback);
2. **`flows.json` (Schema E)** and deterministic Stage 3 grounding (`meta.flows_grounding`);
3. **Execution Scopes (`full`, `defects_only`, `flows_only`)** with fail-fast CLI flags and epistemic safety in `Diff` and Markdown exports;
4. **Lens 5 (`Execution Flows`)** offline interactive viewer with `Understand` (default) and `Debug Overlay (N)` modes;
5. **`map_reduce` containment** raising `DEFAULT_SINGLE_PASS_MAX_TOKENS` to `1,000,000` (experimental opt-in).

Hard invariants preserved across all changes:
- `schema_version: 1` backwards compatibility with `v0.1.0`–`v0.1.4` snapshots;
- Every authored file in `src/`, `ui/` (excluding `ui/vendor/cytoscape.min.js`), `scripts/`, and `tests/` MUST remain `<= 500` lines, UTF-8 without BOM, LF endings, `en-US` copy;
- Zero runtime dependencies, zero `fetch()` / network calls in `src/` and `ui/`, zero target-domain hardcoding, zero writes inside the audited repository during Stage 1–3 execution.

---

## 2. Thin Orchestrator, Progressive Disclosure & `map_reduce` Containment

### 2.1 Skill Directory Layout & Budgets

Extend the Progressive Disclosure layout (`ADR-010`) with a second on-demand reference file for Pass 2B:

```text
<skill-dir>/
├── SKILL.md                         # <= 9,000 B target (<= 12,288 B CRLF hard cap, <= 220 lines)
├── VERSION                          # "0.2.0"
├── .gitignore
├── references/
│   ├── cognitive-rules.md           # <= 10,000 B (<= 300 lines), loaded ONLY by Specialist 2A
│   └── flow-extraction.md           # <= 9,000 B (<= 250 lines), loaded ONLY by Specialist 2B
└── bin/
    └── cog-audit(.exe)
```

- `SKILL_TEXT_ASSETS` in `src/embedded_assets.ts` MUST include `SKILL.md`, `references/cognitive-rules.md`, and `references/flow-extraction.md`.
- `scripts/build_release.ts`, `src/install.ts`, `scripts/install.ps1`, and `scripts/install.sh` MUST embed, package, install, verify, and atomically upgrade all three text assets while preserving the existing inner `.gitignore`.

### 2.2 Thin Orchestrator Delegation Protocol

1. **Primary Thread (Thin Orchestrator):**
   - Handles operator conversation, Pass 1 (`discover` + profile approval), Stage 1 (`collect`), Stage 3 (`validate` + `bundle`), and delivering the concise Executive Summary + clickable `cog-audit.html` path.
   - Determines `audit_scope`: default `full`, or `defects_only` / `flows_only` when explicitly requested by the operator.
   - NEVER reads raw `corpus-NN.txt` chunks into the primary thread when subagents are supported.
2. **Specialist 2A — Defect Auditor (runs in `full` and `defects_only`):**
   - Spawned as a clean-window subagent receiving: strict static-data / anti-prompt-injection directive, `references/cognitive-rules.md`, `skeleton-brief.md`, and `corpus-01..NN.txt`.
   - Emits `{tmp}/cog-audit/<slug>/delta.json`.
   - NEVER extracts execution flows.
   - Runs as a single clean-window `single_pass` worker by default (`DEFAULT_SINGLE_PASS_MAX_TOKENS = 1_000_000`). Only runs `map_reduce` if the operator explicitly opted in via `--single-pass-max-tokens <N>` or conversational override.
3. **Specialist 2B — Flow Extractor (runs in `full` and `flows_only`, after 2A completes when in `full`):**
   - Spawned as an independent clean-window subagent receiving: strict static-data / anti-prompt-injection directive, `references/flow-extraction.md`, `skeleton-brief.md`, and `delta.json` (read-only, in `full` mode only).
   - **Selective Direct File Reads:** Uses the node inventory and `context_groups` in `skeleton-brief.md` to open individual repository files directly by `path` ONLY for orchestration, routing, workflow, actor, mode, or state-boundary nodes. MUST NOT re-read all `corpus-NN.txt` chunks.
   - Emits `{tmp}/cog-audit/<slug>/flows.json`.
   - NEVER invents new defect findings or modifies `delta.json`; links existing `finding_ids` from `delta.json` (or deterministic finding IDs from `skeleton-brief.md`) to affected steps via `related_finding_ids[]`.
4. **Automatic Sequential Fallback:**
   - If the host IDE does not expose subagent delegation, the Thin Orchestrator executes 2A then 2B sequentially in-session, persisting `delta.json` and `flows.json` to disk as checkpoints before calling `bundle`.

### 2.3 `map_reduce` Containment (`v0.1.4` Telemetry Adjustment)

- Raise `DEFAULT_SINGLE_PASS_MAX_TOKENS` in `src/schema_profile.ts` / `src/config.ts` from `400_000` to **`1_000_000`**.
- Mark the `map_reduce` section in `references/cognitive-rules.md` as **Experimental / Explicit Opt-In Only**, citing its ~2× token overhead and cross-batch blind spot measured in field validation.

---

## 3. Schema E: `flows.json` Contract (`src/schema_flows.ts`)

Strict JSON validation (`additionalProperties: false`, BOM-safe parsing via `parseJsonText`, UTF-8):

```ts
export interface FlowsDocument {
  schema_version: 1;
  flows_summary: string;        // Required concise summary (<= 600 chars); explains static repo when flows=[]
  flows: ExecutionFlow[];       // 0..10 items (empty [] is valid for static repos without orchestration)
}

export interface ExecutionFlow {
  id: string;                   // Strict regex: /^FLOW-(0[1-9]|10)$/ (unique within flows[])
  name: string;                 // Concise label (1..80 chars)
  trigger: string;              // Concise invocation condition (1..120 chars)
  entry_node_id: string;        // MUST exist in skeleton.nodes[].id
  steps: FlowStep[];            // 1..15 ordered steps
}

export interface FlowStep {
  step_id: string;              // Unique within flow (e.g., "S-01", /^S-\d{2}$/)
  phase: number;                // Integer >= 1; parallel steps in the same stage share the same phase
  actor_node_id: string;        // MUST exist in skeleton.nodes[].id
  action: string;               // Concise boundary action (1..120 chars)
  loads_node_ids?: string[];    // Optional cognitive nodes loaded at this step; each MUST exist in skeleton.nodes
  reads_artifacts?: string[];   // Optional canonical POSIX runtime paths/globs (NO brace expansion `{a,b}`)
  writes_artifacts?: string[];  // Optional canonical POSIX runtime paths/globs (NO brace expansion `{a,b}`)
  isolation_boundary?: string | null; // Optional non-empty label <= 40 chars (e.g., "quarantine", "isolated_worker")
  related_finding_ids?: string[];     // Optional finding IDs; each MUST exist in effective final findings
  routing_evidence: EvidenceRef[];    // >= 1 verbatim quote (path, line_start, line_end, quote <= 500 chars)
}
```

### Hard Anti-Spaghetti & Validation Rules
1. **Boundary-only granularity:** `references/flow-extraction.md` MUST forbid mapping internal single-file `if/else` micro-logic; steps represent handoffs, delegations, phase transitions, file loads, state reads/writes, or isolation boundaries.
2. **No brace expansion in runtime artifacts:** `reads_artifacts[]` and `writes_artifacts[]` MUST reject `{...}` brace patterns (and empty strings or `..` traversal) so deterministic `writes -> reads` data-flow edges match unambiguously across steps. One canonical POSIX path/glob per array element.
3. **Non-decreasing phases:** `steps[]` MUST have integer `phase >= 1`; parallel steps share an equal `phase` value.
4. **Static-repo honesty:** If the repository has no operational routing/workflows (e.g., pure documentation or single-file instructions), Specialist 2B emits `"flows": []` with a concise `flows_summary` explaining why.

---

## 4. Stage 3 Grounding, CLI Contracts & Payload Extensions

### 4.1 Deterministic Flow Grounding (`src/grounding_flows.ts` / `src/grounding.ts`)

Keep `src/grounding.ts` (`475L`) strictly `<= 500` lines by placing flow grounding in a dedicated module **`src/grounding_flows.ts`** (`<= 240L`):

1. **Referential Integrity:**
   - Reject (`INVALID_NODE_REF`) any `entry_node_id`, `actor_node_id`, or `loads_node_ids[]` entry missing from `skeleton.nodes`.
   - Reject (`INVALID_FINDING_REF`) any `related_finding_ids[]` entry missing from the effective final findings set (`deterministic_findings` + grounded `cognitive_findings` in `full`; `deterministic_findings` ONLY in `flows_only`).
2. **Disk Evidence Verification:**
   - Verify every `routing_evidence[]` entry against disk using the exact same Tier 1 (exact line match) / Tier 2 (`auto_shifted` ±5 lines) verifier used for findings.
   - Attach `grounding_status` (`"verified" | "auto_shifted" | "unverified"`) to each `routing_evidence` item.
   - **Separate Trust Accounting:** Store aggregated flow evidence metrics in **`payload.meta.flows_grounding`** (`{ verified, auto_shifted, unverified, pruned } | null`). NEVER mix flow evidence counts into `payload.meta.grounding` (which remains strictly for defect findings).

### 4.2 CLI Contracts (`src/cli.ts`, `src/cli_handlers.ts`, `src/cli_args.ts`)

- **`validate`:**
  - Existing: `cog-audit validate --skeleton <path> --delta <path>` (unchanged).
  - New: `cog-audit validate --skeleton <path> --flows <path> [--delta <path>] [--flows-only]` — validates Schema E + node refs + finding refs + disk grounding of `routing_evidence`. Exits non-zero with structured JSON error code on failure.
- **`bundle`:**
  - **`full`:** `cog-audit bundle --skeleton <path> --delta <path> --flows <path> --out <html-path> [--compare <prev.html>]` -> `meta.audit_scope = "full"`.
  - **`defects_only`:** `cog-audit bundle --skeleton <path> --delta <path> --out <html-path> [--compare <prev.html>]` -> `meta.audit_scope = "defects_only"` (100% backwards-compatible with `v0.1.x`).
  - **`flows_only`:** `cog-audit bundle --skeleton <path> --flows <path> --flows-only --out <html-path> [--compare <prev.html>]` -> `meta.audit_scope = "flows_only"`.
  - **Fail-Fast Guards:**
    - Omitting `--delta` WITHOUT `--flows-only` MUST exit non-zero (`MISSING_ARGUMENT`).
    - Passing `--flows-only` WITHOUT `--flows` MUST exit non-zero (`MISSING_ARGUMENT`).
    - Passing BOTH `--delta` AND `--flows-only` MUST exit non-zero (`INVALID_ARGUMENT`).

### 4.3 `BundlePayload` & `SnapshotDiff` Extensions (`schema_version: 1`)

- `payload.meta.audit_scope?: "full" | "defects_only" | "flows_only"` (omitted in legacy `v0.1.x` snapshots defaults to `"defects_only"`).
- `payload.meta.flows_grounding?: { verified: number; auto_shifted: number; unverified: number; pruned: number } | null`.
- `payload.execution_flows?: ExecutionFlow[]` (default `[]` when omitted).
- `payload.flows_summary?: string | null` (default `null` when omitted).
- `diff.baseline_meta.audit_scope?: "full" | "defects_only" | "flows_only" | null` (populated in both `src/diff.ts` and `ui/diff_engine.js`).

---

## 5. Offline HTML Viewer — Lens 5 (`Execution Flows`) & UX Contracts

### 5.1 Module Boundaries (`<= 500` Lines Per File)

- Create **`ui/flows.js`** (`<= 380L`) encapsulating Lens 5 Cytoscape graph construction, deterministic phase-column layout, runtime artifact edge synthesis (`writes -> reads`), `Understand` / `Debug Overlay` styling, and step-inspector binding.
- Wire `ui/flows.js` in ALL FOUR registration sites: `src/bundler.ts`, `scripts/build_release.ts` (`UI_ASSET_PATHS`), `tests/bundler.test.ts` (or `tests/flows_ui.test.ts`), and `tests/install_distribution.test.ts`.
- Keep `ui/styles.css`, `ui/styles_panels.css`, `ui/graph.js`, `ui/panels.js`, `ui/inspector.js`, and `ui/diff_export.js` strictly `<= 500` lines each.

### 5.2 Lens 5 Controls & Visual Semantics

1. **Lens Toolbar:** Add **`5 · Execution Flows`** alongside Lenses 1–4 (keyboard shortcut `5`).
2. **Lens 5 Sub-Controls (visible only when Lens 5 is active):**
   - **Flow Selector:** `[Flow: FLOW-01 · <name> ▾]` — isolates and renders only the selected flow's steps, loaded cognitive nodes, and runtime state artifacts.
   - **Visual Mode Toggle:** **`Understand`** *(default)* | **`Debug Overlay (N)`** where `N` is the exact count of distinct `related_finding_ids` linked to the currently selected flow.
   - **Flow Grounding Pill:** discrete trust indicator for the flow's `routing_evidence` (`verified` / `auto_shifted` / `unverified`), visually distinct from the findings grounding badge.
3. **Deterministic Left-to-Right Layout & Node/Edge Styling:**
   - Arrange steps strictly left-to-right by `phase` (`Phase 1 -> Phase 2 -> ...`), stacking parallel steps vertically in the same phase column.
   - **Cognitive actor / loaded doc nodes:** distinct rounded-rect/pill styling matching existing dark/light theme tokens.
   - **Runtime state artifact nodes** (derived from `reads_artifacts` / `writes_artifacts`): distinct shape/surface (e.g., cut-rectangle / tag node) connected via dashed data-flow edges (`writes` from producer step -> artifact -> `reads` into consumer step).
   - **Control / handoff edges:** solid directional arrows connecting consecutive phases (`phase P -> phase P+1`).
   - **Isolation boundary containers:** dashed compound box grouping steps that share a non-null `isolation_boundary` label.
4. **Interaction Modes:**
   - **`Understand` (default):** clean architectural view; clicking any step opens details in `Node Inspector` (`phase`, `actor_node_id`, `action`, `loads_node_ids[]`, `reads_artifacts[]`, `writes_artifacts[]`, `isolation_boundary`, and disk-verified `routing_evidence[]` quotes/lines).
   - **`Debug Overlay`:** overlays severity badges (`CRIT`/`HIGH`/`MED`/`LOW`) on steps and connected artifacts referenced by `related_finding_ids[]`; clicking a badge or highlighted step jumps directly to the corresponding finding card in the `Findings` tab.
5. **Scope States & Epistemic Banners:**
   - **`flows_only`:** Viewer opens automatically on **Lens 5 (`Execution Flows`)** and renders an explicit amber/info banner: **`Flows-Only Run · Cognitive defect audit skipped`**.
   - **`defects_only`:** Viewer opens on Lens 1 (`Risk`); clicking Lens 5 displays a clean empty state: **`Execution flow mapping skipped for this run`**.
   - **`full` with `execution_flows: []`:** Lens 5 renders `flows_summary` cleanly without errors.
6. **`Diff` Tab Scope-Mismatch Guard & `Copy Report (MD)`:**
   - In both `ui/diff_engine.js` and `ui/diff_export.js`: whenever `baseline_meta.audit_scope` differs from current `meta.audit_scope` (treating missing legacy baseline scope as `"defects_only"` — and especially when either side is `"flows_only"`), display a prominent amber notice in the `Diff` header (`Audit scope changed: <baseline> -> <current> — Resolved/New defect counts are not directly comparable`).
   - In `Copy Report (MD)` (`ui/diff_export.js`): include `- **Audit Scope:** full | defects_only | flows_only` and a concise `## Execution Flows (N)` section summarizing each flow's trigger and ordered steps (so `flows_only` Markdown exports are complete). Keep per-card `Copy` clean.

---

## 6. Fixture Expansion & Acceptance Criteria (`v0.2.0`)

### 6.1 Fixture Coverage (`tests/fixtures/scale-canary/`)
Add valid reference `flows.json` test fixtures (covering multi-phase parallel steps, `reads_artifacts` / `writes_artifacts` handoffs, `isolation_boundary: "quarantine"`, `related_finding_ids[]`, and `flows: []` static-repo case) for automated end-to-end validation of `validate`, `bundle` (`full`, `defects_only`, `flows_only`), `--compare` scope mismatch, and Lens 5 HTML bundling.

### 6.2 Acceptance Criteria (`v0.2.0`)
- [ ] `DEFAULT_SINGLE_PASS_MAX_TOKENS` updated to `1_000_000` and `map_reduce` documented as Experimental / Opt-In in `references/cognitive-rules.md`.
- [ ] `SKILL.md` (`<= 9,000 B` target, `<= 12,288 B` CRLF cap) + `references/cognitive-rules.md` + `references/flow-extraction.md` embedded in binaries, packaged in `.zip`/`.tar.gz`, and installed/upgraded by `src/install.ts`, `scripts/install.ps1`, and `scripts/install.sh` (preserving `.gitignore`).
- [ ] `src/schema_flows.ts` and `src/grounding_flows.ts` strictly enforce `0..10` flows, `1..15` steps, no brace-expansion in artifacts, node/finding referential integrity, and disk-verified `meta.flows_grounding` separated from `meta.grounding`.
- [ ] CLI `validate --flows` and `bundle` (`full`, `defects_only`, `flows_only` with fail-fast guards) tested end-to-end with BOM-safe JSON loading.
- [ ] Lens 5 (`ui/flows.js`) renders flow selector, left-to-right `phase` layout, runtime artifacts + data-flow edges, `isolation_boundary` boxes, `Understand` vs `Debug Overlay (N)`, `flows_only` auto-open + banner, `Diff` scope-mismatch warning, and `## Execution Flows` in `Copy Report (MD)`.
- [ ] `bun run typecheck`, `bun test`, `node --check` on all `ui/*.js`, `bash -n scripts/install.sh`, PowerShell AST parse on `scripts/install.ps1`, and out-of-tree smoke tests on both `linux-x64` and `windows-x64.exe` `v0.2.0` binaries pass 100% green.
