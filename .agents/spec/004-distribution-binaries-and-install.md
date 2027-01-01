# Spec 004: Standalone Binaries, Offline `install`, Inner `.gitignore` & Agentic Install

- **Spec ID:** `004`
- **Status:** Implemented
- **Target Version:** `v0.1.1`
- **Date:** 2026-12-31
- **Related ADRs:** [ADR-008](../../docs/adr/ADR-008-runtime-packaging-and-language-policy.md), [ADR-009](../../docs/adr/ADR-009-standalone-binaries-and-agentic-install.md)
- **Depends On:** [Spec 001](001-core-pipeline-and-schemas.md), [Spec 002](002-cognitive-audit-skill.md), [Spec 003](003-offline-html-viewer-ux.md)
- **Extended By:** [Spec 005](005-scale-map-reduce-and-zero-binary-edition.md) (`ADR-010`–`ADR-012`) — `references/cognitive-rules.md` packaging/install parity, `v0.1.4` binary footprint audit (without UPX), and the `cog-audit-zero-bin` archive.

---

## 1. Purpose & Non-Negotiable Boundaries

This specification governs standalone binary compilation, offline self-installation, self-contained inner `.gitignore` isolation, anti-self-audit exclusion, release artifact packaging, thin bootstrapper scripts, and low-token agentic install discovery for **`cog-audit`**.

