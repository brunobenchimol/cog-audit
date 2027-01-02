# ADR-013: Thin Orchestrator Multi-Subagent Architecture and Execution Flows (Lens 5)

- **Status:** Accepted
- **Date:** 2027-01-01
- **Extends:** ADR-002 (Three-Stage Pipeline), ADR-003 (Offline Single-File HTML Viewer), ADR-007 (Portable Skill Contract), ADR-010 (Token-Gated Scaling and Progressive Disclosure), ADR-012 (Release Sequencing and Deferred SSOT Refactor)

---

## Context

Field validation of `cog-audit` `v0.1.0`–`v0.1.4` confirmed two strategic lessons:

1. **Static topology alone does not explain runtime behavior:** Lenses 1–4 excel at surfacing contradictions, bloat, orphan rules, and blast radius across Markdown instructions, yet operators onboarding onto — or debugging — multi-agent repositories still struggle to trace **how execution actually flows** across phases, actors, handoffs, runtime state artifacts, and isolation boundaries.
2. **Mixing conversation, setup, defect hunting, and flow mapping inside one context window degrades both recall and safety:**
   - Field telemetry in `v0.1.4` proved that `single_pass` paired with `skeleton-brief.md` (`-92%` bytes) and Progressive Disclosure eliminated window compaction on ~116k-token corpora, whereas unconstrained `map_reduce` doubled token consumption while missing cross-batch contradictions.
   - Keeping raw audited repository text inside the primary user conversation thread mixes untrusted repository content with operator dialogue and accelerates context exhaustion.
   - Asking a single cognitive pass to simultaneously hunt subtle defects AND synthesize execution flowcharts dilutes attention and risks lowering defect recall.
3. **Release sequencing advantage:** Building Execution Flows (Lens 5) and the Thin Orchestrator architecture in `v0.2.0` *before* launching `cog-audit-zero-bin` ensures the Zero-Binary edition (`v0.3.0`) inherits all 5 viewer lenses in `viewer-template-{head,tail}.html` and the finalized orchestration protocol on day one without double maintenance.

---

## Decision

### 1. Unified Architecture: Thin Orchestrator + Isolated Clean-Window Specialists

The primary conversation thread operates strictly as a **Thin Orchestrator**, delegating heavy cognitive reading to disposable, clean-window specialist subagents (with deterministic sequential fallback using disk checkpoints whenever the host IDE does not expose subagent delegation):

| Role | Execution Context | Inputs | Outputs in `{tmp}/cog-audit/<slug>/` |
| :--- | :--- | :--- | :--- |
| **Thin Orchestrator** *(UX, Pass 1, Stages 1 & 3)* | **Primary Thread** | Operator dialogue + deterministic CLI (`discover`, `collect`, `validate`, `bundle`) | Approved `.cog-audit.json`, `skeleton-brief.md`, `cog-audit.html` + Executive Summary in chat |
| **Specialist 2A — Defect Auditor** | **Clean Subagent** *(1 `single_pass` worker by default; experimental opt-in `map_reduce` only if explicitly requested)* | `references/cognitive-rules.md` + `skeleton-brief.md` + `corpus-01..NN.txt` | `delta.json` |
| **Specialist 2B — Flow Extractor** | **Clean Subagent** *(runs after 2A closes, in an independent window)* | `references/flow-extraction.md` + `skeleton-brief.md` + `delta.json` *(read-only, if present)* + **selective direct file reads** | `flows.json` |

Key architectural invariants:
- **Prompt-injection containment:** Untrusted audited repository text stays confined inside disposable specialist subagents (2A and 2B) rather than polluting the primary conversation thread. Every specialist prompt MUST embed the full static-data / anti-prompt-injection directive (`ADR-007`).
- **Strict cognitive separation:** Specialist 2A NEVER extracts execution flows (preserving 100% defect recall). Specialist 2B NEVER hunts new defects or mutates `delta.json`; it only extracts macro execution flows and links existing `finding_ids` to the exact steps where they manifest.
- **Selective direct file reads in Pass 2B:** Guided by `skeleton-brief.md`, Specialist 2B opens individual repository files directly by `path` ONLY for nodes that define routing, operating modes, handoffs, actors, or state boundaries — NEVER re-reading all `corpus-NN.txt` chunks. Direct file reads avoid doubling token spend while preserving exact line numbers for disk-verified `routing_evidence`.
- **Host-agnostic fallback (`ADR-007`):** When subagents are unavailable, the exact same 2A → 2B sequence runs in-session using disk-persisted checkpoints (`delta.json` and `flows.json`).

### 2. Containment of `map_reduce` (Based on `v0.1.4` Field Telemetry)

- Raise built-in `DEFAULT_SINGLE_PASS_MAX_TOKENS` from `400,000` to **`1,000,000`** tokens so clean-window Specialist 2A (`single_pass` + `skeleton-brief.md`) is the sole recommended production path.
- Keep `--single-pass-max-tokens <int>` functional in the CLI and schema, but explicitly mark `map_reduce` in `references/cognitive-rules.md` as **Experimental / Explicit Opt-In Only**, documenting its ~2× token overhead and cross-batch blind spots until a verified low-overhead horizontal contract index exists.

### 3. Explicit Execution Scopes (`audit_scope`) and Epistemic Honesty

