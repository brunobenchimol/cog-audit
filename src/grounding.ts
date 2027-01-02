import * as fs from "node:fs";
import * as path from "node:path";
import type { NodeBudget, Skeleton, SkeletonContextGroup } from "./collector.ts";
import { type ExecutionRegime, resolveRecommendedRegime } from "./config.ts";
import { computeFindingFingerprint, type SnapshotDiff } from "./diff.ts";
import {
  checkEvidencePathSafe,
  verifyEvidenceOnDisk,
  type GroundingStatus,
  type VerifiedEvidence,
} from "./grounding_evidence.ts";
import type { FlowsGroundingSummary, GroundedExecutionFlow } from "./grounding_flows.ts";
import {
  MAX_DELTA_ERRORS,
  validateDelta,
  type DeltaDocument,
  type VirtualNodeType,
} from "./schema_delta.ts";
import type { ConcreteNodeType, Severity, ValidationDiagnostic } from "./schema_profile.ts";

/**
 * Stage 3a hybrid grounding verification, virtual node pruning, metric authority
 * overwrite, and payload merge (Spec 001 Sections 3.6 & 7; Spec 006 §4.3).
 */

export type { GroundingStatus };
export type AuditScope = "full" | "defects_only" | "flows_only";
export type NodeHealth = "critical" | "high" | "medium" | "low" | "ok";

export interface GroundingSummary {
  total_evidences: number;
  verified: number;
  auto_shifted: number;
  unverified: number;
  pruned_virtual_nodes: number;
}

export interface BundleCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  deterministic: number;
  cognitive: number;
}

export interface BundleNode {
  id: string;
  type: ConcreteNodeType | VirtualNodeType;
  virtual: boolean;
  label: string;
  path: string | null;
  description?: string;
  is_anchor: boolean;
  read_only: boolean;
  sha256: string | null;
  bytes_lf: number | null;
  bytes_crlf: number | null;
  lines: number | null;
  estimated_tokens: number | null;
  context_groups: string[];
  budget: NodeBudget | null;
  in_degree: number;
  out_degree: number;
  health: NodeHealth;
}

export interface BundleEdge {
  id: string;
  origin: "structural" | "semantic";
  source: string;
  target: string;
  relation: string;
  severity: Severity | null;
  summary: string;
  source_line: number | null;
}

export type BundleEvidence = VerifiedEvidence;

export interface BundleFinding {
  id: string;
  fingerprint: string;
  source: "deterministic" | "cognitive";
  category: string;
  severity: Severity;
  topic_key: string;
  title: string;
  summary: string;
  node_ids: string[];
  read_only_warning: boolean;
  evidence: BundleEvidence[];
  recommendation: string;
}

export interface BundlePayload {
  schema_version: 1;
  meta: {
    generated_at: string;
    cog_audit_version: string;
    profile_name: string;
    repo_name?: string;
    display_name?: string | null;
    report_lang: string;
    commit_ref: string | null;
    branch: string | null;
    commit_subject?: string | null;
    git_tag?: string | null;
    audit_summary: string;
    total_files: number;
    total_bytes_lf: number;
    total_bytes_crlf: number;
    total_lines: number;
    total_estimated_tokens: number;
    single_pass_max_tokens?: number;
    recommended_regime?: ExecutionRegime;
    audit_scope?: AuditScope;
    counts: BundleCounts;
    grounding_summary: GroundingSummary;
    flows_grounding?: FlowsGroundingSummary | null;
  };
  context_groups: SkeletonContextGroup[];
  nodes: BundleNode[];
  edges: BundleEdge[];
  findings: BundleFinding[];
  execution_flows?: GroundedExecutionFlow[];
  flows_summary?: string | null;
  diff: SnapshotDiff | null;
}

export interface GroundAndMergeOptions {
  repoRoot?: string;
  reportLang?: string;
  generatedAt?: string;
}

export interface GroundAndMergeResult {
  payload?: BundlePayload;
  diagnostics: ValidationDiagnostic[];
}

const HEALTH_RANK: Record<NodeHealth, number> = { ok: 0, low: 1, medium: 2, high: 3, critical: 4 };

function addDiag(diags: ValidationDiagnostic[], code: string, json_path: string, message: string): void {
  if (diags.length < MAX_DELTA_ERRORS) diags.push({ code, json_path, message });
}

