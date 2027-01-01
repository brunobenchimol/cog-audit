import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_PROFILE_FILENAME,
  DEFAULT_REPORT_LANG,
  DEFAULT_SINGLE_PASS_MAX_TOKENS,
  MIN_SINGLE_PASS_MAX_TOKENS,
  type ExecutionRegime,
  getCliVersion,
  getGitMetadata,
  loadProfile,
  readRepoName,
  resolveOutputDir,
  resolveRecommendedRegime,
} from "./config.ts";
import { type ChunkManifest, type PackableNode, packCorpus } from "./corpus_packer.ts";
import {
  compileGlob,
  compileScopeGlob,
  globSpecificity,
  hasGlobWildcard,
  makeTopicKey,
  normalizeRepoPath,
} from "./glob.ts";
import { findForbiddenPatterns, findOrphanNodes } from "./graph_checks.ts";
import { IgnoreEngine, isHardBlocked, isUniversalIgnoredDir, resolveSafeRealPath } from "./ignore.ts";
import {
  type DeterministicFinding,
  type StructuralEdge,
  collectTopLevelDirs,
  extractHeadingSlugs,
  extractReferences,
} from "./ref_extractor.ts";
import { renderSkeletonBrief } from "./skeleton_brief.ts";
import type {
  AnchorInheritanceMode,
  BudgetRule,
  ConcreteNodeType,
  ContextGroupMode,
  ProfileConfig,
  ValidationDiagnostic,
} from "./schema_profile.ts";

export interface NodeBudget {
  max_bytes_lf?: number;
  max_bytes_crlf?: number;
  max_lines?: number;
  max_tokens?: number;
  utilization_pct: number;
  status: "ok" | "warning" | "exceeded";
  exempt: boolean;
}

export interface SkeletonNode {
  id: string;
  type: ConcreteNodeType;
  label: string;
  path: string;
  is_anchor: boolean;
  read_only: boolean;
  sha256: string;
  bytes_lf: number;
  bytes_crlf: number;
  lines: number;
  estimated_tokens: number;
  context_groups: string[];
  budget: NodeBudget | null;
}

export interface SkeletonContextGroup {
  name: string;
  mode: ContextGroupMode;
  anchor_inheritance?: AnchorInheritanceMode;
  node_ids: string[];
  total_bytes_crlf: number;
  total_estimated_tokens: number;
}

export interface Skeleton {
  schema_version: 1;
  meta: {
    generated_at: string;
    cog_audit_version: string;
    profile_name: string;
    repo_name?: string;
    display_name?: string | null;
    report_lang: string;
    repo_root: string;
    commit_ref: string | null;
    branch: string | null;
    commit_subject?: string | null;
    git_tag?: string | null;
    total_files: number;
    total_bytes_lf: number;
    total_bytes_crlf: number;
    total_lines: number;
    total_estimated_tokens: number;
    single_pass_max_tokens?: number;
    recommended_regime?: ExecutionRegime;
  };
  anchors: string[];
  context_groups: SkeletonContextGroup[];
  nodes: SkeletonNode[];
  structural_edges: StructuralEdge[];
  deterministic_findings: DeterministicFinding[];
  chunks: ChunkManifest[];
}

export interface CollectOptions {
  repoRoot: string;
  profilePath?: string;
  outDir?: string;
  reportLang?: string;
  singlePassMaxTokens?: number;
}

export interface CollectResult {
  skeleton: Skeleton;
  skeletonPath: string;
  skeletonBriefPath: string;
  chunkPaths: string[];
}

export class ProfileLoadError extends Error {
  public readonly diagnostics: ValidationDiagnostic[];
  constructor(message: string, diagnostics: ValidationDiagnostic[] = []) {
    super(message);
    this.name = "ProfileLoadError";
    this.diagnostics = diagnostics;
  }
}

interface InternalFileRecord {
  node: SkeletonNode;
  lfContent: string;
  coLoadedGroups: string[];
}

const MARKDOWN_EXT_RE = /\.(?:md|mdx|mdc)$/i;
const DEFAULT_ARCH_BASENAMES = new Set(["AGENTS.md", "CLAUDE.md", "GEMINI.md", "ARCHITECTURE.md"]);

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function countLinesLf(lfText: string): number {
  if (lfText.length === 0) return 0;
  const parts = lfText.split("\n");
  return parts[parts.length - 1] === "" ? parts.length - 1 : parts.length;
}

