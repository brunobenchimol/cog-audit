# AGENTS.md — Engineering Governance for `cog-audit`

This file governs **AI coding agents and contributors developing the `cog-audit` repository itself**. It is compatible with Google Antigravity and Claude Code.

> **Scope Boundary:** Rules in this file apply exclusively to developing `cog-audit`. Do **not** conflate this file with `SKILL.md` (which defines how `cog-audit` audits *other* repositories).

---

## 1. Mandatory Reading Order (Read-on-Trigger)

Before modifying code or specifications in this repository, read only what is needed for your task in this order:

1. **`AGENTS.md`** *(always)* — Engineering invariants and Definition of Done.
2. **`ARCHITECTURE.md`** *(always for design/feature work)* — Macro topology, module map, and trust boundaries.
3. **[`.agents/spec/README.md`](.agents/spec/README.md)** — Locate the authoritative sequential specification (`001`, `002`, `003`, ...) governing the area you are touching.
4. **[`docs/adr/README.md`](docs/adr/README.md)** — Review relevant ADRs before proposing any architectural deviation.

---

## 2. Non-Negotiable Engineering Invariants

1. **Spec-Driven Development (SDD):**
   - Every new feature, schema change, or CLI subcommand MUST trace back to an approved spec in `.agents/spec/NNN-<slug>.md`.
   - Any architectural trade-off or change to an established decision MUST be documented in a new or superseding ADR in `docs/adr/ADR-NNN-<slug>.md` before implementation.
   - Keep `.agents/spec/README.md` and `docs/adr/README.md` synchronized whenever specs or ADRs are added or change status.

2. **500-Line Modular Ceiling:**
   - Every authored file under `src/`, `ui/`, and `tests/` MUST remain **`<= 500` lines**.
   - Split responsibilities along cohesive boundaries (e.g., `ref_extractor.ts`, `corpus_packer.ts`, `grounding.ts`) rather than creating monolithic files.
   - **Sole Exception:** Minified third-party libraries vendored under `ui/vendor/` (such as `ui/vendor/cytoscape.min.js`).

3. **Zero Placeholder Code:**
   - Never commit `TODO` stubs, fake/mocked production branches, empty catch blocks, or unimplemented CLI flags.
   - Either implement a capability completely per spec or keep it explicitly out of scope in the spec.

4. **Zero Target-Domain Coupling:**
   - `cog-audit` is strictly repository-agnostic. NEVER hardcode domain-specific target paths (such as business folders like `cases/`), proprietary linter rules, or project-specific persona names into `src/` or `SKILL.md`.
   - Target-specific configurations belong exclusively in a target repository's `.cog-audit.json` profile or in isolated test fixtures under `tests/fixtures/`.

5. **Zero Network & Strict ZDR:**
   - NEVER add `fetch()`, HTTP/WebSocket clients, LLM SDKs, analytics, or remote CDN links (`<script src="https://...">`, external fonts) anywhere in `src/` or `ui/`.
   - All bundled HTML artifacts MUST render and operate 100% offline via `file://`.

6. **Runtime, Encoding & Line Endings:**
   - Target runtime is **Bun + TypeScript** (executed under Linux/WSL; preserve standard Web/Node ESM APIs where practical). Do NOT introduce Python dependencies for core tooling.
   - All files committed to this repository MUST use **UTF-8 without BOM** and **LF** line endings.
   - Note: Stage 1 budget calculations (`bytes_crlf`) compute CRLF-normalized sizes programmatically regardless of host OS line endings.

7. **`en-US` Core Standard:**
   - All source code, comments, CLI commands/help/errors, JSON schema keys, UI labels, `SKILL.md`, specs, and ADRs MUST be written in **`en-US`**.

8. **Artifact & Output Hygiene:**
   - Never commit generated audit outputs (`cog-audit.html`, `repo-map.json`, `skeleton.json`, `delta.json`, `corpus-*.txt`) to this repository or any audited repository.
   - Default output paths MUST resolve out-of-tree via `os.tmpdir()` (`{tmp}/cog-audit/<profile>/`).

9. **Atomic Micro-Commits & Compact Tests:**
   - Use **Conventional Commits** (`docs:`, `feat:`, `fix:`, `test:`, `refactor:`, `chore:`). Keep commits small, single-purpose, and reversible.
   - Write compact, deterministic unit tests under `tests/` (`bun test`) with concise pass/fail output—never noisy debug dumps.

---

## 3. Working Conventions for Specs & ADRs

- **Spec Location & Naming:** `.agents/spec/NNN-kebab-case.md` (zero-padded 3-digit sequence: `001`, `002`, `003`, ...). Directory name is strictly lowercase `.agents/spec/`.
- **Spec Lifecycle:** `Draft` → `Approved` → `Implemented` → `Superseded`.
- **ADR Location & Naming:** `docs/adr/ADR-NNN-kebab-case.md`. Accepted ADRs are immutable in spirit; to reverse a decision, add a new ADR that marks the earlier one `Superseded by ADR-NNN`.

---

## 4. Verification & Definition of Done

Before declaring any implementation task complete:

- [ ] Changes match the referenced `.agents/spec/NNN-*.md` contract and respect `docs/adr/ADR-*`.
- [ ] All authored source files in `src/`, `ui/`, and `tests/` are `<= 500` lines.
- [ ] Zero network calls, zero external CDN URLs, and zero hardcoded target-repo rules exist in `src/` or `ui/`.
- [ ] All unit and fixture tests pass (`bun test`) with clean exit code `0`.
- [ ] No temporary audit artifacts or untracked junk remain in `git status`.
- [ ] Relevant README/index tables are updated if files, commands, specs, or ADRs were added.
