# ADR-003: Dual-Pass Agnostic Discovery & Agentic Namespace Bypass

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md)

---

## Context

When `cog-audit` encounters a repository that does not yet have a `.cog-audit.json` profile, two opposing failure modes emerge:

1. **Over-scanning & Data Leakage:** Recursively reading every directory in an unfamiliar repository wastes tokens on deep source code (`src/**`, `packages/**`, `tests/**`) and risks accidentally reading sensitive business/client data folders that deterministic code cannot reliably identify by domain name.
2. **Under-scanning Agentic Configs:** Limiting discovery to shallow directory depths (`max_depth: 2`) keeps scanning fast and focused, but standard AI agent ecosystems commonly store skills, rules, and workflows 3 to 4 levels deep (e.g., `.agents/skills/<name>/SKILL.md`, `.claude/skills/<name>/SKILL.md`, `.github/instructions/*.instructions.md`).
3. **Unstructured Markdown:** Relying solely on H1 headings and YAML frontmatter fails on legacy or hastily written Markdown files that lack headers or frontmatter altogether.

---

## Decision

Introduce an optional **Pass 1 (`cog-audit discover`)** executed only when `.cog-audit.json` is absent (or when `--rediscover` is requested), operating under a six-layer agnostic safety model:

1. **Universal Engineering & Secret Hard-Blocks:** Always exclude `.git/**`, `node_modules/**`, `vendor/**`, `dist/**`, `build/**`, `.next/**`, `target/**`, `.env`, `.env.*`, `**/*.pem`, `**/*.key`, `**/*.p12`, `**/*.pfx`, `**/*credentials*.json`, and binary file extensions.
2. **Repository Ignore Rules First:** Parse and honor `.gitignore` (plus `.aiignore`, `.claudeignore`, `.cursorignore` if present). Ignored directories are excluded by default and listed transparently in `repo-map.json` under `ignored_by_repo_rules[]`.
3. **Shallow Default (`max_depth: 2`) with Agentic Namespace Bypass (`agent_dir_max_depth: 5`):**
   - General repository directories stop at depth `2` (Depth 0 = root, Depth 1 = `dir/file`, Depth 2 = `dir/sub/file`). Deeper subdirectories are not traversed, but are summarized in `truncated_dirs[]` (`path`, `child_dirs`, `md_count`) so the LLM can selectively inspect a relevant subtree via `cog-audit discover --path <dir>` if referenced by documentation.
   - Standard agentic namespaces—defined centrally in `src/presets/agentic_patterns.ts`—automatically bypass `max_depth: 2` up to a safety ceiling of depth `5`: `.agents/`, `.agent/`, `.claude/`, `.gemini/`, `.github/instructions/`, `.github/prompts/`, `.github/agents/`, `.github/skills/`, `.cursor/rules/`, `.cursor/agents/`, `.cursor/skills/`, `.windsurf/rules/`, `.windsurf/workflows/`, `.roo/`, `.clinerules/`, `.codex/`, `.opencode/`, `.kiro/steering/`, `.kiro/specs/`, `.amazonq/rules/`, `.continue/rules/`, `.junie/`, `.trae/rules/`, `.amp/`.
   - Ephemeral subdirectories inside agentic folders (`**/cache/**`, `**/logs/**`, `**/tmp/**`, `**/sessions/**`, `**/history/**`, `**/*.local.*`) remain excluded.
4. **High-Signal Agentic File Tagging:** Standard instruction filenames (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `COPILOT.md`, `.github/copilot-instructions.md`, `ARCHITECTURE.md`, `CONVENTIONS.md`, `SKILL.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.roorules`, `.goosehints`, `.roomodes`, `llms.txt`, `llms-full.txt`, `mcp.json`, `.mcp.json`) are tagged with `signal: "agentic_standard"` in `repo-map.json`.
5. **Metadata-Only Suspicious Data-Directory Flagging:** Before reading any file previews, `discover` inspects directory metadata for high-risk signals (high binary ratio of `.pdf`/`.docx`/`.xlsx` mixed with `.md`, date/UUID-stamped subfolders, or high file volume outside standard doc/agent namespaces). Flagged directories are emitted under `possible_data_dirs[]` with counts/extensions only—**zero file content is read from them**.
6. **Safe 10-Line Preview + Human Approval Gate:** For non-flagged candidate text files, `repo-map.json` includes `path`, `bytes`, `lines`, `h1`, `frontmatter_keys`, and `preview_lines` (first 10 non-empty lines, capped at `700` characters). If candidate count exceeds `100`, large homogeneous directories are compacted to a folder summary plus 2 representative samples so `repo-map.json` stays under `~30 KB`. The LLM uses `repo-map.json` to propose a `.cog-audit.json` (validated via `cog-audit validate --profile`), which **requires explicit human approval** before Stage 1 runs.

---

## Alternatives Considered

- **Hardcode business-data exclusions (e.g., `cases/`, `clients/`):** Rejected per ADR-001; brittle and coupled to specific organizations.
- **Unbounded recursive discovery:** Rejected because it wastes tokens scanning source trees and increases accidental exposure of unignored data folders.
- **Strict `max_depth: 2` with no agentic bypass:** Rejected because standard `.agents/skills/<name>/SKILL.md` and `.claude/skills/<name>/SKILL.md` files live at Depth 3 and would be missed on first pass.
- **Filename + H1 only (no preview):** Rejected because real-world prompts and legacy docs frequently omit H1 headers or frontmatter.

---

## Consequences

### Positive
- Works out of the box on virtually any AI agent repository (Antigravity, Claude Code, Cursor, Copilot, Windsurf, Roo, Kiro, custom multi-agent repos).
- Protects sensitive business folders without guessing domain names, pairing metadata-only flagging with an explicit human approval gate.
- Keeps `repo-map.json` small and fast while giving the LLM enough signal (10-line previews + `truncated_dirs`) to draft an accurate `.cog-audit.json`.

### Trade-offs & Mitigations
- **Agentic ecosystem patterns evolve over time:** Mitigated by isolating all preset paths and filenames in a single data module (`src/presets/agentic_patterns.ts`) that is easy to extend and always overridable via `.cog-audit.json`.
- **Adds one extra approval step on first run in a new repo:** One-time cost only; subsequent runs skip Pass 1 completely once `.cog-audit.json` exists.
