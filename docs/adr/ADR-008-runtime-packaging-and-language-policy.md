# ADR-008: Runtime Stack, Dual Packaging & `en-US` Core Language Policy

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md), [Spec 003](../../.agents/spec/003-offline-html-viewer-ux.md)

---

## Context

`cog-audit` must run seamlessly across two primary agent ecosystems (**Google Antigravity** and **Claude Code**) and across developer workstations running **Windows + WSL/Ubuntu** (as well as macOS/Linux), without introducing fragile runtime prerequisites (such as installing Python on Windows) or forcing users into a single invocation model.

Additionally, audited repositories may be written in English, Portuguese, or mixed languages. Without a clear boundary between system identifiers and human-facing narrative prose, LLMs inadvertently localize JSON keys, enum values, or evidence quotes—breaking deterministic schema validation and disk quote matching.

---

## Decision

1. **Runtime Stack — Bun + TypeScript:**
   - Stage 1 (`discover`, `collect`) and Stage 3 (`validate`, `bundle`) are implemented in **TypeScript** targeting **Bun** (executing cleanly in WSL/Linux and macOS, while preferring standard Node/Web ESM APIs such as `node:fs`, `node:path`, `node:crypto`, `node:os` so Node 22+ compatibility remains straightforward).
   - Zero Python dependencies for core execution.
   - Zero network libraries or external runtime services.
   - Every authored file in `src/`, `ui/`, and `tests/` enforces a **`<= 500`-line ceiling** (sole exception: `ui/vendor/cytoscape.min.js`), UTF-8 without BOM, and LF line endings.
2. **Dual Packaging From v0.1:**
   - **Self-Contained Agent Skill:** The repository root exposes `SKILL.md` alongside `src/` and `ui/`, allowing direct installation (symlink or copy) into `~/.gemini/antigravity/skills/cog-audit` and `~/.claude/skills/cog-audit`. `SKILL.md` invokes the bundled scripts relative to the skill directory (`bun run <skill_dir>/src/cli.ts ...`) or the global `cog-audit` CLI when installed.
   - **Standalone CLI Binary:** `package.json` exposes a `"bin": { "cog-audit": "./src/cli.ts" }` entry so users who prefer CLI-only workflows (or CI deterministic checks with `discover` / `collect` / `validate`) can install via `bun link` / `bun install -g` without installing the Skill.
3. **`en-US` Core Standard & Adaptive Finding Prose:**
   - **Locked `en-US`:** All source code, CLI subcommands/flags/stdout/stderr messages, JSON Schema keys and enum values (`critical | high | medium | low`, `contradicts`, `overlaps`, etc.), `SKILL.md`, specs, ADRs, `topic_key` slugs, and all `cog-audit.html` UI chrome (headers, tabs, lenses, buttons, badges, tooltips) MUST be strictly **`en-US`**.
   - **Configurable Finding Prose (`report_lang`):** Human-readable narrative fields in `delta.json` (`audit_summary`, `findings[].title`, `findings[].summary`, `findings[].recommendation`, `semantic_edges[].summary`, `virtual_nodes[].description`) default to **`en-US`**, and adapt to the language explicitly requested in the user's prompt or configured via `.cog-audit.json` (`report_lang`) / CLI (`--report-lang`).
   - **Strict Verbatim Evidence:** `findings[].evidence[].quote` MUST ALWAYS remain **verbatim** in the original language and casing of the audited source file; translating quotes is forbidden because it breaks Stage 3 disk grounding.

---

## Alternatives Considered

- **Implement Stages 1 and 3 in Python:** Rejected to avoid Windows Python environment friction and to align with the existing Bun/TypeScript ecosystem.
- **Ship Skill-only without CLI binary (or CLI-only without Skill):** Rejected; Skill-only excludes users who want quick standalone `discover`/`collect`/`validate` runs, while CLI-only loses seamless Stage 2 integration in Antigravity and Claude Code.
- **Localize UI chrome and JSON enums per target repo:** Rejected because localized UI strings multiply maintenance overhead and localized enums break deterministic schema validation.

---

## Consequences

### Positive
- Single cohesive TypeScript codebase with sub-second Stage 1 and Stage 3 execution and zero external runtime services.
- Works identically whether triggered as an Agent Skill in Antigravity/Claude Code or invoked directly from a terminal.
- Eliminates language-induced schema drift and quote-matching failures while still allowing engineers to read findings in their preferred language when requested.

### Trade-offs & Mitigations
- **Requires Bun installed in the execution environment (e.g., WSL/Linux):** Mitigated by sticking to standard `node:*` built-ins so fallback execution under Node 22+ TypeScript strip-types remains viable with minimal effort.
