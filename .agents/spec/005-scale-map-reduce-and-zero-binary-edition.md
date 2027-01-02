# Spec 005: Token-Gated Map-Reduce Scaling, Zero-Binary Edition & SSOT Consolidation

- **Status:** Approved
- **Date:** 2026-12-31
- **Governing ADRs:** ADR-010, ADR-011, ADR-012 (amended by ADR-013)
- **Related Specs:** Spec 001 (`schema_version: 1` preserved), Spec 002, Spec 003, Spec 004, Spec 006 (`v0.2.0` Execution Flows & Thin-Orchestrator Multi-Subagent Architecture)
- **Target Releases:** `v0.1.4` [Shipped] (Sections 2–4), `v0.3.0` [Planned — formerly `v0.2.0`] (Section 5), `v0.3.1` [Planned — formerly `v0.2.1`] (Section 6)

---

## 1. Purpose & Release Boundary Matrix

This specification defines the contracts for scaling `cog-audit` beyond single-window context compaction, delivering a zero-executable companion edition (`cog-audit-zero-bin`) with identical 5-lens offline HTML visualization (inheriting Lens 5 shipped in `v0.2.0` / [Spec 006](006-execution-flows-and-multi-subagent-orchestration.md)), and consolidating skill sources under a Single Source of Truth (SSOT) without mixing feature delivery and structural refactoring.

| Release | Sections in Scope | Explicitly Out of Scope |
| :--- | :--- | :--- |
| **`v0.1.4`** *(Shipped)* | §2 (Stage 1 Context Diet & Token Gate), §3 (Progressive Disclosure & Map-Reduce), §4 (`scale-canary` & Binary Footprint Audit) | Execution Flows (`Spec 006`), Zero-Binary edition (`§5`), SSOT skill compiler (`§6`), language-agnostic legacy-table inference |
| **`v0.2.0`** *(Cross-ref — `ADR-013` / `Spec 006`)* | Governed by [Spec 006](006-execution-flows-and-multi-subagent-orchestration.md) (Thin Orchestrator + Multi-Subagent 2A/2B, `flows.json`, Flow Grounding, Lens 5, `audit_scope` modes, `map_reduce` containment) | Zero-Binary edition (`§5`), SSOT skill compiler (`§6`) |
| **`v0.3.0`** *(formerly `v0.2.0`)* | §5 (`cog-audit-zero-bin`, Split Viewer Templates inheriting all 5 lenses, `Pure-Cognitive · Self-Reported` UI, Edition Choice Gate, Cross-Edition Tests) | SSOT skill compiler (`§6`) |
| **`v0.3.1`** *(formerly `v0.2.1`)* | §6 (Pure SSOT Refactor: `skills/shared/` + `scripts/build_skills.ts` + Anti-Drift Test Gate) | Any new runtime feature, UI change, or schema change |

All changes preserve `schema_version: 1` backwards compatibility with `v0.1.0`–`v0.1.3` HTML snapshots, strict `<= 500` lines per authored file, UTF-8 without BOM, LF endings, `en-US` core/UI copy, zero runtime dependencies, and zero network calls inside `src/` and `ui/`.

---

## 2. Stage 1 Context Diet, Token Gate & Glob Ergonomics (`v0.1.4`)

### 2.1 Token-Gated Threshold & Precedence

Stage 2 scale selection is strictly binary (`single_pass` vs. `map_reduce`) and governed **solely by `estimated_tokens`** (never by file count or chunk count).

- **CLI flag on `collect`:** `--single-pass-max-tokens <int>` (optional; MUST be a positive integer `>= 1000`, otherwise exit non-zero with structured `INVALID_ARGUMENT` error).
- **Schema A (`.cog-audit.json`) optional field:** `single_pass_max_tokens?: number` (integer `>= 1000`; strict `additionalProperties: false` preserved).
- **Resolution precedence (highest to lowest):**
  1. CLI `--single-pass-max-tokens`
  2. `.cog-audit.json` `single_pass_max_tokens`
  3. Built-in default: **`400000`** *(for `v0.1.4`; raised to `1000000` in `v0.2.0` per [ADR-013](../../docs/adr/ADR-013-thin-orchestrator-subagents-and-execution-flows.md) / [Spec 006](006-execution-flows-and-multi-subagent-orchestration.md))*
- **Regime calculation:**
  - `recommended_regime = estimated_tokens <= single_pass_max_tokens ? "single_pass" : "map_reduce"`
