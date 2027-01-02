# Engineering Specifications (`.agents/spec/`)

This directory is the sequential **Spec-Driven Development (SDD)** source of truth for **`cog-audit`**. Every feature, CLI subcommand, JSON schema, Skill contract, and UI behavior MUST trace back to an approved specification here before implementation begins.

---

## Conventions & Lifecycle

- **Directory Name:** Strictly lowercase `.agents/spec/`.
- **File Naming:** `NNN-kebab-case.md` (zero-padded 3-digit sequence: `001`, `002`, `003`, ...).
- **Language:** Strictly `en-US`, UTF-8 without BOM, LF line endings.
- **Lifecycle Statuses:**
  - `Draft` — Under active design; not yet authorized for implementation.
  - `Approved` — Design frozen and authorized for implementation.
  - `Implemented` — Code and automated tests match the specification and pass CI/local verification.
  - `Superseded` — Replaced by a newer sequential spec (`Superseded by NNN`).
- **Rule for Changes:** Never silently diverge from an `Approved` or `Implemented` spec during coding. Either update the spec (for minor clarifications) or open a new sequential spec + ADR (for architectural changes).

---

## Specification Index

| ID | File | Scope | Status | Related ADRs |
| :--- | :--- | :--- | :--- | :--- |
| **001** | [001-core-pipeline-and-schemas.md](001-core-pipeline-and-schemas.md) | CLI (`discover`, `collect`, `validate`, `bundle`), closed JSON Schemas (`additionalProperties: false`), agentic discovery catalog, reference extraction, adaptive `32/40/45 KB` packing, hybrid grounding, and fingerprint diffing | Implemented | ADR-001 – ADR-008 |
| **002** | [002-cognitive-audit-skill.md](002-cognitive-audit-skill.md) | Portable `SKILL.md` contract for Google Antigravity & Claude Code, Prompt-Injection Isolation Clause, Pass 1/Pass 2 workflows, multi-agent semantic checklist, language rules, and max 1-retry loop | Implemented | ADR-001, ADR-002, ADR-003, ADR-005, ADR-006, ADR-008 |
| **003** | [003-offline-html-viewer-ux.md](003-offline-html-viewer-ux.md) | Offline single-file `cog-audit.html` layout, Grounding Trust Badge, 4 visual lenses, compound clusters, 4 synchronized panels, `localStorage` triage, client-side Compare HTML, exports, and modular `ui/*` architecture | Implemented | ADR-006, ADR-007, ADR-008 |
| **004** | [004-distribution-binaries-and-install.md](004-distribution-binaries-and-install.md) | Standalone compiled binaries, dual-mode embedded assets, offline `cog-audit install` with inner `.gitignore` (`*` / `bin/`), anti-self-audit exclusion, release workflow, bootstrappers, and `llms.txt` agentic discovery | Implemented | ADR-008, ADR-009 |
| **005** | [005-scale-map-reduce-and-zero-binary-edition.md](005-scale-map-reduce-and-zero-binary-edition.md) | Token-Gated Map-Reduce Scaling, Zero-Binary Edition & SSOT Consolidation | Approved | ADR-010 – ADR-012 (`v0.1.4`, `v0.3.0–v0.3.1`) |
| **006** | [006-execution-flows-and-multi-subagent-orchestration.md](006-execution-flows-and-multi-subagent-orchestration.md) | Execution Flows (Lens 5), `flows.json` (Schema E), Thin Orchestrator Multi-Subagent (2A + 2B), `audit_scope` modes, and `map_reduce` containment | Approved | ADR-013 (`v0.2.0`) |
