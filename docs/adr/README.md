# Architectural Decision Records (ADRs)

This directory records the architectural decisions governing **`cog-audit`**. Each ADR documents the problem context, the chosen decision, rejected alternatives, and operational consequences so future contributors and AI agents understand *why* invariants exist before proposing changes.

---

## Lifecycle & Rules

- **Naming:** `ADR-NNN-kebab-case.md` (zero-padded 3-digit sequence).
- **Statuses:** `Proposed` | `Accepted` | `Superseded by ADR-NNN`.
- **Immutability:** Accepted ADRs are not silently rewritten to reverse course. When an architectural decision changes, create a new ADR and update the prior ADR's status to `Superseded by ADR-NNN`.
- **Traceability:** Every ADR links to the relevant specification(s) in [`.agents/spec/`](../../.agents/spec/README.md).

---

## Decision Index

| ADR | Title | Status | Date | Core Decision |
| :--- | :--- | :--- | :--- | :--- |
| [ADR-001](ADR-001-satellite-repo-and-profile.md) | Satellite Repository & Declarative Profile | Accepted | 2026-12-30 | Keep `cog-audit` as an independent satellite tool; configure target repos via a strictly validated `.cog-audit.json` profile (`additionalProperties: false`). |
| [ADR-002](ADR-002-three-stage-semantic-delta.md) | Three-Stage Hybrid Pipeline & Semantic Delta | Accepted | 2026-12-30 | Combine deterministic `collect`, single-pass LLM `delta.json` (strict closed schema), and deterministic `bundle`; reject Code Graphs, GraphRAG, and full-graph LLM re-emission. |
| [ADR-003](ADR-003-dual-pass-agnostic-discovery.md) | Dual-Pass Agnostic Discovery & Agentic Bypass | Accepted | 2026-12-30 | Use `discover` with universal hard-blocks, `.gitignore`/`.aiignore`, `max_depth: 2` + agentic namespace bypass (`max_depth: 5`), metadata-only data-dir flags, 10-line previews, and human gate. |
| [ADR-004](ADR-004-adaptive-corpus-packing.md) | Adaptive Soft-Ceiling Corpus Packing | Accepted | 2026-12-30 | Pack corpus by affinity with `32 KB` target, `40 KB` grace band, and `45 KB` hard split at Markdown headings, preserving original source line numbers. |
| [ADR-005](ADR-005-multi-agent-taxonomy-and-isolation.md) | Multi-Agent Taxonomy, Context Groups & Prompt-Injection Isolation | Accepted | 2026-12-30 | Enforce strict anti-injection isolation; model `persona`, `state_artifact`, `gap_virtual`, `read_only`, `quarantined_from`, `writes_conflict`, and explicit `co_loaded` vs. `mutually_exclusive` groups. |
| [ADR-006](ADR-006-hybrid-grounding-and-fingerprint-diff.md) | Hybrid Grounding Verification & Fingerprint Diffing | Accepted | 2026-12-30 | Override metrics from `skeleton.json`; fail fast on structural mismatches (max 1 retry); auto-shift verified quotes; tag unverified quotes; diff via deterministic fingerprints. |
| [ADR-007](ADR-007-offline-single-file-html-and-out-of-tree-output.md) | Offline Single-File HTML, 4-Lens UI & Out-of-Tree Output | Accepted | 2026-12-30 | Deliver one offline `file://` `cog-audit.html` (zero CDN, vendored Cytoscape, embedded JSON) written to `{tmp}/cog-audit/<profile>/`, opening on Risk View with 4 lenses and 4 panels. |
| [ADR-008](ADR-008-runtime-packaging-and-language-policy.md) | Runtime Stack, Dual Packaging & `en-US` Core Policy | Accepted | 2026-12-30 | Build on Bun + TypeScript (`<= 500L` per file, zero network); ship as both self-contained Skill and CLI binary; lock core/UI/schemas to `en-US` with configurable finding prose language. |
| [ADR-009](ADR-009-standalone-binaries-and-agentic-install.md) | Standalone Compiled Binaries, Inner `.gitignore` & Agentic Install Discovery | Accepted | 2026-12-31 | Compile offline standalone binaries via embedded assets and temp wrapper; add offline `cog-audit install` with self-contained inner `.gitignore` (`*` / `bin/`); anti-self-audit hard-block; `llms.txt` + verified bootstrappers. |
| [ADR-010](ADR-010-token-gated-map-reduce-and-progressive-disclosure.md) | Token-Gated Map-Reduce Scaling, Context Diet, and Progressive Disclosure | Accepted | 2026-12-31 |
| [ADR-011](ADR-011-zero-binary-pure-cognitive-edition.md) | Zero-Binary Pure-Cognitive Edition (`cog-audit-zero-bin`) | Accepted | 2026-12-31 |
| [ADR-012](ADR-012-release-sequencing-and-deferred-ssot-refactor.md) | Release Sequencing, Binary Footprint Audit, and Deferred SSOT Refactor | Accepted | 2026-12-31 |
| [ADR-013](ADR-013-thin-orchestrator-subagents-and-execution-flows.md) | Thin Orchestrator Multi-Subagent Architecture and Execution Flows (Lens 5) | Accepted | 2027-01-01 | Delegate Pass 2A/2B to clean-window specialists, add `flows.json` (Schema E) + Lens 5 + `audit_scope`, contain `map_reduce` (`1,000,000` default), and reorder `v0.2.0`–`v0.3.1`. |
