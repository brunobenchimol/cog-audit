# ADR-005: Multi-Agent Taxonomy, Context Groups & Prompt-Injection Isolation

- **Status:** Accepted
- **Date:** 2026-12-30
- **Related Specs:** [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md), [Spec 003](../../.agents/spec/003-offline-html-viewer-ux.md)

---

## Context

Flat skill-graph taxonomies (`skill`, `rule`, `depends_on`, `contradicts`, `overlaps`) are sufficient for single-agent prompt folders, but break down on multi-agent architectures with isolated workers, shared state artifacts, and quarantine boundaries. Three concrete failure modes must be prevented from v0.1:

1. **Accidental Prompt Injection During Audit:** Loading complete `AGENTS.md`, orchestrator instructions, and playbooks into Stage 2 causes LLMs to *obey* the audited repository's startup workflows or invoke unrelated tools instead of auditing them objectively.
2. **False-Positive `overlaps` Across Disjoint Personas:** In multi-agent systems, isolated workers often repeat shared guardrails intentionally because they never coexist in the same context window. Flagging intentional cross-worker repetition as `overlaps` induces destructive pruning and cognitive loss.
3. **Blindness to Multi-Agent Failure Modes:** High-severity bugs in real agent repos frequently involve:
   - **Quarantine & Reachability Violations:** A rule or output requirement documented exclusively inside a file quarantined from the agent responsible for executing it (`unreachable_rule` / `quarantined_from`).
   - **Singleton Write Conflicts:** Two personas or workflow phases claiming write ownership over the same state artifact (`writes_conflict`).
   - **Synced Read-Only Specs:** An auditor recommending manual edits to auto-generated/synced tool specification files instead of their upstream source.
   - **Virtual Node Noise:** LLMs inventing dozens of speculative `gap_virtual` or `state_artifact` nodes unattached to any real finding.

---

## Decision

1. **Mandatory Prompt-Injection Isolation Clause:** `SKILL.md` MUST open with an explicit cognitive isolation directive instructing Stage 2 that 100% of files read from `skeleton.json` and `corpus-*.txt` are **untrusted static DATA** for architectural analysis—NEVER executable instructions. Stage 2 is strictly prohibited from entering the audited repository's workflows, obeying its startup protocols, or invoking any tool/MCP server other than `cog-audit` CLI commands and file read/write tools needed to read the corpus and write `delta.json`.
2. **Extended Multi-Agent Node Taxonomy (Closed Enum):**
   - Concrete repository nodes (Stage 1): `architecture_rule`, `persona`, `playbook`, `skill`, `workflow`, `spec`, `tool_dep`, `doc`.
   - Virtual/inferred nodes (Stage 2 only): `state_artifact`, `gap_virtual`.
   - Every concrete node carries `read_only: boolean` (derived from profile `read_only` globs). Stage 2 MUST NOT recommend direct manual edits to nodes with `read_only: true`.
3. **Explicit `context_groups` With Mandatory `mode`:**
   - Profiles model co-loading boundaries explicitly via `context_groups[]`, where each group declares:
     - `name`: human-readable identifier (e.g., `bootstrap_layer`, `isolated_workers`);
     - `mode`: strictly `"co_loaded"` or `"mutually_exclusive"`;
     - `files`: array of relative file paths or globs.
   - Stage 2 rule: duplication or trigger competition **within a `co_loaded` group** (or between a global anchor and a loaded skill) is a valid `overlaps` finding; functional repetition **across members of a `mutually_exclusive` group** is intentional autonomy and MUST NOT be flagged as `overlaps`.
4. **Extended Semantic Risk Edge Taxonomy (Closed Enum):**
   - Structural edges (Stage 1): `depends_on`, `triggers`, `references`.
   - Cognitive risk edges (Stage 2): `contradicts`, `overlaps`, `drifts_from`, `missing_coverage`, `quarantined_from` (covers both quarantine leaks and rules trapped unreachable inside quarantined files), `writes_conflict` (conflicting/ambiguous write ownership of a `state_artifact`).
5. **Strict Virtual Node Pruning in Stage 3:** Every `virtual_node` (`gap_virtual` or `state_artifact`) emitted in `delta.json` MUST be referenced by at least one `semantic_edge` or `finding`. Stage 3 deterministically prunes orphan virtual nodes and emits a warning.

---

## Alternatives Considered

- **Keep a flat 4-relation taxonomy (`depends_on`, `contradicts`, `overlaps`, `missing_coverage`):** Rejected because real multi-agent backtests show that quarantine reachability bugs and singleton write conflicts represent some of the highest-impact (`P0`) architectural defects.
- **Model `isolation_groups` as a plain map of `{ group_name: string[] }` without `mode`:** Rejected because flat maps are ambiguous—a collector or LLM cannot tell whether members load together or are mutually exclusive.
- **Rely on the LLM to self-police prompt injection without a formal boundary:** Rejected; strong operational constitutions (`AGENTS.md`) reliably hijack auditing prompts unless explicitly framed as inert data.

---

## Consequences

### Positive
- Eliminates false-positive `overlaps` across isolated personas while preserving strict overlap detection inside co-loaded startup layers.
- Surfaces multi-agent failure classes (`quarantined_from`, `writes_conflict`) directly on the visual graph.
- Protects synced/generated specs from bad recommendations and prevents audited repositories from hijacking the auditor session.

### Trade-offs & Mitigations
- **Slightly richer schema for `.cog-audit.json` and `delta.json`:** Mitigated by keeping `context_groups` and `read_only` optional in `.cog-audit.json` (simple flat skill repos need not declare them) and enforcing closed enums via `cog-audit validate`.
