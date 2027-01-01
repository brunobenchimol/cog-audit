# Spec 001: Core Pipeline, CLI & Closed JSON Schemas

- **Spec ID:** `001`
- **Status:** Implemented
- **Target Version:** `v0.1.3`
- **Date:** 2026-12-31
- **Related ADRs:** ADR-001, ADR-002, ADR-003, ADR-004, ADR-005, ADR-006, ADR-007, ADR-008
- **Extended By:** [Spec 005](005-scale-map-reduce-and-zero-binary-edition.md) (`ADR-010`–`ADR-012`) — Stage 1 token gate (`single_pass_max_tokens`, `recommended_regime`), `skeleton-brief.md`, and `ignore_broken_refs` `dir/**` prefix matching.

---

## 1. Purpose & Scope

This specification defines the complete deterministic engine of **`cog-audit`** (Pass 1 Discovery, Stage 1 Collection, and Stage 3 Validation, Grounding, Diffing, and Bundling) implemented in **Bun + TypeScript** (`src/`).

### In Scope
- CLI subcommand contract (`discover`, `collect`, `validate`, `bundle`), flags, output resolution, and exit codes.
- Strict closed JSON Schemas (JSON Schema Draft 2020-12, `additionalProperties: false` on every object) for `.cog-audit.json`, `repo-map.json`, `skeleton.json`, `delta.json`, and the embedded `bundle-payload`.
- Repository-agnostic discovery rules (`.gitignore`/`.aiignore`, `max_depth: 2`, agentic namespace bypass, metadata-only suspicious data-dir detection, 10-line safe previews).
- Fence-aware reference extraction and deterministic finding checks.
- Adaptive soft-ceiling corpus packing (`32 KB` / `40 KB` / `45 KB`).
- Hybrid grounding verification, virtual node pruning, metric authority overwrite, and deterministic fingerprint diffing.

### Out of Scope
- Stage 2 LLM prompt orchestration and Antigravity/Claude Code Skill instructions (covered in [Spec 002](002-cognitive-audit-skill.md)).
- Browser UI/UX rendering, Cytoscape styling, lenses, panels, and client-side diff UI (covered in [Spec 003](003-offline-html-viewer-ux.md)).
- Any network calls, LLM SDKs, background daemons, or target-repo-specific hardcoded rules.

---

## 2. CLI Contract (`src/cli.ts`)

### 2.1 Dual Invocation & Runtime
- **Runtime:** Bun + TypeScript (`#!/usr/bin/env bun`), using standard `node:fs`, `node:path`, `node:crypto`, `node:os`, `node:child_process` (`wslpath -w` lookup only) for portability.
- **Standalone CLI:** Exposed via `"bin": { "cog-audit": "./src/cli.ts" }` in `package.json`.
- **Skill-Relative Invocation:** Identical behavior when run via `bun run <skill_dir>/src/cli.ts <subcommand> ...`.
- **Core Language:** All CLI help, prompts, stdout/stderr logs, and JSON diagnostics MUST be in **`en-US`**.

### 2.2 Exit Codes
- `0` — Command succeeded (warnings or non-fatal `auto_shifted` / `unverified` evidence allowed).
- `1` — Fatal validation, schema, grounding (Tier 1), filesystem, or I/O error.
- `2` — Invalid CLI arguments or missing required flags.

### 2.3 Subcommands & Flags

#### `cog-audit discover`
Scans a target repository safely without a profile to generate `repo-map.json`.
- `--repo <dir>` *(required)*: Target repository root directory.
- `--path <subpath>` *(optional, repeatable)*: Inspect a specific subdirectory (e.g., from `truncated_dirs[]`) overriding `max_depth` for that subtree.
- `--max-depth <int>` *(optional, default `2`)*: General traversal depth ceiling (Depth 0 = repo root).
- `--out <dir>` *(optional)*: Output directory (defaults to `{tmp}/cog-audit/<repo_slug>/`).
- `--json` *(optional)*: Print compact machine-readable summary to stdout.

#### `cog-audit collect`
Executes Stage 1 deterministically, producing `skeleton.json` and `corpus-01.txt .. corpus-NN.txt`.
- `--repo <dir>` *(required)*: Target repository root directory.
- `--profile <path>` *(optional)*: Explicit path to profile JSON. If omitted, looks for `<repo>/.cog-audit.json`. If absent, exits `1` instructing caller to run `cog-audit discover` first.
- `--out <dir>` *(optional)*: Overrides profile `output_dir` (defaults to `{tmp}/cog-audit/<profile_slug>/`).
- `--report-lang <bcp47>` *(optional)*: Overrides profile `report_lang` metadata (default `"en-US"`).
- `--json` *(optional)*: Print compact machine-readable summary to stdout.

#### `cog-audit validate`
Validates either a profile (`.cog-audit.json`) or a Stage 2 semantic delta (`delta.json`) against closed schemas and (for deltas) Tier 1 grounding rules.
- **Mode A (Profile):** `cog-audit validate --profile <path> [--json]`
- **Mode B (Delta):** `cog-audit validate --delta <path> --skeleton <path> [--repo <dir>] [--json]`
- Emits structured error list (`code`, `json_path`, `message`, `allowed_values?`) on `exit 1`.

#### `cog-audit bundle`
Executes Stage 3: validates `delta.json`, runs hybrid grounding verification, merges `skeleton.json` + `delta.json`, computes optional diff, and emits single-file `cog-audit.html`.
- `--skeleton <path>` *(required)*: Path to Stage 1 `skeleton.json`.
- `--delta <path>` *(required)*: Path to Stage 2 `delta.json`.
- `--repo <dir>` *(optional)*: Target repository root (defaults to `skeleton.meta.repo_root`).
- `--compare <prev.html>` *(optional)*: Previous `cog-audit.html` snapshot for deterministic fingerprint diffing.
- `--out <path>` *(optional)*: Output HTML file path or directory (defaults to `<skeleton_dir>/cog-audit.html`).
- `--report-lang <bcp47>` *(optional)*: Override report language metadata.
- `--json` *(optional)*: Print compact machine-readable summary to stdout (including `html_path`, `wsl_windows_path?`, `grounding_summary`, `counts`, `diff_summary?`).

