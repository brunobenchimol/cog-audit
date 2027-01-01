import * as fs from "node:fs";
import * as path from "node:path";
import { compileGlob, compileScopeGlob, makeTopicKey, normalizeRepoPath } from "./glob.ts";
import { isHardBlocked, isUniversalIgnoredDir, resolveSafeRealPath } from "./ignore.ts";
import {
  buildLegacyTableRanges,
  isHostOrTemplatePath,
  isInLegacyRange,
  isRangePlaceholder,
  maskStrikethrough,
} from "./ref_filters.ts";
import type { Severity } from "./schema_profile.ts";

export interface StructuralEdge {
  source: string;
  target: string;
  relation: "depends_on" | "triggers" | "references";
  source_line: number;
  raw_ref: string;
}

export interface DeterministicEvidence {
  path: string;
  line_start: number;
  line_end: number;
  quote: string;
  grounding_status: "verified";
}

export interface DeterministicFinding {
  id: string;
  source: "deterministic";
  category:
    | "broken_link"
    | "broken_anchor"
    | "broken_ref"
    | "empty_glob"
    | "orphan_node"
    | "dependency_cycle"
    | "budget_exceeded"
    | "forbidden_pattern";
  severity: Severity;
  topic_key: string;
  title: string;
  summary: string;
  node_ids: string[];
  evidence: DeterministicEvidence[];
  recommendation: string;
}

export interface RefExtractorInput {
  sourceNodeId: string;
  sourcePath: string;
  sourceReadOnly?: boolean;
  content: string;
  repoRoot: string;
  skeletonNodesByPath: ReadonlyMap<string, string>;
  headingSlugsByPath: ReadonlyMap<string, ReadonlySet<string>>;
  topLevelDirs: ReadonlySet<string>;
  excludePatterns?: readonly string[];
  ignoreBrokenRefs?: readonly string[];
  isExcludedPath?: (relPath: string, isDir?: boolean) => boolean;
}

export interface RefExtractorOutput {
  edges: StructuralEdge[];
  findings: Omit<DeterministicFinding, "id">[];
}

const EXTERNAL_SCHEME_RE = /^(?:https?|mailto):/i;
const LINE_COL_SUFFIX_RE = /:(?:L\d+(?:-L?\d+)?|\d+(?::\d+)?)$/;
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_RE = /^ {0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/;
const MARKDOWN_LINK_RE = /(?<!\!)\[[^\]]*\]\(([^)\n]+)\)/g;
const INLINE_BACKTICK_RE = /(`+)([^`\n]+?)\1/g;

/**
 * Masks fenced code blocks (```...``` and ~~~...~~~) while preserving exact
 * 1-based line indices (lines inside fences become empty strings).
 */
export function maskFencedCodeBlocks(lfContent: string): string[] {
  const rawLines = lfContent.split("\n");
  const masked: string[] = new Array(rawLines.length);
  let activeChar: "`" | "~" | null = null;
  let activeLen = 0;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i] ?? "";
    if (activeChar === null) {
      const open = FENCE_OPEN_RE.exec(line);
      if (open?.[1]) {
        const ch = open[1][0] as "`" | "~";
        if (ch !== "`" || !(open[2] ?? "").includes("`")) {
          activeChar = ch;
          activeLen = open[1].length;
          masked[i] = "";
          continue;
        }
      }
      masked[i] = line;
    } else {
      if (new RegExp(`^ {0,3}${activeChar}{${activeLen},}\\s*$`).test(line)) {
        activeChar = null;
        activeLen = 0;
      }
      masked[i] = "";
    }
  }
  return masked;
}