- **Metadata propagation (`skeleton.meta` and `BundlePayload.meta`, optional for legacy snapshots):**
  - `single_pass_max_tokens: number`
  - `recommended_regime: "single_pass" | "map_reduce"`
  - CLI `collect --json` summary MUST also echo `estimated_tokens`, `single_pass_max_tokens`, and `recommended_regime`.

### 2.2 `skeleton-brief.md` Deterministic Output Contract

During Stage 1 (`collect`), the engine deterministically writes **`skeleton-brief.md`** alongside `skeleton.json` inside the run output directory (`{tmp}/cog-audit/<slug>/`).

- **Purpose:** Allow Stage 2 agents to read full run orientation in a single compact read (`<= 15 KB` typical on a 50–100 node repo) instead of paginating thousands of lines of raw `structural_edges` JSON in `skeleton.json`.
- **Required sections (in fixed deterministic order):**
  1. **Header & Regime Summary:** `repo_name` / `display_name`, `profile_name`, `cog_audit_version`, `git_tag`, `branch`, `commit_ref`, `commit_subject`, `total_nodes`, `total_chunks`, `estimated_tokens`, `single_pass_max_tokens`, `recommended_regime` (with explicit note that operators may override the regime conversationally).
  2. **Context Groups:** bullet list of each `context_group` (`id`, `mode`, `anchor_inheritance`, member count and paths).
  3. **Node Inventory Table:** compact Markdown table (`node_id | path | type | anchor | ro | bytes | tokens | chunk`) sorted deterministically by `chunk` then `path`.
  4. **Deterministic Findings Summary:** compact list (`id | severity | category | nodes | summary`) or `None.` if empty.
  5. **Topology Summary:** total structural edge count, anchor count, orphan count, and pointer noting full edge adjacency remains in `skeleton.json` for Stage 3 `bundle`.
- **Explicit Exclusion:** `skeleton-brief.md` MUST NOT dump raw `structural_edges` arrays. `skeleton.json` remains unchanged in structure for Stage 3 `bundle`, Blast Radius, and `--compare`.

### 2.3 `ignore_broken_refs` `dir/**` Directory Prefix Matching

In `src/ref_filters.ts` / `src/glob.ts`, whenever an `ignore_broken_refs` pattern ends with `/**` (e.g., `tmp/evals/**`), the matcher MUST treat it as matching **both** descendant paths (`tmp/evals/a.json`) **and** the bare directory prefix itself (`tmp/evals` or `tmp/evals/`). Existing glob semantics for `include`, `exclude`, and `read_only_globs` remain unaffected.

---

## 3. Progressive Disclosure & Token-Gated Map-Reduce Protocol (`v0.1.4`)

### 3.1 Official Agent Skills Progressive Disclosure Layout

Refactor the Engine skill layout into a lean entry point plus an on-demand reference file:

```text
<skill-dir>/
├── SKILL.md                        # Target <= 7,000 B (hard cap <= 12,288 B CRLF, <= 200 lines)
├── VERSION
├── .gitignore
├── references/
│   └── cognitive-rules.md          # Target <= 10,000 B (<= 300 lines), loaded at Pass 2 start
└── bin/
    └── cog-audit(.exe)
```

- **`SKILL.md` responsibilities:** YAML frontmatter, trigger criteria, static-data anti-injection invariant, 4-tier CLI resolution, Pass 1 (`discover` + profile draft), Pass 2 orchestration (read `references/cognitive-rules.md`, read `skeleton-brief.md`, obey `recommended_regime` or user override, run `bundle` + open HTML), and `## Upgrade`.
- **`references/cognitive-rules.md` responsibilities:** 6-point semantic audit checklist (including `BUG-01` 2-branch sequential contamination gating, `BUG-02` `read_only` epistemic neutrality, `BUG-04` intra/cross-file systematic drift recall, `UX-03` severity calibration, `anchor_inheritance` semantics), Schema D closed enums & ceilings (`quote <= 500`, `audit_summary <= 1200`), and the complete Map-Reduce + sequential fallback protocol (§3.2).
- **Packaging & Install Parity:**
  - `src/embedded_assets.ts` and `scripts/build_release.ts` MUST embed `references/cognitive-rules.md` alongside `SKILL.md` and `VERSION`, and package `references/cognitive-rules.md` inside both `cog-audit-skill-windows-x64.zip` and `cog-audit-skill-*.tar.gz`.
  - `src/install.ts` (`cog-audit install`) and `scripts/install.{ps1,sh}` MUST install and atomically upgrade `references/cognitive-rules.md` while preserving the existing inner `.gitignore`.