### 2.4 Out-of-Tree Output Resolution (`src/config.ts`)
- Any `{tmp}` token in `output_dir` resolves via `os.tmpdir()` (NEVER literal `%TEMP%`).
- `<profile_slug>` is sanitized to `^[a-z0-9][a-z0-9_-]{0,63}$`.
- When `process.platform === "linux"` and `/proc/version` indicates WSL, `bundle` attempts `wslpath -w <html_path>` (ignoring failure silently) to print a copy-ready Windows browser path alongside the POSIX path.
- Paths stored inside `skeleton.json`, `delta.json`, and `cog-audit.html` findings MUST ALWAYS be **POSIX relative paths** from repo root (using `/`), never host-specific absolute paths.

---

## 3. Closed JSON Schemas (Draft 2020-12)

- JSON file ingestion (`profile`, `skeleton.json`, `delta.json`) MUST strip a leading UTF-8 BOM (`\uFEFF`) before `JSON.parse()` so files written by Windows PowerShell 5.1 parse cleanly.
- Every JSON object written or assisted by an LLM (`.cog-audit.json` and `delta.json`) MUST enforce `"additionalProperties": false` at every nesting level. Unknown keys, mistyped values, or out-of-enum strings MUST cause `cog-audit validate` and `cog-audit bundle` to fail fast with `exit 1`.

### 3.1 Closed Enum Vocabularies (Shared Across All Schemas)

- **Concrete `node_type`:** `"architecture_rule" | "persona" | "playbook" | "skill" | "workflow" | "spec" | "tool_dep" | "doc"`
- **Virtual `node_type`:** `"state_artifact" | "gap_virtual"`
- **Context Group `mode`:** `"co_loaded" | "mutually_exclusive"`
- **Context Group `anchor_inheritance` *(optional, defaults to `"unknown"`)*:** `"inherited" | "isolated" | "unknown"`
- **Structural `edge_relation` (Stage 1):** `"depends_on" | "triggers" | "references"`
- **Semantic Risk `edge_relation` (Stage 2):** `"contradicts" | "overlaps" | "drifts_from" | "missing_coverage" | "quarantined_from" | "writes_conflict"`
- **`severity`:** `"critical" | "high" | "medium" | "low"`
- **Deterministic Finding `category`:** `"broken_link" | "broken_anchor" | "broken_ref" | "empty_glob" | "orphan_node" | "dependency_cycle" | "budget_exceeded" | "forbidden_pattern"` *(note: `"dependency_cycle"` is retained solely as a legacy/unused enum value for backwards compatibility with `v0.1.0` snapshots and is no longer emitted by Stage 1; see §5.4)*
- **Cognitive Finding `category`:** `"contradiction" | "overlap" | "drift" | "coverage_gap" | "quarantine_violation" | "unreachable_rule" | "write_conflict"`
- **`grounding_status`:** `"verified" | "auto_shifted" | "unverified"`
- **`node_health`:** `"critical" | "high" | "medium" | "low" | "ok"`

---