/** Computes a GitHub-style anchor slug for a Markdown heading text. */
export function slugifyHeading(rawHeading: string): string {
  return rawHeading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/`+/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

/** Extracts GitHub-style heading anchor slugs ignoring fenced code blocks. */
export function extractHeadingSlugs(lfContent: string): Set<string> {
  const slugs = new Set<string>();
  const counts = new Map<string, number>();
  for (const line of maskFencedCodeBlocks(lfContent)) {
    const m = HEADING_RE.exec(line);
    if (!m?.[1]) continue;
    const base = slugifyHeading(m[1]);
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    slugs.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return slugs;
}

/** Dynamically collects existing non-ignored top-level directory names at `repoRoot`. */
export function collectTopLevelDirs(canonicalRepoRoot: string): Set<string> {
  const dirs = new Set<string>();
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(canonicalRepoRoot, { withFileTypes: true }); } catch { return dirs; }
  for (const entry of entries) {
    if (isUniversalIgnoredDir(entry.name)) continue;
    if (entry.isDirectory()) { dirs.add(entry.name); continue; }
    if (!entry.isSymbolicLink()) continue;
    const safe = resolveSafeRealPath(path.join(canonicalRepoRoot, entry.name), canonicalRepoRoot);
    if (!safe) continue;
    try { if (fs.statSync(safe).isDirectory()) dirs.add(entry.name); } catch { /* skip unreadable */ }
  }
  return dirs;
}

function safeDecodeUri(raw: string): string {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function parseLinkTarget(rawInside: string): string {
  const trimmed = rawInside.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("<")) {
    const end = trimmed.indexOf(">");
    return end > 1 ? trimmed.slice(1, end).trim() : trimmed.slice(1).trim();
  }
  return /^(\S+)\s+["'(]/.exec(trimmed)?.[1] ?? trimmed;
}

function stripLineColSuffix(raw: string): string {
  return raw.replace(LINE_COL_SUFFIX_RE, "");
}

function safeNorm(raw: string): string | null {
  const norm = path.posix.normalize(raw);
  if (norm === "." || norm === ".." || norm.startsWith("../")) return null;
  return normalizeRepoPath(norm).replace(/\/+$/, "") || null;
}

function resolveCandidatePaths(rawPath: string, sourcePath: string): [string | null, string | null] {
  const decoded = safeDecodeUri(rawPath).replace(/\\/g, "/");
  if (!decoded) return [null, null];
  if (decoded.startsWith("/")) return [null, safeNorm(decoded.slice(1))];
  const sourceDir = path.posix.dirname(normalizeRepoPath(sourcePath));
  const rel = safeNorm(sourceDir === "." ? decoded : path.posix.join(sourceDir, decoded));
  const root = safeNorm(decoded);
  return [rel, root && root !== rel ? root : null];
}

function existsOnDiskInsideRepo(relPosix: string, canonicalRepoRoot: string): boolean {
  return resolveSafeRealPath(path.resolve(canonicalRepoRoot, relPosix), canonicalRepoRoot) !== null;
}

function hasDiskGlobMatch(globRegex: RegExp, firstSegment: string, canonicalRepoRoot: string): boolean {
  const safeStart = resolveSafeRealPath(path.join(canonicalRepoRoot, firstSegment), canonicalRepoRoot);
  if (!safeStart) return false;
  const visited = new Set<string>();

  const walk = (dirAbs: string, dirRel: string): boolean => {
    if (visited.has(dirAbs)) return false;
    visited.add(dirAbs);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dirAbs, { withFileTypes: true }); } catch { return false; }
    for (const entry of entries) {
      const childRel = `${dirRel}/${entry.name}`;
      const safe = resolveSafeRealPath(path.join(dirAbs, entry.name), canonicalRepoRoot);
      if (!safe) continue;
      let stat: fs.Stats;
      try { stat = fs.statSync(safe); } catch { continue; }
      if (stat.isDirectory()) {
        if (!isHardBlocked(childRel, true) && walk(safe, childRel)) return true;
      } else if (stat.isFile() && globRegex.test(childRel)) {
        return true;
      }
    }
    return false;
  };
  return walk(safeStart, firstSegment);
}

const truncateQuote = (raw: string): string => raw.trim().slice(0, 500);

/**
 * Extracts structural `depends_on` edges and deterministic reference findings
 * from a single Markdown document per Spec 001 Section 5.3.
 */
export function extractReferences(input: RefExtractorInput): RefExtractorOutput {
  const canonicalRoot = fs.realpathSync(path.resolve(input.repoRoot));
  const lfContent = input.content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = lfContent.split("\n");
  const fencedMaskedLines = maskFencedCodeBlocks(lfContent);
  const legacyTableRanges = buildLegacyTableRanges(fencedMaskedLines);
  const localSlugs = input.headingSlugsByPath.get(input.sourcePath) ?? extractHeadingSlugs(lfContent);
  const excludeRegexes = (input.excludePatterns ?? []).map(compileScopeGlob);
  const ignoreBrokenRefRegexes = (input.ignoreBrokenRefs ?? []).map(compileScopeGlob);
  const isIgnoredBrokenRef = (rel: string): boolean => {
    const clean = normalizeRepoPath(rel);
    return ignoreBrokenRefRegexes.some((re) => re.test(clean));
  };
  const isExcluded = (rel: string): boolean =>
    excludeRegexes.some((re) => re.test(rel)) ||
    isIgnoredBrokenRef(rel) ||
    (input.isExcludedPath ? input.isExcludedPath(rel, false) : false);
  const refSeverity = (defaultSeverity: Severity): Severity =>
    input.sourceReadOnly ? "low" : defaultSeverity;
  const roNote = input.sourceReadOnly ? " [read-only / likely upstream ref]" : "";

  const edges: StructuralEdge[] = [];
  const edgeKeys = new Set<string>();
  const findings: Omit<DeterministicFinding, "id">[] = [];
  const findingKeys = new Set<string>();

  const pushEdge = (targetId: string, lineNum: number, rawRef: string): void => {
    if (targetId === input.sourceNodeId) return;
    const key = `${input.sourceNodeId}|${targetId}|depends_on`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ source: input.sourceNodeId, target: targetId, relation: "depends_on", source_line: lineNum, raw_ref: rawRef });
  };

  const pushFinding = (f: Omit<DeterministicFinding, "id">): void => {
    const key = `${f.category}|${f.topic_key}|${f.evidence[0]?.line_start ?? 0}`;
    if (findingKeys.has(key)) return;
    findingKeys.add(key);
    findings.push(f);
  };

  const emitFinding = (
    category: DeterministicFinding["category"],
    severity: Severity,
    topicDetail: string,
    title: string,
    summary: string,
    lineNum: number,
    quote: string,
    recommendation: string,
  ): void => {
    pushFinding({
      source: "deterministic",
      category,
      severity,
      topic_key: makeTopicKey(category, topicDetail),
      title,
      summary,
      node_ids: [input.sourceNodeId],
      evidence: [{ path: input.sourcePath, line_start: lineNum, line_end: lineNum, quote: truncateQuote(quote), grounding_status: "verified" }],
      recommendation,
    });
  };

  const checkAnchor = (targetPath: string, fragment: string, slugs: ReadonlySet<string> | undefined, lineNum: number, quote: string): void => {
    const frag = safeDecodeUri(fragment).trim().toLowerCase();
    if (!frag || !slugs || slugs.has(frag)) return;
    emitFinding(
      "broken_anchor", "low", `${targetPath}_${frag}`,
      `Broken anchor '#${frag}' in ${input.sourcePath}`,
      `Heading anchor '#${frag}' was not found in '${targetPath}'.`,
      lineNum, quote,
      `Update or remove anchor '#${frag}' to match an existing heading in '${targetPath}'.`,
    );
  };

  for (let idx = 0; idx < fencedMaskedLines.length; idx++) {
    const lineNum = idx + 1;
    const fencedLine = fencedMaskedLines[idx] ?? "";
    if (!fencedLine.trim()) continue;
    const maskedLine = maskStrikethrough(fencedLine);
    const lineLegacyRanges = legacyTableRanges[idx];
    const rawLine = rawLines[idx] ?? "";

    const codeRanges: [number, number][] = [];
    const codeTokens: { token: string; start: number; end: number }[] = [];
    INLINE_BACKTICK_RE.lastIndex = 0;
    let codeMatch: RegExpExecArray | null;
    while ((codeMatch = INLINE_BACKTICK_RE.exec(maskedLine)) !== null) {
      const start = codeMatch.index;
      const end = start + codeMatch[0].length;
      codeRanges.push([start, end]);
      codeTokens.push({ token: codeMatch[2] ?? "", start, end });
    }
    const insideCode = (pos: number): boolean => codeRanges.some(([s, e]) => pos >= s && pos < e);

    // 1. Markdown links outside inline code spans.
    const linkMatches: { start: number; end: number }[] = [];
    MARKDOWN_LINK_RE.lastIndex = 0;
    let linkMatch: RegExpExecArray | null;
    while ((linkMatch = MARKDOWN_LINK_RE.exec(maskedLine)) !== null) {
      if (insideCode(linkMatch.index)) continue;
      const rawMatch = linkMatch[0];
      linkMatches.push({ start: linkMatch.index, end: linkMatch.index + rawMatch.length });
      const target = parseLinkTarget(linkMatch[1] ?? "");
      if (!target || EXTERNAL_SCHEME_RE.test(target)) continue;

      if (target.startsWith("#")) {
        if (target.length > 1) checkAnchor(input.sourcePath, target.slice(1), localSlugs, lineNum, rawMatch);
        continue;
      }

      const hashIdx = target.indexOf("#");
      const rawPathWithSuffix = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
      const frag = hashIdx >= 0 ? target.slice(hashIdx + 1) : "";
      const rawPath = stripLineColSuffix(rawPathWithSuffix);
      if (!rawPath) continue;

      const [relCand, rootCand] = resolveCandidatePaths(rawPath, input.sourcePath);
      const candidates = [relCand, rootCand].filter((c): c is string => Boolean(c));
      const resolvedPath = candidates.find((c) => input.skeletonNodesByPath.has(c));

      if (resolvedPath) {
        const targetId = input.skeletonNodesByPath.get(resolvedPath);
        if (targetId) pushEdge(targetId, lineNum, rawPath);
        if (frag) checkAnchor(resolvedPath, frag, input.headingSlugsByPath.get(resolvedPath), lineNum, rawMatch);
        continue;
      }
      if (isRangePlaceholder(rawPath)) continue;
      if (candidates.some((c) => existsOnDiskInsideRepo(c, canonicalRoot))) continue;
      if (isInLegacyRange(lineLegacyRanges, linkMatch.index)) continue;

      const displayTarget = relCand ?? rootCand ?? rawPath;
      if (isIgnoredBrokenRef(displayTarget) || isIgnoredBrokenRef(rawPath)) continue;
      emitFinding(
        "broken_link", refSeverity("high"), displayTarget,
        `Broken Markdown link in ${input.sourcePath}`,
        `Link target '${displayTarget}' does not exist on disk.${roNote}`,
        lineNum, rawMatch,
        input.sourceReadOnly
          ? `Do not edit read-only file '${input.sourcePath}' directly; verify whether '${displayTarget}' is an upstream reference or update the upstream source.`
          : `Update or remove the broken link target '${displayTarget}' in ${input.sourcePath}.`,
      );
    }

    // 2. Inline backtick paths and globs (skip spans inside Markdown link text).
    for (const { token, start, end } of codeTokens) {
      if (linkMatches.some((lr) => start >= lr.start && end <= lr.end)) continue;
      const trimmed = token.trim();
      if (!trimmed || /[\s=;|]/.test(trimmed)) continue;
      if (EXTERNAL_SCHEME_RE.test(trimmed) || isHostOrTemplatePath(trimmed)) continue;
      const cleaned = trimmed.replace(/^(?:\.\/)+/, "");
      if (!cleaned || cleaned.startsWith("/")) continue;
      const quote = rawLine.slice(start, end) || `\`${trimmed}\``;
      const inLegacyCol = isInLegacyRange(lineLegacyRanges, start);

      if (/[*?]/.test(cleaned)) {
        if (!cleaned.includes("/")) continue;
        const firstSeg = cleaned.split("/")[0] ?? "";
        const globRegex = compileGlob(cleaned);
        let matched = 0;
        for (const [nodePath, nodeId] of input.skeletonNodesByPath.entries()) {
          if (globRegex.test(nodePath)) { pushEdge(nodeId, lineNum, cleaned); matched += 1; }
        }
        if (matched === 0 && !inLegacyCol && input.topLevelDirs.has(firstSeg) && !isExcluded(cleaned) && !hasDiskGlobMatch(globRegex, firstSeg, canonicalRoot)) {
          emitFinding(
            "empty_glob", refSeverity("medium"), cleaned,
            `Empty glob reference '${cleaned}' in ${input.sourcePath}`,
            `Backtick glob '${cleaned}' matches zero files on disk.${roNote}`,
            lineNum, quote,
            input.sourceReadOnly
              ? `Do not edit read-only file '${input.sourcePath}' directly; verify whether '${cleaned}' is an upstream reference or update the upstream source.`
              : `Update or remove the glob pattern '${cleaned}' in ${input.sourcePath}.`,
          );
        }
        continue;
      }

      const pathOnly = stripLineColSuffix(cleaned.split("#")[0] ?? "");
      if (!pathOnly) continue;
      const [relCand, rootCand] = resolveCandidatePaths(pathOnly, input.sourcePath);
      const candidates = [rootCand, relCand].filter((c): c is string => Boolean(c));
      const matchedPath = candidates.find((c) => input.skeletonNodesByPath.has(c));
      if (matchedPath) {
        const targetId = input.skeletonNodesByPath.get(matchedPath);
        if (targetId) pushEdge(targetId, lineNum, pathOnly);
        continue;
      }

      if (!pathOnly.includes("/") || inLegacyCol) continue;
      const normalizedRef = normalizeRepoPath(pathOnly).replace(/\/+$/, "");
      const firstSeg = normalizedRef.split("/")[0] ?? "";
      if (!firstSeg || !input.topLevelDirs.has(firstSeg) || isExcluded(normalizedRef)) continue;
      if (existsOnDiskInsideRepo(normalizedRef, canonicalRoot)) continue;

      emitFinding(
        "broken_ref", refSeverity("medium"), normalizedRef,
        `Broken inline reference '${normalizedRef}' in ${input.sourcePath}`,
        `Inline path reference '${normalizedRef}' does not exist on disk.${roNote}`,
        lineNum, quote,
        input.sourceReadOnly
          ? `Do not edit read-only file '${input.sourcePath}' directly; verify whether '${normalizedRef}' is an upstream reference or update the upstream source.`
          : `Verify or update the path reference '${normalizedRef}' in ${input.sourcePath}.`,
      );
    }
  }

  return { edges, findings };
}
