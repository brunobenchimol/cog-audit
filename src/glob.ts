import { globToRegexSource } from "./ignore.ts";

/**
 * Normalizes a repo-relative path to POSIX separators without leading `./` or `/`.
 */
export function normalizeRepoPath(raw: string): string {
  return raw.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
}

/**
 * Compiles a repo-relative glob pattern into a full-path anchored RegExp.
 * Patterns ending with `/` match any descendant path inside that directory.
 */
export function compileGlob(rawGlob: string): RegExp {
  const norm = normalizeRepoPath(rawGlob.trim());
  if (norm.endsWith("/")) {
    const dir = norm.slice(0, -1);
    return new RegExp(`^${globToRegexSource(dir)}/.+$`);
  }
  return new RegExp(`^${globToRegexSource(norm)}$`);
}

/**
 * Compiles an include/exclude glob pattern where a bare trailing `/` or
 * directory prefix matches descendants as well.
 */
export function compileScopeGlob(rawGlob: string): RegExp {
  const norm = normalizeRepoPath(rawGlob.trim());
  if (!norm) {
    return /^$/;
  }
  if (norm.endsWith("/")) {
    const dir = norm.slice(0, -1);
    return new RegExp(`^${globToRegexSource(dir)}(?:/.*)?$`);
  }
  return new RegExp(`^${globToRegexSource(norm)}(?:/.*)?$`);
}

export function matchGlob(relPosix: string, rawGlob: string): boolean {
  return compileGlob(rawGlob).test(normalizeRepoPath(relPosix));
}

export function hasGlobWildcard(pattern: string): boolean {
  return /[*?[\]]/.test(pattern);
}

/**
 * Scores a glob's specificity so more specific rules beat broader rules.
 * Ties are resolved by rule array order (last matching rule wins).
 */
export function globSpecificity(rawGlob: string): number {
  const norm = normalizeRepoPath(rawGlob.trim());
  if (!hasGlobWildcard(norm)) {
    return 10000 + norm.length;
  }
  const doubleStars = (norm.match(/\*\*/g) ?? []).length;
  const literals = norm.replace(/\[[^\]]*\]|\*\*|\*|\?/g, "").length;
  return literals * 10 - doubleStars * 50;
}

/**
 * Builds a deterministic `topic_key` matching `^[a-z0-9_]{3,64}$`.
 */
export function makeTopicKey(prefix: string, detail: string): string {
  const cleanPrefix = prefix
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const cleanDetail = detail
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const combined = cleanDetail ? `${cleanPrefix}_${cleanDetail}` : cleanPrefix;
  const trimmed = combined.slice(0, 64).replace(/_+$/g, "");
  return trimmed.length >= 3 ? trimmed : trimmed.padEnd(3, "0");
}
