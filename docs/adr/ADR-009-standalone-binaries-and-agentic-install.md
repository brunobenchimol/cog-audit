# ADR-009: Standalone Compiled Binaries, Inner `.gitignore` & Agentic Install Discovery

- **Status:** Accepted
- **Date:** 2026-12-31
- **Related Specs:** [Spec 004](../../.agents/spec/004-distribution-binaries-and-install.md), [Spec 002](../../.agents/spec/002-cognitive-audit-skill.md), [Spec 001](../../.agents/spec/001-core-pipeline-and-schemas.md)
- **Builds On:** [ADR-008](ADR-008-runtime-packaging-and-language-policy.md)

---

## Context

`ADR-008` established Bun + TypeScript with source-checkout dual packaging (`bun link` and symlinking `SKILL.md` + `src/` + `ui/`). While effective during development, real-world adoption on Windows, Linux, macOS, and WSL introduces four operational friction points:

1. **Runtime Dependency Friction:** Target workstations and agent environments may not have Bun installed globally or on `PATH`.
2. **Target-Repository Pollution:** Installing a skill locally inside `<target-repo>/.agents/skills/cog-audit/` or `<target-repo>/.claude/skills/cog-audit/` either dirties `git status` or forces invasive edits to `<target-repo>/.gitignore` or `.git/info/exclude`.
3. **Self-Audit Hazard:** When `cog-audit` is installed inside a target repository's agentic namespace (which Pass 1 intentionally inspects via Agentic Namespace Bypass), `discover` and `collect` would otherwise scan `cog-audit`'s own `SKILL.md` and emit noise.
4. **Agentic Installation Cost:** When a user pastes only a GitHub repository URL into an AI agent to install `cog-audit`, the agent wastes tokens exploring the repo unless concise, machine-readable release discovery metadata exists.

At the same time, **`cog-audit`'s strict Zero Data Retention (ZDR) boundary MUST remain intact**: core pipeline code in `src/` and viewer assets in `ui/` must never perform network calls.

---

## Decision

1. **Dual-Mode Embedded Assets & Standalone Compiled Binaries:**
   - Introduce `src/embedded_assets.ts` holding an optional in-memory asset map (`setEmbeddedAssets` / `getEmbeddedAsset` / `isCompiledBinary`) that defaults to `null` in source-checkout dev mode.
   - Update `src/bundler.ts` to read `ui/*` assets from memory first (using POSIX-normalized keys) and fall back to filesystem reads relative to the package root.
   - Export `runCli(argv)` from `src/cli.ts` (auto-invoking only under `import.meta.main`).
   - Add `scripts/build_release.ts` to generate a temporary wrapper entrypoint in `os.tmpdir()` embedding all `ui/*` assets, `SKILL.md`, and `VERSION`, invoke `bun build --compile` without mutating the Git working tree, and package standalone binaries (`windows-x64`, `linux-x64`, `darwin-arm64`, `darwin-x64`), flat Mode 3 skill archives, and `SHA256SUMS.txt` into gitignored `dist/`.

2. **Strict ZDR Network Boundary (No In-Binary Network or Self-Update):**
   - `src/` and `ui/` remain 100% offline: zero `fetch()`, zero HTTP/WebSocket clients, zero telemetry, zero remote URLs, and zero self-update logic.
   - Network retrieval of GitHub Release artifacts lives **exclusively** outside the binary in thin bootstrapper scripts (`scripts/install.ps1` and `scripts/install.sh`) or agent-executed release downloads after explicit user confirmation and mandatory `SHA256SUMS.txt` verification.

