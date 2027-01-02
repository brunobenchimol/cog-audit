import { createHash } from "node:crypto";
import { partitionLikelyOngoing, type LikelyOngoingMatch } from "./diff_matching.ts";
import type { AuditScope, BundleEdge, BundleFinding, BundleNode, BundlePayload } from "./grounding.ts";
import type { Severity } from "./schema_profile.ts";

export type { LikelyOngoingMatch } from "./diff_matching.ts";

/**
 * Deterministic finding fingerprint & snapshot diff engine (Stage 3b).
 * Source of truth: .agents/spec/001-core-pipeline-and-schemas.md (Section 8).
 */

export class PayloadExtractionError extends Error {
  public readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PayloadExtractionError";
    this.code = code;
  }
}

export interface DiffFindingSummary {
  fingerprint: string;
  id: string;
  source: "deterministic" | "cognitive";
  category: string;
  severity: Severity;
  topic_key: string;
  title: string;
  node_ids: string[];
}

export interface DiffPersistentFinding extends DiffFindingSummary {
  severity_changed: boolean;
  previous_severity: Severity;
}

export interface DiffNodeSummary {
  id: string;
  type: string;
  virtual: boolean;
  label: string;
  path: string | null;
}

export interface DiffNodeMetricDelta {
  id: string;
  path: string;
  delta_bytes_crlf: number;
  delta_lines: number;
  delta_tokens: number;
}

export interface DiffEdgeSummary {
  origin: "structural" | "semantic";
  source: string;
  target: string;
  relation: string;
  severity: Severity | null;
}

