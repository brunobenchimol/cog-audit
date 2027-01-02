# ADR-010: Token-Gated Map-Reduce Scaling, Context Diet, and Progressive Disclosure

- **Status:** Accepted
- **Date:** 2026-12-31
- **Extends:** ADR-002 (Three-Stage Pipeline), ADR-004 (Adaptive Chunking), ADR-007 (Portable Skill Contract), ADR-009 (Standalone Binaries and Agentic Install)

---

## Context

Field validation of `cog-audit` `v0.1.0`–`v0.1.3` on a multi-agent repository (~54 cognitive files, ~116,000 estimated tokens across 15 chunks) exposed three interrelated scaling constraints:

1. **Verbose Stage 1 handoff overhead:** Before reading `corpus-01.txt`, Stage 2 agents had to read `skeleton.json` across multiple file slices (~1,680 lines dominated by hundreds of raw JSON `structural_edges`), burning ~20,000–30,000 context tokens on structural plumbing that Stage 2 does not need in raw JSON form.
2. **Host context compaction and recall loss:** When a host IDE compacts the conversation window mid-pass, peripheral findings discovered in early chunks are silently dropped from synthesis — even when grounding verification remains 100% accurate for the findings that survive.
3. **Instruction budget exhaustion in `SKILL.md`:** By `v0.1.3`, `SKILL.md` reached `11,221` bytes CRLF against the `12,288`-byte ceiling (`ADR-007`), leaving insufficient room to encode scale-out orchestration without degrading the clarity of core semantic rules (`BUG-01`–`BUG-04`, `UX-03`).

---

## Decision

### 1. Strictly Binary, Token-Gated Execution Regimes (No Intermediate Tier)

Stage 2 execution scale is governed **solely by estimated corpus token volume** (never by raw file count or chunk count) and uses **exactly two regimes** to avoid ambiguous middle tiers:

- **`single_pass`** (`estimated_tokens <= single_pass_max_tokens`): Read `skeleton-brief.md` and `corpus-01..NN.txt` directly in one pass and emit the audit output.
- **`map_reduce`** (`estimated_tokens > single_pass_max_tokens`): Partition the corpus into thematic batches, run isolated **Map** subagents (each carrying the full static-data / anti-prompt-injection clause) that persist compact `notes-batch-NN.md` scratchpads on disk, and execute a single **Reduce** synthesis pass over `skeleton-brief.md` + all `notes-batch-*.md` files to cross-correlate global contradictions and emit the final output.
- **Automatic Sequential Fallback:** When the host IDE or runtime does not support subagents (or subagent delegation is unavailable/disabled), the exact same `map_reduce` protocol degrades deterministically to **sequential in-session batches**, persisting `notes-batch-NN.md` to disk after each batch so extracted findings and line citations survive host context compaction.

### 2. Default Threshold (`400,000` Tokens) and Explicit Operator Override

- The default `single_pass_max_tokens` threshold is **`400,000`** tokens.
- Operators may override this threshold at any time, including at Stage 1 collection time so the binary records the chosen threshold and recommended regime directly in the generated artifacts.
- Precedence (highest to lowest):
  1. CLI flag on `collect`: `--single-pass-max-tokens <positive_int>`
  2. Optional profile setting in `.cog-audit.json`: `single_pass_max_tokens?: number` (Schema A, backwards-compatible with `schema_version: 1`)
  3. Built-in default: `400000`
- Operators may also override the active regime conversationally at Pass 2 runtime (e.g., requesting `map_reduce` on a ~110k-token repository when running on a host with aggressive compaction).

### 3. Stage 1 Context Diet (`skeleton-brief.md`) and Glob Ergonomics

