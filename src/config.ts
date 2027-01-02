import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getEmbeddedAsset } from "./embedded_assets.ts";
import {
  DEFAULT_SINGLE_PASS_MAX_TOKENS,
  MIN_SINGLE_PASS_MAX_TOKENS,
  type ProfileConfig,
  type ValidationDiagnostic,
  validateProfile,
} from "./schema_profile.ts";

export { DEFAULT_SINGLE_PASS_MAX_TOKENS, MIN_SINGLE_PASS_MAX_TOKENS };

export type ExecutionRegime = "single_pass" | "map_reduce";

export const COG_AUDIT_VERSION = "0.2.0";
export const DEFAULT_PROFILE_FILENAME = ".cog-audit.json";
export const DEFAULT_REPORT_LANG = "en-US";

/**
 * Selects the binary Stage 2 execution regime solely from estimated token volume.
 */
export function resolveRecommendedRegime(
  estimatedTokens: number,
  singlePassMaxTokens: number,
): ExecutionRegime {
  return estimatedTokens <= singlePassMaxTokens ? "single_pass" : "map_reduce";
}

/**
 * Returns the active CLI version (embedded `VERSION` when compiled, falling
 * back to `COG_AUDIT_VERSION` in dev source mode).
 */
export function getCliVersion(): string {
  const embedded = getEmbeddedAsset("VERSION")?.trim();
  return embedded && embedded.length > 0 ? embedded : COG_AUDIT_VERSION;
}

/**
 * Sanitizes an arbitrary profile or repository name into a slug matching
 * `^[a-z0-9][a-z0-9_-]{0,63}$`.
 */
export function sanitizeProfileSlug(raw: string): string {
  const lowered = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/_{2,}/g, "_")
    .replace(/^[-_]+|[-_]+$/g, "");
  const fallback = lowered || "repo";
  const prefixed = /^[a-z0-9]/.test(fallback) ? fallback : `r-${fallback}`;
  return prefixed.slice(0, 64).replace(/[-_]+$/, "") || "repo";
}

/**
 * Expands any `{tmp}` token strictly via `os.tmpdir()` (never literal `%TEMP%`).
 */
export function expandTmpToken(rawPath: string): string {
  const tmpBase = os.tmpdir().replace(/[\\/]+$/, "");
  return rawPath.replace(/\{tmp\}/g, tmpBase);
}

/**
 * Resolves the out-of-tree artifact directory, defaulting to
 * `{tmp}/cog-audit/<slug>/`.
 */
export function resolveOutputDir(
  configuredOutputDir: string | undefined,
  profileOrRepoName: string,
  overrideOut?: string,
): string {
  if (overrideOut && overrideOut.trim().length > 0) {
    return path.resolve(expandTmpToken(overrideOut.trim()));
  }
  if (configuredOutputDir && configuredOutputDir.trim().length > 0) {
    return path.resolve(expandTmpToken(configuredOutputDir.trim()));
  }
  return path.join(
    os.tmpdir(),
    "cog-audit",
    sanitizeProfileSlug(profileOrRepoName),
  );
}

export function isWslEnvironment(): boolean {
  if (process.platform !== "linux") {
    return false;
  }
  try {
    const procVersion = fs.readFileSync("/proc/version", "utf8");
    return /microsoft|wsl/i.test(procVersion);
  } catch {
    return false;
  }
}

/**
 * Converts a POSIX path to a Windows path via `wslpath -w` when running in WSL.
 * Silently returns `undefined` outside WSL or when `wslpath` is unavailable.
 */