export interface SnapshotDiff {
  baseline_meta: {
    profile_name: string;
    cog_audit_version: string | null;
    commit_ref: string | null;
    branch: string | null;
    commit_subject?: string | null;
    git_tag?: string | null;
    generated_at: string;
    audit_scope: AuditScope | null;
  };
  resolved: DiffFindingSummary[];
  new: DiffFindingSummary[];
  persistent: DiffPersistentFinding[];
  likely_ongoing?: LikelyOngoingMatch[];
  nodes_added: DiffNodeSummary[];
  nodes_removed: DiffNodeSummary[];
  node_metric_deltas: DiffNodeMetricDelta[];
  edges_added: DiffEdgeSummary[];
  edges_removed: DiffEdgeSummary[];
}

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
const ID_ATTR_RE = /\bid\s*=\s*["']cog-audit-data["']/i;
const TYPE_ATTR_RE = /\btype\s*=\s*["']application\/json["']/i;

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Computes a stable 16-hex-char fingerprint independent of LLM finding IDs
 * and line coordinates.
 */
export function computeFindingFingerprint(
  source: "deterministic" | "cognitive",
  category: string,
  nodeIds: readonly string[],
  topicKey: string,
): string {
  const sortedUniqueNodes = [...new Set(nodeIds)].sort().join(",");
  const canonicalInput = `${source}|${category}|${sortedUniqueNodes}|${topicKey.toLowerCase().trim()}`;
  return createHash("sha256").update(canonicalInput, "utf8").digest("hex").slice(0, 16);
}

/**
 * Extracts and validates the embedded `BundlePayload` from a previously
 * generated `cog-audit.html` snapshot.
 */
export function extractPayloadFromHtml(htmlContent: string): BundlePayload {
  SCRIPT_TAG_RE.lastIndex = 0;
  let rawJson: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_TAG_RE.exec(htmlContent)) !== null) {
    const attrs = match[1] ?? "";
    if (ID_ATTR_RE.test(attrs) && TYPE_ATTR_RE.test(attrs)) {
      rawJson = match[2] ?? "";
      break;
    }
  }

  if (rawJson === null) {
    throw new PayloadExtractionError(
      "MISSING_PAYLOAD_SCRIPT",
      "HTML snapshot is missing <script id=\"cog-audit-data\" type=\"application/json\">.",
    );
  }

  const trimmed = rawJson.trim();
  if (!trimmed) {
    throw new PayloadExtractionError(
      "EMPTY_PAYLOAD_SCRIPT",
      "Embedded cog-audit-data script tag is empty.",
    );
  }

  let parsed: unknown;
  try {
    // JSON.parse natively decodes \u003c / \u003e (including --\u003e) safely
    // without corrupting literal escaped backslashes like \\u003c.
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Malformed JSON.";
    throw new PayloadExtractionError(
      "INVALID_PAYLOAD_JSON",
      `Failed to parse embedded cog-audit-data JSON: ${detail}`,
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PayloadExtractionError(
      "INVALID_PAYLOAD_SHAPE",
      "Embedded cog-audit-data payload must be a JSON object.",
    );
  }

  const record = parsed as Record<string, unknown>;
  if (record.schema_version !== 1) {
    throw new PayloadExtractionError(
      "UNSUPPORTED_SCHEMA_VERSION",
      `Unsupported cog-audit-data schema_version: expected 1, received '${String(record.schema_version)}'.`,
    );
  }

  if (
    typeof record.meta !== "object" ||
    record.meta === null ||
    !Array.isArray(record.nodes) ||
    !Array.isArray(record.edges) ||
    !Array.isArray(record.findings)
  ) {
    throw new PayloadExtractionError(
      "INVALID_PAYLOAD_SHAPE",
      "Embedded cog-audit-data payload is missing required fields (meta, nodes, edges, findings).",
    );
  }

  return parsed as BundlePayload;
}

function toFindingSummary(f: BundleFinding): DiffFindingSummary {
  return {
    fingerprint: f.fingerprint,
    id: f.id,
    source: f.source,
    category: f.category,
    severity: f.severity,
    topic_key: f.topic_key,
    title: f.title,
    node_ids: [...f.node_ids],
  };
}

function toNodeSummary(n: BundleNode): DiffNodeSummary {
  return {
    id: n.id,
    type: n.type,
    virtual: n.virtual,
    label: n.label,
    path: n.path,
  };
}

function edgeKey(e: BundleEdge): string {
  return `${e.origin}|${e.source}|${e.relation}|${e.target}`;
}

function toEdgeSummary(e: BundleEdge): DiffEdgeSummary {
  return {
    origin: e.origin,
    source: e.source,
    target: e.target,
    relation: e.relation,
    severity: e.severity,
  };
}

/**
 * Computes a deterministic diff between two `BundlePayload` snapshots using
 * finding fingerprints, concrete node metrics, and origin-qualified edge keys.
 */
export function computeSnapshotDiff(
  prevPayload: BundlePayload,
  currPayload: BundlePayload,
): SnapshotDiff {
  const prevFindings = new Map<string, BundleFinding>();
  for (const f of prevPayload.findings) prevFindings.set(f.fingerprint, f);

  const currFindings = new Map<string, BundleFinding>();
  for (const f of currPayload.findings) currFindings.set(f.fingerprint, f);

  const resolved: DiffFindingSummary[] = [];
  const added: DiffFindingSummary[] = [];
  const persistent: DiffPersistentFinding[] = [];

  for (const [fp, prevF] of prevFindings.entries()) {
    const currF = currFindings.get(fp);
    if (!currF) {
      resolved.push(toFindingSummary(prevF));
    } else {
      persistent.push({
        ...toFindingSummary(currF),
        severity_changed: prevF.severity !== currF.severity,
        previous_severity: prevF.severity,
      });
    }
  }
  for (const [fp, currF] of currFindings.entries()) {
    if (!prevFindings.has(fp)) {
      added.push(toFindingSummary(currF));
    }
  }

  const partitioned = partitionLikelyOngoing(resolved, added);
  persistent.sort((a, b) => cmpLex(a.fingerprint, b.fingerprint));

  const prevNodes = new Map<string, BundleNode>();
  for (const n of prevPayload.nodes) prevNodes.set(n.id, n);

  const currNodes = new Map<string, BundleNode>();
  for (const n of currPayload.nodes) currNodes.set(n.id, n);

  const nodesAdded: DiffNodeSummary[] = [];
  const nodesRemoved: DiffNodeSummary[] = [];
  const nodeMetricDeltas: DiffNodeMetricDelta[] = [];

  for (const [id, prevN] of prevNodes.entries()) {
    const currN = currNodes.get(id);
    if (!currN) {
      nodesRemoved.push(toNodeSummary(prevN));
      continue;
    }
    if (!prevN.virtual && !currN.virtual) {
      const deltaBytesCrlf = (currN.bytes_crlf ?? 0) - (prevN.bytes_crlf ?? 0);
      const deltaLines = (currN.lines ?? 0) - (prevN.lines ?? 0);
      const deltaTokens = (currN.estimated_tokens ?? 0) - (prevN.estimated_tokens ?? 0);
      if (deltaBytesCrlf !== 0 || deltaLines !== 0 || deltaTokens !== 0) {
        nodeMetricDeltas.push({
          id: currN.id,
          path: currN.path ?? prevN.path ?? currN.id,
          delta_bytes_crlf: deltaBytesCrlf,
          delta_lines: deltaLines,
          delta_tokens: deltaTokens,
        });
      }
    }
  }
  for (const [id, currN] of currNodes.entries()) {
    if (!prevNodes.has(id)) {
      nodesAdded.push(toNodeSummary(currN));
    }
  }

  nodesAdded.sort((a, b) => cmpLex(a.id, b.id));
  nodesRemoved.sort((a, b) => cmpLex(a.id, b.id));
  nodeMetricDeltas.sort((a, b) => cmpLex(a.id, b.id));

  const prevEdges = new Map<string, BundleEdge>();
  for (const e of prevPayload.edges) prevEdges.set(edgeKey(e), e);

  const currEdges = new Map<string, BundleEdge>();
  for (const e of currPayload.edges) currEdges.set(edgeKey(e), e);

  const edgesAdded: DiffEdgeSummary[] = [];
  const edgesRemoved: DiffEdgeSummary[] = [];

  for (const [k, prevE] of prevEdges.entries()) {
    if (!currEdges.has(k)) edgesRemoved.push(toEdgeSummary(prevE));
  }
  for (const [k, currE] of currEdges.entries()) {
    if (!prevEdges.has(k)) edgesAdded.push(toEdgeSummary(currE));
  }

  edgesAdded.sort((a, b) => cmpLex(`${a.origin}|${a.source}|${a.relation}|${a.target}`, `${b.origin}|${b.source}|${b.relation}|${b.target}`));
  edgesRemoved.sort((a, b) => cmpLex(`${a.origin}|${a.source}|${a.relation}|${a.target}`, `${b.origin}|${b.source}|${b.relation}|${b.target}`));

  return {
    baseline_meta: {
      profile_name: prevPayload.meta.profile_name,
      cog_audit_version: prevPayload.meta.cog_audit_version ?? null,
      commit_ref: prevPayload.meta.commit_ref,
      branch: prevPayload.meta.branch,
      commit_subject: prevPayload.meta.commit_subject ?? null,
      git_tag: prevPayload.meta.git_tag ?? null,
      generated_at: prevPayload.meta.generated_at,
      audit_scope: prevPayload.meta.audit_scope ?? null,
    },
    resolved: partitioned.resolved,
    new: partitioned.new,
    persistent,
    likely_ongoing: partitioned.likely_ongoing,
    nodes_added: nodesAdded,
    nodes_removed: nodesRemoved,
    node_metric_deltas: nodeMetricDeltas,
    edges_added: edgesAdded,
    edges_removed: edgesRemoved,
  };
}