3. **Offline `cog-audit install` Subcommand & Self-Contained Inner `.gitignore`:**
   - Add `cog-audit install` as a 100% offline command copying the running compiled binary (or skill files only with an explicit notice in dev mode), `SKILL.md`, and `VERSION` into repo-local or global skill directories for Antigravity and/or Claude Code.
   - **Zero Target-Repo Edits:** Repo-local installs NEVER modify `<target-repo>/.gitignore` or `<target-repo>/.git/info/exclude`. Instead, they write `.gitignore` *inside* the installed skill directory:
     - Default (invisible local install): `*` (keeps `git status` completely clean, ignoring the inner `.gitignore` itself).
     - `--track-skill` (Thin Skill + Auto-Bootstrap mode): `bin/` (tracks `SKILL.md`, `VERSION`, and `.gitignore` while keeping platform binaries local and untracked).
     - `--no-gitignore`: skips creating the inner `.gitignore`.
   - Bootstrappers download the standalone binary and `SHA256SUMS.txt`, verify the SHA-256 hash **before** executing the binary, and delegate placement and inner `.gitignore` generation to `<temp-binary> install ...` so installation logic has a single source of truth.

4. **Anti-Self-Audit Hard-Block:**
   - Extend `isHardBlocked()` in `src/ignore.ts` to exclude `**/{.agents,.agent,.claude,.gemini}/skills/cog-audit/**` (case-insensitive segment match, exact directory name `cog-audit`) so both `discover` and `collect` ignore installed copies of `cog-audit` automatically without affecting sibling skills or auditing the `cog-audit` source repository itself.

5. **Low-Token Agentic Install Discovery & 4-Tier CLI Resolution:**
   - Provide a concise `llms.txt` (`<= 2 KB`) at repository root and a short `## Agentic Install (LLM Quickstart)` section near the top of `README.md` containing the GitHub Release asset matrix, URL pattern, and checksum verification steps.
   - Expand `SKILL.md` CLI resolution to 4 tiers: (1) `<skill_dir>/bin/cog-audit(.exe)`, (2) `cog-audit` on `$PATH`, (3) `bun run <skill_dir>/src/cli.ts`, (4) Thin Skill Auto-Bootstrap (explicit user confirmation + pinned `VERSION` download + mandatory `SHA256SUMS.txt` verification).

---

## Alternatives Considered

- **Embed an auto-updater (`cog-audit update`) inside the CLI binary:** Rejected because adding HTTP clients inside `src/` violates the ZDR guarantee and complicates security review for enterprises auditing sensitive repos.
- **Edit `<target-repo>/.gitignore` or `.git/info/exclude` during `install`:** Rejected because mutating target repository Git configuration breaks out-of-tree hygiene and risks merge conflicts or unexpected diffs.
- **Mutate `src/embedded_assets.ts` during release builds:** Rejected because dirtying tracked files during packaging causes accidental commits of generated blobs; generating a temporary entrypoint in `os.tmpdir()` keeps the working tree completely clean.
- **Duplicate ZIP/tar extraction logic in `install.ps1` and `install.sh`:** Rejected in favor of verifying and invoking `<temp-binary> install ...`, eliminating cross-shell drift while still publishing flat Mode 3 archives for manual extraction.

---

## Consequences

### Positive
- Zero-runtime installation across Windows (`x64`), Linux (`x64`), macOS (`arm64` / `x64`), and WSL.
- Repo-local installs keep `git status` empty by default without touching target-repo ignore files, and cleanly enable team-shared Thin Skill repositories via `--track-skill`.
- `src/` and `ui/` preserve an auditable, 100% offline ZDR posture.
- LLM agents can install the right platform binary with minimal token overhead and verified integrity.
- Built-in anti-self-audit protection eliminates false positives from installed skill files.

### Trade-offs & Mitigations
- **Larger compiled binaries (~50–100 MB each) due to embedded Bun runtime:** Mitigated by keeping binaries out of Git via inner `.gitignore` (`*` or `bin/`) and distributing via GitHub Releases.
- **Release CI must cross-compile or build per target OS/arch:** Mitigated by a pinned GitHub Actions workflow (`.github/workflows/release.yml`) that tests on both `ubuntu-latest` and `windows-latest` before compiling all four targets and generating `SHA256SUMS.txt`.
