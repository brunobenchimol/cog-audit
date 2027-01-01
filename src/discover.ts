import * as fs from "node:fs";
import * as path from "node:path";
import { getCliVersion, getGitMetadata, readRepoName, resolveOutputDir } from "./config.ts";
import {
  IgnoreEngine,
  isHardBlocked,
  isUniversalIgnoredDir,
  isUniversalSecretFile,
  resolveSafeRealPath,
} from "./ignore.ts";
import {
  DATA_DIR_BINARY_EXTENSION_SET,
  DEFAULT_AGENT_DIR_MAX_DEPTH,
  DEFAULT_MAX_DEPTH,
  STANDARD_DOC_ROOTS,
  getLowerExtension,
  isAgenticDirPath,
  isAgenticPrefixAncestor,
  isAgenticStandardFile,
  isCandidateTextFile,
  isEphemeralAgenticPath,
} from "./presets/agentic_patterns.ts";

export interface DiscoverOptions {
  repoRoot: string;
  paths?: string[];
  maxDepth?: number;
  agentDirMaxDepth?: number;
  outDir?: string;
}
export interface PossibleDataDir {
  path: string;
  reason: "high_binary_ratio" | "date_or_uuid_subfolders" | "bulk_non_doc_volume";
  total_files: number;
  extension_counts: Record<string, number>;
}
export interface TruncatedDir {
  path: string;
  depth: number;
  child_dirs: string[];
  text_file_count: number;
}
export interface RepoCandidate {
  path: string;
  depth: number;
  bytes_lf: number;
  lines: number;
  signal: "agentic_standard" | "agentic_dir" | "text";
  via_agentic_bypass: boolean;
  h1: string | null;
  frontmatter_keys: string[];
  preview_lines: string[];
}
export interface CompactedDir {
  path: string;
  total_files: number;
  total_bytes_lf: number;
  sample_paths: string[];
}
export interface RepoMap {
  schema_version: 1;
  meta: {
    generated_at: string;
    cog_audit_version: string;
    repo_name: string;
    commit_ref: string | null;
    branch: string | null;
    max_depth: number;
    agent_dir_max_depth: number;
    total_candidates: number;
    compacted: boolean;
  };
  ignored_by_repo_rules: string[];
  possible_data_dirs: PossibleDataDir[];
  truncated_dirs: TruncatedDir[];
  candidates: RepoCandidate[];
  compacted_dirs: CompactedDir[];
}
export interface DiscoverResult { repoMap: RepoMap; repoMapPath: string; }

const MAX_PREVIEW_LINES = 10;
const MAX_PREVIEW_CHARS = 700;
const COMPACTION_THRESHOLD = 100;
const COMPACTION_DIR_LIMIT = 12;
const TARGETED_PATH_MAX_DEPTH = 12;
const DATE_DIR_RE = /^20[0-9]{2}-[0-9]{2}/;
const UUID_DIR_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const normSubpath = (raw: string): string =>
  raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");

const parentPosix = (rel: string): string => {
  const idx = rel.lastIndexOf("/");
  return idx >= 0 ? rel.slice(0, idx) : ".";
};

function countLinesLf(text: string): number {
  if (!text.length) return 0;
  const parts = text.split("\n");
  return parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;
}

function extractPreviewMetadata(rawContent: string) {
  const normalized = rawContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const allLines = normalized.split("\n");
  const frontmatterKeys: string[] = [];
  let bodyStart = 0;

  if (allLines[0]?.trim() === "---") {
    let closeIdx = -1;
    for (let i = 1; i < allLines.length; i++) {
      if ((allLines[i]?.trim() ?? "") === "---") {
        closeIdx = i;
        break;
      }
      const m = /^([A-Za-z0-9_-]+)\s*:/.exec(allLines[i] ?? "");
      if (m?.[1]) frontmatterKeys.push(m[1]);
    }
    if (closeIdx >= 0) bodyStart = closeIdx + 1;
    else frontmatterKeys.length = 0;
  }

  let h1: string | null = null;
  for (let i = bodyStart; i < allLines.length; i++) {
    const m = /^# (.+)$/.exec(allLines[i] ?? "");
    if (m?.[1]) { h1 = m[1].trim(); break; }
  }

  const previewLines: string[] = [];
  let chars = 0;
  for (const rawLine of allLines) {
    if (previewLines.length >= MAX_PREVIEW_LINES || chars >= MAX_PREVIEW_CHARS) break;
    const line = rawLine.trimEnd();
    if (!line.trim().length) continue;
    const take = line.slice(0, MAX_PREVIEW_CHARS - chars);
    previewLines.push(take);
    chars += take.length;
  }

  return {
    bytesLf: Buffer.byteLength(normalized, "utf8"),
    lines: countLinesLf(normalized),
    h1,
    frontmatterKeys,
    previewLines,
  };
}