### 3.2 Schema A: `.cog-audit.json` (Repository Profile)

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "cog-audit/profile.v1.schema.json",
  "type": "object",
  "additionalProperties": false,
  "required": ["schema_version", "profile_name", "include"],
  "properties": {
    "schema_version": { "const": 1 },
    "profile_name": { "type": "string", "minLength": 1, "maxLength": 80 },
    "display_name": { "type": "string", "minLength": 1, "maxLength": 80 },
    "output_dir": { "type": "string", "minLength": 1, "maxLength": 260 },
    "report_lang": { "type": "string", "pattern": "^[a-z]{2,3}(-[A-Za-z]{2,4})?$" },
    "anchors": {
      "type": "array",
      "items": { "type": "string", "minLength": 1 },
      "uniqueItems": true
    },
    "include": {
      "type": "array",
      "minItems": 1,
      "items": { "type": "string", "minLength": 1 },
      "uniqueItems": true
    },
    "exclude": {
      "type": "array",
      "items": { "type": "string", "minLength": 1 },
      "uniqueItems": true
    },
    "ignore_broken_refs": {
      "type": "array",
      "items": { "type": "string", "minLength": 1 },
      "uniqueItems": true
    },
    "read_only": {
      "type": "array",
      "items": { "type": "string", "minLength": 1 },
      "uniqueItems": true
    },
    "node_types": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["glob", "type"],
        "properties": {
          "glob": { "type": "string", "minLength": 1 },
          "type": {
            "enum": [
              "architecture_rule", "persona", "playbook", "skill",
              "workflow", "spec", "tool_dep", "doc"
            ]
          }
        }
      }
    },
    "context_groups": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["name", "mode", "files"],
        "properties": {
          "name": { "type": "string", "pattern": "^[a-z0-9][a-z0-9_-]{0,63}$" },
          "mode": { "enum": ["co_loaded", "mutually_exclusive"] },
          "anchor_inheritance": { "enum": ["inherited", "isolated", "unknown"] },
          "files": {
            "type": "array",
            "minItems": 1,
            "items": { "type": "string", "minLength": 1 },
            "uniqueItems": true
          }
        }
      }
    },
    "budgets": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["glob"],
        "properties": {
          "glob": { "type": "string", "minLength": 1 },
          "max_bytes_lf": { "type": "integer", "minimum": 1 },
          "max_bytes_crlf": { "type": "integer", "minimum": 1 },
          "max_lines": { "type": "integer", "minimum": 1 },
          "max_tokens": { "type": "integer", "minimum": 1 },
          "budget_exempt": { "type": "boolean" }
        }
      }
    },
    "forbidden_patterns": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id", "glob", "regex", "message"],
        "properties": {
          "id": { "type": "string", "pattern": "^[a-z0-9_]{3,64}$" },
          "glob": { "type": "string", "minLength": 1 },
          "exclude_glob": { "type": "string", "minLength": 1 },
          "regex": { "type": "string", "minLength": 1 },
          "severity": { "enum": ["critical", "high", "medium", "low"] },
          "message": { "type": "string", "minLength": 5, "maxLength": 240 }
        }
      }
    },
    "corpus_packing": {
      "type": "object",
      "additionalProperties": false,
      "properties": {
        "target_bytes": { "type": "integer", "minimum": 8192, "maximum": 40960 },
        "grace_bytes": { "type": "integer", "minimum": 8192, "maximum": 46080 },
        "hard_split_bytes": { "type": "integer", "minimum": 16384, "maximum": 46080 }
      }
    }
  }
}
```

**Additional semantic validation rules for `.cog-audit.json`:**
- If `corpus_packing` is present: `target_bytes <= grace_bytes <= hard_split_bytes`.
- Every `budgets[]` entry MUST specify either `budget_exempt: true` or at least one `max_*` threshold.
- Every `forbidden_patterns[].regex` MUST compile as a valid ECMAScript RegExp.
- `context_groups[].name` MUST be unique across the array.
- `context_groups[].anchor_inheritance` is optional (omitted defaults implicitly to `"unknown"`) and is propagated to `skeleton.context_groups[]` and `payload.context_groups[]`.
- `display_name` *(added in `v0.1.3`, optional)*: non-empty trimmed string (`<= 80` chars) overriding the viewer header title; omitted by default in Pass 1 unless the user requests a custom alias.
- `ignore_broken_refs` *(added in `v0.1.3`, optional, default `[]`)*: array of non-empty POSIX globs suppressing `broken_ref`, `broken_link`, and `empty_glob` findings for known ephemeral CLI/runtime or host paths without hiding real files from discovery.

---

### 3.3 Schema B: `repo-map.json` (Pass 1 Discovery Output)

Emitted deterministically by `cog-audit discover`. Exact top-level structure:

```json
{
  "schema_version": 1,
  "meta": {
    "generated_at": "2026-12-30T21:00:00Z",
    "cog_audit_version": "0.1.3",
    "repo_name": "example-agent-repo",
    "commit_ref": "a1b2c3d",
    "branch": "main",
    "max_depth": 2,
    "agent_dir_max_depth": 5,
    "total_candidates": 28,
    "compacted": false
  },
  "ignored_by_repo_rules": [".gitignore: dist/", ".gitignore: cases/"],
  "possible_data_dirs": [
    {
      "path": "exports",
      "reason": "high_binary_ratio",
      "total_files": 42,
      "extension_counts": { ".pdf": 24, ".docx": 12, ".md": 6 }
    }
  ],
  "truncated_dirs": [
    {
      "path": "docs/archive",
      "depth": 2,
      "child_dirs": ["2025", "2026"],
      "text_file_count": 19
    }
  ],
  "candidates": [
    {
      "path": "AGENTS.md",
      "depth": 0,
      "bytes_lf": 9412,
      "lines": 168,
      "signal": "agentic_standard",
      "via_agentic_bypass": false,
      "h1": "AGENTS.md — Engineering Governance",
      "frontmatter_keys": [],
      "preview_lines": [
        "# AGENTS.md — Engineering Governance",
        "This file defines mandatory rules for agents..."
      ]
    }
  ],
  "compacted_dirs": [
    {
      "path": "docs/adr",
      "total_files": 21,
      "total_bytes_lf": 52400,
      "sample_paths": ["docs/adr/README.md", "docs/adr/ADR-001.md"]
    }
  ]
}
```

---

### 3.4 Schema C: `skeleton.json` (Stage 1 Collector Output)

Emitted deterministically by `cog-audit collect`. Exact top-level structure:

```json
{
  "schema_version": 1,
  "meta": {
    "generated_at": "2026-12-30T21:05:00Z",
    "cog_audit_version": "0.1.3",
    "profile_name": "ExampleRepo",
    "repo_name": "ExampleRepo",
    "display_name": null,
    "report_lang": "en-US",
    "repo_root": "/abs/path/for/stage3/local/only",
    "commit_ref": "a1b2c3d",
    "branch": "main",
    "commit_subject": "feat: tighten quarantine handoff rules",
    "git_tag": "v0.1.2",
    "total_files": 30,
    "total_bytes_lf": 158200,
    "total_bytes_crlf": 162100,
    "total_lines": 3900,
    "total_estimated_tokens": 39550
  },
  "anchors": ["architecture_rule:agents"],
  "context_groups": [
    {
      "name": "bootstrap_layer",
      "mode": "co_loaded",
      "anchor_inheritance": "inherited",
      "node_ids": ["architecture_rule:agents", "persona:orchestrator"],
      "total_bytes_crlf": 24100,
      "total_estimated_tokens": 5900
    }
  ],
  "nodes": [
    {
      "id": "persona:orchestrator",
      "type": "persona",
      "label": "orchestrator.md",
      "path": "core/personas/orchestrator.md",
      "is_anchor": false,
      "read_only": false,
      "sha256": "e3b0c44298fc1c14...",
      "bytes_lf": 8210,
      "bytes_crlf": 8405,
      "lines": 195,
      "estimated_tokens": 2053,
      "context_groups": ["bootstrap_layer"],
      "budget": {
        "max_bytes_crlf": 12288,
        "max_lines": 500,
        "utilization_pct": 68.4,
        "status": "ok",
        "exempt": false
      }
    }
  ],
  "structural_edges": [
    {
      "source": "architecture_rule:agents",
      "target": "persona:orchestrator",
      "relation": "depends_on",
      "source_line": 42,
      "raw_ref": "core/personas/orchestrator.md"
    }
  ],
  "deterministic_findings": [
    {
      "id": "D-001",
      "source": "deterministic",
      "category": "broken_link",
      "severity": "high",
      "topic_key": "broken_link_docs_adr_missing_md",
      "title": "Broken Markdown link in docs/adr/README.md",
      "summary": "Link target 'docs/adr/MISSING.md' does not exist on disk.",
      "node_ids": ["architecture_rule:docs_adr_readme"],
      "evidence": [
        {
          "path": "docs/adr/README.md",
          "line_start": 74,
          "line_end": 74,
          "quote": "[Missing ADR](MISSING.md)",
          "grounding_status": "verified"
        }
      ],
      "recommendation": "Update or remove the broken link target in docs/adr/README.md."
    }
  ],
  "chunks": [
    {
      "file": "corpus-01.txt",
      "bytes": 31840,
      "entries": [
        {
          "node_id": "architecture_rule:agents",
          "path": "AGENTS.md",
          "line_start": 1,
          "line_end": 168,
          "part": 1,
          "total_parts": 1
        }
      ]
    }
  ]
}
```

---

### 3.5 Schema D: `delta.json` (Stage 2 LLM Output — Strict Closed Schema)

> **CRITICAL FOR DETERMINISTIC BUNDLING:** Stage 2 writes ONLY `delta.json`. Every object below has `"additionalProperties": false`. Stage 2 MUST NEVER emit `nodes`, `structural_edges`, `bytes`, `tokens`, `sha256`, `health`, `fingerprint`, `confidence`, or any unlisted property.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "cog-audit/delta.v1.schema.json",
  "type": "object",
  "additionalProperties": false,
  "required": [
    "schema_version",
    "report_lang",
    "audit_summary",
    "virtual_nodes",
    "semantic_edges",
    "findings"
  ],
  "properties": {
    "schema_version": { "const": 1 },
    "report_lang": { "type": "string", "pattern": "^[a-z]{2,3}(-[A-Za-z]{2,4})?$" },
    "audit_summary": { "type": "string", "minLength": 10, "maxLength": 1200 },
    "virtual_nodes": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id", "type", "label", "description"],
        "properties": {
          "id": { "type": "string", "pattern": "^(gap|artifact):[a-z0-9][a-z0-9_-]{1,62}$" },
          "type": { "enum": ["gap_virtual", "state_artifact"] },
          "label": { "type": "string", "minLength": 2, "maxLength": 80 },
          "description": { "type": "string", "minLength": 5, "maxLength": 400 }
        }
      }
    },
    "semantic_edges": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": ["source", "target", "relation", "severity", "summary"],
        "properties": {
          "source": { "type": "string", "minLength": 3, "maxLength": 128 },
          "target": { "type": "string", "minLength": 3, "maxLength": 128 },
          "relation": {
            "enum": [
              "contradicts",
              "overlaps",
              "drifts_from",
              "missing_coverage",
              "quarantined_from",
              "writes_conflict"
            ]
          },
          "severity": { "enum": ["critical", "high", "medium", "low"] },
          "summary": { "type": "string", "minLength": 5, "maxLength": 300 }
        }
      }
    },
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id",
          "category",
          "severity",
          "topic_key",
          "title",
          "summary",
          "node_ids",
          "evidence",
          "recommendation"
        ],
        "properties": {
          "id": { "type": "string", "pattern": "^F-[0-9]{3}$" },
          "category": {
            "enum": [
              "contradiction",
              "overlap",
              "drift",
              "coverage_gap",
              "quarantine_violation",
              "unreachable_rule",
              "write_conflict"
            ]
          },
          "severity": { "enum": ["critical", "high", "medium", "low"] },
          "topic_key": { "type": "string", "pattern": "^[a-z0-9_]{3,64}$" },
          "title": { "type": "string", "minLength": 5, "maxLength": 160 },
          "summary": { "type": "string", "minLength": 10, "maxLength": 1000 },
          "node_ids": {
            "type": "array",
            "minItems": 1,
            "items": { "type": "string", "minLength": 3, "maxLength": 128 },
            "uniqueItems": true
          },
          "evidence": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["path", "line_start", "line_end", "quote"],
              "properties": {
                "path": { "type": "string", "minLength": 1, "maxLength": 260 },
                "line_start": { "type": "integer", "minimum": 1 },
                "line_end": { "type": "integer", "minimum": 1 },
                "quote": { "type": "string", "minLength": 3, "maxLength": 500 }
              }
            }
          },
          "recommendation": { "type": "string", "minLength": 10, "maxLength": 800 }
        }
      }
    }
  }
}
```

