# ADR-002: Three-Stage Hybrid Pipeline & Semantic Delta Contract

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md)

---

## Context

Evaluating the current ecosystem of graph and memory tools for Markdown-driven agent repositories revealed a clear architectural gap:

- **Code Graphs** (e.g., SpannerCG, CodeGraph, Serena) depend on programming language ASTs, SCIP indexes, or LSP servers. On repositories composed primarily of `AGENTS.md`, `SKILL.md`, personas, playbooks, and ADRs, they produce empty or structurally blind graphs.
- **Memory & GraphRAG Engines** (e.g., Cognee, Graphiti) are designed for continuous conversational memory and chunk documents into vectors or extracted triplets. Chunking frequently obscures subtle normative contradictions between distant files (e.g., a root constitution vs. a deep playbook).
- **Full-Graph LLM Generation** (asking an LLM to read all Markdown files and emit the entire graph JSON, including all nodes, metrics, file hashes, and structural links) suffers from high output token cost, JSON truncation/formatting errors, hallucinated metrics, and poor cross-run repeatability.
- **Lexical Static Linters** (e.g., n-gram similarity) generate excessive false positives on normative prose while missing logical conflicts.

In practice, typical agent cognitive architectures (`~20–50` Markdown files, `~50k–100k` tokens) fit comfortably inside a single modern LLM context window.

---

## Decision

1. **Three-Stage Hybrid Pipeline:** Separate deterministic mechanics (`0` LLM tokens) from semantic judgment:
   - **Stage 1 (`cog-audit collect`, deterministic):** Scans files per profile, computes exact hashes and size metrics, extracts structural references (`depends_on`, `triggers`, `references`), records mechanical defects (`deterministic_findings[]`), and writes `skeleton.json` plus paginated corpus chunks.
   - **Stage 2 (`SKILL.md`, single-pass LLM):** Runs on demand inside an authorized Antigravity or Claude Code session. Reads `skeleton.json` and all corpus chunks in a single structured pass to retain full cross-file visibility.
   - **Stage 3 (`cog-audit validate` / `cog-audit bundle`, deterministic):** Validates schemas, performs hybrid grounding verification against disk, merges `skeleton.json` + `delta.json`, computes optional `--compare` diffs, and outputs a single offline HTML report.
2. **Semantic Delta Output Pattern (`delta.json`):** Stage 2 MUST NEVER re-emit existing nodes, file paths, hashes, token counts, or healthy structural edges. It outputs **exclusively** a compact `delta.json` containing:
   - `schema_version`, `report_lang`, `audit_summary`
   - `virtual_nodes[]` (only `gap_virtual` or inferred `state_artifact` nodes referenced by at least one risk edge or finding)
   - `semantic_edges[]` (risk/cognitive relations only)
   - `findings[]` (semantic findings with exact file/line citations and verbatim quotes)
3. **Closed-Schema Enforcement for Deterministic Bundling:** To guarantee that `cog-audit bundle` can build `cog-audit.html` deterministically without defensive guesswork, `delta.json` is enforced against a strict closed JSON Schema (`additionalProperties: false` on every object, fixed enum vocabularies for `severity`, `category`, `relation`, and `type`, and explicit required fields). Any invented key, missing required property, or invalid enum triggers an immediate `exit 1` in `cog-audit validate --delta` with compact error feedback (capped at 1 LLM retry per ADR-006).
4. **Single-Pass LLM Execution in v0.1:** Avoid multi-agent sub-auditor orchestration in v0.1. Multi-agent splitting adds coordination overhead and risks fragmenting cross-file contradiction detection when the full corpus already fits in one window.

---

## Alternatives Considered

- **Adopt an existing Code Graph or GraphRAG MCP server:** Rejected because Code Graphs ignore prose semantics and GraphRAG chunking degrades cross-file contradiction recall while adding background daemon complexity.
- **Have the LLM output the complete merged graph JSON:** Rejected due to output-token bloat, metric hallucinations, and schema fragility.
- **Launch parallel specialist sub-auditors in v0.1:** Deferred; will only be considered in a future spec if single-pass recall fails the real-world historical benchmark or target repositories routinely exceed single-window capacity.

---

## Consequences

### Positive
- Dramatically smaller, faster, and more reliable LLM output (`delta.json` is typically a few kilobytes instead of reconstructing the entire repo graph).
- Deterministic Stage 3 bundling is completely insulated from LLM field invention via `additionalProperties: false` validation.
- Full-context single-pass reasoning maximizes detection of subtle multi-file contradictions without vector-store infrastructure.

### Trade-offs & Mitigations
- **Requires on-demand execution rather than real-time background sync:** Aligned with actual engineering usage (run before major architectural milestones or skill refactors).
- **Large corpora (`> 150k` tokens) may eventually strain single-pass execution:** Mitigated by keeping Stage 1/Stage 3 decoupled from Stage 2 orchestration so parallel sub-auditors can be introduced later without changing `skeleton.json`, `delta.json`, or `cog-audit.html`.