export function toWslWindowsPath(posixPath: string): string | undefined {
  if (!isWslEnvironment()) {
    return undefined;
  }
  try {
    const converted = execFileSync("wslpath", ["-w", posixPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return converted.length > 0 ? converted : undefined;
  } catch {
    return undefined;
  }
}

export function toPosixRelative(absPath: string, repoRoot: string): string {
  const rel = path.relative(repoRoot, absPath);
  return rel.split(path.sep).join("/").replace(/\\/g, "/");
}

export interface GitMetadata {
  commit_ref: string | null;
  branch: string | null;
  commit_subject: string | null;
  git_tag: string | null;
}

const MAX_COMMIT_SUBJECT_LEN = 200;

/**
 * Extracts a case-preserving repository name from an HTTPS, HTTP, or SSH Git
 * remote URL (`<scheme>://host/org/Repo.git` or `git@host:org/Repo.git`),
 * stripping trailing slashes and `.git`.
 */
export function parseOriginRepoName(remoteUrl: string): string | null {
  const cleaned = remoteUrl.trim().replace(/[\\/]+$/, "");
  if (!cleaned) return null;
  let segment: string;
  if (cleaned.includes("://")) {
    const afterScheme = cleaned.slice(cleaned.indexOf("://") + 3);
    const slashIdx = afterScheme.indexOf("/");
    if (slashIdx < 0) return null;
    const parts = afterScheme.slice(slashIdx + 1).split("/").filter(Boolean);
    segment = parts[parts.length - 1] ?? "";
  } else {
    const colonIdx = cleaned.lastIndexOf(":");
    const pathPart = colonIdx >= 0 ? cleaned.slice(colonIdx + 1) : cleaned;
    const parts = pathPart.split(/[\\/]/).filter(Boolean);
    segment = parts[parts.length - 1] ?? "";
  }
  const stripped = segment.replace(/\.git$/i, "").trim();
  return stripped.length > 0 ? stripped : null;
}

/**
 * Returns the case-preserving repository name from `git remote get-url origin`,
 * falling back to `path.basename(path.resolve(repoRoot))` when no remote exists
 * or outside a Git repository.
 */
export function readRepoName(repoRoot: string): string {
  try {
    const originUrl = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const parsed = parseOriginRepoName(originUrl);
    if (parsed) return parsed;
  } catch {
    // No origin remote or outside Git; fall back to directory basename.
  }
  return path.basename(path.resolve(repoRoot)) || "repo";
}

export function getGitMetadata(repoRoot: string): GitMetadata {
  const readGit = (args: string[]): string | null => {
    try {
      const value = execFileSync("git", args, {
        cwd: repoRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      return value.length > 0 ? value : null;
    } catch {
      return null;
    }
  };
  const rawSubject = readGit(["log", "-1", "--pretty=%s"]);
  return {
    commit_ref: readGit(["rev-parse", "--short", "HEAD"]),
    branch: readGit(["rev-parse", "--abbrev-ref", "HEAD"]),
    commit_subject: rawSubject ? rawSubject.slice(0, MAX_COMMIT_SUBJECT_LEN) : null,
    git_tag: readGit(["describe", "--tags", "--exact-match"]),
  };
}

/**
 * Strips a leading UTF-8 BOM (`\uFEFF`) before calling `JSON.parse()` so JSON
 * files written by Windows PowerShell 5.1 parse cleanly.
 */
export function parseJsonText<T = unknown>(raw: string): T {
  return JSON.parse(raw.replace(/^\uFEFF/, "")) as T;
}

export function readJsonFile<T = unknown>(filePath: string): T {
  return parseJsonText<T>(fs.readFileSync(filePath, "utf8"));
}

export interface LoadedProfileResult {
  profile?: ProfileConfig;
  diagnostics: ValidationDiagnostic[];
}

export function loadProfile(profilePath: string): LoadedProfileResult {
  const resolved = path.resolve(profilePath);
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Unable to read profile file.";
    return {
      diagnostics: [
        {
          code: "FILE_READ_ERROR",
          json_path: "$",
          message: `Failed to read profile '${resolved}': ${message}`,
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = parseJsonText(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Malformed JSON.";
    return {
      diagnostics: [
        {
          code: "INVALID_JSON",
          json_path: "$",
          message: `Invalid JSON in profile '${resolved}': ${message}`,
        },
      ],
    };
  }

  const diagnostics = validateProfile(parsed);
  if (diagnostics.length > 0) {
    return { diagnostics };
  }
  return { profile: parsed as ProfileConfig, diagnostics: [] };
}
