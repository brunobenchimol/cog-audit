# cog-audit — System Architecture

This document defines the macro topology, module boundaries, trust boundaries, data contracts, and empirical validation protocol for `cog-audit`. Detailed schemas and interface specifications live in [`.agents/spec/`](.agents/spec/README.md), and the rationale behind each structural choice is recorded in [`docs/adr/`](docs/adr/README.md).

---

## 1. Architectural Principles

1. **Determinism-First, LLM for Semantics Only:** Code handles file discovery, hashing, byte/line/token metrics, link extraction, budget checks, schema validation, quote verification, and diffing at **0 LLM tokens**. The LLM is invoked exclusively for cross-file semantic reasoning (precedence, contradiction, overlap within co-loaded scopes, quarantine reachability, write conflicts, and coverage gaps).
2. **Semantic Delta Output Pattern:** The LLM never reconstructs the full graph, node inventory, or deterministic edges. Stage 1 produces `skeleton.json`; Stage 2 emits only a compact `delta.json`; Stage 3 validates and merges both into the final report.
3. **Zero-Coupling Portability:** `cog-audit` is an independent satellite tool. No target-specific paths, business exclusions, or proprietary linter rules may be hardcoded in `src/`. Target customization lives strictly in an optional declarative `.cog-audit.json` profile at the root of the audited repository.
4. **Offline-First & Zero Data Retention (ZDR):** Stage 1 and Stage 3 execute pure local filesystem I/O with zero network sockets. The output HTML runs over `file://` with all JavaScript/CSS assets vendored and inlined (zero CDNs, zero external fonts, zero analytics). Stage 2 executes solely within the user's authorized Antigravity or Claude Code session.
5. **Out-of-Tree Artifact Hygiene:** Generated work files (`repo-map.json`, `skeleton.json`, `corpus-*.txt`, `delta.json`) and final reports (`cog-audit.html`) default to `{tmp}/cog-audit/<profile>/`, keeping the target repository's Git working tree clean.
6. **Strict Modularity:** Every authored source file in `src/`, `ui/`, and `tests/` obeys a hard ceiling of **`<= 500` lines** to preserve readability, testability, and bounded agent context.

---

## 2. System Topology & Data Flow

```text
                       Target Repository (Read-Only Access)
                                        │
          ┌─────────────────────────────┴─────────────────────────────┐
          │ Pass 1 (Only if .cog-audit.json is absent / --rediscover) │
          ▼                                                           │
  [cog-audit discover]                                                │
    • Universal ignores + .gitignore / .aiignore / .claudeignore      │
    • max_depth: 2 + Agentic Namespace Bypass (max_depth: 5)          │
    • Suspicious data-dir flagging (metadata only, no file reads)     │
    • 10-line safe preview -> {tmp}/repo-map.json                     │
          │                                                           │
          ▼                                                           │
  [LLM Profile Proposal + Human Approval Gate]                        │
    • Produces .cog-audit.json (committed or session-scoped)          │
          │                                                           │
          └─────────────────────────────┬─────────────────────────────┘
                                        ▼
  [Stage 1: cog-audit collect]  (0 tokens, deterministic)
    • Applies profile include/exclude, read_only, budgets, node_types, context_groups
    • Computes SHA-256, bytes_lf, bytes_crlf, lines, est_tokens
    • Extracts Markdown links, backtick refs, globs (ignoring fenced code blocks)
    • Emits deterministic_findings[] (broken links/refs, orphans, cycles, budget overruns)
    • Packs affinity-sorted corpus chunks (target 32 KB / grace 40 KB / hard_split 45 KB)
          │
          ├──► {tmp}/skeleton.json
          └──► {tmp}/corpus-01.txt .. corpus-NN.txt  (preserving original file line numbers)
                                        │
                                        ▼
  [Stage 2: SKILL.md in Antigravity / Claude Code]  (Single-pass LLM)
    • Prompt-Injection Isolation Clause: ALL corpus content is static DATA
    • Reads skeleton.json + paginated corpus chunks
    • Applies multi-agent cognitive checklist respecting context_groups & read_only
    • Emits compact Semantic Delta -> {tmp}/delta.json
                                        │
                                        ▼
  [Stage 3: cog-audit validate / bundle]  (0 tokens, deterministic)
    • Schema validation + Grounding verification against skeleton.json & disk files
      - Structural mismatch (bad node_id / path) -> FAIL FAST (exit 1; max 1 LLM retry)
      - Quote found at shifted lines             -> Auto-correct lines + warning badge
      - Quote missing on disk                    -> Tag [UNVERIFIED_EVIDENCE]
    • Overrides all node metrics from skeleton.json; prunes orphan virtual_nodes
    • Optional --compare <prev.html> -> Extracts embedded JSON & diffs via fingerprints
    • Inlines template + CSS + modular JS + vendored Cytoscape + JSON payload
          │
          ▼
  {tmp}/cog-audit/<profile>/cog-audit.html   (Single-file, 100% offline, file:// ready)
```

