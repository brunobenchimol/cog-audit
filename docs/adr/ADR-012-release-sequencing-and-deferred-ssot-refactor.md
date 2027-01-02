# ADR-012: Release Sequencing, Binary Footprint Audit, and Deferred SSOT Refactor

- **Status:** Accepted
- **Date:** 2026-12-31
- **Extends:** ADR-008 (Runtime Packaging and Language Policy), ADR-009 (Standalone Binaries and Agentic Install), ADR-010 (Token-Gated Map-Reduce and Progressive Disclosure), ADR-011 (Zero-Binary Pure-Cognitive Edition)
- **Amended by:** ADR-013 (Thin Orchestrator Multi-Subagent Architecture and Execution Flows — adds `v0.2.0`, shifts Zero-Binary to `v0.3.0` and SSOT refactor to `v0.3.1`)

---

## Context

Shipping scale orchestration (`ADR-010`), a new Zero-Binary edition (`ADR-011`), and a Single Source of Truth (SSOT) skill-generation refactor inside the same release introduces compounding engineering risk:

1. **Blast-radius entanglement:** Mixing new runtime features with structural build refactoring obscures root causes when a regression appears — making it hard to tell whether a bug stems from feature logic or from template assembly.
2. **Insufficient safety net before refactoring:** Refactoring into a shared SSOT skill generator *before* both editions exist and pass a comprehensive fixture matrix leaves the refactor unvalidated against real multi-edition divergence.
3. **Anomalous Windows binary growth:** In `v0.1.0`–`v0.1.3`, the authored codebase (`src/` + `ui/`) totals `< 500 KB`, yet the compiled Windows binary grew from `~111 MB` locally (WSL cross-compile) to `~163 MB` on GitHub Actions (`windows-latest`) — a `+52 MB` discrepancy that must be audited objectively before scaling releases further.

---

## Decision

### 1. Strict Four-Release Sequencing (Features & Fixtures First, Pure SSOT Refactor Last)

Separate feature delivery from structural refactoring across four discrete, independently verifiable releases (amended by [ADR-013](ADR-013-thin-orchestrator-subagents-and-execution-flows.md)):

| Release | Sole Responsibility | Key Deliverables |
| :--- | :--- | :--- |
| **`v0.1.4`** *(Shipped)* | **Scale Foundation, Progressive Disclosure, Fixtures & Binary Audit** | Scale foundation, `skeleton-brief.md`, Token Gate (`--single-pass-max-tokens`), `dir/**` glob fix, Progressive Disclosure (`SKILL.md` + `references/cognitive-rules.md`), `tests/fixtures/scale-canary/`, binary footprint audit. |
| **`v0.2.0`** *(Next — `ADR-013` / `Spec 006`)* | **Execution Flows (Lens 5) & Thin Orchestrator Multi-Subagent Architecture** | Thin Orchestrator + Multi-Subagent (2A + 2B), `flows.json` (Schema E), Flow Grounding (`meta.flows_grounding`), Lens 5 (`Execution Flows`), `audit_scope` modes (`full`, `defects_only`, `flows_only`), and `map_reduce` containment (`1,000,000` default). |
| **`v0.3.0`** *(Planned — formerly `v0.2.0`)* | **Zero-Binary Edition (`cog-audit-zero-bin`) & Cross-Edition Validation** | Implement `ADR-011` (`viewer-template-{head,tail}.html` inheriting all 5 viewer lenses from `v0.2.0`, dynamic `document.title`, `grounding_mode: "self_reported"`, `Pure-Cognitive · Self-Reported` badge, `cog-audit-zero-bin` release package, mandatory edition choice gate in `llms.txt` / `README.md`); validate **both** editions against the full shared fixture matrix and cross-edition `Compare HTML...`. |
| **`v0.3.1`** *(Planned — formerly `v0.2.1`)* | **Pure Single Source of Truth (SSOT) Refactor (Zero New Features)** | Extract canonical shared rules (`skills/shared/`) + thin edition wrappers (`skills/engine/`, `skills/zero-bin/`) + deterministic generator (`scripts/build_skills.ts`) + automated anti-drift test gate (`bun test` fails on ungenerated edits or semantic skew). **Zero feature changes permitted** — all tests and fixtures from `v0.3.0` must remain 100% green unchanged. |