function runTier1Checks(skeleton: Skeleton, delta: DeltaDocument, canonicalRepoRoot: string): ValidationDiagnostic[] {
  const diags: ValidationDiagnostic[] = [];
  const concreteNodeIds = new Set(skeleton.nodes.map((n) => n.id));
  const skeletonPaths = new Set(skeleton.nodes.map((n) => n.path));
  const virtualNodeIds = new Set<string>();

  for (let i = 0; i < delta.virtual_nodes.length; i++) {
    const vn = delta.virtual_nodes[i];
    if (!vn) continue;
    if (concreteNodeIds.has(vn.id) || virtualNodeIds.has(vn.id)) {
      addDiag(diags, "DUPLICATE_NODE_ID", `$.virtual_nodes[${i}].id`, `Virtual node ID '${vn.id}' collides with an existing node ID.`);
    } else {
      virtualNodeIds.add(vn.id);
    }
  }

  const knownNodeIds = new Set([...concreteNodeIds, ...virtualNodeIds]);
  for (let i = 0; i < delta.semantic_edges.length; i++) {
    const edge = delta.semantic_edges[i];
    if (!edge) continue;
    if (!knownNodeIds.has(edge.source)) {
      addDiag(diags, "UNKNOWN_NODE_ID", `$.semantic_edges[${i}].source`, `Edge source '${edge.source}' does not exist in skeleton nodes or virtual_nodes.`);
    }
    if (!knownNodeIds.has(edge.target)) {
      addDiag(diags, "UNKNOWN_NODE_ID", `$.semantic_edges[${i}].target`, `Edge target '${edge.target}' does not exist in skeleton nodes or virtual_nodes.`);
    }
  }

  const seenFindingIds = new Set<string>();
  for (let i = 0; i < delta.findings.length; i++) {
    const f = delta.findings[i];
    if (!f) continue;
    if (seenFindingIds.has(f.id)) {
      addDiag(diags, "DUPLICATE_FINDING_ID", `$.findings[${i}].id`, `Duplicate finding ID '${f.id}' in delta.json.`);
    } else {
      seenFindingIds.add(f.id);
    }
    for (let j = 0; j < f.node_ids.length; j++) {
      const nodeId = f.node_ids[j];
      if (nodeId && !knownNodeIds.has(nodeId)) {
        addDiag(diags, "UNKNOWN_NODE_ID", `$.findings[${i}].node_ids[${j}]`, `Referenced node ID '${nodeId}' does not exist in skeleton nodes or virtual_nodes.`);
      }
    }
    for (let j = 0; j < f.evidence.length; j++) {
      const ev = f.evidence[j];
      if (!ev) continue;
      const evPath = `$.findings[${i}].evidence[${j}]`;
      if (ev.line_start < 1 || ev.line_end < 1 || ev.line_start > ev.line_end) {
        addDiag(diags, "INVALID_LINE_RANGE", evPath, `Invalid line range ${ev.line_start}-${ev.line_end}; require 1 <= line_start <= line_end.`);
      }
      const pathError = checkEvidencePathSafe(ev.path, skeletonPaths, canonicalRepoRoot);
      if (pathError) {
        addDiag(diags, "UNKNOWN_EVIDENCE_PATH", `${evPath}.path`, pathError);
      }
    }
  }
  return diags.slice(0, MAX_DELTA_ERRORS);
}

/**
 * Validates `delta` against Schema D and Tier 1 structural rules, performs
 * Tier 2 disk quote verification, prunes orphan virtual nodes, enforces Stage 1
 * metric authority, and builds the complete merged `BundlePayload` (with
 * host-absolute `repo_root` stripped from `payload.meta`).
 */
