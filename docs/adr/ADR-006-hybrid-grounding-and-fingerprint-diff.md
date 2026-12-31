# ADR-006: Hybrid Grounding Verification, 1-Retry Cap & Fingerprint Diffing

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md), [Spec 003](../../.agents/spec/003-offline-html-viewer-ux.md)

---

## Context

An architectural auditor loses engineering trust immediately if it hallucinates file paths, invents node IDs, reports stale byte counts, or cites non-existent line ranges. At the same time, overly rigid validation that discards an entire audit over a minor 2-line offset wastes LLM tokens and creates brittle retry loops.

A second reliability problem occurs when comparing two snapshots (`--compare <prev.html>`): LLMs routinely renumber finding IDs (`F-001` → `F-003`) and shift line numbers between commits. Naive diffing by `id` or `line_start` misclassifies persistent issues as false `Resolved + New` churn.

---

## Decision

1. **Stage 1 Metric Authority:** Stage 3 (`grounding.ts`) ALWAYS populates and overwrites all quantitative node properties (`bytes_lf`, `bytes_crlf`, `lines`, `estimated_tokens`, `sha256`, `read_only`, `context_groups`) directly from `skeleton.json`. Stage 2 never emits node metrics.
2. **Hybrid Grounding Verification (`grounding.ts`):** Stage 3 validates `delta.json` in two tiers before bundling `cog-audit.html`:
   - **Tier 1 — Fatal Structural Errors (`exit 1`):**
     - Any JSON Schema violation (`additionalProperties: false`, missing required fields, invalid enum values).
     - Any `source`, `target`, or `node_ids[]` referencing a `node_id` absent from both `skeleton.json` and `delta.json`'s `virtual_nodes[]`.
     - Any `evidence[].path` that does not exist in `skeleton.json` (or attempts path traversal outside `--repo`).
     - Any `line_start > line_end` or `line_start < 1`.
     - Fatal errors emit a compact, structured diagnostic list so the agent can fix `delta.json` cleanly.
   - **Tier 2 — Resilient Evidence Verification (Non-Fatal, Tracked):**
     - For each `evidence` item, Stage 3 reads the real file from disk and checks `quote` against `[line_start..line_end]` (comparing trimmed lines / normalized whitespace within the span):
       - **Exact/Span Match:** `grounding_status = "verified"`.
       - **Quote Found Elsewhere in Same File:** Stage 3 updates `line_start` and `line_end` to the verified disk coordinates, records original lines in `original_lines`, and marks `grounding_status = "auto_shifted"`.
       - **Quote Not Found in File:** Stage 3 clamps out-of-bounds line numbers if needed, preserves the finding for human inspection, and marks `grounding_status = "unverified"` (rendered as `[UNVERIFIED_EVIDENCE]` in the UI).
   - **Header Trust Summary:** Stage 3 aggregates `verified`, `auto_shifted`, and `unverified` counts into `meta.grounding_summary` so the HTML header displays an immediate **Grounding Trust Badge**.
3. **Hard Cap of 1 Retry:** `SKILL.md` permits **at most 1 retry** if `cog-audit validate --delta` or `cog-audit bundle` returns a fatal `exit 1`. If the second attempt still fails fatal validation, the agent MUST halt and surface the exact schema/grounding errors to the user rather than looping indefinitely.
4. **Deterministic Finding Fingerprints (`diff.ts`):** Stage 3 computes a deterministic `fingerprint` for every finding (both deterministic and cognitive) independent of LLM-assigned IDs and exact line numbers:
   ```text
   fingerprint = sha256(source + "|" + category + "|" + sorted(unique(node_ids)).join(",") + "|" + normalized_target_key).slice(0, 16)
   ```
   Where `normalized_target_key` is:
   - For deterministic findings: normalized target path/pattern/budget rule.
   - For cognitive findings: an explicit optional `topic_key` (short canonical snake_case slug emitted by Stage 2, e.g., `spec_quarantine_conflict`, falling back to normalized sorted `semantic_edges` relations if omitted).
   `--compare <prev.html>` extracts `<script id="cog-audit-data">` from the previous HTML and classifies findings strictly by `fingerprint` into `Resolved`, `Persistent`, and `New`, alongside per-node byte/token deltas and added/removed edges.

---

## Alternatives Considered

- **Pure fail-fast on any quote/line mismatch:** Rejected because a 2-line drift in a 15-finding audit would discard 14 valid findings or waste a full LLM retry unnecessarily.
- **Pure lenient mode (silently accept invented node IDs or unknown fields):** Rejected because invented keys break deterministic HTML rendering and fabricated node IDs corrupt Cytoscape graph topology.
- **Unbounded retry loops:** Rejected due to context bloat and token burn when an LLM misunderstands a schema rule.
- **Diffing by LLM-assigned `finding.id` or fuzzy title matching:** Rejected because IDs renumber every run and fuzzy title thresholds are non-deterministic across languages (`--report-lang`).

---

## Consequences

### Positive
- Guarantees 100% schema integrity for deterministic HTML bundling while gracefully absorbing minor line-number offsets.
- Gives engineers instant visibility into audit reliability via the Grounding Trust Badge.
- Produces stable, low-churn `Resolved | Persistent | New` diffs across commits and across report languages.

### Trade-offs & Mitigations
- **Adding `topic_key` to `delta.json` findings adds one small field for the LLM:** Mitigated by keeping it a short `snake_case` English slug validated by regex (`^[a-z0-9_]{3,64}$`), which also keeps fingerprints language-independent even when `--report-lang` changes.