function classifyDirent(
  entry: fs.Dirent,
  entryAbs: string,
  canonicalRoot: string,
): { kind: "dir" | "file" | "skip"; safePath: string | null } {
  if (entry.isSymbolicLink()) {
    const safePath = resolveSafeRealPath(entryAbs, canonicalRoot);
    if (!safePath) return { kind: "skip", safePath: null };
    try {
      const stat = fs.statSync(safePath);
      if (stat.isDirectory()) return { kind: "dir", safePath };
      if (stat.isFile()) return { kind: "file", safePath };
    } catch {
      return { kind: "skip", safePath: null };
    }
    return { kind: "skip", safePath: null };
  }
  if (entry.isDirectory()) return { kind: "dir", safePath: entryAbs };
  if (entry.isFile()) return { kind: "file", safePath: entryAbs };
  return { kind: "skip", safePath: null };
}

function inspectDataDirHeuristic(
  entries: fs.Dirent[],
  dirAbs: string,
  dirRel: string,
  canonicalRoot: string,
  ignoreEngine: IgnoreEngine,
): PossibleDataDir | null {
  let totalFiles = 0;
  let binaryDataFiles = 0;
  let dateOrUuidDirs = 0;
  const extensionCounts: Record<string, number> = {};

  for (const entry of entries) {
    const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
    const info = classifyDirent(entry, path.join(dirAbs, entry.name), canonicalRoot);
    if (info.kind === "skip") continue;
    const isDir = info.kind === "dir";
    if ((isDir && isUniversalIgnoredDir(entry.name)) || (!isDir && isUniversalSecretFile(childRel))) continue;
    if (ignoreEngine.isIgnored(childRel, isDir)) continue;

    if (isDir) {
      if (DATE_DIR_RE.test(entry.name) || UUID_DIR_RE.test(entry.name)) dateOrUuidDirs += 1;
      continue;
    }
    totalFiles += 1;
    const ext = getLowerExtension(entry.name) || "(none)";
    extensionCounts[ext] = (extensionCounts[ext] ?? 0) + 1;
    if (DATA_DIR_BINARY_EXTENSION_SET.has(ext)) binaryDataFiles += 1;
  }

  if (totalFiles >= 5 && binaryDataFiles / totalFiles >= 0.4) {
    return { path: dirRel, reason: "high_binary_ratio", total_files: totalFiles, extension_counts: extensionCounts };
  }
  if (dateOrUuidDirs >= 3) {
    return { path: dirRel, reason: "date_or_uuid_subfolders", total_files: totalFiles, extension_counts: extensionCounts };
  }
  const topSegment = dirRel.split("/")[0]?.toLowerCase() ?? "";
  if (totalFiles >= 60 && !STANDARD_DOC_ROOTS.has(topSegment)) {
    return { path: dirRel, reason: "bulk_non_doc_volume", total_files: totalFiles, extension_counts: extensionCounts };
  }
  return null;
}