export function groundAndMerge(skeleton: Skeleton, deltaInput: unknown, options: GroundAndMergeOptions = {}): GroundAndMergeResult {
  const schemaDiags = validateDelta(deltaInput);
  if (schemaDiags.length > 0) return { diagnostics: schemaDiags };
  const delta = deltaInput as DeltaDocument;

  const rawRepoRoot = path.resolve(options.repoRoot ?? skeleton.meta.repo_root);
  let canonicalRepoRoot: string;
  try {
    canonicalRepoRoot = fs.realpathSync(rawRepoRoot);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Directory does not exist.";
    return { diagnostics: [{ code: "REPO_ROOT_ERROR", json_path: "$", message: `Cannot access repository root '${rawRepoRoot}': ${message}` }] };
  }

  const tier1Diags = runTier1Checks(skeleton, delta, canonicalRepoRoot);
  if (tier1Diags.length > 0) return { diagnostics: tier1Diags };

  // Prune orphan virtual nodes referenced by 0 semantic_edges and 0 findings.
  const referencedNodeIds = new Set<string>();
  for (const edge of delta.semantic_edges) {
    referencedNodeIds.add(edge.source);
    referencedNodeIds.add(edge.target);
  }
  for (const f of delta.findings) {
    for (const id of f.node_ids) referencedNodeIds.add(id);
  }
  const keptVirtualNodes = delta.virtual_nodes.filter((vn) => referencedNodeIds.has(vn.id));
  const prunedVirtualNodes = delta.virtual_nodes.length - keptVirtualNodes.length;

  // Stage 1 Metric Authority: concrete nodes come strictly from skeleton.json.
  const nodes: BundleNode[] = [
    ...skeleton.nodes.map((n) => ({
      id: n.id, type: n.type, virtual: false, label: n.label, path: n.path,
      is_anchor: n.is_anchor, read_only: n.read_only, sha256: n.sha256,
      bytes_lf: n.bytes_lf, bytes_crlf: n.bytes_crlf, lines: n.lines,
      estimated_tokens: n.estimated_tokens, context_groups: [...n.context_groups],
      budget: n.budget ? { ...n.budget } : null, in_degree: 0, out_degree: 0, health: "ok" as NodeHealth,
    })),
    ...keptVirtualNodes.map((vn) => ({
      id: vn.id, type: vn.type, virtual: true, label: vn.label, path: null,
      description: vn.description, is_anchor: false, read_only: false, sha256: null,
      bytes_lf: null, bytes_crlf: null, lines: null, estimated_tokens: null,
      context_groups: [], budget: null, in_degree: 0, out_degree: 0, health: "ok" as NodeHealth,
    })),
  ];
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const readOnlyNodeIds = new Set(skeleton.nodes.filter((n) => n.read_only).map((n) => n.id));

  const edgeWidth = Math.max(3, String(skeleton.structural_edges.length + delta.semantic_edges.length).length);
  const edges: BundleEdge[] = [];
  let edgeSeq = 1;
  const nextEdgeId = (): string => `E-${String(edgeSeq++).padStart(edgeWidth, "0")}`;
  for (const se of skeleton.structural_edges) {
    edges.push({ id: nextEdgeId(), origin: "structural", source: se.source, target: se.target, relation: se.relation, severity: null, summary: `Referenced at line ${se.source_line}`, source_line: se.source_line });
  }
  for (const sem of delta.semantic_edges) {
    edges.push({ id: nextEdgeId(), origin: "semantic", source: sem.source, target: sem.target, relation: sem.relation, severity: sem.severity, summary: sem.summary, source_line: null });
  }

  const bumpHealth = (nodeId: string, severity: Severity): void => {
    const node = nodesById.get(nodeId);
    if (node && HEALTH_RANK[severity] > HEALTH_RANK[node.health]) node.health = severity;
  };
  for (const edge of edges) {
    const src = nodesById.get(edge.source);
    const tgt = nodesById.get(edge.target);
    if (src) src.out_degree += 1;
    if (tgt) tgt.in_degree += 1;
    if (edge.origin === "semantic" && edge.severity !== null) {
      bumpHealth(edge.source, edge.severity);
      bumpHealth(edge.target, edge.severity);
    }
  }

  const fileLinesCache = new Map<string, string[] | null>();
  const groundingSummary: GroundingSummary = { total_evidences: 0, verified: 0, auto_shifted: 0, unverified: 0, pruned_virtual_nodes: prunedVirtualNodes };
  const findings: BundleFinding[] = [];

  for (const df of skeleton.deterministic_findings) {
    findings.push({
      id: df.id,
      fingerprint: computeFindingFingerprint("deterministic", df.category, df.node_ids, df.topic_key),
      source: "deterministic", category: df.category, severity: df.severity, topic_key: df.topic_key,
      title: df.title, summary: df.summary, node_ids: [...df.node_ids],
      read_only_warning: df.node_ids.some((id) => readOnlyNodeIds.has(id)),
      evidence: df.evidence.map((ev) => ({ path: ev.path, line_start: ev.line_start, line_end: ev.line_end, quote: ev.quote, grounding_status: "verified", original_lines: null })),
      recommendation: df.recommendation,
    });
  }
  for (const cf of delta.findings) {
    const groundedEvidence = cf.evidence.map((ev) => {
      const checked = verifyEvidenceOnDisk(ev, fileLinesCache, canonicalRepoRoot);
      groundingSummary.total_evidences += 1;
      groundingSummary[checked.grounding_status] += 1;
      return checked;
    });
    findings.push({
      id: cf.id,
      fingerprint: computeFindingFingerprint("cognitive", cf.category, cf.node_ids, cf.topic_key),
      source: "cognitive", category: cf.category, severity: cf.severity, topic_key: cf.topic_key,
      title: cf.title, summary: cf.summary, node_ids: [...cf.node_ids],
      read_only_warning: cf.node_ids.some((id) => readOnlyNodeIds.has(id)),
      evidence: groundedEvidence, recommendation: cf.recommendation,
    });
  }

  const counts: BundleCounts = { critical: 0, high: 0, medium: 0, low: 0, deterministic: 0, cognitive: 0 };
  for (const f of findings) {
    counts[f.severity] += 1;
    counts[f.source] += 1;
    for (const id of f.node_ids) bumpHealth(id, f.severity);
  }

  // Explicitly construct meta WITHOUT host-absolute repo_root (Spec 001 Section 3.6).
  const payload: BundlePayload = {
    schema_version: 1,
    meta: {
      generated_at: options.generatedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      cog_audit_version: skeleton.meta.cog_audit_version,
      profile_name: skeleton.meta.profile_name,
      repo_name: skeleton.meta.repo_name ?? (path.basename(rawRepoRoot) || skeleton.meta.profile_name),
      display_name: skeleton.meta.display_name ?? null,
      report_lang: options.reportLang ?? delta.report_lang ?? skeleton.meta.report_lang,
      commit_ref: skeleton.meta.commit_ref,
      branch: skeleton.meta.branch,
      commit_subject: skeleton.meta.commit_subject ?? null,
      git_tag: skeleton.meta.git_tag ?? null,
      audit_summary: delta.audit_summary,
      total_files: skeleton.meta.total_files,
      total_bytes_lf: skeleton.meta.total_bytes_lf,
      total_bytes_crlf: skeleton.meta.total_bytes_crlf,
      total_lines: skeleton.meta.total_lines,
      total_estimated_tokens: skeleton.meta.total_estimated_tokens,
      ...(skeleton.meta.single_pass_max_tokens !== undefined
        ? { single_pass_max_tokens: skeleton.meta.single_pass_max_tokens }
        : {}),
      ...(skeleton.meta.recommended_regime !== undefined
        ? { recommended_regime: skeleton.meta.recommended_regime }
        : skeleton.meta.single_pass_max_tokens !== undefined
          ? { recommended_regime: resolveRecommendedRegime(skeleton.meta.total_estimated_tokens, skeleton.meta.single_pass_max_tokens) }
          : {}),
      audit_scope: "defects_only",
      counts,
      grounding_summary: groundingSummary,
      flows_grounding: null,
    },
    context_groups: skeleton.context_groups.map((cg) => ({ ...cg, anchor_inheritance: cg.anchor_inheritance ?? "unknown", node_ids: [...cg.node_ids] })),
    nodes,
    edges,
    findings,
    execution_flows: [],
    flows_summary: null,
    diff: null,
  };
  return { payload, diagnostics: [] };
}