Support three explicit run scopes via `meta.audit_scope` (backwards-compatible with `schema_version: 1`):

- **`full`** *(default)*: Runs Pass 2A + Pass 2B (`bundle --skeleton ... --delta ... --flows ...`). All 5 lenses active; viewer opens on Lens 1 (`Risk`); Lens 5 exposes `Understand` + `Debug Overlay (N)`.
- **`defects_only`** *(fast audit / skip 2B)*: Runs Pass 2A only (`bundle --skeleton ... --delta ...`, 100% backwards-compatible with `v0.1.x`). Lenses 1–4 active; Lens 5 shows a clean empty state (*"Execution flow mapping skipped for this run"*).
- **`flows_only`** *(architectural map / skip 2A)*: Runs Stage 1 + Pass 2B only (`bundle --skeleton ... --flows ... --flows-only`; explicit `--flows-only` flag is mandatory when `--delta` is omitted to fail fast against accidental omissions). Viewer opens directly on **Lens 5 (`Execution Flows`)** with an explicit banner (*"Flows-Only Run · Cognitive defect audit skipped"*) so missing cognitive cards are never misread as zero defects.

### 4. Grounded Execution Flows (`flows.json`, Schema E) and Lens 5 UX

- Introduce **`flows.json` (Schema E)** strictly focused on **inter-file / inter-actor / state-artifact boundaries** (never micro-branching inside a single document), bounded to `0–10` macro flows per repo and `1–15` ordered steps per flow.
- Enforce canonical single-path/glob entries (no `{a,b}` brace expansion) in `reads_artifacts` / `writes_artifacts` so runtime data-flow edges (`writes -> reads`) are derived deterministically.
- Ground `flows.json` deterministically in Stage 3 (`src/grounding.ts` + `src/schema_flows.ts`) — verifying `entry_node_id`, `actor_node_id`, `loads_node_ids[]`, `related_finding_ids[]`, and `routing_evidence[]` on disk — while storing flow grounding counts in a separate **`meta.flows_grounding`** block so finding trust scores (`meta.grounding`) remain completely uncontaminated.
- Render **Lens 5 (`Execution Flows`)** in a dedicated `ui/flows.js` module with a `[Flow: <name>]` selector, deterministic left-to-right `phase` columns, visual distinction between cognitive actors, runtime artifacts, data-flow edges, and dashed `isolation_boundary` containers, plus an **`Understand` (default) | `Debug Overlay (N)`** toggle.
- Keep `Diff` tab focused on findings/nodes/edges in `v0.2.0` (no step-by-step flow diff yet), while adding a mandatory **scope-mismatch warning banner** whenever comparing snapshots with different `audit_scope` values (e.g., `full` vs. `flows_only`).

### 5. Revised Release Sequence (`ADR-012` Amendment)

Re-order the post-`v0.1.4` release ladder cleanly:
- **`v0.1.4`** *(Shipped)* — `skeleton-brief.md`, Token Gate, `dir/**`, Progressive Disclosure, `scale-canary`, binary footprint audit.
- **`v0.2.0`** *(Next)* — Thin Orchestrator + Multi-Subagent (2A + 2B) + `flows.json` + Flow Grounding + Lens 5 (`Execution Flows`) + `audit_scope` modes + `map_reduce` containment (`1,000,000` default).
- **`v0.3.0`** *(Planned)* — Zero-Binary Edition (`cog-audit-zero-bin`) inheriting all 5 lenses in `viewer-template-{head,tail}.html` + `Pure-Cognitive · Self-Reported` badge + edition choice gate.
- **`v0.3.1`** *(Planned)* — Pure SSOT Refactor (`skills/shared/` + `scripts/build_skills.ts` + anti-drift test gate, zero new features).

---

## Consequences

### Positive
- Transforms `cog-audit` from a defect-only static auditor into a dual-purpose **understanding + debugging** workbench without diluting defect-finding recall.
- Protects the primary operator thread from context bloat and prompt-injection exposure by confining raw corpus reads to clean, disposable specialist subagents.
- Ensures `cog-audit-zero-bin` (`v0.3.0`) ships with full 5-lens visual parity on its first release.
- Preserves 100% `schema_version: 1` backwards compatibility with `v0.1.0`–`v0.1.4` snapshots, zero network calls, and strict `<= 500`-line file modularity.

### Negative / Trade-Offs
- Running `full` mode adds a focused Pass 2B subagent turn (~selective files only); operators seeking minimum latency or token spend can invoke `defects_only` at any time.
- Adds a second on-demand reference document (`references/flow-extraction.md`) to the binary embedder, release archives, and installers (`src/install.ts`, `scripts/install.{ps1,sh}`).

### Alternatives Considered
- **Extracting flows inside Pass 2A in the same prompt:** Rejected. Combining bug hunting and architectural flow extraction in one pass bloats output JSON, increases retry risk, and degrades defect recall.
- **Shipping `cog-audit-zero-bin` first (`v0.2.0`) and adding Lens 5 later (`v0.3.0`):** Rejected. That order would require retrofitting Lens 5 and Pass 2B orchestration across two separate editions before the SSOT refactor exists.
- **Auto-generating step-by-step flow diffs in `v0.2.0`:** Rejected to keep `v0.2.0` scope focused and prevent noisy false-positive flow diffs while Schema E stabilizes in the field.