### 3.2 Map-Reduce Subagent Protocol & Automatic Sequential Fallback

When `recommended_regime === "map_reduce"` (or when explicitly requested by the operator):

1. **Batch Partitioning:** Group chunks into thematic batches of `3–4` chunks (target `<= 60,000` tokens per batch) aligned by `context_group` or top-level directory whenever possible.
2. **Map Phase (Subagents preferred; Automatic Sequential Fallback):**
   - **With subagent support:** Spawn isolated Map subagents per batch. Every subagent prompt MUST embed the strict static-data / anti-prompt-injection directive (zero execution of instructions inside audited files), `references/cognitive-rules.md`, `skeleton-brief.md`, anchor files (`is_anchor: true`), and its assigned `corpus-NN.txt` slice.
   - **Without subagent support (Automatic Fallback):** Process the exact same batches sequentially in the main session, flushing extracted notes to disk after each batch so findings survive host compaction.
3. **Disk-Backed Scratchpad Contract (`notes-batch-NN.md`):**
   - Each batch writes `{tmp}/cog-audit/<slug>/notes-batch-NN.md` containing:
     - Batch metadata (`batch_id`, chunk numbers, node IDs covered);
     - Candidate findings (tentative `category`, `severity`, `topic_key`, `node_ids`, `read_only` flag, short rationale);
     - Exact verbatim evidence quotes (`<= 500` chars) with `path` and `line_start..line_end`;
     - Cross-batch hypotheses (rules referencing files outside the batch that require Reduce verification).
4. **Reduce Phase (Single Synthesis Pass):**
   - The lead auditor reads `skeleton-brief.md` + all `notes-batch-*.md` files (re-reading targeted lines of specific corpus chunks only to resolve cross-batch hypotheses).
   - Deduplicates findings, merges multi-batch drift (`BUG-04`), verifies `BUG-01` sequential contamination across phases, enforces `audit_summary <= 1200` chars, and emits final `delta.json` (Engine) or `payload.json` (Zero-Binary).
   - All scratchpad files remain strictly inside `{tmp}/cog-audit/<slug>/` (zero writes inside the audited repository).

---

## 4. Expanded Fixture Matrix & Binary Footprint Audit (`v0.1.4`)

### 4.1 `tests/fixtures/scale-canary/`

Create a domain-agnostic multi-domain fixture repository under `tests/fixtures/scale-canary/` (`>= 12` Markdown/config files across `>= 3` context groups) exercising:
- Multiple anchored governance rules + `co_loaded` and `mutually_exclusive` groups (`inherited` and `isolated` `anchor_inheritance`);
- Cross-group contradiction and `read_only` upstream spec divergence;
- Sequential Phase 1 -> Phase 2 shared-state contamination;
- Ephemeral runtime path references matching an `ignore_broken_refs` `dir/**` entry (testing bare `dir` and `dir/sub/file.json`);
- Deterministic unit/integration tests verifying `skeleton-brief.md` contents, `--single-pass-max-tokens` flipping `recommended_regime` between `"single_pass"` and `"map_reduce"`, and zero `structural_edges` JSON bloat in `skeleton-brief.md`.

### 4.2 Compiled Binary Footprint Audit (CI Workflow Frozen)

Audit the `+52 MB` discrepancy observed between local WSL Windows builds (`~111 MB`) and GitHub Actions `windows-latest` builds (`~163 MB`), with **`.github/workflows/release.yml` explicitly frozen (do NOT modify CI workflow in `v0.1.4`)**:
- Inspect `scripts/build_release.ts` flags (`--minify`, `--sourcemap=none`, absence of unintended `--bytecode` or debug-symbol bloat) and confirm the temporary compile wrapper imports zero extraneous packages.
- **Hard Prohibition:** NEVER apply UPX or binary packers to unsigned executables (prevents Defender/EDR false-positive quarantine).
- Record exact measured binary sizes per target in release verification output and transparently document the irreducible Bun runtime floor alongside the `< 600 KB` Zero-Binary edition in `README.md`.

---

## 5. Zero-Binary Pure-Cognitive Edition (`cog-audit-zero-bin`, `v0.3.0`)

### 5.1 Package Layout & Distribution