#### Canonical `delta.json` Example
```json
{
  "schema_version": 1,
  "report_lang": "en-US",
  "audit_summary": "Found 1 critical quarantine reachability violation and 1 high-severity singleton write conflict across worker personas.",
  "virtual_nodes": [
    {
      "id": "artifact:shared_report_md",
      "type": "state_artifact",
      "label": "state/report.md",
      "description": "Singleton intermediate report written concurrently by two workflow stages."
    }
  ],
  "semantic_edges": [
    {
      "source": "persona:worker_a",
      "target": "artifact:shared_report_md",
      "relation": "writes_conflict",
      "severity": "high",
      "summary": "Worker A overwrites state/report.md in parallel with Worker B without merge ownership."
    }
  ],
  "findings": [
    {
      "id": "F-001",
      "category": "write_conflict",
      "severity": "high",
      "topic_key": "shared_report_md_parallel_overwrite",
      "title": "Parallel write conflict on state/report.md",
      "summary": "Both worker_a.md and worker_b.md instruct writing directly to state/report.md during parallel fan-out.",
      "node_ids": ["persona:worker_a", "persona:worker_b", "artifact:shared_report_md"],
      "evidence": [
        {
          "path": "core/personas/worker_a.md",
          "line_start": 29,
          "line_end": 31,
          "quote": "Write the consolidated output directly to state/report.md."
        },
        {
          "path": "core/personas/worker_b.md",
          "line_start": 44,
          "line_end": 46,
          "quote": "Persist your findings to state/report.md before returning."
        }
      ],
      "recommendation": "Assign distinct shard output files per worker and designate a single merge step to produce state/report.md."
    }
  ]
}
```

---

### 3.6 Schema E: Embedded Bundle Payload (`<script id="cog-audit-data" type="application/json">`)

Emitted deterministically by Stage 3 (`bundler.ts`) and consumed by `ui/*.js` (Spec 003) and future `--compare` runs:

```json
{
  "schema_version": 1,
  "meta": {
    "generated_at": "2026-12-30T21:10:00Z",
    "cog_audit_version": "0.1.3",
    "profile_name": "ExampleRepo",
    "repo_name": "ExampleRepo",
    "display_name": null,
    "report_lang": "en-US",
    "commit_ref": "a1b2c3d",
    "branch": "main",
    "commit_subject": "feat: tighten quarantine handoff rules",
    "git_tag": "v0.1.3",
    "audit_summary": "...",
    "total_files": 30,
    "total_bytes_lf": 158200,
    "total_bytes_crlf": 162100,
    "total_lines": 3900,
    "total_estimated_tokens": 39550,
    "counts": {
      "critical": 1,
      "high": 3,
      "medium": 2,
      "low": 1,
      "deterministic": 2,
      "cognitive": 5
    },
    "grounding_summary": {
      "total_evidences": 14,
      "verified": 13,
      "auto_shifted": 1,
      "unverified": 0,
      "pruned_virtual_nodes": 0
    }
  },
  "context_groups": [],
  "nodes": [
    {
      "id": "persona:worker_a",
      "type": "persona",
      "virtual": false,
      "label": "worker_a.md",
      "path": "core/personas/worker_a.md",
      "is_anchor": false,
      "read_only": false,
      "sha256": "...",
      "bytes_lf": 6400,
      "bytes_crlf": 6550,
      "lines": 150,
      "estimated_tokens": 1600,
      "context_groups": ["disjoint_workers"],
      "budget": { "max_bytes_crlf": 12288, "utilization_pct": 53.3, "status": "ok", "exempt": false },
      "in_degree": 2,
      "out_degree": 4,
      "health": "high"
    }
  ],
  "edges": [
    {
      "id": "E-001",
      "origin": "structural",
      "source": "architecture_rule:agents",
      "target": "persona:worker_a",
      "relation": "depends_on",
      "severity": null,
      "summary": "Referenced at line 42",
      "source_line": 42
    }
  ],
  "findings": [
    {
      "id": "F-001",
      "fingerprint": "9f2a4c8e1d7b3a50",
      "source": "cognitive",
      "category": "write_conflict",
      "severity": "high",
      "topic_key": "shared_report_md_parallel_overwrite",
      "title": "...",
      "summary": "...",
      "node_ids": ["persona:worker_a", "persona:worker_b", "artifact:shared_report_md"],
      "read_only_warning": false,
      "evidence": [
        {
          "path": "core/personas/worker_a.md",
          "line_start": 29,
          "line_end": 31,
          "quote": "...",
          "grounding_status": "verified",
          "original_lines": null
        }
      ],
      "recommendation": "..."
    }
  ],
  "diff": null
}
```