export interface FlowsOnlyPayloadInput {
  execution_flows: GroundedExecutionFlow[];
  flows_summary: string;
  flows_grounding: FlowsGroundingSummary;
}

/**
 * Builds a complete `BundlePayload` in `flows_only` scope (zero cognitive
 * findings, all deterministic findings preserved, separate `flows_grounding`,
 * and host-absolute `repo_root` stripped from `payload.meta`).
 */
export function buildFlowsOnlyPayload(
  skeleton: Skeleton,
  flowsResult: FlowsOnlyPayloadInput,
  options: GroundAndMergeOptions = {},
): BundlePayload {
  const rawRepoRoot = path.resolve(options.repoRoot ?? skeleton.meta.repo_root);
  const nodes: BundleNode[] = skeleton.nodes.map((n) => ({
    id: n.id, type: n.type, virtual: false, label: n.label, path: n.path,
    is_anchor: n.is_anchor, read_only: n.read_only, sha256: n.sha256,
    bytes_lf: n.bytes_lf, bytes_crlf: n.bytes_crlf, lines: n.lines,
    estimated_tokens: n.estimated_tokens, context_groups: [...n.context_groups],
    budget: n.budget ? { ...n.budget } : null, in_degree: 0, out_degree: 0, health: "ok" as NodeHealth,
  }));
  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const readOnlyNodeIds = new Set(skeleton.nodes.filter((n) => n.read_only).map((n) => n.id));
  const edgeWidth = Math.max(3, String(skeleton.structural_edges.length).length);
  const edges: BundleEdge[] = skeleton.structural_edges.map((se, idx) => ({
    id: `E-${String(idx + 1).padStart(edgeWidth, "0")}`,
    origin: "structural", source: se.source, target: se.target, relation: se.relation,
    severity: null, summary: `Referenced at line ${se.source_line}`, source_line: se.source_line,
  }));
  for (const edge of edges) {
    const src = nodesById.get(edge.source);
    const tgt = nodesById.get(edge.target);
    if (src) src.out_degree += 1;
    if (tgt) tgt.in_degree += 1;
  }
  const bumpHealth = (nodeId: string, severity: Severity): void => {
    const node = nodesById.get(nodeId);
    if (node && HEALTH_RANK[severity] > HEALTH_RANK[node.health]) node.health = severity;
  };
  const findings: BundleFinding[] = skeleton.deterministic_findings.map((df) => ({
    id: df.id,
    fingerprint: computeFindingFingerprint("deterministic", df.category, df.node_ids, df.topic_key),
    source: "deterministic", category: df.category, severity: df.severity, topic_key: df.topic_key,
    title: df.title, summary: df.summary, node_ids: [...df.node_ids],
    read_only_warning: df.node_ids.some((id) => readOnlyNodeIds.has(id)),
    evidence: df.evidence.map((ev) => ({ path: ev.path, line_start: ev.line_start, line_end: ev.line_end, quote: ev.quote, grounding_status: "verified", original_lines: null })),
    recommendation: df.recommendation,
  }));
  const counts: BundleCounts = { critical: 0, high: 0, medium: 0, low: 0, deterministic: 0, cognitive: 0 };
  for (const f of findings) {
    counts[f.severity] += 1;
    counts[f.source] += 1;
    for (const id of f.node_ids) bumpHealth(id, f.severity);
  }
  return {
    schema_version: 1,
    meta: {
      generated_at: options.generatedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      cog_audit_version: skeleton.meta.cog_audit_version,
      profile_name: skeleton.meta.profile_name,
      repo_name: skeleton.meta.repo_name ?? (path.basename(rawRepoRoot) || skeleton.meta.profile_name),
      display_name: skeleton.meta.display_name ?? null,
      report_lang: options.reportLang ?? skeleton.meta.report_lang,
      commit_ref: skeleton.meta.commit_ref,
      branch: skeleton.meta.branch,
      commit_subject: skeleton.meta.commit_subject ?? null,
      git_tag: skeleton.meta.git_tag ?? null,
      audit_summary: flowsResult.flows_summary || "Flows-only run; cognitive defect audit skipped.",
      total_files: skeleton.meta.total_files,
      total_bytes_lf: skeleton.meta.total_bytes_lf,
      total_bytes_crlf: skeleton.meta.total_bytes_crlf,
      total_lines: skeleton.meta.total_lines,
      total_estimated_tokens: skeleton.meta.total_estimated_tokens,
      ...(skeleton.meta.single_pass_max_tokens !== undefined ? { single_pass_max_tokens: skeleton.meta.single_pass_max_tokens } : {}),
      ...(skeleton.meta.recommended_regime !== undefined
        ? { recommended_regime: skeleton.meta.recommended_regime }
        : skeleton.meta.single_pass_max_tokens !== undefined
          ? { recommended_regime: resolveRecommendedRegime(skeleton.meta.total_estimated_tokens, skeleton.meta.single_pass_max_tokens) }
          : {}),
      audit_scope: "flows_only",
      counts,
      grounding_summary: { total_evidences: 0, verified: 0, auto_shifted: 0, unverified: 0, pruned_virtual_nodes: 0 },
      flows_grounding: { ...flowsResult.flows_grounding },
    },
    context_groups: skeleton.context_groups.map((cg) => ({ ...cg, anchor_inheritance: cg.anchor_inheritance ?? "unknown", node_ids: [...cg.node_ids] })),
    nodes,
    edges,
    findings,
    execution_flows: flowsResult.execution_flows,
    flows_summary: flowsResult.flows_summary,
    diff: null,
  };
}