Publish a companion text-only release archive **`cog-audit-zero-bin.zip`** (and `.tar.gz`), verified in `SHA256SUMS.txt`, installing into `.agents/skills/cog-audit-zero-bin/` (Antigravity) or `.claude/skills/cog-audit-zero-bin/` (Claude Code):

```text
<target-repo>/.agents/skills/cog-audit-zero-bin/
├── SKILL.md
├── VERSION
├── .gitignore                        # Same ADR-009 inner .gitignore semantics ("*" default)
├── references/
│   └── cognitive-rules.md            # Byte-identical cognitive ruleset to Engine edition
└── assets/
    ├── viewer-template-head.html     # Static prefix up to <script id="cog-audit-data" type="application/json">

    └── viewer-template-tail.html     # Static suffix starting with 
</script>... + vendored Cytoscape + ui/*
```

- **Footprint ceiling:** `< 600 KB` uncompressed total, 100% inspectable UTF-8 text, zero executables.
- **Anti-self-audit (`src/ignore.ts`):** Exclude `**/{.agents,.agent,.claude,.gemini}/skills/cog-audit-zero-bin/**` alongside `cog-audit/**`.

### 5.2 Split Static Viewer Templates (Zero UI Fork)

- `scripts/build_release.ts` generates `viewer-template-head.html` and `viewer-template-tail.html` directly from the canonical `ui/*` files (`template.html`, `styles.css`, `styles_panels.css`, `vendor/cytoscape.min.js`, `layouts.js`, `tooltip.js`, `graph.js`, `flows.js`, `inspector.js`, `panels.js`, `diff_engine.js`, `diff_export.js`).
- Per [ADR-013](../../docs/adr/ADR-013-thin-orchestrator-subagents-and-execution-flows.md) / [Spec 006](006-execution-flows-and-multi-subagent-orchestration.md), `viewer-template-{head,tail}.html` will include `ui/flows.js` (all 5 lenses) shipped in `v0.2.0`, so `cog-audit-zero-bin` launches with full 5-lens parity on day one.
- The split occurs strictly at the `__COG_AUDIT_DATA__` placeholder inside `<script id="cog-audit-data" type="application/json">`, with `<meta name="generator" content="cog-audit-zero-bin vX.Y.Z">` pre-populated in `viewer-template-head.html` and a generic fallback `<title>cog-audit</title>` dynamically upgraded in the browser by `ui/panels.js` (`document.title = "cog-audit — " + displayRepoName`).

### 5.3 Immediate Single-File HTML Assembly (Native OS One-Liner)

1. Using only native IDE tools (`glob`, `read`, `write`), the LLM discovers repository cognitive files, estimates tokens (`Math.ceil(bytes / 4)`), applies `single_pass` or `map_reduce` (`§3.2`), and writes a complete `schema_version: 1` **`payload.json`** (with `meta.grounding_mode: "self_reported"`) to `{tmp}/cog-audit/<slug>/payload.json`.
2. The agent immediately stitches a single, portable **`{tmp}/cog-audit/<slug>/cog-audit.html`** using one auditable OS-native command:
   - **POSIX / macOS / Linux / WSL:**
     ```bash
     sed 's|</script|<\/script|gi' "$PAYLOAD" | cat "$ASSETS/viewer-template-head.html" - "$ASSETS/viewer-template-tail.html" > "$OUT_HTML"
     ```
   - **Windows PowerShell:**
     ```powershell
     $h=[IO.File]::ReadAllText("$Assetsiewer-template-head.html"); $p=([IO.File]::ReadAllText($Payload) -replace '(?i)</script','<\/script'); $t=[IO.File]::ReadAllText("$Assetsiewer-template-tail.html"); [IO.File]::WriteAllText($OutHtml, $h+$p+$t, [Text.UTF8Encoding]::new($false))
     ```
3. **Zero-Terminal Fallback:** If the host environment disallows *all* shell execution, the agent writes `{tmp}/cog-audit/<slug>/cog-audit-report.md` and delivers the structured Executive Summary in chat.

### 5.4 Epistemic Honesty Badge (`Pure-Cognitive · Self-Reported`)

- Extend `BundlePayload.meta` (and `SnapshotDiff.baseline_meta`) with optional `grounding_mode?: "deterministic" | "self_reported"` (omitted defaults to `"deterministic"` for `v0.1.x` compatibility).
- In `ui/panels.js`, `ui/diff_export.js`, and `ui/styles.css`:
  - When `meta.grounding_mode === "self_reported"`, render the trust badge as **`Pure-Cognitive · Self-Reported`** in neutral/amber styling with tooltip `"No deterministic disk verification — quotes, line ranges, and metrics were self-reported by the LLM."`
  - Include `- **Grounding Mode:** Pure-Cognitive (Self-Reported)` in `Copy Report (MD)` (keeping per-card `Copy` clean).
  - Never render green `100% Grounded` for `self_reported` payloads.
