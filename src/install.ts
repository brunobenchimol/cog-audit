import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { getCliVersion } from "./config.ts";
import { SKILL_TEXT_ASSETS, getEmbeddedAsset, isCompiledBinary } from "./embedded_assets.ts";

/**
 * Offline self-installer with self-contained inner `.gitignore` isolation.
 * Zero network activity and zero mutations to `<target-repo>/.gitignore` or
 * `<target-repo>/.git/info/exclude` (Spec 004 Section 3 & ADR-009).
 */

export type InstallScope = "repo" | "global";
export type InstallIde = "antigravity" | "claude" | "all";
export type GitignoreMode = "ignore_all" | "track_skill" | "none";
export type GitignoreStatus = "written" | "preserved" | "skipped";
export type BinaryLinkMode = "copied" | "hardlinked" | "unchanged";

export interface InstallOptions {
  scope?: InstallScope;
  repoRoot?: string;
  ide?: InstallIde;
  trackSkill?: boolean;
  noGitignore?: boolean;
}

export interface InstalledDirEntry {
  ide: "antigravity" | "claude";
  path: string;
  binary_path: string | null;
  binary_link_mode?: BinaryLinkMode;
  gitignore_path: string | null;
  gitignore_status: GitignoreStatus;
}

export interface InstallResult {
  version: string;
  mode: "compiled_binary" | "dev_skill_only";
  scope: InstallScope;
  ide: InstallIde;
  gitignore_mode: GitignoreMode;
  binary_copied: boolean;
  installed_dirs: InstalledDirEntry[];
  note?: string;
}

const DEFAULT_GITIGNORE_CONTENT = "*\n";
const TRACK_SKILL_GITIGNORE_CONTENT = "bin/\n";

function resolvePackageRoot(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "..");
}

