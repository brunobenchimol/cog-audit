# cog-audit

**Cognitive Architecture Auditor for Markdown-Driven AI Agent Repositories.**

`cog-audit` is a lightweight, offline-first CLI and portable Agent Skill (compatible with **Google Antigravity** and **Claude Code**) that inspects an AI agent's instruction corpus—`AGENTS.md`, `SKILL.md`, personas, playbooks, workflows, specs, and ADRs—to uncover cross-file contradictions, scope overlaps, quarantine leaks, write conflicts, architectural drift, and coverage gaps.

Instead of spinning up background daemons, vector databases, or third-party SaaS accounts, `cog-audit` combines deterministic local analysis with on-demand full-context LLM reasoning and compiles everything into a **single, offline interactive HTML report (`cog-audit.html`)** with a Cytoscape graph, bidirectional Audit Report, budget inventory, and version-to-version diffing.

---

## Agentic Install (LLM Quickstart)

Machine-readable discovery for AI agents: **[`llms.txt`](llms.txt)** (`<= 2 KB`).

1. **Choose your platform asset** from [`https://github.com/brunobenchimol/cog-audit/releases/latest/download`](https://github.com/brunobenchimol/cog-audit/releases/latest/download) (or pinned `/download/v<VERSION>/`):

| OS / Arch | Standalone Binary | Flat Skill Archive |
| :--- | :--- | :--- |
| `windows-x64` | `cog-audit-windows-x64.exe` | `cog-audit-skill-windows-x64.zip` |
| `linux-x64` | `cog-audit-linux-x64` | `cog-audit-skill-linux-x64.tar.gz` |
| `darwin-arm64` | `cog-audit-darwin-arm64` | `cog-audit-skill-darwin-arm64.tar.gz` |
| `darwin-x64` | `cog-audit-darwin-x64` | `cog-audit-skill-darwin-x64.tar.gz` |

2. **Do NOT run `git clone` for install or upgrade.** Fetch raw [`https://raw.githubusercontent.com/brunobenchimol/cog-audit/main/llms.txt`](https://raw.githubusercontent.com/brunobenchimol/cog-audit/main/llms.txt) and release assets directly. Install **only for your active IDE by default** (`--ide antigravity` → `.agents/skills/cog-audit`, `--ide claude` → `.claude/skills/cog-audit`); pass `--ide all` only if explicitly requested.

3. **Confirm with the user, verify `SHA256SUMS.txt`, and run the offline installer** (never modifies `<target-repo>/.gitignore` or `.git/info/exclude`; fresh install writes inner `.gitignore` = `*`, and reinstall/upgrade preserves any existing inner `.gitignore` unless `--track-skill` or `--no-gitignore` is explicitly passed):

```powershell
# Windows (PowerShell) — replace antigravity with claude (or all if requested)
Invoke-WebRequest -UseBasicParsing https://github.com/brunobenchimol/cog-audit/releases/latest/download/install.ps1 -OutFile $env:TEMP\install.ps1
& $env:TEMP\install.ps1 -Scope repo -Ide antigravity
```

```bash
# Linux / macOS / WSL — replace antigravity with claude (or all if requested)
curl -fsSL https://github.com/brunobenchimol/cog-audit/releases/latest/download/install.sh -o /tmp/cog-audit-install.sh
bash /tmp/cog-audit-install.sh --scope repo --ide antigravity
```

> **Upgrade:** Fetch raw `llms.txt` (no `git clone`), compare `<skill_dir>/VERSION` against the latest release, confirm with the user, verify `SHA256SUMS.txt`, and rerun the bootstrapper or atomically replace `SKILL.md` + `references/cognitive-rules.md` + `references/flow-extraction.md` + `VERSION` + `bin/`—existing inner `.gitignore` files are preserved untouched unless `--track-skill` / `--no-gitignore` is explicitly specified.
> Pass `--track-skill` / `-TrackSkill` to track `SKILL.md` + `VERSION` + `.gitignore` (`bin/`) for team repos (Thin Skill + Auto-Bootstrap mode), or `--scope global` / `-Scope global` for user-wide install.

---

## Why `cog-audit` Exists

Modern agent repositories are defined primarily in Markdown and structured configs rather than compiled programming languages. Existing developer tools leave a clear gap:

| Tool Category | Limitation on Agent Repositories |
| :--- | :--- |
| **Code Graphs** (AST / SCIP / LSP) | Require programming language parsers; instruction-driven Markdown repositories produce empty or shallow graphs. |
| **Memory & GraphRAG Systems** | Built for continuous conversational memory; chunking documents into vectors or triples frequently misses subtle semantic contradictions across distant rules. |
| **Static Agent Linters** | Catch broken links and mechanical formatting issues, but cannot evaluate multi-agent precedence, quarantine reachability, or architectural gaps—and provide no visual topology. |

**Core Premise:** Most agent cognitive architectures (`~20–50` Markdown files, `~50k–100k` tokens) fit comfortably within a single modern LLM context window. An on-demand, full-context semantic audit backed by deterministic collection and grounding verification is more accurate, cheaper to operate, and safer for sensitive repositories than any always-on graph database.

---

## Architecture Overview

`cog-audit` runs a **three-stage hybrid pipeline** preceded by an optional, agnostic **Discovery Pass** for repositories that do not yet have a `.cog-audit.json` profile:

```text
[Pass 1 — Optional, 0 tokens + Human Gate]
  cog-audit discover  ──►  repo-map.json  ──►  LLM proposes .cog-audit.json  ──►  Human approves

[Stage 1 — Deterministic Collector, 0 tokens]
  cog-audit collect   ──►  skeleton.json + skeleton-brief.md + adaptive corpus chunks (32 / 40 / 45 KB)
                           • Exact SHA-256, bytes (LF/CRLF), lines, estimated tokens
                           • Structural edges (links, backtick refs, globs)
                           • Token-gated recommended_regime (single_pass vs. map_reduce)
                           • Deterministic findings (broken links/refs, orphans, cycles, budgets)

[Stage 2 — Thin Orchestrator + Clean-Window Specialists (Antigravity / Claude Code)]
  Primary Thread      ──►  Coordinates Pass 1, collect, validate, bundle & summary
                           (never ingests raw corpus chunks when subagents exist)
  Specialist 2A       ──►  delta.json (Defect Auditor — references/cognitive-rules.md)
                           • Clean window reading skeleton-brief.md + corpus-01..NN.txt
                           • single_pass default (1,000,000-token cap; map_reduce opt-in)
  Specialist 2B       ──►  flows.json (Flow Extractor — references/flow-extraction.md)
                           • Independent clean window reading delta.json (read-only) +
                             selective direct file reads by path (no full corpus re-read)
                           • Automatic sequential fallback using disk checkpoints

[Stage 3 — Grounding Validator & Single-File Bundler, 0 tokens]
  cog-audit validate  ──►  Verifies Schema D/E, node/finding refs & disk quotes
  cog-audit bundle    ──►  {tmp}/cog-audit/<profile>/cog-audit.html
                           • Scopes: full | defects_only | flows_only (--flows-only)
                           • Separate meta.grounding & meta.flows_grounding trust scores
                           • Optional --compare <prev.html> (flags scope/version changes)
                           • Packs 5-lens Cytoscape viewer + Audit Report into 1 offline HTML
```

---

## Key Capabilities

- **Repository-Agnostic Discovery (`discover`):** Respects `.gitignore` (plus `.aiignore`, `.claudeignore`, `.cursorignore`), uses `max_depth: 2` by default while automatically bypassing depth limits for standard agentic namespaces (`.agents/`, `.claude/`, `.gemini/`, `.cursor/rules/`, `.github/instructions/`, etc.), flags suspected business-data folders without reading their content, and extracts safe 10-line previews for poorly formatted Markdown files.
- **Thin Orchestrator & Clean-Window Specialists (`v0.2.0`):** The primary thread handles dialogue, Pass 1, Stage 1, and Stage 3 while delegating untrusted corpus reads to isolated clean-window subagents—**Specialist 2A** (`references/cognitive-rules.md` → `delta.json`, defects only) and **Specialist 2B** (`references/flow-extraction.md` → `flows.json`, macro execution flows via selective direct file reads by `path`). Automatically falls back to sequential in-session execution with disk checkpoints when subagents are unavailable.
- **Explicit Execution Scopes (`audit_scope`):** Choose **`full`** *(default: 2A → 2B, all 5 lenses)*, **`defects_only`** *(fast audit, Lenses 1–4)*, or **`flows_only`** *(architectural map via `--flows-only`, opens directly on Lens 5 with an explicit skipped-audit banner)*.
- **Stage 1 Context Diet (`skeleton-brief.md`):** `collect` emits a compact Markdown briefing (`skeleton-brief.md`) alongside `skeleton.json`, summarizing header metadata, token-gated regime, `context_groups`, node inventory, deterministic findings, and topology counts without dumping verbose raw `structural_edges` JSON arrays into the Stage 2 context window.
- **`single_pass` Default & Experimental `map_reduce` Containment:** Stage 2A selects `single_pass` or `map_reduce` solely by comparing `estimated_tokens` against `DEFAULT_SINGLE_PASS_MAX_TOKENS` (**`1,000,000`**; override via `.cog-audit.json`, `collect --single-pass-max-tokens <int>`, or conversational opt-in). Clean-window `single_pass` is the sole recommended production mode; `map_reduce` is marked **Experimental / Explicit Opt-In Only** due to ~2× token overhead and cross-batch blind spots observed in field telemetry.
- **Adaptive Soft-Ceiling Corpus Packing:** Groups files by `context_group` and directory affinity using a `32 KB` soft target, `40 KB` grace band, and `45 KB` hard split ceiling (splitting only at Markdown headings) while preserving original source line numbers (`0042 | ...`).
- **Multi-Agent Graph Taxonomy:** Models `architecture_rule`, `persona`, `playbook`, `skill`, `workflow`, `spec`, `tool_dep`, `state_artifact`, and `gap_virtual` nodes, `read_only` synced specs, explicit `context_groups` (`co_loaded` vs. `mutually_exclusive`), and risk edges (`contradicts`, `overlaps`, `drifts_from`, `missing_coverage`, `quarantined_from`, `writes_conflict`).
- **Hybrid Grounding & Anti-Hallucination:** Structural errors (`node_id` or `path` mismatch) fail fast; valid verbatim quotes shifted by a few lines auto-correct with a warning; unverified quotes are tagged `[UNVERIFIED_EVIDENCE]`. Strictly capped at **1 retry**.
- **Rich Offline 5-Lens HTML Viewer (`cog-audit.html`):** Opens directly via `file://` with zero CDN dependencies and a consistently numbered 5-lens toolbar (shortcuts `1`–`5`): **`1 · Risk`** *(default in `full`/`defects_only`)*, **`2 · Isolation & Context`**, **`3 · Budget Heatmap`**, **`4 · Full Topology`**, and **`5 · Execution Flows`** *(flow selector, deterministic phase columns, runtime data-flow artifacts, dashed `isolation_boundary` containers, rich hover tooltips, and `Understand` / `Debug Overlay (N)` modes)*. Paired with a 4-tab side panel (`Findings`, `Node Inspector`, `Budgets & Inventory`, `Diff`), offline `localStorage` triage, client-side `Compare HTML...` (with version and scope-mismatch warnings), and Markdown/JSON/PNG export.
- **Out-of-Tree Output & Strict ZDR:** Writes all intermediate artifacts and `cog-audit.html` outside the audited Git tree (`{tmp}/cog-audit/<profile>/`). Stage 1 and Stage 3 make zero network calls; Stage 2 runs exclusively inside your authorized Antigravity or Claude Code session.

---

## Installation & Usage

`cog-audit` supports **standalone compiled binaries** (zero runtime required), **Thin Skill + Auto-Bootstrap**, and **source checkout** development (Bun + TypeScript):

### 1. Prebuilt Standalone Binary (Recommended)
Use the bootstrapper commands in [Agentic Install](#agentic-install-llm-quickstart) above, or after verifying a downloaded binary against `SHA256SUMS.txt`, run:

```bash
# Repo-local invisible install (inner .gitignore = '*')
./cog-audit install --scope repo --repo /path/to/target-repo --ide all

# Team-shared Thin Skill install (inner .gitignore = 'bin/')
./cog-audit install --scope repo --repo /path/to/target-repo --track-skill

# Global install for Antigravity and Claude Code
./cog-audit install --scope global --ide all
```

### Binary Footprint & Packaging Posture

Standalone compiled binaries bundle the **irreducible Bun runtime** (JavaScriptCore, Zig runtime, and SQLite): historically `~95–115 MB` uncompressed (`~45–55 MB` compressed) on earlier Bun releases and **`~161–163 MB` uncompressed (`~76–77 MiB` compressed)** on Bun `1.5.0`, while `cog-audit`'s own code, embedded UI, vendored Cytoscape, and skill files account for `< 0.8 MB` (`~0.5%` of total binary size). Compiled builds pass `--minify --sourcemap=none` and **intentionally avoid UPX or executable packers**, which trigger false-positive quarantine alerts in Windows Defender and enterprise EDR agents on unsigned binaries. Environments that prohibit large or unsigned executables will be served by the planned **`< 600 KB` text-only `cog-audit-zero-bin` edition (`v0.3.0`)**.

### 2. Source Checkout (Dev Mode — `bun link` + Symlink)
Run inside WSL/Linux/macOS (or Windows with Bun installed) from the repository root:

```bash
cd /path/to/cog-audit
bun install
bun link
command -v cog-audit
```

```bash
# Google Antigravity
mkdir -p ~/.gemini/antigravity/skills
ln -sfn /path/to/cog-audit ~/.gemini/antigravity/skills/cog-audit

# Claude Code
mkdir -p ~/.claude/skills
ln -sfn /path/to/cog-audit ~/.claude/skills/cog-audit
```

> `SKILL.md` resolves the CLI in 4 tiers: `<skill_dir>/bin/cog-audit(.exe)` → `$PATH` → `bun run <skill_dir>/src/cli.ts` → Thin Skill Auto-Bootstrap (explicit user confirmation + `SHA256SUMS.txt` verification).

### 3. Quick Start

```bash
# 1. Optional first-time discovery for a repository without .cog-audit.json
cog-audit discover --repo /path/to/target-repo

# 2. Stage 1: Collect deterministic skeleton, skeleton-brief.md, and corpus chunks
cog-audit collect --repo /path/to/target-repo

# Optional: Override token gate threshold (default: 1000000, min: 1000)
cog-audit collect --repo /path/to/target-repo --single-pass-max-tokens 150000

# 3. Stage 2: Run the cog-audit Skill in Antigravity or Claude Code (Specialists 2A -> 2B)

# 4. Stage 3a: Validate schemas, references & disk quotes
cog-audit validate --skeleton /tmp/cog-audit/target/skeleton.json \
                   --delta /tmp/cog-audit/target/delta.json \
                   --flows /tmp/cog-audit/target/flows.json

# 4. Stage 3b: Bundle single-file offline HTML (full | defects_only | flows_only)
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --delta /tmp/cog-audit/target/delta.json \
                 --flows /tmp/cog-audit/target/flows.json

# Defects-only (skip Lens 5) or flows-only (skip cognitive defect audit)
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --delta /tmp/cog-audit/target/delta.json
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --flows /tmp/cog-audit/target/flows.json --flows-only

# 5. Optional: Compare against a previous audit snapshot
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --delta /tmp/cog-audit/target/delta.json \
                 --flows /tmp/cog-audit/target/flows.json \
                 --compare /tmp/cog-audit/target/cog-audit-prev.html
```

---

## Repository Layout

```text
cog-audit/
├── README.md                 # Project overview and usage
├── llms.txt                  # Compact (<= 2 KB) agentic install discovery
├── ARCHITECTURE.md           # System topology, trust boundaries, and validation protocol
├── AGENTS.md                 # Engineering governance for developing cog-audit
├── .agents/
│   └── spec/                 # Sequential numbered specifications (SDD source of truth)
│       ├── README.md
│       ├── 001-core-pipeline-and-schemas.md
│       ├── 002-cognitive-audit-skill.md
│       ├── 003-offline-html-viewer-ux.md
│       ├── 004-distribution-binaries-and-install.md
│       ├── 005-scale-map-reduce-and-zero-binary-edition.md
│       └── 006-execution-flows-and-multi-subagent-orchestration.md
├── docs/
│   └── adr/                  # Architectural Decision Records (ADR-001 through ADR-013)
│       └── README.md
├── SKILL.md                  # Thin Orchestrator entry point (v0.2.0)
├── references/
│   ├── cognitive-rules.md    # Specialist 2A rules, Schema D & opt-in map_reduce
│   └── flow-extraction.md    # Specialist 2B manual & Schema E contract
├── scripts/                  # Release builder & thin verified bootstrappers (outside src/)
├── src/                      # Bun/TypeScript CLI & pipeline modules (<= 500L each, zero network)
├── ui/                       # Modular offline viewer assets bundled into cog-audit.html
└── tests/                    # Automated unit, grounding, diff, install, and fixture tests
```

---

## Documentation Index

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — End-to-end topology, module boundaries, security/ZDR model, and benchmark protocol.
- **[AGENTS.md](AGENTS.md)** — Mandatory rules and workflow for agents contributing to `cog-audit`.
- **[.agents/spec/README.md](.agents/spec/README.md)** — Sequential index of formal engineering specifications (`001`–`006`).
- **[docs/adr/README.md](docs/adr/README.md)** — Index of all Architectural Decision Records (`ADR-001`–`ADR-013`).
- **[llms.txt](llms.txt)** — Machine-readable release matrix and install protocol for AI agents.

---

## Language & Privacy Posture

- **Core Language:** CLI, schemas, UI chrome, skill instructions, specs, and ADRs are standardized in **`en-US`**. Finding prose defaults to `en-US` and adapts to the requested language (`--report-lang` or user prompt), while `evidence[].quote` is always preserved **verbatim** in the audited file's original language.
- **Zero Data Retention (ZDR):** `cog-audit` contains no LLM SDKs, makes no HTTP requests, loads no remote scripts/fonts, and sends no telemetry.

---

## Roadmap (Post-v0.1 / Future Releases)

- **Zero-Binary / Pure-Cognitive Edition (`cog-audit-zero-bin`, `v0.3.0`):** Text-only `< 600 KB` companion package inheriting all 5 lenses via OS-native HTML assembly over split `ui/*` templates with an amber `Pure-Cognitive · Self-Reported` grounding badge.
- **SSOT Skill Consolidation (`v0.3.1`):** Pure refactoring consolidating canonical cognitive rules under `skills/shared/` with deterministic generation and an anti-drift test gate.
- **Language-Agnostic Historical Reference Resolution (Future):** Replacing static EN/PT legacy-column regexes with structural table heuristics (e.g., `old -> new` column pairs) and optional Stage 2 contextual annotation of deterministic `broken_ref` candidates across any human language without silently deleting findings.