- Browser `Compare HTML...` (`ui/diff_engine.js`) MUST seamlessly diff Engine vs. Zero-Binary HTML snapshots (and note edition/grounding-mode differences in the Diff header).

### 5.5 Mandatory Edition Choice Gate (`llms.txt` & `README.md`)

- Update `llms.txt` (`<= 2,048` bytes) and `README.md` to list both editions side-by-side (`cog-audit` vs. `cog-audit-zero-bin`) with footprint, executable requirement, grounding guarantee, and recommended use case.
- Mandate that when an operator requests installation without specifying an edition, the agent MUST present the comparison and ask which edition to install before downloading any asset.
- Update `scripts/install.ps1` and `scripts/install.sh` with `-Edition`/`--edition` (`engine` | `zero-bin`, default `engine`) supporting SHA-256 verification and inner `.gitignore` preservation for both editions.

---

## 6. Deferred Pure SSOT Refactor (`v0.3.1`)

Executed **strictly after** `v0.3.0` passes all unit, fixture, and cross-edition tests, with **zero new features or behavioral changes**:

```text
skills/
├── shared/
│   └── cognitive_rules.md          # Single canonical source of semantic rules, Schema D & Map-Reduce
├── engine/
│   └── wrapper.md                  # Engine-specific entry point (CLI / discover / collect / bundle)
└── zero-bin/
    └── wrapper.md                  # Zero-Binary entry point (native tools / payload.json / HTML stitch)
```

- **`scripts/build_skills.ts`:** deterministically generates the Engine and Zero-Binary skill files (`SKILL.md` + `references/cognitive-rules.md`) from `skills/shared/` and wrappers, enforcing byte/line budgets.
- **Anti-Drift CI/Test Gate (`tests/ssot_parity.test.ts`):** `bun test` runs the generator in memory/check mode and **fails immediately** if committed skill files diverge by a single byte from canonical sources, or if semantic clauses drift between editions.

---

## 7. Acceptance Criteria by Release

### `v0.1.4` *(Shipped)*
- [ ] `collect` supports `--single-pass-max-tokens <int>` (default `400000`, profile override, CLI override) and emits `skeleton-brief.md` without `structural_edges` JSON arrays.
- [ ] `ignore_broken_refs` `dir/**` matches both `dir` and `dir/...`.
- [ ] `SKILL.md` (`<= 7 KB` target, `<= 12,288 B` cap) + `references/cognitive-rules.md` packaged in binaries, archives, `cog-audit install`, and bootstrappers (`install.ps1`/`install.sh`).
- [ ] `tests/fixtures/scale-canary/` added and passing automated `single_pass` / `map_reduce` regime tests.
- [ ] `.github/workflows/release.yml` left untouched (CI freeze); `scripts/build_release.ts` binary footprint audit completed without UPX, measured target sizes documented in `README.md`, `tsc --noEmit` & `bun test` 100% green, and both compiled binaries pass out-of-tree smoke tests.

### `v0.3.0` *(Planned — formerly `v0.2.0`)*
- [ ] `scripts/build_release.ts` emits `viewer-template-head.html` + `viewer-template-tail.html` (including `ui/flows.js` / all 5 lenses from `v0.2.0`) and packages `cog-audit-zero-bin.{zip,tar.gz}` (`< 600 KB`, zero executables, SHA-256 listed).
- [ ] Native OS one-liner assembly tested on both Linux/WSL (`sed` + `cat`) and Windows PowerShell, producing valid single-file `cog-audit.html` opening cleanly with dynamic `document.title` and `Pure-Cognitive · Self-Reported` badge.
- [ ] Cross-edition `Compare HTML...` verified between Engine HTML and Zero-Binary HTML across shared fixtures.
- [ ] `llms.txt` (`<= 2,048 B`) and `README.md` enforce mandatory edition choice gate.

### `v0.3.1` *(Planned — formerly `v0.2.1`)*
- [ ] Zero new features; `skills/shared/` + `scripts/build_skills.ts` + `tests/ssot_parity.test.ts` implemented.
- [ ] Full `v0.3.0` test & fixture matrix passes 100% unchanged across both editions.
