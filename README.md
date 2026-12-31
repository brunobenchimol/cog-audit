# cog-audit

**Cognitive Architecture Auditor for Markdown-Driven AI Agent Repositories.**

`cog-audit` is a lightweight, offline-first CLI and portable Agent Skill (compatible with **Google Antigravity** and **Claude Code**) that inspects an AI agent's instruction corpus—`AGENTS.md`, `SKILL.md`, personas, playbooks, workflows, specs, and ADRs—to uncover cross-file contradictions, scope overlaps, quarantine leaks, write conflicts, architectural drift, and coverage gaps.

Instead of spinning up background daemons, vector databases, or third-party SaaS accounts, `cog-audit` combines deterministic local analysis with on-demand full-context LLM reasoning and compiles everything into a **single, offline interactive HTML report (`cog-audit.html`)** with a Cytoscape graph, bidirectional Audit Report, budget inventory, and version-to-version diffing.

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
  cog-audit collect   ──►  skeleton.json + adaptive corpus chunks (32 / 40 / 45 KB)
                           • Exact SHA-256, bytes (LF/CRLF), lines, estimated tokens
                           • Structural edges (links, backtick refs, globs)
                           • Deterministic findings (broken links/refs, orphans, cycles, budgets)

[Stage 2 — Cognitive Audit Skill, LLM in Antigravity / Claude Code]
  SKILL.md            ──►  delta.json (Semantic Delta ONLY — never re-emits nodes or metrics)
                           • Runs under strict Prompt-Injection Isolation (files treated as DATA)
                           • Emits semantic risk edges, virtual gaps/artifacts, and cited findings

[Stage 3 — Grounding Validator & Single-File Bundler, 0 tokens]
  cog-audit bundle    ──►  {tmp}/cog-audit/<profile>/cog-audit.html
                           • Overrides metrics from skeleton.json (zero LLM math)
                           • Verifies every node_id, file path, and verbatim quote on disk (max 1 retry)
                           • Optional --compare <prev.html> using deterministic finding fingerprints
                           • Packs Cytoscape graph + Audit Report + embedded JSON into 1 offline HTML
```

---

## Key Capabilities

- **Repository-Agnostic Discovery (`discover`):** Respects `.gitignore` (plus `.aiignore`, `.claudeignore`, `.cursorignore`), uses `max_depth: 2` by default while automatically bypassing depth limits for standard agentic namespaces (`.agents/`, `.claude/`, `.gemini/`, `.cursor/rules/`, `.github/instructions/`, etc.), flags suspected business-data folders without reading their content, and extracts safe 10-line previews for poorly formatted Markdown files.
- **Adaptive Soft-Ceiling Corpus Packing:** Groups files by `context_group` and directory affinity using a `32 KB` soft target, `40 KB` grace band, and `45 KB` hard split ceiling (splitting only at Markdown headings) while preserving original source line numbers (`0042 | ...`).
- **Multi-Agent Graph Taxonomy:** Models `architecture_rule`, `persona`, `playbook`, `skill`, `workflow`, `spec`, `tool_dep`, `state_artifact`, and `gap_virtual` nodes, `read_only` synced specs, explicit `context_groups` (`co_loaded` vs. `mutually_exclusive`), and risk edges (`contradicts`, `overlaps`, `drifts_from`, `missing_coverage`, `quarantined_from`, `writes_conflict`).
- **Hybrid Grounding & Anti-Hallucination:** Structural errors (`node_id` or `path` mismatch) fail fast; valid verbatim quotes shifted by a few lines auto-correct with a warning; unverified quotes are tagged `[UNVERIFIED_EVIDENCE]`. Strictly capped at **1 retry**.
- **Rich Offline 4-Lens HTML Viewer (`cog-audit.html`):** Opens directly via `file://` with zero CDN dependencies. Defaults to **Risk View** (preventing hub-node hairballs) with one-click switching to **Isolation & Context** (compound clusters), **Budget Heatmap**, and **Full Topology**, paired with a 4-tab side panel (`Findings`, `Node Inspector`, `Budgets & Inventory`, `Diff`), offline `localStorage` triage, client-side `Compare HTML...`, and Markdown/JSON/PNG export.
- **Out-of-Tree Output & Strict ZDR:** Writes all intermediate artifacts and `cog-audit.html` outside the audited Git tree (`{tmp}/cog-audit/<profile>/`). Stage 1 and Stage 3 make zero network calls; Stage 2 runs exclusively inside your authorized Antigravity or Claude Code session.