function countSubtreeTextFiles(
  dirAbs: string,
  dirRel: string,
  canonicalRoot: string,
  ignoreEngine: IgnoreEngine,
  visited: Set<string>,
): number {
  const safeDir = resolveSafeRealPath(dirAbs, canonicalRoot);
  if (!safeDir || visited.has(safeDir)) return 0;
  visited.add(safeDir);

  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(safeDir, { withFileTypes: true }); } catch { return 0; }

  let count = 0;
  for (const entry of entries) {
    const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
    const info = classifyDirent(entry, path.join(safeDir, entry.name), canonicalRoot);
    if (info.kind === "skip" || !info.safePath) continue;
    const isDir = info.kind === "dir";
    if (isHardBlocked(childRel, isDir)) continue;
    if (isAgenticDirPath(dirRel) && isEphemeralAgenticPath(childRel)) continue;
    if (ignoreEngine.isIgnored(childRel, isDir)) continue;
    count += isDir
      ? countSubtreeTextFiles(info.safePath, childRel, canonicalRoot, ignoreEngine, visited)
      : isCandidateTextFile(childRel) ? 1 : 0;
  }
  return count;
}

const insideTarget = (rel: string, targets: string[]) =>
  targets.some((t) => rel === t || rel.startsWith(`${t}/`));
const isTargetAncestor = (rel: string, targets: string[]) =>
  targets.some((t) => t.startsWith(`${rel}/`) && t !== rel);