### 2. Fixture-Driven Regression Safety Net

- Expand `tests/fixtures/` in `v0.1.4` so the repository maintains a domain-agnostic validation matrix covering every failure mode discovered in field testing:
  - `tests/fixtures/injection-canary/` — prompt injection & command-hijack resilience;
  - `tests/fixtures/canary-repo/` — semantic contradictions, sequential state contamination (`BUG-01`), read-only neutrality (`BUG-02`), mutually exclusive isolation;
  - `tests/fixtures/scale-canary/` — multi-domain cognitive repo exercising `skeleton-brief.md`, `--single-pass-max-tokens` regime switching (`single_pass` vs. `map_reduce`), `notes-batch-NN.md` synthesis, and `ignore_broken_refs` `dir/**` directory matching.
- Both `cog-audit` (`v0.1.4`+, including Lens 5 in `v0.2.0`) and `cog-audit-zero-bin` (`v0.3.0`+) are validated against this exact fixture matrix prior to the `v0.3.1` SSOT refactor, guaranteeing immediate drift detection if the refactor alters any rule or schema detail.

### 3. Compiled Binary Size Audit and Build Hygiene (`v0.1.4`)

- Separate the **irreducible Bun single-file runtime floor** (`~95–110 MB` uncompressed / `~48–52 MB` compressed, bundling JavaScriptCore, Zig runtime, and SQLite) from the anomalous `+52 MB` jump seen on `windows-latest` (`111 MB` → `163 MB`).
- Audit `scripts/build_release.ts` in `v0.1.4` (**operator decision: do NOT modify `.github/workflows/release.yml`**; keep the CI workflow untouched):
  1. Keep `.github/workflows/release.yml` frozen as-is (no CI workflow edits or `bun-version` pinning in `v0.1.4`);
  2. Audit compiler flags (`--minify`, `--sourcemap=none`, no unintended `--bytecode` or debug-symbol bloat) and verify the temporary compile entrypoint pulls zero extraneous files or `node_modules`;
  3. Record measured before/after sizes for all targets in release verification output and document findings in `README.md`.
- **Explicitly prohibit UPX or executable packers** on unsigned binaries, as runtime packers trigger severe false-positive quarantine alerts in Windows Defender and enterprise EDR agents.
- Document the irreducible Bun binary floor transparently in `README.md` alongside the `< 600 KB` footprint of `cog-audit-zero-bin`.

---

## Consequences

### Positive
- Isolates risk cleanly: `v0.1.4` validated scale without touching Zero-Binary; `v0.2.0` ships Execution Flows (Lens 5) and Thin Orchestrator subagents on the Engine edition first; `v0.3.0` validates Zero-Binary with all 5 lenses on day one; `v0.3.1` proves zero-drift SSOT consolidation against two working editions and a full fixture suite.
- Prevents `cog-audit` and `cog-audit-zero-bin` from ever diverging into two separately maintained rulebooks after `v0.3.1`.
- Replaces guesswork about binary bloat with reproducible, pinned CI builds while preserving EDR cleanliness.

### Negative / Trade-Offs
- Between `v0.3.0` and `v0.3.1`, there is one intentionally short release window where `cog-audit` and `cog-audit-zero-bin` ship side by side before automated `build_skills.ts` generation lands; mitigated by keeping `references/` byte-identical in `v0.3.0` and scheduling `v0.3.1` immediately afterward with zero feature scope.

### Alternatives Considered
- **Building the SSOT skill compiler (`v0.3.1`) first before implementing Map-Reduce or Zero-Binary:** Rejected. Designing an abstraction before having two concrete editions and expanded scale fixtures risks premature abstraction and masks regressions during feature development.
- **Compressing `.exe` assets with UPX to reduce download size:** Rejected due to unacceptable AV/EDR false-positive risk on unsigned binaries.