function loadTextAsset(relPosixPath: string): string {
  const embedded = getEmbeddedAsset(relPosixPath);
  if (embedded !== null) {
    return embedded.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }
  const diskPath = path.join(resolvePackageRoot(), ...relPosixPath.split("/"));
  try {
    return fs.readFileSync(diskPath, "utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  } catch (err) {
    const detail = err instanceof Error ? err.message : `Unable to read ${relPosixPath}.`;
    throw new Error(`Failed to load ${relPosixPath} from '${diskPath}': ${detail}`);
  }
}

function writeFileAtomically(destPath: string, content: string): void {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(destPath);
  const tempPath = path.join(dir, `.${base}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tempPath, content, "utf8");
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup of staging file.
    }
    const detail = err instanceof Error ? err.message : "Write failed.";
    throw new Error(`Failed to write '${destPath}': ${detail}`);
  }
}

function loadVersionString(): string {
  const embedded = getEmbeddedAsset("VERSION")?.trim();
  if (embedded) {
    return embedded;
  }
  const pkgPath = path.join(resolvePackageRoot(), "package.json");
  try {
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to config constant when package.json is absent.
  }
  return getCliVersion();
}

function resolveGitignoreMode(trackSkill: boolean, noGitignore: boolean): GitignoreMode {
  if (trackSkill && noGitignore) {
    throw new Error("Flags '--track-skill' and '--no-gitignore' are mutually exclusive.");
  }
  if (trackSkill) return "track_skill";
  if (noGitignore) return "none";
  return "ignore_all";
}

function resolveTargetDirs(
  scope: InstallScope,
  ide: InstallIde,
  repoRoot?: string,
): { ide: "antigravity" | "claude"; dir: string }[] {
  const ides: ("antigravity" | "claude")[] =
    ide === "all" ? ["antigravity", "claude"] : [ide];

  if (scope === "global") {
    const home = os.homedir();
    return ides.map((targetIde) => ({
      ide: targetIde,
      dir:
        targetIde === "antigravity"
          ? path.join(home, ".gemini", "antigravity", "skills", "cog-audit")
          : path.join(home, ".claude", "skills", "cog-audit"),
    }));
  }

  const baseRoot = path.resolve(repoRoot ?? process.cwd());
  if (!fs.existsSync(baseRoot) || !fs.statSync(baseRoot).isDirectory()) {
    throw new Error(`Repository path '${baseRoot}' does not exist or is not a directory.`);
  }
  return ides.map((targetIde) => ({
    ide: targetIde,
    dir:
      targetIde === "antigravity"
        ? path.join(baseRoot, ".agents", "skills", "cog-audit")
        : path.join(baseRoot, ".claude", "skills", "cog-audit"),
  }));
}

function isSameFile(a: string, b: string): boolean {
  try {
    const realA = fs.realpathSync(a);
    const realB = fs.realpathSync(b);
    return process.platform === "win32"
      ? realA.toLowerCase() === realB.toLowerCase()
      : realA === realB;
  } catch {
    return false;
  }
}

/**
 * Installs `sourceBin` into `<targetDir>/bin/cog-audit(.exe)` atomically.
 * When `hardlinkSource` is provided (e.g., second destination for `--ide all`),
 * attempts a same-filesystem hardlink first and falls back to byte copy.
 */
export function installExecutableAtomically(
  sourceBin: string,
  targetDir: string,
  hardlinkSource?: string,
): { path: string; linkMode: BinaryLinkMode } {
  const binName = process.platform === "win32" ? "cog-audit.exe" : "cog-audit";
  const binDir = path.join(targetDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const destPath = path.join(binDir, binName);

  // Skip self-overwrite when invoked directly from the destination skill dir.
  if (fs.existsSync(destPath) && isSameFile(sourceBin, destPath)) {
    return { path: destPath, linkMode: "unchanged" };
  }
  if (hardlinkSource && fs.existsSync(destPath) && isSameFile(hardlinkSource, destPath)) {
    return { path: destPath, linkMode: "unchanged" };
  }

  const tempPath = path.join(binDir, `.${binName}.${process.pid}.${Date.now()}.tmp`);
  let linkMode: BinaryLinkMode = "copied";
  try {
    if (hardlinkSource && fs.existsSync(hardlinkSource)) {
      try {
        fs.linkSync(hardlinkSource, tempPath);
        linkMode = "hardlinked";
      } catch {
        // Fall back to byte copy on cross-device (EXDEV), EPERM, or unsupported FS.
        try {
          if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
        } catch {
          // Best-effort cleanup before fallback copy.
        }
        fs.copyFileSync(sourceBin, tempPath);
        if (process.platform !== "win32") {
          fs.chmodSync(tempPath, 0o755);
        }
        linkMode = "copied";
      }
    } else {
      fs.copyFileSync(sourceBin, tempPath);
      if (process.platform !== "win32") {
        fs.chmodSync(tempPath, 0o755);
      }
    }
    fs.renameSync(tempPath, destPath);
  } catch (err) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch {
      // Best-effort cleanup of staging file.
    }
    const detail = err instanceof Error ? err.message : "Copy failed.";
    throw new Error(`Failed to install binary into '${destPath}': ${detail}`);
  }
  return { path: destPath, linkMode };
}

/**
 * Installs `SKILL.md`, `references/cognitive-rules.md`,
 * `references/flow-extraction.md`, `VERSION`, optional inner `.gitignore`, and
 * (when executed from a compiled binary) `bin/cog-audit(.exe)` into target
 * skill directory(ies) without touching any target-repo ignore files.
 */
export function installSkill(options: InstallOptions = {}): InstallResult {
  const scope: InstallScope = options.scope ?? "repo";
  const ide: InstallIde = options.ide ?? "all";
  const gitignoreMode = resolveGitignoreMode(
    options.trackSkill === true,
    options.noGitignore === true,
  );
  const targets = resolveTargetDirs(scope, ide, options.repoRoot);
  const loadedSkillAssets = SKILL_TEXT_ASSETS.map((relPath) => ({
    relPath,
    content: loadTextAsset(relPath),
  }));
  const version = loadVersionString();
  const compiled = isCompiledBinary();

  const installedDirs: InstalledDirEntry[] = [];
  let firstInstalledBin: string | undefined;
  for (const target of targets) {
    fs.mkdirSync(target.dir, { recursive: true });
    for (const asset of loadedSkillAssets) {
      writeFileAtomically(
        path.join(target.dir, ...asset.relPath.split("/")),
        asset.content,
      );
    }
    writeFileAtomically(path.join(target.dir, "VERSION"), `${version}\n`);

    let binaryPath: string | null = null;
    let binaryLinkMode: BinaryLinkMode | undefined;
    if (compiled) {
      const binRes = installExecutableAtomically(
        process.execPath,
        target.dir,
        firstInstalledBin,
      );
      binaryPath = binRes.path;
      binaryLinkMode = binRes.linkMode;
      if (!firstInstalledBin) {
        firstInstalledBin = binRes.path;
      }
    }

    let gitignorePath: string | null = null;
    let gitignoreStatus: GitignoreStatus = "skipped";
    if (gitignoreMode !== "none") {
      const candidatePath = path.join(target.dir, ".gitignore");
      if (gitignoreMode === "ignore_all" && fs.existsSync(candidatePath)) {
        // Preserve existing inner .gitignore on reinstall/upgrade unless overridden.
        gitignorePath = candidatePath;
        gitignoreStatus = "preserved";
      } else {
        gitignorePath = candidatePath;
        const content =
          gitignoreMode === "track_skill"
            ? TRACK_SKILL_GITIGNORE_CONTENT
            : DEFAULT_GITIGNORE_CONTENT;
        fs.writeFileSync(gitignorePath, content, "utf8");
        gitignoreStatus = "written";
      }
    }

    installedDirs.push({
      ide: target.ide,
      path: target.dir,
      binary_path: binaryPath,
      ...(binaryLinkMode ? { binary_link_mode: binaryLinkMode } : {}),
      gitignore_path: gitignorePath,
      gitignore_status: gitignoreStatus,
    });
  }

  return {
    version,
    mode: compiled ? "compiled_binary" : "dev_skill_only",
    scope,
    ide,
    gitignore_mode: gitignoreMode,
    binary_copied: compiled,
    installed_dirs: installedDirs,
    ...(compiled
      ? {}
      : {
          note: "Running in dev source mode (bun run); no binary was copied into bin/. Run 'bun run build:binary' or install a GitHub Release binary for standalone execution.",
        }),
  };
}