---

## Installation & Usage

`cog-audit` is designed for **dual distribution** from a single checkout (powered by **Bun + TypeScript**, with no Python dependency):

### 1. Install the Standalone CLI (`bun link`)
Run inside WSL/Linux/macOS from the repository root:

```bash
cd /path/to/cog-audit
bun install
bun link
command -v cog-audit
```

### 2. Install the Portable Agent Skill (Symlink)
Link the repository root so `SKILL.md` and `src/cli.ts` resolve cleanly in both agents:

```bash
# Google Antigravity
mkdir -p ~/.gemini/antigravity/skills
ln -sfn /path/to/cog-audit ~/.gemini/antigravity/skills/cog-audit

# Claude Code
mkdir -p ~/.claude/skills
ln -sfn /path/to/cog-audit ~/.claude/skills/cog-audit
```

> If `cog-audit` is not on `$PATH`, `SKILL.md` automatically falls back to `bun run <skill_dir>/src/cli.ts`.

### 3. Quick Start

```bash
# 1. Optional first-time discovery for a repository without .cog-audit.json
cog-audit discover --repo /path/to/target-repo

# 2. Stage 1: Collect deterministic skeleton and paginated corpus chunks
cog-audit collect --repo /path/to/target-repo

# 3. Stage 2: Run the cog-audit Skill in Antigravity or Claude Code to produce delta.json

# 4. Stage 3: Validate grounding and bundle the single-file offline HTML report
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --delta /tmp/cog-audit/target/delta.json

# 5. Optional: Compare against a previous audit snapshot
cog-audit bundle --skeleton /tmp/cog-audit/target/skeleton.json \
                 --delta /tmp/cog-audit/target/delta.json \
                 --compare /tmp/cog-audit/target/cog-audit-prev.html
```

---

## Repository Layout

```text
cog-audit/
├── README.md                 # Project overview and usage
├── ARCHITECTURE.md           # System topology, trust boundaries, and validation protocol
├── AGENTS.md                 # Engineering governance for developing cog-audit
├── .agents/
│   └── spec/                 # Sequential numbered specifications (SDD source of truth)
│       ├── README.md
│       ├── 001-core-pipeline-and-schemas.md
│       ├── 002-cognitive-audit-skill.md
│       └── 003-offline-html-viewer-ux.md
├── docs/
│   └── adr/                  # Architectural Decision Records (ADR-001 through ADR-008)
│       └── README.md
├── SKILL.md                  # Portable Stage 2 Skill (implemented per Spec 002)
├── src/                      # Bun/TypeScript CLI & pipeline modules (<= 500L each)
├── ui/                       # Modular offline viewer assets bundled into cog-audit.html
└── tests/                    # Automated unit, grounding, diff, and fixture tests
```

---

## Documentation Index

- **[ARCHITECTURE.md](ARCHITECTURE.md)** — End-to-end topology, module boundaries, security/ZDR model, and benchmark protocol.
- **[AGENTS.md](AGENTS.md)** — Mandatory rules and workflow for agents contributing to `cog-audit`.
- **[.agents/spec/README.md](.agents/spec/README.md)** — Sequential index of formal engineering specifications (`001`–`003`).
- **[docs/adr/README.md](docs/adr/README.md)** — Index of all Architectural Decision Records (`ADR-001`–`ADR-008`).

---

## Language & Privacy Posture

- **Core Language:** CLI, schemas, UI chrome, skill instructions, specs, and ADRs are standardized in **`en-US`**. Finding prose defaults to `en-US` and adapts to the requested language (`--report-lang` or user prompt), while `evidence[].quote` is always preserved **verbatim** in the audited file's original language.
- **Zero Data Retention (ZDR):** `cog-audit` contains no LLM SDKs, makes no HTTP requests, loads no remote scripts/fonts, and sends no telemetry.
