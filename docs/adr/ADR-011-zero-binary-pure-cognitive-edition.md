# ADR-011: Zero-Binary Pure-Cognitive Edition (`cog-audit-zero-bin`)

- **Status:** Accepted
- **Date:** 2026-12-31
- **Extends:** ADR-003 (Offline Single-File HTML Viewer), ADR-008 (Runtime Packaging and Language Policy), ADR-009 (Standalone Binaries and Agentic Install), ADR-010 (Token-Gated Map-Reduce and Progressive Disclosure)

---

## Context

`cog-audit`'s compiled standalone binary (`ADR-009`) eliminates runtime dependencies and guarantees fast, zero-token deterministic extraction and disk-verified grounding. However, field adoption exposed a structural security barrier:

1. **Executable trust friction:** In corporate workstations, EDR/AppLocker environments, and security-conscious engineering workflows, operators frequently refuse to download or execute unsigned third-party binaries (~100–160 MB `.exe`/ELF) solely to run an AI Agent Skill.
2. **Visual parity is non-negotiable:** Simply falling back to a plain Markdown chat report sacrifices `cog-audit`'s signature deliverable — the offline 4-lens Cytoscape interactive viewer, triage panel, and HTML-to-HTML `Compare HTML...` diffing.
3. **Avoid half-baked multi-file outputs:** Delivering a loose pair of viewer + external data files that forces the user to open a browser and manually click an export button to obtain a single-file report feels unfinished and breaks drag-and-drop archiving.
4. **Avoid misleading SecOps terminology:** Naming static HTML template assets `shell` (e.g., `viewer-shell.html`) risks unnecessary confusion with OS command shells (`/bin/bash`, PowerShell) during security audits.

---

## Decision

### 1. Companion Edition: `cog-audit-zero-bin`

Introduce a first-class, 100% text-only companion skill named **`cog-audit-zero-bin`**, installed into its own isolated skill directory (`.agents/skills/cog-audit-zero-bin/` or `.claude/skills/cog-audit-zero-bin/`) so it never collides with the binary-backed `cog-audit` edition:

```text
<target-repo>/.agents/skills/cog-audit-zero-bin/
├── SKILL.md                             # Pure-Cognitive workflow & native IDE tool orchestration
├── VERSION                              # Pinned release version (e.g., "0.2.0")
├── .gitignore                           # Same ADR-009 inner .gitignore semantics ("*" default)
├── references/
│   └── cognitive-rules.md               # Same semantic checklist, Schema D, and Map-Reduce protocol
└── assets/
    ├── viewer-template-head.html        # Static HTML prefix through opening JSON <script> tag
    └── viewer-template-tail.html        # Static HTML suffix from closing </script> tag + vendored UI
```

- **Total footprint:** `< 600 KB` uncompressed (100% inspectable UTF-8 text; zero `.exe`, zero ELF, zero Bun/Node/Python runtime required).
- **Zero-Network / ZDR invariant:** Preserved identically — no network requests during audit execution, zero external CDNs or telemetry in the generated HTML.

### 2. Immediate Single-File HTML Assembly via Split Static Templates

- During release builds (`scripts/build_release.ts`), the exact same `ui/*` source modules (`template.html`, `styles.css`, `styles_panels.css`, `vendor/cytoscape.min.js`, `layouts.js`, `tooltip.js`, `graph.js`, `inspector.js`, `panels.js`, `diff_engine.js`, `diff_export.js`) are compiled both into the Engine binary AND into the static pair **`viewer-template-head.html`** + **`viewer-template-tail.html`**. There is **zero UI fork**.
- Splitting the static template strictly around the `<script id="cog-audit-data" type="application/json">` payload boundary eliminates fragile string/regex substitution (preventing `$&` / `$1` replacement bugs inside arbitrary JSON strings).
- **Immediate Single-File Delivery:**
  1. Using only native IDE tools (`glob`, `read`, `write`), the LLM discovers cognitive files, applies the same Token-Gated Single-Pass or Map-Reduce protocol (`ADR-010`), and writes a schema-compliant `payload.json` (`schema_version: 1`) into `{tmp}/cog-audit/<slug>/`.
  2. The agent executes a single, fully auditable OS-native file concatenation one-liner (POSIX `sed` + `cat` on Linux/macOS/WSL; PowerShell `[IO.File]::WriteAllText` on Windows) that escapes `</script` and joins `viewer-template-head.html` + `payload.json` + `viewer-template-tail.html` directly into a portable, single-file **`cog-audit.html`**.
  3. On load in the browser, `ui/panels.js` dynamically updates `document.title` from `payload.meta` (`display_name || repo_name || profile_name`) so statically assembled HTML reports retain full title fidelity and work seamlessly with `Compare HTML...` (including cross-edition comparisons against Engine-generated snapshots).
- The chat response remains the concise Executive Summary, while `cog-audit.html` on disk delivers the full 4-lens visual experience.

### 3. Epistemic Honesty Badge (`Pure-Cognitive · Self-Reported`)

Because `cog-audit-zero-bin` operates without Stage 1/3 deterministic disk verification (`src/grounding.ts`), quotes, line ranges, and structural edges are self-reported by the LLM rather than byte-verified on disk:

- Extend `payload.meta` with optional `grounding_mode?: "deterministic" | "self_reported"` (backwards-compatible with `schema_version: 1`; omitted defaults to `"deterministic"`).
- When `grounding_mode === "self_reported"`, the HTML viewer topbar/panel and `Copy Report (MD)` export MUST display **`Pure-Cognitive · Self-Reported`** in a distinct neutral/amber badge — NEVER green `100% Grounded`.
- Deterministic `100% Grounded` trust badges remain reserved strictly for payloads verified by the Engine bundler.

### 4. Mandatory Edition Choice Gate at Installation

- `llms.txt` and `README.md` MUST present a concise comparison table contrasting **`cog-audit`** (Engine edition) vs. **`cog-audit-zero-bin`** (Pure-Cognitive edition) across footprint, executable requirement, grounding guarantee, token efficiency, and recommended repository scale.
- Whenever an operator asks an LLM to install `cog-audit` without naming a specific edition, the agent MUST stop, present the comparison, and ask the operator which edition they want before downloading any release asset.

---

## Consequences

### Positive
- Removes the #1 adoption barrier in security-restricted environments: zero executables, `< 600 KB` fully auditable text package.
- Delivers an identical, portable, single-file 4-lens offline `cog-audit.html` on the very first run — no degraded Markdown-only fallback and no awkward multi-file re-export step.
- Preserves full epistemic integrity by visibly distinguishing self-reported findings from disk-grounded Engine audits.
- Cross-edition compatibility allows teams or individual operators to diff Engine snapshots against Zero-Binary snapshots in the browser via `Compare HTML...`.

### Negative / Trade-Offs
- Without deterministic Stage 1 collection and Stage 3 grounding, Zero-Binary consumes more LLM tokens on medium/large repositories, lacks byte-exact `bytes_crlf` budget enforcement, and cannot mechanically verify verbatim line quotes on disk.
- Assembly still invokes a single read-only OS file concatenation command; environments that forbid *all* terminal commands can still receive the structured Markdown report as fallback.

### Alternatives Considered
- **External `cog-audit-data.js` + manual browser "Download Single-File HTML" button:** Rejected as unfinished UX that splits the deliverable into two files on disk until the user manually re-saves it.
- **Having the LLM generate HTML/SVG/JS directly:** Rejected due to extreme token cost, fragile rendering, and guaranteed visual drift from `ui/*`.
- **Naming the static HTML asset `viewer-shell.html`:** Rejected to avoid false-positive security scrutiny from the word `shell`.