> **Metadata & Version Traceability (`v0.1.3`, preserving `schema_version: 1` backwards compatibility):**
> - `repo-map.json` (`discover`) MUST include `meta.cog_audit_version: string`.
> - `skeleton.meta` and `payload.meta` MUST include `repo_name: string` (case-preserving repository name parsed from `git remote get-url origin` stripping `.git`/trailing slash, falling back to `path.basename(repo_root)`) and optional `display_name: string | null` (`profile.display_name ?? null`). Legacy baselines missing `repo_name` or `display_name` fall back gracefully.
> - `diff.baseline_meta` MUST include `cog_audit_version: string | null` (extracted from baseline `meta.cog_audit_version`, `null` if absent).
>
> **Git Human-Label Fields (`v0.1.2`, optional/nullable for `schema_version: 1` backwards compatibility):** `skeleton.meta`, `payload.meta`, and `diff.baseline_meta` include `commit_subject: string | null` (`git log -1 --pretty=%s`, trimmed, max 200 chars raw; UI truncates display at 72 chars with full tooltip) and `git_tag: string | null` (`git describe --tags --exact-match`, `null` when untagged or outside Git). Legacy `v0.1.0`/`v0.1.1` snapshots missing these keys default cleanly to `null`.
>
> **Security Note:** `meta` in the embedded HTML payload MUST NOT include host-specific absolute `repo_root` paths. When serializing JSON into `<script id="cog-audit-data">`, `bundler.ts` MUST escape `<` as `\u003c` (preventing premature `</script>` tag breakout).

---

## 4. Pass 1 Discovery Specification (`discover.ts`, `ignore.ts`, `presets/agentic_patterns.ts`)

### 4.1 Universal Hard-Blocks (Always Active)
1. **Directories:** `.git`, `node_modules`, `vendor`, `dist`, `build`, `.next`, `.nuxt`, `target`, `out`, `bin`, `obj`, `__pycache__`, `.venv`, `venv`.
2. **Secret Files:** `.env`, `.env.*`, `**/*.pem`, `**/*.key`, `**/*.p12`, `**/*.pfx`, `**/*credentials*.json`, `**/*secret*.json`.
3. **Binary Extensions:** `.docx`, `.xlsx`, `.pptx`, `.pdf`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.ico`, `.svgz`, `.zip`, `.tar`, `.gz`, `.7z`, `.exe`, `.dll`, `.so`, `.dylib`, `.wasm`, `.sqlite`, `.db`, `.mp3`, `.mp4`, `.mov`, `.ttf`, `.woff`, `.woff2`.
4. **Symlink Boundary:** Resolve `fs.realpathSync` on every directory/file; skip any symlink resolving outside the canonical `--repo` root.

### 4.2 Repository Ignore Rules (`ignore.ts`)
- Parse `.gitignore`, `.aiignore`, `.claudeignore`, and `.cursorignore` at the repository root (and nested `.gitignore` files encountered during traversal).
- Record skipped top-level/directory patterns in `ignored_by_repo_rules[]` for human transparency in Pass 1.

### 4.3 Depth Control & Agentic Namespace Bypass (`presets/agentic_patterns.ts`)
- **Default Traversal Depth:** `max_depth = 2` (Depth 0 = root files, Depth 1 = `dir/file`, Depth 2 = `dir/sub/file`).
- **Truncated Subtrees:** Directories at Depth 2 containing deeper subdirectories are NOT expanded into `candidates[]`; instead, emit a lightweight entry in `truncated_dirs[]` (`path`, `depth`, `child_dirs[]`, `text_file_count`).
- **Agentic Namespace Bypass (`agent_dir_max_depth = 5`):** Directories matching any of the following prefixes bypass `max_depth = 2` up to depth `5`:
  - `.agents/`, `.agent/`, `.claude/`, `.gemini/`
  - `.github/instructions/`, `.github/prompts/`, `.github/agents/`, `.github/skills/`
  - `.cursor/rules/`, `.cursor/agents/`, `.cursor/skills/`
  - `.windsurf/rules/`, `.windsurf/workflows/`
  - `.roo/`, `.clinerules/`, `.codex/`, `.opencode/`
  - `.kiro/steering/`, `.kiro/specs/`, `.amazonq/rules/`
  - `.continue/rules/`, `.junie/`, `.trae/rules/`, `.amp/`
- **Ephemeral Exclusions Inside Agentic Dirs:** Even inside bypassed directories, skip `**/cache/**`, `**/logs/**`, `**/tmp/**`, `**/sessions/**`, `**/history/**`, and `**/*.local.*`.
- **High-Signal Agentic Filenames (`signal: "agentic_standard"`):**
  - `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `COPILOT.md`, `.github/copilot-instructions.md`, `ARCHITECTURE.md`, `CONVENTIONS.md`, `SKILL.md`, `.cursorrules`, `.windsurfrules`, `.clinerules`, `.roorules`, `.goosehints`, `.roomodes`, `llms.txt`, `llms-full.txt`, `mcp.json`, `.mcp.json`.

### 4.4 Metadata-Only Suspicious Data-Directory Detection
Before reading any file content inside a non-agentic directory:
- Inspect directory entries (filenames & extensions only—**zero `readFile` calls**).
- Flag a directory into `possible_data_dirs[]` and skip reading its files if ANY heuristic matches:
  1. `high_binary_ratio`: `>= 5` total files AND `>= 40%` are document/archive binaries (`.pdf`, `.docx`, `.xlsx`, `.pptx`, `.csv`, `.zip`).
  2. `date_or_uuid_subfolders`: `>= 3` child subdirectories match ISO date prefixes (`^20[0-9]{2}-[0-9]{2}`) or UUIDs.
  3. `bulk_non_doc_volume`: `>= 60` files inside a single non-agentic directory outside standard doc roots (`docs/`, `doc/`, `adr/`).

