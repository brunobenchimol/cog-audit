/**
 * Standard repository-agnostic presets for Pass 1 discovery.
 * Source of truth: .agents/spec/001-core-pipeline-and-schemas.md (Section 4).
 */

export const DEFAULT_MAX_DEPTH = 2;
export const DEFAULT_AGENT_DIR_MAX_DEPTH = 5;

export const UNIVERSAL_IGNORED_DIRS: readonly string[] = [
  ".git",
  "node_modules",
  "vendor",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "target",
  "out",
  "bin",
  "obj",
  "__pycache__",
  ".venv",
  "venv",
];

export const UNIVERSAL_IGNORED_DIR_SET: ReadonlySet<string> = new Set(
  UNIVERSAL_IGNORED_DIRS,
);

export const UNIVERSAL_BINARY_EXTENSIONS: readonly string[] = [
  ".docx",
  ".xlsx",
  ".pptx",
  ".pdf",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".svgz",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".sqlite",
  ".db",
  ".mp3",
  ".mp4",
  ".mov",
  ".ttf",
  ".woff",
  ".woff2",
];

export const UNIVERSAL_BINARY_EXTENSION_SET: ReadonlySet<string> = new Set(
  UNIVERSAL_BINARY_EXTENSIONS,
);

/** Extensions counted toward the metadata-only `high_binary_ratio` heuristic. */
export const DATA_DIR_BINARY_EXTENSIONS: readonly string[] = [
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".csv",
  ".zip",
];

export const DATA_DIR_BINARY_EXTENSION_SET: ReadonlySet<string> = new Set(
  DATA_DIR_BINARY_EXTENSIONS,
);

/** Standard documentation roots exempted from `bulk_non_doc_volume`. */
export const STANDARD_DOC_ROOTS: ReadonlySet<string> = new Set([
  "docs",
  "doc",
  "adr",
]);

/**
 * Standard agentic namespace prefixes (POSIX relative, trailing slash).
 * Directories matching or nested under these prefixes bypass `max_depth: 2`
 * up to `agent_dir_max_depth: 5`.
 */
export const AGENTIC_DIR_PREFIXES: readonly string[] = [
  ".agents/",
  ".agent/",
  ".claude/",
  ".gemini/",
  ".github/instructions/",
  ".github/prompts/",
  ".github/agents/",
  ".github/skills/",
  ".cursor/rules/",
  ".cursor/agents/",
  ".cursor/skills/",
  ".windsurf/rules/",
  ".windsurf/workflows/",
  ".roo/",
  ".clinerules/",
  ".codex/",
  ".opencode/",
  ".kiro/steering/",
  ".kiro/specs/",
  ".amazonq/rules/",
  ".continue/rules/",
  ".junie/",
  ".trae/rules/",
  ".amp/",
];

/** Ephemeral subdirectory names excluded even inside bypassed agentic dirs. */
export const AGENTIC_EPHEMERAL_DIR_NAMES: ReadonlySet<string> = new Set([
  "cache",
  "logs",
  "tmp",
  "sessions",
  "history",
]);

/** High-signal agentic filenames or repo-relative paths tagged `agentic_standard`. */
export const AGENTIC_STANDARD_FILENAMES: ReadonlySet<string> = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "COPILOT.md",
  "ARCHITECTURE.md",
  "CONVENTIONS.md",
  "SKILL.md",
  ".cursorrules",
  ".windsurfrules",
  ".clinerules",
  ".roorules",
  ".goosehints",
  ".roomodes",
  "llms.txt",
  "llms-full.txt",
  "mcp.json",
  ".mcp.json",
]);

export const AGENTIC_STANDARD_RELPATHS: ReadonlySet<string> = new Set([
  ".github/copilot-instructions.md",
]);

export const CANDIDATE_TEXT_EXTENSIONS: readonly string[] = [
  ".md",
  ".mdx",
  ".mdc",
  ".txt",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
];

export const CANDIDATE_TEXT_EXTENSION_SET: ReadonlySet<string> = new Set(
  CANDIDATE_TEXT_EXTENSIONS,
);

export const IGNORE_FILENAMES: readonly string[] = [
  ".gitignore",
  ".aiignore",
  ".claudeignore",
  ".cursorignore",
];

export const UNIVERSAL_SECRET_REGEXES: readonly RegExp[] = [
  /^\.env$/i,
  /^\.env\..+$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /credentials.*\.json$/i,
  /secret.*\.json$/i,
];

function normalizeRelPosix(relPosix: string): string {
  return relPosix.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** True if `relPosix` equals or sits inside a bypassed agentic directory prefix. */
export function isAgenticDirPath(relPosix: string): boolean {
  const norm = normalizeRelPosix(relPosix);
  if (!norm) {
    return false;
  }
  const withSlash = `${norm}/`;
  return AGENTIC_DIR_PREFIXES.some((prefix) => withSlash.startsWith(prefix));
}

/**
 * True if `relPosix` is a strict parent directory of at least one nested
 * agentic prefix (e.g., `.github` for `.github/instructions/`).
 */
export function isAgenticPrefixAncestor(relPosix: string): boolean {
  const norm = normalizeRelPosix(relPosix);
  if (!norm) {
    return false;
  }
  const withSlash = `${norm}/`;
  return AGENTIC_DIR_PREFIXES.some(
    (prefix) => prefix.startsWith(withSlash) && prefix.length > withSlash.length,
  );
}

/**
 * True if a path inside an agentic namespace matches an ephemeral exclusion
 * (directories named cache, logs, tmp, sessions, history, or files matching *.local.*).
 */
export function isEphemeralAgenticPath(relPosix: string): boolean {
  const norm = normalizeRelPosix(relPosix);
  if (!norm) {
    return false;
  }
  const segments = norm.split("/");
  for (const segment of segments) {
    if (AGENTIC_EPHEMERAL_DIR_NAMES.has(segment.toLowerCase())) {
      return true;
    }
  }
  const baseName = segments[segments.length - 1] ?? "";
  return /\.local\.[^.]+$/i.test(baseName);
}

/** True if the file matches the `agentic_standard` catalog. */
export function isAgenticStandardFile(relPosix: string): boolean {
  const norm = normalizeRelPosix(relPosix);
  if (!norm) {
    return false;
  }
  if (AGENTIC_STANDARD_RELPATHS.has(norm)) {
    return true;
  }
  const idx = norm.lastIndexOf("/");
  const baseName = idx >= 0 ? norm.slice(idx + 1) : norm;
  return AGENTIC_STANDARD_FILENAMES.has(baseName);
}

/** True if the file extension is a candidate text file or an extensionless dot-rule. */
export function isCandidateTextFile(relPosix: string): boolean {
  const norm = normalizeRelPosix(relPosix);
  if (!norm) {
    return false;
  }
  if (isAgenticStandardFile(norm)) {
    return true;
  }
  const idx = norm.lastIndexOf("/");
  const baseName = idx >= 0 ? norm.slice(idx + 1) : norm;
  const dotIdx = baseName.lastIndexOf(".");
  if (dotIdx <= 0) {
    return false;
  }
  const ext = baseName.slice(dotIdx).toLowerCase();
  return CANDIDATE_TEXT_EXTENSION_SET.has(ext);
}

export function getLowerExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf(".");
  if (dotIdx <= 0) {
    return "";
  }
  return fileName.slice(dotIdx).toLowerCase();
}