function firstNonEmptyLine(lfText: string): string {
  for (const line of lfText.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length > 0) return trimmed.slice(0, 500);
  }
  return "(empty file)";
}

function resolveNodeType(relPosix: string, profile: ProfileConfig): ConcreteNodeType {
  for (const rule of profile.node_types ?? []) {
    if (compileGlob(rule.glob).test(relPosix)) return rule.type;
  }
  const baseName = path.posix.basename(relPosix);
  if (baseName === "SKILL.md") return "skill";
  if (/^ADR-.+\.md$/.test(baseName) || DEFAULT_ARCH_BASENAMES.has(baseName)) return "architecture_rule";
  if (/\.(?:json|ya?ml)$/i.test(baseName)) return "tool_dep";
  return "doc";
}

function makeNodeId(type: ConcreteNodeType, relPosix: string, usedIds: Set<string>): string {
  const slashIdx = relPosix.lastIndexOf("/");
  const dirPart = slashIdx >= 0 ? relPosix.slice(0, slashIdx) : "";
  const filePart = slashIdx >= 0 ? relPosix.slice(slashIdx + 1) : relPosix;
  const dotIdx = filePart.lastIndexOf(".");
  const stem = dotIdx > 0 ? filePart.slice(0, dotIdx) : filePart;
  const withoutExt = dirPart ? `${dirPart}/${stem}` : stem;
  const norm = withoutExt.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "node";
  const baseId = `${type}:${norm}`;
  if (!usedIds.has(baseId)) {
    usedIds.add(baseId);
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}_${suffix}`)) suffix += 1;
  const uniqueId = `${baseId}_${suffix}`;
  usedIds.add(uniqueId);
  return uniqueId;
}

function matchesPatternOrExact(relPosix: string, pattern: string): boolean {
  const norm = normalizeRepoPath(pattern.trim());
  if (!norm) return false;
  return hasGlobWildcard(norm) || norm.endsWith("/")
    ? compileScopeGlob(norm).test(relPosix)
    : relPosix === norm;
}

function collectIncludedFiles(
  canonicalRoot: string,
  profile: ProfileConfig,
  ignoreEngine: IgnoreEngine,
): { relPath: string; safePath: string }[] {
  const includeRegexes = profile.include.map(compileScopeGlob);
  const excludeRegexes = (profile.exclude ?? []).map(compileScopeGlob);
  const visited = new Set<string>();
  const collected: { relPath: string; safePath: string }[] = [];
  const isExcluded = (rel: string): boolean => excludeRegexes.some((re) => re.test(rel));

  const walk = (dirAbs: string, dirRel: string): void => {
    const safeDir = resolveSafeRealPath(dirAbs, canonicalRoot);
    if (!safeDir || visited.has(safeDir)) return;
    visited.add(safeDir);
    ignoreEngine.loadDirectory(safeDir, dirRel, canonicalRoot);
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(safeDir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => cmpLex(a.name, b.name));

    for (const entry of entries) {
      const childRel = dirRel ? `${dirRel}/${entry.name}` : entry.name;
      const safePath = resolveSafeRealPath(path.join(safeDir, entry.name), canonicalRoot);
      if (!safePath) continue;
      let stat: fs.Stats;
      try { stat = fs.statSync(safePath); } catch { continue; }
      if (stat.isDirectory()) {
        if (isUniversalIgnoredDir(entry.name) || isHardBlocked(childRel, true) || isExcluded(childRel)) continue;
        walk(safePath, childRel);
        continue;
      }
      if (!stat.isFile() || isHardBlocked(childRel, false) || isExcluded(childRel)) continue;
      if (includeRegexes.some((re) => re.test(childRel))) collected.push({ relPath: childRel, safePath });
    }
  };

  walk(canonicalRoot, "");
  return collected.sort((a, b) => cmpLex(a.relPath, b.relPath));
}

function selectWinningBudgetRule(relPosix: string, rules: readonly BudgetRule[]): BudgetRule | null {
  let winner: BudgetRule | null = null;
  let winnerSpec = -1;
  for (const rule of rules) {
    if (!compileGlob(rule.glob).test(relPosix)) continue;
    const spec = globSpecificity(rule.glob);
    if (spec >= winnerSpec) { winner = rule; winnerSpec = spec; }
  }
  return winner;
}

function evaluateBudget(
  node: SkeletonNode,
  rule: BudgetRule | null,
): { budget: NodeBudget | null; exceededDetail: string | null } {
  if (!rule) return { budget: null, exceededDetail: null };
  const limits = {
    ...(rule.max_bytes_lf !== undefined ? { max_bytes_lf: rule.max_bytes_lf } : {}),
    ...(rule.max_bytes_crlf !== undefined ? { max_bytes_crlf: rule.max_bytes_crlf } : {}),
    ...(rule.max_lines !== undefined ? { max_lines: rule.max_lines } : {}),
    ...(rule.max_tokens !== undefined ? { max_tokens: rule.max_tokens } : {}),
  };
  if (rule.budget_exempt === true) {
    return { budget: { ...limits, utilization_pct: 0, status: "ok", exempt: true }, exceededDetail: null };
  }

  const checks: [string, number, number][] = [];
  if (rule.max_bytes_lf !== undefined) checks.push(["bytes_lf", node.bytes_lf, rule.max_bytes_lf]);
  if (rule.max_bytes_crlf !== undefined) checks.push(["bytes_crlf", node.bytes_crlf, rule.max_bytes_crlf]);
  if (rule.max_lines !== undefined) checks.push(["lines", node.lines, rule.max_lines]);
  if (rule.max_tokens !== undefined) checks.push(["estimated_tokens", node.estimated_tokens, rule.max_tokens]);

  let maxRatio = 0;
  const breached: string[] = [];
  for (const [label, actual, limit] of checks) {
    const ratio = actual / limit;
    if (ratio > maxRatio) maxRatio = ratio;
    if (actual > limit) breached.push(`${label} ${actual} > ${limit}`);
  }
  const status: NodeBudget["status"] = maxRatio > 1 ? "exceeded" : maxRatio >= 0.85 ? "warning" : "ok";
  return {
    budget: { ...limits, utilization_pct: Math.round(maxRatio * 1000) / 10, status, exempt: false },
    exceededDetail: breached.length > 0 ? breached.join(", ") : null,
  };
}

/**
 * Executes Stage 1 deterministic collection, reference extraction, graph checks,
 * and adaptive soft-ceiling corpus packing (Spec 001 Sections 3.4, 5 & 6).
 */
export function collectRepository(options: CollectOptions): CollectResult {
  const canonicalRoot = fs.realpathSync(path.resolve(options.repoRoot));
  const resolvedProfilePath = options.profilePath
    ? path.resolve(options.profilePath)
    : path.join(canonicalRoot, DEFAULT_PROFILE_FILENAME);

  if (!fs.existsSync(resolvedProfilePath)) {
    throw new ProfileLoadError(
      `Profile not found at '${resolvedProfilePath}'. Run 'cog-audit discover --repo "${canonicalRoot}"' first to inspect the repository and create a ${DEFAULT_PROFILE_FILENAME} profile.`,
    );
  }
  const loaded = loadProfile(resolvedProfilePath);
  if (!loaded.profile || loaded.diagnostics.length > 0) {
    throw new ProfileLoadError(
      `Invalid profile '${resolvedProfilePath}' (${loaded.diagnostics.length} validation error(s)).`,
      loaded.diagnostics,
    );
  }
  const profile = loaded.profile;
  const singlePassMaxTokens =
    options.singlePassMaxTokens ??
    profile.single_pass_max_tokens ??
    DEFAULT_SINGLE_PASS_MAX_TOKENS;
  if (!Number.isSafeInteger(singlePassMaxTokens) || singlePassMaxTokens < MIN_SINGLE_PASS_MAX_TOKENS) {
    throw new Error(
      `[INVALID_ARGUMENT] single_pass_max_tokens must be a safe integer >= ${MIN_SINGLE_PASS_MAX_TOKENS}, received '${String(singlePassMaxTokens)}'.`,
    );
  }
  const reportLang = options.reportLang ?? profile.report_lang ?? DEFAULT_REPORT_LANG;
  const outDir = resolveOutputDir(profile.output_dir, profile.profile_name, options.outDir);

  const ignoreEngine = new IgnoreEngine();
  const files = collectIncludedFiles(canonicalRoot, profile, ignoreEngine);
  const excludeRegexes = (profile.exclude ?? []).map(compileScopeGlob);
  const isExcludedPath = (rel: string, isDir = false): boolean =>
    excludeRegexes.some((re) => re.test(rel)) || ignoreEngine.isIgnored(rel, isDir);
  const usedIds = new Set<string>();
  const records: InternalFileRecord[] = [];
  const skeletonNodesByPath = new Map<string, string>();
  const headingSlugsByPath = new Map<string, Set<string>>();
  const anchorPatterns = profile.anchors ?? [];
  const readOnlyPatterns = profile.read_only ?? [];
  const budgetRules = profile.budgets ?? [];
  const rawFindings: Omit<DeterministicFinding, "id">[] = [];

  for (const file of files) {
    const rawBuf = fs.readFileSync(file.safePath);
    const sha256 = createHash("sha256").update(rawBuf).digest("hex");
    const lfContent = rawBuf.toString("utf8").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const bytesLf = Buffer.byteLength(lfContent, "utf8");
    const bytesCrlf = Buffer.byteLength(lfContent.replace(/\n/g, "\r\n"), "utf8");
    const lines = countLinesLf(lfContent);
    const type = resolveNodeType(file.relPath, profile);
    const node: SkeletonNode = {
      id: makeNodeId(type, file.relPath, usedIds),
      type,
      label: path.posix.basename(file.relPath),
      path: file.relPath,
      is_anchor: anchorPatterns.some((p) => matchesPatternOrExact(file.relPath, p)),
      read_only: readOnlyPatterns.some((p) => matchesPatternOrExact(file.relPath, p)),
      sha256,
      bytes_lf: bytesLf,
      bytes_crlf: bytesCrlf,
      lines,
      estimated_tokens: Math.ceil(bytesLf / 4),
      context_groups: [],
      budget: null,
    };

    const { budget, exceededDetail } = evaluateBudget(node, selectWinningBudgetRule(file.relPath, budgetRules));
    node.budget = budget;
    if (exceededDetail) {
      rawFindings.push({
        source: "deterministic",
        category: "budget_exceeded",
        severity: "high",
        topic_key: makeTopicKey("budget_exceeded", file.relPath),
        title: `Budget exceeded for ${file.relPath}`,
        summary: `File '${file.relPath}' exceeded configured budget thresholds (${exceededDetail}).`,
        node_ids: [node.id],
        evidence: [{ path: file.relPath, line_start: 1, line_end: Math.max(1, node.lines), quote: firstNonEmptyLine(lfContent), grounding_status: "verified" }],
        recommendation: `Trim or split '${file.relPath}' to stay within its configured budget ceiling.`,
      });
    }

    skeletonNodesByPath.set(file.relPath, node.id);
    if (MARKDOWN_EXT_RE.test(file.relPath)) headingSlugsByPath.set(file.relPath, extractHeadingSlugs(lfContent));
    records.push({ node, lfContent, coLoadedGroups: [] });
  }

  const contextGroups: SkeletonContextGroup[] = (profile.context_groups ?? []).map((group) => {
    const members = records.filter((r) => group.files.some((pat) => matchesPatternOrExact(r.node.path, pat)));
    let totalBytesCrlf = 0;
    let totalEstimatedTokens = 0;
    for (const rec of members) {
      if (!rec.node.context_groups.includes(group.name)) rec.node.context_groups.push(group.name);
      if (group.mode === "co_loaded" && !rec.coLoadedGroups.includes(group.name)) rec.coLoadedGroups.push(group.name);
      totalBytesCrlf += rec.node.bytes_crlf;
      totalEstimatedTokens += rec.node.estimated_tokens;
    }
    return {
      name: group.name,
      mode: group.mode,
      anchor_inheritance: group.anchor_inheritance ?? "unknown",
      node_ids: members.map((m) => m.node.id),
      total_bytes_crlf: totalBytesCrlf,
      total_estimated_tokens: totalEstimatedTokens,
    };
  });

  const topLevelDirs = collectTopLevelDirs(canonicalRoot);
  const structuralEdges: StructuralEdge[] = [];
  const edgeKeys = new Set<string>();
  for (const rec of records) {
    if (!MARKDOWN_EXT_RE.test(rec.node.path)) continue;
    const extracted = extractReferences({
      sourceNodeId: rec.node.id,
      sourcePath: rec.node.path,
      sourceReadOnly: rec.node.read_only,
      content: rec.lfContent,
      repoRoot: canonicalRoot,
      skeletonNodesByPath,
      headingSlugsByPath,
      topLevelDirs,
      excludePatterns: profile.exclude,
      ignoreBrokenRefs: profile.ignore_broken_refs,
      isExcludedPath,
    });
    for (const edge of extracted.edges) {
      const key = `${edge.source}|${edge.target}|${edge.relation}`;
      if (!edgeKeys.has(key)) { edgeKeys.add(key); structuralEdges.push(edge); }
    }
    rawFindings.push(...extracted.findings);
  }

  const nodes = records.map((r) => r.node);
  const anchorIds = nodes.filter((n) => n.is_anchor).map((n) => n.id);
  rawFindings.push(...findOrphanNodes(nodes, anchorIds, structuralEdges));
  rawFindings.push(...findForbiddenPatterns(records, profile));

  rawFindings.sort((a, b) =>
    cmpLex(a.category, b.category) ||
    cmpLex(a.evidence[0]?.path ?? "", b.evidence[0]?.path ?? "") ||
    (a.evidence[0]?.line_start ?? 0) - (b.evidence[0]?.line_start ?? 0) ||
    cmpLex(a.topic_key, b.topic_key),
  );
  const idWidth = Math.max(3, String(rawFindings.length).length);
  const deterministicFindings: DeterministicFinding[] = rawFindings.map((f, i) => ({
    id: `D-${String(i + 1).padStart(idWidth, "0")}`,
    ...f,
  }));

  const packables: PackableNode[] = records.map((r) => ({
    id: r.node.id,
    path: r.node.path,
    is_anchor: r.node.is_anchor,
    read_only: r.node.read_only,
    co_loaded_groups: r.coLoadedGroups,
    lf_content: r.lfContent,
  }));
  const { chunks, filesWritten } = packCorpus(packables, { outDir, packing: profile.corpus_packing });

  const gitMeta = getGitMetadata(canonicalRoot);
  const totalEstimatedTokens = nodes.reduce((s, n) => s + n.estimated_tokens, 0);
  const skeleton: Skeleton = {
    schema_version: 1,
    meta: {
      generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      cog_audit_version: getCliVersion(),
      profile_name: profile.profile_name,
      repo_name: readRepoName(canonicalRoot),
      display_name: profile.display_name ? profile.display_name.trim() : null,
      report_lang: reportLang,
      repo_root: canonicalRoot,
      commit_ref: gitMeta.commit_ref,
      branch: gitMeta.branch,
      commit_subject: gitMeta.commit_subject,
      git_tag: gitMeta.git_tag,
      total_files: nodes.length,
      total_bytes_lf: nodes.reduce((s, n) => s + n.bytes_lf, 0),
      total_bytes_crlf: nodes.reduce((s, n) => s + n.bytes_crlf, 0),
      total_lines: nodes.reduce((s, n) => s + n.lines, 0),
      total_estimated_tokens: totalEstimatedTokens,
      single_pass_max_tokens: singlePassMaxTokens,
      recommended_regime: resolveRecommendedRegime(totalEstimatedTokens, singlePassMaxTokens),
    },
    anchors: anchorIds,
    context_groups: contextGroups,
    nodes,
    structural_edges: structuralEdges,
    deterministic_findings: deterministicFindings,
    chunks,
  };

  fs.mkdirSync(outDir, { recursive: true });
  const skeletonPath = path.join(outDir, "skeleton.json");
  const skeletonBriefPath = path.join(outDir, "skeleton-brief.md");
  fs.writeFileSync(skeletonPath, `${JSON.stringify(skeleton, null, 2)}\n`, "utf8");
  fs.writeFileSync(skeletonBriefPath, renderSkeletonBrief(skeleton), "utf8");
  return { skeleton, skeletonPath, skeletonBriefPath, chunkPaths: filesWritten };
}