### 4.5 Safe 10-Line Preview & Scale Compaction
- Candidate text extensions: `.md`, `.mdx`, `.mdc`, `.txt`, `.json`, `.yaml`, `.yml`, `.toml` (plus extensionless dot-rules like `.cursorrules`).
- For each candidate: extract `h1` (first `# ` heading outside frontmatter), `frontmatter_keys` (YAML top-level keys if delimited by `---`), and `preview_lines` (first `10` non-empty lines, total preview capped at `700` characters).
- **Scale Protection:** If total candidates exceed `100`, keep full entries for Depth 0, all `agentic_standard` files, and directories with `<= 12` files; compact larger homogeneous directories into `compacted_dirs[]` with `total_files`, `total_bytes_lf`, and `2` representative `sample_paths`.

---

## 5. Stage 1 Collection, Reference Extraction & Deterministic Checks

### 5.1 Canonical `node_id` Generation (`collector.ts`)
- Determine `type` from the first matching rule in `profile.node_types[]`; fallback defaults:
  - `**/SKILL.md` → `"skill"`
  - `**/ADR-*.md` or `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` / `ARCHITECTURE.md` → `"architecture_rule"`
  - `*.json` / `*.yaml` / `*.yml` → `"tool_dep"`
  - All other text files → `"doc"`
- Normalize relative POSIX path: strip final extension, lowercase, replace non-alphanumeric runs with `_`, trim leading/trailing `_`.
- Form `node_id = "${type}:${normalized_path}"` (e.g., `core/personas/orchestrator.md` → `persona:core_personas_orchestrator`). Guarantee uniqueness by appending `_2`, `_3` only on collision.

### 5.2 Exact Deterministic Metrics
- `sha256`: lowercase hex SHA-256 of raw file bytes.
- `bytes_lf`: byte length after normalizing `\r\n` → `\n`.
- `bytes_crlf`: byte length after normalizing `\r\n` → `\n` then `\n` → `\r\n` (platform-independent).
- `lines`: line count (`0` for empty file, else count of `\n`-delimited lines excluding trailing empty element after final `\n`).
- `estimated_tokens`: deterministic `Math.ceil(bytes_lf / 4)`.
- **Budgets:** Evaluate matching `profile.budgets[]` entries (first matching rule wins, or strictest if multiple—**rule: most specific / last matching rule wins** when `glob` overrides a broader glob, documented clearly). Compute `utilization_pct` as the maximum percentage across configured `max_*` ceilings; if `> 100%`, set `budget.status = "exceeded"` and emit a `budget_exceeded` deterministic finding (`high`). If `>= 85%` and `<= 100%`, set `budget.status = "warning"`.

### 5.3 Fence-Aware Reference Extraction Matrix (`ref_extractor.ts`)
Before scanning any Markdown file, strip/mask fenced code blocks (```` ```...``` ```` and `~~~...~~~`) and Markdown strikethrough spans (`~~...~~`) while preserving original line numbers and column offsets. Dynamically collect the set of existing top-level directory names at `--repo` root (never hardcode repo-specific prefixes).

Before resolving any link or inline backtick target against disk:
- **Trailing Line/Column Suffix Stripping:** Strip trailing `:L\d+(-L?\d+)?` and `:\d+(:\d+)?` suffixes (case-sensitive `L` or numeric line/column coordinates, e.g., `docs/guide.md:L26-L27` or `src/app.ts:12:4`) before disk lookup so valid file references emit `depends_on` edges instead of false `broken_ref` findings.
- **Alphanumeric Range & Template Placeholders:** Ignore illustrative range tokens containing `..` between alphanumeric characters (e.g., `ADR-01..17`, `step01..05`, `item01..item10`) while preserving relative `../` path traversal, and ignore host/environment/home/template paths: leading `~/`, `%VAR%/` (e.g., `%TEMP%/`, `%APPDATA%/`), `$VAR/` or `${VAR}/` (e.g., `$HOME/`, `$TMPDIR/`), and `<placeholder>` / `{placeholder}` tokens.
- **Markdown Table Legacy-Column Filter (`v0.1.3`):** While scanning pipe tables (`| ... |` preceded by a header + separator row), skip `broken_ref`, `broken_link`, and `empty_glob` emission for cells whose column header matches `/\b(legacy|legado|deprecated|depreciado|obsolete|obsoleto|removed|removido|old|anterior|antes|before|replaced|substitu[ií]do)\b/i`. Valid links that exist on disk still emit `depends_on` edges, and non-legacy columns in the same row are still checked normally.
- **Ignore & Exclude Filtering:** Suppress `broken_ref`, `broken_link`, and `empty_glob` findings whenever the candidate path matches `profile.ignore_broken_refs` globs; additionally suppress `broken_ref` and `empty_glob` matching repository ignore rules (`.gitignore`, `.aiignore`, `.claudeignore`, `.cursorignore`) or `profile.exclude`.
- **Read-Only Source Downgrade (`v0.1.3`):** Keep `read_only: true` broken refs emitted at `severity: "low"` (do NOT suppress them, which would blind non-upstream repos) and include the explicit upstream-reference tag `[read-only / likely upstream ref]` in the finding summary so humans can triage them cleanly in the HTML viewer.

| Syntax Pattern | Condition | Stage 1 Action |
| :--- | :--- | :--- |
| `[text](target.md)` or `[text](target.md#sec)` | Resolves to a file in `skeleton` (relative to current file or repo root, after suffix stripping) | Add structural edge (`depends_on`), validate `#sec` if present |
| `[text](target.md)` | Target does NOT exist on disk (not `http(s)://`/`mailto:`, not strikethrough/legacy column/`ignore_broken_refs`) | Emit deterministic finding **`broken_link`** (`severity: "high"`, downgraded to `"low"` with `[read-only / likely upstream ref]` for `read_only: true` sources) |
| `[text](#heading-slug)` | Internal anchor not matching any GitHub-style slugified heading in same file | Emit deterministic finding **`broken_anchor`** (`severity: "low"`) |
| `` `path/to/file.md` `` (inline backtick) | Resolves to a file in `skeleton` (after suffix stripping) | Add structural edge (`depends_on`) |
| `` `path/to/file.md` `` (inline backtick) | Contains placeholders (`<id>`, `{var}`, `$VAR`, `${VAR}`, `%VAR%/`, `~/`, `...`, or alphanumeric `..` range like `ADR-01..17`), inside `~~...~~`, OR first path segment is NOT an existing top-level dir in `--repo` | **Ignore** (runtime/host/illustrative path, zero false positives) |
| `` `real_dir/missing.md` `` (inline backtick) | Does NOT exist on disk AND first segment IS an existing top-level dir in `--repo` AND not in a legacy table column AND not ignored by repo ignore rules, `profile.exclude`, or `profile.ignore_broken_refs` | Emit deterministic finding **`broken_ref`** (`severity: "medium"`, downgraded to `"low"` with `[read-only / likely upstream ref]` for `read_only: true` sources) |
| `` `dir/*.md` `` (backtick glob) | Matches `>= 1` files in `skeleton` | Add `depends_on` edges to matched nodes |
| `` `real_dir/*.md` `` (backtick glob) | First segment IS an existing top-level dir AND matches `0` files on disk AND not in a legacy table column AND not ignored by repo ignore rules, `profile.exclude`, or `profile.ignore_broken_refs` | Emit deterministic finding **`empty_glob`** (`severity: "medium"`, downgraded to `"low"` with `[read-only / likely upstream ref]` for `read_only: true` sources) |
| `http://`, `https://`, `mailto:` | External URL | **Ignore** (100% offline / ZDR) |
| Inside ```` ``` ... ``` ````, `~~~ ... ~~~`, or `~~...~~` | Any syntax | **Ignore** (masked out preserving line indices) |