- Stage 1 (`collect`) deterministically generates **`skeleton-brief.md`** alongside `skeleton.json` in `{tmp}/cog-audit/<slug>/`.
- `skeleton-brief.md` gives Stage 2 everything it needs in a compact, human- and LLM-scannable Markdown format: run metadata (`cog_audit_version`, `repo_name`, git ref/tag, `estimated_tokens`, `single_pass_max_tokens`, `recommended_regime`), node inventory table (ID, path, type, `read_only`, bytes/tokens, chunk index), `context_groups[]` with `anchor_inheritance`, deterministic findings summary, and high-level topology metrics — **omitting verbose `structural_edges` JSON arrays**.
- `skeleton.json` remains unchanged in structure and continues to power Stage 3 `bundle`, Blast Radius computation, and snapshot diffing (`schema_version: 1` intact).
- In `ignore_broken_refs`, trailing directory globs of the form `dir/**` also match the bare parent directory prefix `dir`, eliminating the need to declare redundant `["dir", "dir/**"]` pairs.

### 4. Official Agent Skills Progressive Disclosure Layout

Adopt the standard Agent Skills progressive disclosure structure to keep entry-point loading lean while giving semantic rules room to breathe:

```text
<skill-dir>/
├── SKILL.md                          # <= 7 KB target (<= 12,288 B hard cap): fast entry, workflow, gates
├── VERSION
├── .gitignore
├── references/
│   └── cognitive-rules.md            # Loaded on demand at Pass 2: 6-point checklist, Schema D, Map-Reduce protocol
└── bin/                              # Engine edition only
    └── cog-audit(.exe)
```

- `SKILL.md` remains self-contained for trigger detection, Pass 1 discovery, CLI resolution, safety/isolation rules, and upgrade handling.
- At Pass 2 start, the agent loads `references/cognitive-rules.md` once before inspecting chunks.
- `references/cognitive-rules.md` is embedded in compiled binaries (`src/embedded_assets.ts`), packaged in all release archives, installed by `cog-audit install` and `scripts/install.{ps1,sh}`, and replaced atomically during upgrades.

---

## Consequences

### Positive
- Recovers ~20k–30k tokens of context window at the start of Pass 2 via `skeleton-brief.md`.
- Eliminates silent recall loss on large repositories (or hosts with tight compaction windows) via disk-backed `notes-batch-NN.md` and Map-Reduce subagent fan-out.
- Reduces `SKILL.md` size well below the 12 KB ceiling while making cognitive rules cleaner and easier to evolve.
- Preserves 100% backwards compatibility with `schema_version: 1` snapshots and zero network calls in `src/`/`ui/`.

### Negative / Trade-Offs
- Map-Reduce adds extra tool turns (or subagent invocations) and slightly higher total token spend across isolated workers when triggered; mitigated by keeping the default threshold at `400,000` tokens so smaller repos stay fast in `single_pass`.
- Progressive disclosure requires `cog-audit install`, `scripts/build_release.ts`, and `scripts/install.{ps1,sh}` to package and verify the `references/` subdirectory alongside `SKILL.md`.

### Alternatives Considered
- **Three-tier scaling (Small / Medium / Large by chunk count):** Rejected. Chunk count is a weak proxy for context pressure, and maintaining a middle tier adds branching complexity without eliminating compaction risk.
- **Compressing all Map-Reduce instructions inside a single `SKILL.md`:** Rejected. Squeezing multi-agent orchestration into the remaining ~1 KB of `SKILL.md` would compromise prompt clarity and re-introduce the budget crunch on every future calibration fix.

---

## Field Telemetry Addendum (2027-01-01 — Amended by ADR-013)

- `v0.1.4` field validation confirmed that `single_pass` paired with `skeleton-brief.md` (`-92%` bytes) and Progressive Disclosure eliminated window compaction on real ~116k-token corpora with `0` retries.
- Conversely, `map_reduce` consumed ~2× more tokens while missing cross-batch contradictions and inflating noise.
- Accordingly, [ADR-013](ADR-013-thin-orchestrator-subagents-and-execution-flows.md) / Spec 006 (`v0.2.0`) raises `DEFAULT_SINGLE_PASS_MAX_TOKENS` to `1,000,000`, demotes `map_reduce` to **Experimental / Explicit Opt-In Only**, and evolves `single_pass` execution into the **Thin Orchestrator + Clean-Window Specialist Subagents (2A + 2B)** model.