### Security & ZDR Invariants
1. **Zero Network in `src/` and `ui/`:** No `fetch()`, HTTP/WebSocket clients, telemetry, remote URLs, or self-update code may exist anywhere inside `src/` or `ui/`.
2. **External Bootstrappers Only:** Release downloads occur exclusively via `scripts/install.ps1`, `scripts/install.sh`, or agent-executed commands **after explicit user confirmation** and **mandatory `SHA256SUMS.txt` verification**.
3. **Zero Target-Repo Ignore Mutations:** `cog-audit install` MUST NEVER create, append to, or modify `<target-repo>/.gitignore` or `<target-repo>/.git/info/exclude`.
4. **Win32 Path Parity:** All repo-relative internal/output paths normalize `\` to `/`; temporary directories resolve via `os.tmpdir()` natively on Windows, Linux, macOS, and WSL.

---

## 2. Dual-Mode Asset Loading & Standalone Binary Compilation

### 2.1 `src/embedded_assets.ts`
A minimal, zero-import module (`<= 60` lines) exposing:
- `setEmbeddedAssets(assets: Readonly<Record<string, string>> | null, options?: { compiled?: boolean }): void`
  Stores an optional in-memory UTF-8 asset map keyed by POSIX relative paths (`ui/template.html`, `ui/styles.css`, `ui/vendor/cytoscape.min.js`, `ui/panels.js`, `ui/diff_export.js`, `ui/tooltip.js`, `ui/graph.js`, `SKILL.md`, `VERSION`) and sets the compiled-binary mode flag (defaulting to `false` when omitted). Passing `null` clears both map and flag (used by tests and dev mode).
- `getEmbeddedAsset(relPath: string): string | null`
  Normalizes `\` to `/` and strips leading `./` or `/` before lookup; returns `null` when unset or absent.
- `isCompiledBinary(): boolean`
  Returns `true` only when initialized by a compiled release entrypoint (`{ compiled: true }`).

### 2.2 `src/bundler.ts` Dual-Mode Resolution
`readUiAsset(uiDir, relPath)` resolves assets in strict order:
1. Check `getEmbeddedAsset("ui/" + normalizePosix(relPath))`.
2. If `null`, read from disk at `path.join(uiDir, relPath)`.
3. If disk read also fails, throw `BundleError("UI_ASSET_MISSING", ...)`.

This guarantees zero disk dependency on `ui/` inside standalone compiled binaries while preserving instant live reload in dev mode (`bun run src/cli.ts`).

### 2.3 `src/cli.ts` Entrypoint & `--version`
- Export `runCli(argv: string[]): number` from `src/cli.ts`.
- Auto-execute `process.exit(runCli(process.argv.slice(2)))` **only** when `import.meta.main` is `true`, allowing generated build wrappers to import `runCli` cleanly.
- Support `--version` and `-v` at the top level (returning exit `0`), printing `getCliVersion()` — resolved from `getEmbeddedAsset("VERSION")?.trim()` when present, falling back to `COG_AUDIT_VERSION` (`"0.1.1"`).

### 2.4 `scripts/build_release.ts`
Located outside `src/` (`<= 500` lines), invoked via `bun run scripts/build_release.ts --target <target>`:
- Accepted `--target` values: `current`, `windows-x64`, `linux-x64`, `darwin-arm64`, `darwin-x64`, `all`.
- Maps targets to Bun compile targets:
  | Release Target | Bun Target | Binary Filename | Skill Archive Filename |
  | :--- | :--- | :--- | :--- |
  | `windows-x64` | `bun-windows-x64` | `cog-audit-windows-x64.exe` | `cog-audit-skill-windows-x64.zip` |
  | `linux-x64` | `bun-linux-x64` | `cog-audit-linux-x64` | `cog-audit-skill-linux-x64.tar.gz` |
  | `darwin-arm64` | `bun-darwin-arm64` | `cog-audit-darwin-arm64` | `cog-audit-skill-darwin-arm64.tar.gz` |
  | `darwin-x64` | `bun-darwin-x64` | `cog-audit-darwin-x64` | `cog-audit-skill-darwin-x64.tar.gz` |
- Reads `package.json` version, all required `ui/*` files, and `SKILL.md`, then writes a temporary entrypoint script inside `os.tmpdir()` (cleaned up in `finally`) that calls `setEmbeddedAssets({...}, { compiled: true })` and `process.exit(runCli(process.argv.slice(2)))`.
- **Zero Git Tree Mutation:** Never modifies any tracked file under `src/` or `ui/` during compilation.
- Stages each Mode 3 skill archive with a flat root containing:
  - `SKILL.md`
  - `VERSION` (exact semver string + `\n`)
  - `.gitignore` (`*\n`)
  - `bin/cog-audit.exe` (Windows) or `bin/cog-audit` (POSIX, mode `0o755`)
- Writes `dist/SHA256SUMS.txt` containing `<64-hex-sha256>  <filename>\n` sorted lexicographically for every generated binary and skill archive in `dist/` (note: release CI appends `install.ps1` and `install.sh` or hashes all release assets together).
- `package.json` scripts:
  - `"build:binary": "bun run scripts/build_release.ts --target current"`
  - `"build:release": "bun run scripts/build_release.ts --target all"`

---

## 3. Offline CLI Contract: `cog-audit install`

```text
cog-audit install [--scope repo|global] [--repo <dir>] [--ide antigravity|claude|all]
                  [--track-skill] [--no-gitignore] [--json]
```

### 3.1 Flags & Validation
| Flag | Default | Allowed / Behavior |
| :--- | :--- | :--- |
| `--scope` | `repo` | `repo` or `global`. Any other value exits `2`. |
| `--repo <dir>` | `process.cwd()` | Target repo root when `--scope repo`. Rejects non-existent/non-directory paths with exit `1`. Forbidden when `--scope global` (exit `2`). |
| `--ide` | `all` | `antigravity`, `claude`, or `all`. Any other value exits `2`. |
| `--track-skill` | `false` | Writes inner `.gitignore` with `bin/\n`. Mutually exclusive with `--no-gitignore` (exit `2`). |
| `--no-gitignore` | `false` | Omits creating the inner `.gitignore`. Mutually exclusive with `--track-skill` (exit `2`). |
| `--json` | `false` | Prints machine-readable JSON result object to stdout. |

### 3.2 Target Skill Directories
| Scope | IDE | Installed Path |
| :--- | :--- | :--- |
| `repo` | `antigravity` | `<repo>/.agents/skills/cog-audit` |
| `repo` | `claude` | `<repo>/.claude/skills/cog-audit` |
| `global` | `antigravity` | `~/.gemini/antigravity/skills/cog-audit` |
| `global` | `claude` | `~/.claude/skills/cog-audit` |

`--ide all` installs into both directories for the chosen scope.

### 3.3 Inner `.gitignore` Semantics
| Flags | Inner `<skill_dir>/.gitignore` Content | Git Behavior (`repo` scope) |
| :--- | :--- | :--- |
| *(fresh install, default)* | `*\n` | Folder is invisible to `git status --porcelain`; `.gitignore` ignores itself. |
| *(reinstall/upgrade, existing `.gitignore`, no flag)* | *(preserved untouched)* | Existing user choice (e.g., `bin/` or custom rules) is kept intact; JSON reports `gitignore_status: "preserved"`. |
| `--track-skill` | `bin/\n` | `SKILL.md`, `VERSION`, and `.gitignore` are trackable; `bin/` binary stays untracked (overrides existing `.gitignore`). |
| `--no-gitignore` | *(not created; existing preserved)* | Omits creating inner `.gitignore` when absent (if upgrading without `--track-skill`, existing files are left untouched). |

Invariant: `<target-repo>/.gitignore` and `<target-repo>/.git/info/exclude` are **never** opened for writing.

### 3.4 Compiled Binary Mode vs. Dev Source Mode
- **Compiled Binary (`isCompiledBinary() === true`):**
  - Writes `SKILL.md` and `VERSION` from embedded assets.
  - Copies `process.execPath` to the first destination's `<skill_dir>/bin/cog-audit.exe` (`win32`) or `<skill_dir>/bin/cog-audit` (POSIX, `chmod 0o755`) using atomic temp-file copy + rename so overwriting an existing binary never leaves a truncated file.
  - When `--ide all` installs to a second destination on the same filesystem, attempts a hardlink (`fs.linkSync(firstBin, secondBin)`) via an atomic staging temp path (zero extra disk space) and falls back cleanly to byte copy on cross-device or permission errors (`EXDEV`, `EPERM`, etc.).
  - Writes or preserves inner `.gitignore` per Section 3.3.
- **Dev Source Mode (`isCompiledBinary() === false`, e.g., `bun run src/cli.ts install`):**
  - Reads `SKILL.md` and `package.json` version from package root; writes `SKILL.md` and `VERSION`.
  - Does **NOT** copy the `bun` runtime executable into `bin/` and does **NOT** create an empty `bin/` directory.
  - Writes or preserves inner `.gitignore` per Section 3.3.
  - Reports `mode: "dev_skill_only"`, `binary_copied: false`, and an actionable `note` referencing `bun run build:binary` or GitHub Releases.

### 3.5 JSON Output Schema (`--json`)
```json
{
  "ok": true,
  "command": "install",
  "version": "0.1.1",
  "mode": "compiled_binary",
  "scope": "repo",
  "ide": "antigravity",
  "gitignore_mode": "ignore_all",
  "binary_copied": true,
  "installed_dirs": [
    {
      "ide": "antigravity",
      "path": "/abs/path/.agents/skills/cog-audit",
      "binary_path": "/abs/path/.agents/skills/cog-audit/bin/cog-audit",
      "gitignore_path": "/abs/path/.agents/skills/cog-audit/.gitignore",
      "gitignore_status": "written"
    }
  ]
}
```
(`gitignore_mode`: `"ignore_all" | "track_skill" | "none"`; `gitignore_status`: `"written" | "preserved" | "skipped"`; `mode`: `"compiled_binary" | "dev_skill_only"`.)

---

## 4. Anti-Self-Audit Exclusion

`src/ignore.ts` exports `isSelfSkillPath(relPosix: string): boolean` matching:
```text
/(?:^|\/)(?:\.agents|\.agent|\.claude|\.gemini)\/skills\/cog-audit(?:\/|$)/i
```
after normalizing `\` to `/` and trimming leading/trailing slashes. `isHardBlocked()` invokes `isSelfSkillPath()` unconditionally so:
- `discover` skips descending into installed `cog-audit` skill folders and never lists them in `candidates[]`.
- `collect` excludes them even if a profile specifies broad globs such as `include: [".agents/**"]`.
- `ref_extractor` skips them during disk glob checks.
- Sibling skills (e.g., `.agents/skills/cog-audit-notes/`) and the `cog-audit` source repository's root `SKILL.md` are **not** excluded.

---

## 5. GitHub Releases, Bootstrappers & CI Workflow

### 5.1 Release Asset Matrix (`https://github.com/brunobenchimol/cog-audit/releases/download/v<VERSION>/`)
- `cog-audit-windows-x64.exe`
- `cog-audit-linux-x64`
- `cog-audit-darwin-arm64`
- `cog-audit-darwin-x64`
- `cog-audit-skill-windows-x64.zip`
- `cog-audit-skill-linux-x64.tar.gz`
- `cog-audit-skill-darwin-arm64.tar.gz`
- `cog-audit-skill-darwin-x64.tar.gz`
- `SHA256SUMS.txt`
- `install.ps1`
- `install.sh`

### 5.2 Thin Bootstrappers (`scripts/install.ps1` & `scripts/install.sh`)
Both scripts accept identical logical options:
- PowerShell (`install.ps1`): `-Scope repo|global`, `-Ide antigravity|claude|all`, `-Version latest|vX.Y.Z`, `-TrackSkill`, `-NoGitignore`, `-Repo <dir>`
- Shell (`install.sh`): `--scope repo|global`, `--ide antigravity|claude|all`, `--version latest|vX.Y.Z`, `--track-skill`, `--no-gitignore`, `--repo <dir>`, `--help`

During reinstall/upgrade, both scripts rely on `cog-audit install` to preserve any existing inner `<skill_dir>/.gitignore` unless `-TrackSkill`/`--track-skill` or `-NoGitignore`/`--no-gitignore` is explicitly passed (and avoid mutating existing `.gitignore` files directly).

Execution sequence (identical on both platforms):
1. Detect OS and CPU architecture (`windows-x64`, `linux-x64`, `darwin-arm64`, `darwin-x64`); fail clearly on unsupported platforms.
2. Resolve download base URL:
   - `latest` → `https://github.com/brunobenchimol/cog-audit/releases/latest/download`
   - `vX.Y.Z` (or `X.Y.Z`, normalized with `v`) → `https://github.com/brunobenchimol/cog-audit/releases/download/vX.Y.Z`
3. Download `SHA256SUMS.txt` and `cog-audit-<platform>` into a fresh temporary directory.
4. Compute SHA-256 of the downloaded binary (`Get-FileHash -Algorithm SHA256` on PowerShell; `sha256sum` or `shasum -a 256` on POSIX) and require an exact case-insensitive match against the matching line in `SHA256SUMS.txt`. Abort immediately without executing on mismatch or missing entry.
5. On POSIX, `chmod +x` the verified temp binary.
6. Execute `<temp-binary> install --scope ... --ide ... [--repo ...] [--track-skill] [--no-gitignore]`.
7. Remove the temporary directory in cleanup.

### 5.3 Release Workflow (`.github/workflows/release.yml`)
- Triggered on tags matching `v*` (and optional `workflow_dispatch`).
- Job `test`: runs `bun install --frozen-lockfile` (or `bun install`), `bun run typecheck`, and `bun test` on BOTH `ubuntu-latest` AND `windows-latest`.
- Job `release` (`needs: test`, `permissions: { contents: write }`): builds all 4 target binaries + Mode 3 skill archives on `ubuntu-latest` via `bun run scripts/build_release.ts --target all`, copies `scripts/install.ps1` and `scripts/install.sh` into `dist/`, recomputes `dist/SHA256SUMS.txt` covering all binaries, archives, and bootstrappers, and publishes them via `softprops/action-gh-release`.

---

## 6. Agentic Install Discovery & `SKILL.md` Update

### 6.1 `llms.txt` (`<= 2,048` bytes)
Placed at repository root (`llms.txt`) containing:
- Concise 1-line summary + ZDR statement.
- Explicit **no `git clone`** rule: agents fetch raw `https://raw.githubusercontent.com/brunobenchimol/cog-audit/main/llms.txt` and release assets directly.
- Exact GitHub Release URL template and OS/arch asset matrix.
- Verification requirement (`SHA256SUMS.txt` before execution).
- Active-IDE default rule (`--ide antigravity` or `--ide claude`; `--ide all` only if explicitly requested).
- One-line bootstrapper commands (`install.ps1` / `install.sh`).
- Repo-local vs. global install paths, inner `.gitignore` options (`*`, `--track-skill`, `--no-gitignore`), and preservation during upgrade.

### 6.2 `README.md` Quickstart
Add a compact `## Agentic Install (LLM Quickstart)` section near the top linking `llms.txt` and summarizing the Release asset matrix + bootstrapper commands + safety gate.

### 6.3 `SKILL.md` 4-Tier CLI Resolution (`<= 12,288` bytes CRLF, `<= 300` lines)
- Include `metadata:\n  version: "0.1.1"` in YAML frontmatter (preserving strict Antigravity/Claude Code compatibility).
- Resolve `<CLI>` in strict priority order:
  1. `<skill_dir>/bin/cog-audit.exe` (Windows) or `<skill_dir>/bin/cog-audit` (Linux/macOS/WSL)
  2. `cog-audit` on `$PATH` (`command -v cog-audit` / `Get-Command cog-audit`)
  3. `bun run <skill_dir>/src/cli.ts`
  4. **Thin Skill Auto-Bootstrap:** Read `<skill_dir>/VERSION`, ask explicit user confirmation, download `cog-audit-<os>-<arch>(.exe)` + `SHA256SUMS.txt` from `https://github.com/brunobenchimol/cog-audit/releases/download/v<VERSION>/`, verify SHA-256 checksum, save to `<skill_dir>/bin/cog-audit(.exe)` (`chmod +x` on POSIX).
- Retain 100% of Schema A/D closed enums, Prompt-Injection Isolation Directive, human approval gate, and 1-retry cap, targeting `< 11,800` bytes CRLF.

---

## 7. Acceptance Criteria

1. `bun run typecheck` exits `0`.
2. `bun test` exits `0`, including new tests in `tests/install_distribution.test.ts` covering:
   - Real temporary `git init` repo `git status --porcelain` under default (`*`), `--track-skill` (`bin/`), and `--no-gitignore`, confirming zero edits to `<target-repo>/.gitignore` or `.git/info/exclude`;
   - Anti-self-audit exclusion in both `discover` and `collect` for all 4 agentic roots (`.agents`, `.agent`, `.claude`, `.gemini`) without affecting sibling skills;
   - `setEmbeddedAssets` memory-first `bundle` round-trip without accessing `ui/` on disk;
   - Win32 backslash normalization helpers and `SKILL.md`/`package.json`/`COG_AUDIT_VERSION` parity;
   - `llms.txt` size `<= 2,048` bytes and zero network calls inside `src/` and `ui/`.
3. `scripts/build_release.ts --target linux-x64` and `--target windows-x64` emit standalone binaries, Mode 3 archives, and valid `SHA256SUMS.txt` inside `dist/` with clean `git status`.
4. Compiled Linux binary smoke-tested from `/tmp` (outside the repository) passes `--version`, `discover`, `collect`, `bundle` (using embedded UI assets), and `install --scope repo` on a fresh temp Git repo with empty `git status --porcelain`.
5. Compiled Windows `.exe` passes `--version` smoke test if executable from WSL/Windows.
6. Every authored file in `src/`, `ui/` (except `ui/vendor/cytoscape.min.js`), `scripts/`, and `tests/` is `<= 500` lines, UTF-8 without BOM, LF, `en-US`.