### 5.4 Graph-Level Deterministic Checks (`collector.ts`, `graph_checks.ts`)
- **Orphan Nodes (`orphan_node`, `severity: "low"`):** If `profile.anchors` is non-empty, run BFS from all anchor nodes over `structural_edges[]`; any non-anchor, non-exempt node unreachable from anchors is flagged as `orphan_node`.
- **No Deterministic `dependency_cycle` Emission (Changed in `v0.1.1`):** Stage 1 MUST NOT emit `dependency_cycle` findings from structural Markdown links. Hypertext links lack execution verbs, so even prohibition clauses (e.g., *"never read X"*) or reciprocal cross-references produce high-noise false cycles. Structural edges remain intact for **Full Topology**, **Blast Radius**, and `orphan_node` BFS. Genuine unconditional circular loading/delegation loops are evaluated semantically in Stage 2 (see [Spec 002](002-cognitive-audit-skill.md)).
- **Declarative `forbidden_patterns` (`forbidden_pattern`):** Apply profile-defined regexes to files matching `glob` (respecting `exclude_glob`), emitting exact line citations and verbatim quotes.

---

## 6. Adaptive Soft-Ceiling Corpus Packing (`corpus_packer.ts`)

### 6.1 Parameters (Defaults & Overrides)
- `target_bytes = 32768` (`32 KB`)
- `grace_bytes = 40960` (`40 KB`)
- `hard_split_bytes = 46080` (`45 KB`)

### 6.2 Deterministic Affinity Sort Order
Sort collected nodes before packing by tuple:
1. `is_anchor` (`true` first)
2. First `co_loaded` `context_group` name (files sharing a `co_loaded` group are contiguous)
3. Parent directory path (ascending lexicographical)
4. Relative file path (ascending lexicographical)

### 6.3 Formatted File Block & Overhead Accounting
Every formatted file block uses exact source line numbering (`4`-digit zero-padded, expanding cleanly for files `>= 10000` lines):

```text
=== FILE: core/personas/orchestrator.md (node_id: persona:core_personas_orchestrator, lines: 1-142, read_only: false, part: 1/1) ===
0001 | # Orchestrator
0002 | ...
```

All size checks MUST measure the **formatted UTF-8 byte length** (including header banner and `NNNN | ` prefixes), guaranteeing that no written `corpus-NN.txt` exceeds `hard_split_bytes` (`45 KB`).

### 6.4 Packing Algorithm
1. **Oversized Single File (`formatted_bytes > hard_split_bytes`):**
   - Flush current open chunk (if non-empty).
   - Split the single file into parts `<= hard_split_bytes`:
     - Prefer splitting immediately before the last Markdown heading (`^#{1,2} `) whose byte offset fits within `hard_split_bytes`.
     - If no heading exists in range, split at the last blank line fitting within `hard_split_bytes`.
     - If no blank line exists in range, split at the last complete line fitting within `hard_split_bytes`.
   - Emit each part into its own dedicated chunk with `(part: k/N)` and original `lines: start-end`.
2. **Large Intact File (`target_bytes < formatted_bytes <= hard_split_bytes`):**
   - Flush current open chunk (if non-empty).
   - Write this file intact into its own dedicated chunk (zero fragmentation for `32–45 KB` files).
3. **Standard File (`formatted_bytes <= target_bytes`):**
   - If `current_chunk_bytes + formatted_bytes <= target_bytes`: append to current chunk.
   - Else if current chunk shares **affinity** (same `co_loaded` `context_group` OR same parent directory) with this file AND `current_chunk_bytes + formatted_bytes <= grace_bytes`: append to current chunk.
   - Else: flush current chunk and start a new chunk with this file.

---

## 7. Stage 3 Validation, Grounding & Pruning (`schemas.ts`, `grounding.ts`)

### 7.1 Tier 1 — Fatal Structural Validation (`exit 1`)
Before touching HTML generation, validate `delta.json` against Schema D (`additionalProperties: false`) AND cross-check against `skeleton.json`:
1. Any JSON parse error or Schema D violation → Fatal (`SCHEMA_VIOLATION`).
2. Any `virtual_nodes[].id` colliding with an existing `skeleton.nodes[].id` or duplicated within `virtual_nodes[]` → Fatal (`DUPLICATE_NODE_ID`).
3. Any `semantic_edges[].source`, `semantic_edges[].target`, or `findings[].node_ids[]` referencing an unknown `node_id` (not in `skeleton.nodes` and not in `delta.virtual_nodes`) → Fatal (`UNKNOWN_NODE_ID`).
4. Any `findings[].evidence[].path` not present in `skeleton.nodes[].path` → Fatal (`UNKNOWN_EVIDENCE_PATH`).
5. Any `evidence` with `line_start < 1` or `line_start > line_end` → Fatal (`INVALID_LINE_RANGE`).
6. Duplicate `findings[].id` within `delta.json` → Fatal (`DUPLICATE_FINDING_ID`).

On any Tier 1 failure, print a compact JSON error list (max 25 errors, exact `code`, `json_path`, `message`, and allowed keys/enum hint) and exit `1`.