function compactCandidates(raw: RepoCandidate[]) {
  if (raw.length <= COMPACTION_THRESHOLD) {
    return { candidates: raw, compactedDirs: [] as CompactedDir[], compacted: false };
  }
  const byDir = new Map<string, RepoCandidate[]>();
  for (const c of raw) {
    const dir = parentPosix(c.path);
    const group = byDir.get(dir) ?? [];
    group.push(c);
    byDir.set(dir, group);
  }
  const kept: RepoCandidate[] = [];
  const compactedDirs: CompactedDir[] = [];
  for (const [dirPath, group] of Array.from(byDir.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (dirPath === "." || group.length <= COMPACTION_DIR_LIMIT) { kept.push(...group); continue; }
    const std = group.filter((c) => c.signal === "agentic_standard");
    const reg = group.filter((c) => c.signal !== "agentic_standard").sort((a, b) => a.path.localeCompare(b.path));
    kept.push(...std);
    if (reg.length <= COMPACTION_DIR_LIMIT) { kept.push(...reg); continue; }
    compactedDirs.push({
      path: dirPath,
      total_files: reg.length,
      total_bytes_lf: reg.reduce((s, item) => s + item.bytes_lf, 0),
      sample_paths: reg.slice(0, 2).map((item) => item.path),
    });
  }
  kept.sort((a, b) => a.path.localeCompare(b.path));
  return { candidates: kept, compactedDirs, compacted: true };
}

/**
 * Executes Pass 1 repository discovery and writes `repo-map.json` out-of-tree.
 */
export function discoverRepository(options: DiscoverOptions): DiscoverResult {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const agentDirMaxDepth = options.agentDirMaxDepth ?? DEFAULT_AGENT_DIR_MAX_DEPTH;
  const canonicalRoot = fs.realpathSync(path.resolve(options.repoRoot));
  const repoName = readRepoName(canonicalRoot);
  const targets = (options.paths ?? []).map(normSubpath).filter(Boolean);
  const outDir = resolveOutputDir(undefined, repoName, options.outDir);

  const ignoreEngine = new IgnoreEngine();
  const possibleDataDirs: PossibleDataDir[] = [];
  const truncatedDirs: TruncatedDir[] = [];
  const rawCandidates: RepoCandidate[] = [];
  const visited = new Set<string>();

  const walk = (dirAbs: string, dirRel: string, dirDepth: number, inTarget: boolean): void => {
    const safeDir = resolveSafeRealPath(dirAbs, canonicalRoot);
    if (!safeDir || visited.has(safeDir)) return;
    visited.add(safeDir);

    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(safeDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const inAgentic = isAgenticDirPath(dirRel);
    const isTargeted = inTarget || (dirRel.length > 0 && insideTarget(dirRel, targets));
    const isAncestor = dirRel.length > 0 && isTargetAncestor(dirRel, targets);

    // Metadata-only check runs BEFORE reading any file (including ignore files) in non-agentic dirs.
    if (dirRel.length > 0 && !inAgentic && !isAncestor) {
      const flagged = inspectDataDirHeuristic(entries, safeDir, dirRel, canonicalRoot, ignoreEngine);
      if (flagged) { possibleDataDirs.push(flagged); return; }
    }

    ignoreEngine.loadDirectory(safeDir, dirRel, canonicalRoot);

    const depthCeiling = isTargeted
      ? Math.max(TARGETED_PATH_MAX_DEPTH, agentDirMaxDepth)
      : inAgentic ? agentDirMaxDepth : maxDepth;

    const childDirs: { rel: string; safePath: string }[] = [];
    const beyondDepthDirs: string[] = [];

    for (const entry of entries) {
      const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const info = classifyDirent(entry, path.join(safeDir, entry.name), canonicalRoot);
      if (info.kind === "skip" || !info.safePath) continue;
      const isDir = info.kind === "dir";

      if (isHardBlocked(childRel, isDir)) continue;
      if ((inAgentic || isAgenticDirPath(childRel)) && isEphemeralAgenticPath(childRel)) continue;
      if (ignoreEngine.isIgnored(childRel, isDir)) continue;

      if (isDir) {
        const shouldDescend =
          dirDepth + 1 <= depthCeiling ||
          isAgenticDirPath(childRel) ||
          isAgenticPrefixAncestor(childRel) ||
          isTargeted ||
          insideTarget(childRel, targets) ||
          isTargetAncestor(childRel, targets);
        if (shouldDescend) childDirs.push({ rel: childRel, safePath: info.safePath });
        else beyondDepthDirs.push(entry.name);
        continue;
      }

      if (!isCandidateTextFile(childRel) || dirDepth > depthCeiling) continue;
      let rawContent: string;
      try { rawContent = fs.readFileSync(info.safePath, "utf8"); } catch { continue; }
      const meta = extractPreviewMetadata(rawContent);
      const isStd = isAgenticStandardFile(childRel);
      rawCandidates.push({
        path: childRel,
        depth: dirDepth,
        bytes_lf: meta.bytesLf,
        lines: meta.lines,
        signal: isStd ? "agentic_standard" : inAgentic ? "agentic_dir" : "text",
        via_agentic_bypass: inAgentic,
        h1: meta.h1,
        frontmatter_keys: meta.frontmatterKeys,
        preview_lines: meta.previewLines,
      });
    }

    if (beyondDepthDirs.length > 0 && dirRel.length > 0) {
      truncatedDirs.push({
        path: dirRel,
        depth: dirDepth,
        child_dirs: beyondDepthDirs,
        text_file_count: countSubtreeTextFiles(safeDir, dirRel, canonicalRoot, ignoreEngine, new Set()),
      });
    }
    for (const child of childDirs) walk(child.safePath, child.rel, dirDepth + 1, isTargeted);
  };

  walk(canonicalRoot, "", 0, false);
  rawCandidates.sort((a, b) => a.path.localeCompare(b.path));
  possibleDataDirs.sort((a, b) => a.path.localeCompare(b.path));
  truncatedDirs.sort((a, b) => a.path.localeCompare(b.path));

  const { candidates, compactedDirs, compacted } = compactCandidates(rawCandidates);
  const gitMeta = getGitMetadata(canonicalRoot);
  const repoMap: RepoMap = {
    schema_version: 1,
    meta: {
      generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      cog_audit_version: getCliVersion(),
      repo_name: repoName,
      commit_ref: gitMeta.commit_ref,
      branch: gitMeta.branch,
      max_depth: maxDepth,
      agent_dir_max_depth: agentDirMaxDepth,
      total_candidates: rawCandidates.length,
      compacted,
    },
    ignored_by_repo_rules: ignoreEngine.getSkippedRules(),
    possible_data_dirs: possibleDataDirs,
    truncated_dirs: truncatedDirs,
    candidates,
    compacted_dirs: compactedDirs,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const repoMapPath = path.join(outDir, "repo-map.json");
  fs.writeFileSync(repoMapPath, `${JSON.stringify(repoMap, null, 2)}\n`, "utf8");
  return { repoMap, repoMapPath };
}
