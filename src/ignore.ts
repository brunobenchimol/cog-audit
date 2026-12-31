import * as fs from "node:fs";
import * as path from "node:path";
import {
  IGNORE_FILENAMES,
  UNIVERSAL_BINARY_EXTENSION_SET,
  UNIVERSAL_IGNORED_DIR_SET,
  UNIVERSAL_SECRET_REGEXES,
  getLowerExtension,
} from "./presets/agentic_patterns.ts";

interface CompiledIgnoreRule {
  sourceFile: string;
  baseDir: string;
  rawPattern: string;
  negated: boolean;
  dirOnly: boolean;
  anchored: boolean;
  regex: RegExp;
}

function normalizePosix(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

const SELF_SKILL_DIR_RE =
  /(?:^|\/)(?:\.agents|\.agent|\.claude|\.gemini)\/skills\/cog-audit(?:\/|$)/i;

/**
 * True when `relPosix` points to or inside an installed `cog-audit` skill
 * directory under `.agents`, `.agent`, `.claude`, or `.gemini`.
 */
export function isSelfSkillPath(relPosix: string): boolean {
  const norm = normalizePosix(relPosix);
  if (!norm) {
    return false;
  }
  return SELF_SKILL_DIR_RE.test(norm);
}

function getBaseName(relPosix: string): string {
  const idx = relPosix.lastIndexOf("/");
  return idx >= 0 ? relPosix.slice(idx + 1) : relPosix;
}

export function isUniversalIgnoredDir(dirName: string): boolean {
  return UNIVERSAL_IGNORED_DIR_SET.has(dirName);
}

export function isUniversalSecretFile(relPosix: string): boolean {
  const baseName = getBaseName(normalizePosix(relPosix));
  return UNIVERSAL_SECRET_REGEXES.some((re) => re.test(baseName));
}

export function isUniversalBinaryFile(relPosix: string): boolean {
  const ext = getLowerExtension(getBaseName(normalizePosix(relPosix)));
  return ext.length > 0 && UNIVERSAL_BINARY_EXTENSION_SET.has(ext);
}

export function isHardBlocked(relPosix: string, isDir: boolean): boolean {
  const norm = normalizePosix(relPosix);
  if (!norm) {
    return false;
  }
  if (isSelfSkillPath(norm)) {
    return true;
  }
  const segments = norm.split("/");
  const checkSegments = isDir ? segments : segments.slice(0, -1);
  for (const seg of checkSegments) {
    if (isUniversalIgnoredDir(seg)) {
      return true;
    }
  }
  if (isDir) {
    return false;
  }
  return isUniversalSecretFile(norm) || isUniversalBinaryFile(norm);
}

/**
 * Checks whether `candidatePath` stays strictly inside or equal to `canonicalRepoRoot`.
 */
export function isWithinRepoRoot(
  candidatePath: string,
  canonicalRepoRoot: string,
): boolean {
  const resolvedRoot = path.resolve(canonicalRepoRoot);
  const resolvedTarget = path.resolve(candidatePath);
  const cmpRoot =
    process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  const cmpTarget =
    process.platform === "win32" ? resolvedTarget.toLowerCase() : resolvedTarget;
  if (cmpTarget === cmpRoot) {
    return true;
  }
  const prefix = cmpRoot.endsWith(path.sep) ? cmpRoot : `${cmpRoot}${path.sep}`;
  return cmpTarget.startsWith(prefix);
}

/**
 * Resolves the canonical realpath of `targetAbsPath` and returns `null` if the
 * path does not exist, cannot be resolved, or escapes `canonicalRepoRoot`.
 */
export function resolveSafeRealPath(
  targetAbsPath: string,
  canonicalRepoRoot: string,
): string | null {
  try {
    const resolved = fs.realpathSync(targetAbsPath);
    return isWithinRepoRoot(resolved, canonicalRepoRoot) ? resolved : null;
  } catch {
    return null;
  }
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

export function globToRegexSource(glob: string): string {
  let out = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i] ?? "";
    const next = glob[i + 1];
    if (ch === "*") {
      if (next === "*") {
        const after = glob[i + 2];
        if (after === "/") {
          out += "(?:.*/)?";
          i += 3;
          continue;
        }
        out += ".*";
        i += 2;
        continue;
      }
      out += "[^/]*";
      i += 1;
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      i += 1;
      continue;
    }
    if (ch === "[") {
      const closeIdx = glob.indexOf("]", i + 1);
      if (closeIdx > i + 1) {
        let body = glob.slice(i + 1, closeIdx);
        if (body.startsWith("!")) {
          body = `^${body.slice(1)}`;
        }
        out += `[${body}]`;
        i = closeIdx + 1;
        continue;
      }
    }
    if (ch === "\\" && next !== undefined) {
      out += escapeRegexChar(next);
      i += 2;
      continue;
    }
    out += escapeRegexChar(ch);
    i += 1;
  }
  return out;
}

function trimUnescapedTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === " ") {
    let slashes = 0;
    let cursor = end - 2;
    while (cursor >= 0 && line[cursor] === "\\") {
      slashes += 1;
      cursor -= 1;
    }
    if (slashes % 2 === 1) {
      break;
    }
    end -= 1;
  }
  return line.slice(0, end);
}

function compileIgnoreLine(
  rawLine: string,
  sourceFile: string,
  baseDir: string,
): CompiledIgnoreRule | null {
  const withoutCr = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
  const trimmed = trimUnescapedTrailingSpaces(withoutCr);
  if (!trimmed || trimmed.startsWith("#")) {
    return null;
  }

  let pattern = trimmed;
  let negated = false;
  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\#") || pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }

  if (!pattern) {
    return null;
  }

  const rawDisplay = trimmed;
  const dirOnly = pattern.endsWith("/");
  if (dirOnly) {
    pattern = pattern.slice(0, -1);
  }
  if (!pattern) {
    return null;
  }

  const hasLeadingSlash = pattern.startsWith("/");
  if (hasLeadingSlash) {
    pattern = pattern.slice(1);
  }
  const anchored = hasLeadingSlash || pattern.includes("/");
  const body = globToRegexSource(pattern);
  const regex = anchored
    ? new RegExp(`^${body}(?:/.*)?$`)
    : new RegExp(`(?:^|/)${body}(?:/.*)?$`);

  return {
    sourceFile,
    baseDir,
    rawPattern: rawDisplay,
    negated,
    dirOnly,
    anchored,
    regex,
  };
}

/**
 * Evaluates `.gitignore`, `.aiignore`, `.claudeignore`, and `.cursorignore`
 * rules and tracks patterns that actually caused entries to be skipped.
 */
export class IgnoreEngine {
  private readonly rules: CompiledIgnoreRule[] = [];
  private readonly loadedDirs: Set<string> = new Set();
  private readonly recordedSkips: Set<string> = new Set();

  /**
   * Loads ignore files located directly inside `dirAbsPath` (if not loaded yet).
   * Must only be called on directories verified to be inside repo root and not
   * flagged as `possible_data_dirs`.
   */
  public loadDirectory(
    dirAbsPath: string,
    dirRelPosix: string,
    canonicalRepoRoot: string,
  ): void {
    const normBase = normalizePosix(dirRelPosix);
    if (this.loadedDirs.has(normBase)) {
      return;
    }
    this.loadedDirs.add(normBase);

    for (const fileName of IGNORE_FILENAMES) {
      const candidateAbs = path.join(dirAbsPath, fileName);
      if (!fs.existsSync(candidateAbs)) {
        continue;
      }
      const safePath = resolveSafeRealPath(candidateAbs, canonicalRepoRoot);
      if (!safePath) {
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(safePath);
      } catch {
        continue;
      }
      if (!stat.isFile()) {
        continue;
      }

      const sourceFile = normBase ? `${normBase}/${fileName}` : fileName;
      let content: string;
      try {
        content = fs.readFileSync(safePath, "utf8");
      } catch {
        continue;
      }

      const lines = content.split("\n");
      for (const line of lines) {
        const compiled = compileIgnoreLine(line, sourceFile, normBase);
        if (compiled) {
          this.rules.push(compiled);
        }
      }
    }
  }

  /**
   * Evaluates whether `relPosix` is ignored by loaded repository ignore rules.
   * When ignored, records the matching pattern in `getSkippedRules()`.
   */
  public isIgnored(relPosix: string, isDir: boolean): boolean {
    const norm = normalizePosix(relPosix);
    if (!norm) {
      return false;
    }

    let matchedRule: CompiledIgnoreRule | null = null;
    for (const rule of this.rules) {
      let scopedPath = norm;
      if (rule.baseDir) {
        const prefix = `${rule.baseDir}/`;
        if (!norm.startsWith(prefix)) {
          continue;
        }
        scopedPath = norm.slice(prefix.length);
      }

      if (rule.dirOnly && !isDir) {
        // Check whether a parent directory segment matches this dir-only rule.
        const lastSlash = scopedPath.lastIndexOf("/");
        if (lastSlash < 0) {
          continue;
        }
        const parentOnly = scopedPath.slice(0, lastSlash);
        if (rule.regex.test(parentOnly)) {
          matchedRule = rule;
        }
        continue;
      }

      if (rule.regex.test(scopedPath)) {
        matchedRule = rule;
      }
    }

    if (matchedRule && !matchedRule.negated) {
      this.recordedSkips.add(
        `${matchedRule.sourceFile}: ${matchedRule.rawPattern}`,
      );
      return true;
    }
    return false;
  }

  public getSkippedRules(): string[] {
    return Array.from(this.recordedSkips);
  }
}