### 7.2 Tier 2 — Hybrid Disk Quote Verification (Non-Fatal)
For every cognitive `evidence` item (where `path` is already verified to belong to `skeleton`):
- Read the actual file lines from disk (`1`-indexed). Normalize consecutive internal whitespace and trim leading/trailing spaces per line for comparison (case-sensitive verbatim match; fallback to collapsed single-space substring match across the span for multi-line quotes).
- **Case 1 (`verified`):** Normalized `quote` appears within `[line_start..line_end]` (clamped to `total_lines` if `line_end` exceeds by `<= 2`).
- **Case 2 (`auto_shifted`):** Not found in `[line_start..line_end]`, but `quote` matches verbatim elsewhere in the same file. Update `line_start`/`line_end` to the actual matched lines, record `original_lines: "${old_start}-${old_end}"`, and set `grounding_status = "auto_shifted"`.
- **Case 3 (`unverified`):** Not found verbatim anywhere in the file. Clamp `line_start`/`line_end` to `[1..total_lines]` if out of bounds, preserve the finding, and set `grounding_status = "unverified"`.

### 7.3 Metric Authority, Read-Only Guardrail & Virtual Node Pruning
- **Metric Overwrite:** All concrete nodes in the merged payload come exclusively from `skeleton.json`.
- **Virtual Node Pruning:** Remove any `delta.virtual_nodes[]` entry whose `id` is referenced by `0` `semantic_edges` and `0` `findings`; increment `meta.grounding_summary.pruned_virtual_nodes`.
- **Read-Only Recommendation Guardrail:** If a finding's `node_ids` includes any node with `read_only: true`, set `finding.read_only_warning = true` so the UI highlights that upstream sources (not the synced file) must be edited.
- **Node Health Computation:** For each node, compute `health` as the highest severity among all `findings[]` referencing that node and all `semantic_edges[]` incident to that node (`critical > high > medium > low > ok`).

---

## 8. Deterministic Fingerprint & Diff Engine (`diff.ts`)

### 8.1 Finding Fingerprint Formula
Every finding (both `deterministic` and `cognitive`) receives a stable 16-hex-char fingerprint:

```text
canonical_input = `${source}|${category}|${[...new Set(node_ids)].sort().join(",")}|${topic_key.toLowerCase().trim()}`
fingerprint     = sha256(canonical_input).slice(0, 16)
```

### 8.2 Snapshot Extraction & Comparison (`--compare <prev.html>`)
1. Read `<prev.html>` and extract the JSON inside `<script id="cog-audit-data" type="application/json">...</script>` (unescaping `\u003c`). Fail with `exit 1` if missing or invalid `schema_version`.
2. Partition findings by `fingerprint`:
   - `resolved[]`: present in `prev.findings`, absent in `curr.findings` (preserve minimal summary card data from `prev` so the Diff tab can display what was fixed).
   - `new[]`: absent in `prev.findings`, present in `curr.findings`.
   - `persistent[]`: present in both (record `severity_changed` if severity shifted).
   - `likely_ongoing?: LikelyOngoingMatch[]` *(added in `v0.1.2`)*: deterministic 1-to-N pairing pass executed **only** over remaining unmatched **cognitive** findings (`unmatchedPrev` × `unmatchedCurr`; never pair `deterministic` findings). Pairs `(prevF, currF)` match when `prevF.category === currF.category` AND either (a) node-set Jaccard similarity `|A ∩ B| / |A ∪ B| >= 0.5`, or (b) strict subset containment (`|A ∩ B| >= 1` and `|A ∩ B| === min(|A|, |B|)`) with either `min(|A|, |B|) >= 2` or at least one shared meaningful `topic_key` token (length `>= 4`, excluding generic stopwords `rule`, `spec`, `file`, `doc`, `node`, `check`, `sync`, `list`, `mode`, `step`). Grouped by `prevF` (`match_kind: "renamed"` for 1-to-1, `"split"` for 1-to-N) with `max_jaccard` (rounded to 2 decimals) and `severity_changed`. Claimed entries are removed from `resolved[]` and `new[]` so totals remain cleanly partitioned (`resolved + likely_ongoing(prev) + persistent === prev.findings.length`).
3. Include `baseline_meta` fields `profile_name`, `cog_audit_version` (`string | null`), `commit_ref`, `branch`, `commit_subject` (`string | null`), `git_tag` (`string | null`), and `generated_at` (defaulting missing legacy `cog_audit_version`/`commit_subject`/`git_tag` to `null`).
4. Compute **Node & Budget Deltas**:
   - `nodes_added[]`, `nodes_removed[]`
   - `node_metric_deltas[]`: for common concrete nodes whose `bytes_crlf` or `lines` changed, record `delta_bytes_crlf`, `delta_lines`, `delta_tokens`.
5. Compute **Edge Deltas**:
   - Key each edge by `${origin}|${source}|${relation}|${target}` → emit `edges_added[]` and `edges_removed[]`.

---

## 9. Acceptance & Automated Test Matrix (`tests/`)

Before Spec 001 moves from `Approved` to `Implemented`, `bun test` MUST cover and pass:
1. **`ignore_discover.test.ts`:** `.gitignore`/`.aiignore` parsing, universal secret/binary hard-blocks, symlink escape rejection, `max_depth: 2` truncation, agentic namespace bypass (`.agents/skills/.../SKILL.md` at Depth 3), ephemeral exclusion inside `.claude/cache/`, metadata-only `possible_data_dirs` flagging (asserting `0` reads inside flagged dir), and 10-line preview truncation.
2. **`ref_extractor.test.ts`:** Full reference matrix—valid links, broken links, internal anchors, backtick refs (valid, broken inside real dir, ignored placeholder `<id>` and non-repo dir), globs (matching and empty), external URLs, and fenced code blocks masked with line preservation.
3. **`corpus_packer.test.ts`:** Affinity ordering (`anchors` → `co_loaded` → dir), `32 KB` target, `40 KB` affinity grace band, `40 KB` intact single file (zero split), `> 45 KB` heading-aware split, exact original line numbers, and zero chunks exceeding `46,080` bytes.
4. **`schemas_grounding.test.ts`:** Closed-schema rejection (`additionalProperties: false`) for invented keys in both `.cog-audit.json` and `delta.json`; Tier 1 fatal failures (`UNKNOWN_NODE_ID`, `UNKNOWN_EVIDENCE_PATH`); Tier 2 `verified`, `auto_shifted`, and `unverified` quote handling; orphan virtual node pruning; metric authority overwrite.
5. **`diff_bundle.test.ts`:** Fingerprint stability when finding `id` and line numbers shift; `--compare` extraction from a previously bundled `cog-audit.html`; `</script>` XSS-safe JSON escaping; verification that bundled HTML contains zero `http://` or `https://` `<script>`/`<link>` tags.