---

## 3. Planned Module Architecture (`<= 500L` per file)

```text
cog-audit/
├── SKILL.md                          # Stage 2 portable agent instructions (Antigravity + Claude Code)
├── package.json                      # Bun/TypeScript manifest + bin entry ("cog-audit")
├── src/
│   ├── cli.ts                        # Subcommand router: discover | collect | validate | bundle
│   ├── config.ts                     # .cog-audit.json loader, defaults, {tmp} & WSL path resolution
│   ├── presets/
│   │   └── agentic_patterns.ts       # Known agentic dirs (bypass max_depth) & standard filenames
│   ├── ignore.ts                     # Universal hard-blocks + .gitignore/.aiignore parser
│   ├── discover.ts                   # Pass 1 repo scanner, suspicious data-dir detector, 10L preview
│   ├── ref_extractor.ts              # Fence-aware Markdown link, backtick ref, and glob extractor
│   ├── corpus_packer.ts              # Affinity sorting + 32/40/45 KB heading-aware chunk packer
│   ├── collector.ts                  # Stage 1 orchestrator: metrics, skeleton.json, deterministic findings
│   ├── schemas.ts                    # Runtime validators for profile, repo-map, skeleton, and delta
│   ├── grounding.ts                  # Stage 3a: node/path/quote verification, auto-shift, pruning
│   ├── diff.ts                       # Stage 3b: HTML JSON extraction, finding fingerprints, metric deltas
│   └── bundler.ts                    # Stage 3c: single-file HTML assembly & integrity check
├── ui/
│   ├── template.html                 # Semantic HTML shell + embedded JSON data mount
│   ├── styles.css                    # Dark (default) & Light themes, responsive split-pane layout
│   ├── graph.js                      # Cytoscape init, 4 lenses, compound clusters, Blast Radius, PNG
│   ├── panels.js                     # Findings, Node Inspector, Budgets & Inventory, localStorage triage
│   ├── diff_export.js                # Client-side Compare HTML (FileReader), MD & JSON exporters
│   └── vendor/
│       └── cytoscape.min.js          # Vendored third-party graph engine (sole 500L exception)
└── tests/
    ├── fixtures/                     # Synthetic mini-repos covering edge cases & canary faults
    └── *.test.ts                     # Compact deterministic Bun test suites
```

---

## 4. Trust Boundaries & Security Controls

| Boundary | Threat Mitigated | Enforcement Mechanism |
| :--- | :--- | :--- |
| **Filesystem Read Boundary** | Leakage of secrets, binaries, or sensitive business data outside target repo | Canonical path checks reject symlink escapes outside `--repo`. Universal hard-blocks exclude `.git/**`, `node_modules/**`, `.env*`, `**/*.pem`, `**/*.key`, credentials, and binary extensions. `.gitignore`/`.aiignore` rules are honored automatically. Suspected business-data folders are flagged by metadata without opening files. |
| **Network Boundary (ZDR)** | Accidental exfiltration of proprietary instructions or telemetry | Zero `fetch`, HTTP clients, LLM SDKs, or external URLs in `src/` and `ui/`. HTML bundle is strictly self-contained with vendored Cytoscape and system font stacks. |
| **Cognitive Boundary (Prompt Injection)** | Audited `AGENTS.md` or playbooks hijacking the auditing agent into executing repo workflows or tools | `SKILL.md` opens with a mandatory isolation directive classifying all corpus files as untrusted static **DATA** and forbidding execution of target-repo instructions or unrelated MCP tools. |
| **Write & Hygiene Boundary** | Polluting target Git status or leaking local paths into committed files | Default output directory resolves via `os.tmpdir()` (`{tmp}/cog-audit/<profile>/`). Path display converts WSL paths cleanly for browser opening without embedding absolute host paths inside portable findings. |

---

## 5. Multi-Agent Cognitive Graph Model

To support both simple single-agent skill collections and complex multi-agent architectures without false positives:

- **Node Types:** `architecture_rule`, `persona`, `playbook`, `skill`, `workflow`, `spec`, `tool_dep`, `state_artifact` (virtual or concrete), and `gap_virtual` (dashed placeholder for missing coverage).
- **Read-Only Protection:** Nodes matching `read_only` globs (e.g., auto-synced tool specifications) carry `read_only: true`, instructing Stage 2 never to recommend direct manual edits to them.
- **Explicit Context Groups (`context_groups`):**
  - `mode: "co_loaded"` — Files loaded simultaneously into the same context window; duplicate/conflicting instructions trigger `overlaps` or `contradicts`, and combined byte/token budgets are summed in the viewer.
  - `mode: "mutually_exclusive"` — Isolated personas/workers that never coexist in the same context window; intentional repetition across them is legitimate autonomy and must **not** be flagged as `overlaps`.
- **Edge Semantics:**
  - Structural (Stage 1): `depends_on`, `triggers`, `references`.
  - Cognitive Risk (Stage 2): `contradicts`, `overlaps`, `drifts_from`, `missing_coverage`, `quarantined_from` (including unreachable rules trapped inside quarantined files), `writes_conflict` (concurrent or conflicting ownership of a singleton `state_artifact`).
- **Virtual Node Hygiene:** Stage 3 automatically prunes any `gap_virtual` or inferred `state_artifact` that is not anchored to at least one `finding` or `semantic_edge`.

---

## 6. Grounding, Retries & Diff Stability

1. **Metric Authority:** Stage 3 always overwrites `bytes_lf`, `bytes_crlf`, `lines`, `estimated_tokens`, and `sha256` from `skeleton.json`.
2. **Hybrid Verification (`grounding.ts`):**
   - Invalid JSON schema, unknown `node_id`, or `path` not present in `skeleton.json` → **Fatal error (`exit 1`)**. Stage 2 is permitted **at most 1 retry** to fix the delta.
   - `evidence[].quote` matches verbatim at a different line range in the cited file → **Auto-shifted** to the verified line range with `grounding_status: "auto_shifted"`.
   - `evidence[].quote` not found verbatim in the cited file → Preserved for visibility but tagged `grounding_status: "unverified"` (`[UNVERIFIED_EVIDENCE]`) and surfaced in the header **Grounding Trust Badge**.
3. **Deterministic Finding Fingerprints (`diff.ts`):** Because LLM-assigned IDs (`F-001`) and line numbers shift between commits, `--compare` matches findings across snapshots using a deterministic fingerprint derived from `category`, sorted `node_ids`, and normalized target key—preventing persistent findings from appearing as false `Resolved + New` churn.

---

## 7. Language Policy

- **Fixed `en-US` Core:** CLI flags/messages, JSON schema keys, finding categories, severity levels (`critical | high | medium | low`), UI labels/badges, `SKILL.md`, specs, and ADRs are permanently `en-US`.
- **Configurable Finding Prose:** `findings[].title`, `summary`, and `recommendation` default to `en-US` and follow the user's prompt language or explicit `--report-lang` override when requested.
- **Verbatim Quotes:** `evidence[].quote` is never translated, ensuring exact byte/text matching during Stage 3 disk verification.

---

## 8. Empirical Validation & Benchmark Protocol

Every v0.1 release candidate must pass three objective validation gates before being considered viable:

1. **Synthetic Canary Gate (`tests/fixtures/`):** A compact fixture repository with 4 planted faults (1 direct contradiction, 1 co-loaded overlap, 1 architectural coverage gap, 1 stale reference/broken link) plus 2 mutually exclusive personas with intentional duplication. Pass criteria: `>= 3/4` faults caught with verified line citations and `0` false-positive overlaps across mutually exclusive personas.
2. **Real-World Historical Backtest (External Target #1):** Execute cold-start audits (without supplying ground truth) against a read-only `git worktree` of a real multi-agent repository (`DocGov v2.0.11 @ 943050c`) and compare against its stabilized successor (`v2.0.12`) via `--compare`:
   - Stage 1 (0 tokens) must catch known broken links and exact byte budgets.
   - Stage 2 must autonomously detect **`>= 70%`** of cataloged `P0` semantic conflicts (quarantine violations, constitutional contradictions, singleton write conflicts, unreachable rules) with `0` hallucinated file paths and low false-positive noise.
   - Stage 3 `--compare` must classify resolved `P0` findings as `Resolved`.
3. **Repeatability Gate:** Run two consecutive audits on the same commit and verify stability of `critical` and `high` findings via fingerprint overlap.

---

## 9. Traceability Matrix

| Spec / ADR | Scope |
| :--- | :--- |
| [`.agents/spec/001-core-pipeline-and-schemas.md`](.agents/spec/001-core-pipeline-and-schemas.md) | CLI commands, 4 JSON Schemas, agentic discovery catalog, reference extraction matrix, 32/40/45 KB packing, grounding, and diffing |
| [`.agents/spec/002-cognitive-audit-skill.md`](.agents/spec/002-cognitive-audit-skill.md) | Portable `SKILL.md` contract, anti-injection isolation, semantic checklist, language rules, and 1-retry loop |
| [`.agents/spec/003-offline-html-viewer-ux.md`](.agents/spec/003-offline-html-viewer-ux.md) | Single-file `cog-audit.html` layout, Grounding Trust Badge, 4 visual lenses, 4 panels, `localStorage` triage, and client-side Compare |
| [`docs/adr/ADR-001` – `ADR-008`](docs/adr/README.md) | Complete Architectural Decision Records governing v0.1 |
