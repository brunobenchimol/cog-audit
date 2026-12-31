import { compileGlob, makeTopicKey } from "./glob.ts";
import type { DeterministicFinding, StructuralEdge } from "./ref_extractor.ts";
import type { ProfileConfig } from "./schema_profile.ts";

export interface NodeRefSummary {
  id: string;
  label: string;
  path: string;
  is_anchor: boolean;
  budget: { exempt: boolean } | null;
}

export interface PatternRecord {
  node: NodeRefSummary;
  lfContent: string;
}

/**
 * Finds non-anchor, non-exempt nodes unreachable from configured anchors via BFS.
 */
export function findOrphanNodes(
  nodes: readonly NodeRefSummary[],
  anchorIds: readonly string[],
  edges: readonly StructuralEdge[],
): Omit<DeterministicFinding, "id">[] {
  if (anchorIds.length === 0) return [];
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.source) ?? [];
    list.push(edge.target);
    adjacency.set(edge.source, list);
  }

  const visited = new Set<string>(anchorIds);
  const queue: string[] = [...anchorIds];
  while (queue.length > 0) {
    const current = queue.shift() ?? "";
    for (const next of adjacency.get(current) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }

  const findings: Omit<DeterministicFinding, "id">[] = [];
  for (const node of nodes) {
    if (node.is_anchor || node.budget?.exempt === true || visited.has(node.id)) {
      continue;
    }
    findings.push({
      source: "deterministic",
      category: "orphan_node",
      severity: "low",
      topic_key: makeTopicKey("orphan_node", node.path),
      title: `Orphan node ${node.path}`,
      summary: `Node '${node.id}' (${node.path}) is unreachable from any configured anchor.`,
      node_ids: [node.id],
      evidence: [
        {
          path: node.path,
          line_start: 1,
          line_end: 1,
          quote: node.label,
          grounding_status: "verified",
        },
      ],
      recommendation: `Link '${node.path}' from an anchor-reachable document, declare it as an anchor, or exclude it from the profile.`,
    });
  }
  return findings;
}

/**
 * Detects strongly connected components of size >= 2 using Tarjan's algorithm
 * and reports each distinct dependency cycle once.
 */
export function findDependencyCycles(
  nodesById: ReadonlyMap<string, NodeRefSummary>,
  edges: readonly StructuralEdge[],
): Omit<DeterministicFinding, "id">[] {
  const adjacency = new Map<string, StructuralEdge[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.source) ?? [];
    list.push(edge);
    adjacency.set(edge.source, list);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const strongConnect = (v: string): void => {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    const outs = (adjacency.get(v) ?? []).map((e) => e.target).sort();
    for (const w of outs) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, lowlink.get(w) ?? 0));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v) ?? 0, indices.get(w) ?? 0));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop() ?? "";
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length >= 2) {
        comp.sort();
        sccs.push(comp);
      }
    }
  };

  for (const nodeId of Array.from(nodesById.keys()).sort()) {
    if (!indices.has(nodeId)) strongConnect(nodeId);
  }

  const findings: Omit<DeterministicFinding, "id">[] = [];
  for (const comp of sccs) {
    const compSet = new Set(comp);
    const evidence = comp
      .map((id) => {
        const outEdge = (adjacency.get(id) ?? []).find((e) => compSet.has(e.target));
        const node = nodesById.get(id);
        if (!outEdge || !node) return null;
        return {
          path: node.path,
          line_start: outEdge.source_line,
          line_end: outEdge.source_line,
          quote: outEdge.raw_ref,
          grounding_status: "verified" as const,
        };
      })
      .filter((e): e is NonNullable<typeof e> => e !== null);

    const fallbackNode = nodesById.get(comp[0] ?? "");
    const finalEvidence =
      evidence.length > 0
        ? evidence
        : fallbackNode
          ? [{ path: fallbackNode.path, line_start: 1, line_end: 1, quote: fallbackNode.label, grounding_status: "verified" as const }]
          : [];

    findings.push({
      source: "deterministic",
      category: "dependency_cycle",
      severity: "medium",
      topic_key: makeTopicKey("dependency_cycle", comp.join("_")),
      title: `Dependency cycle across ${comp.length} nodes`,
      summary: `Circular structural dependency detected involving: ${comp.join(" -> ")}.`,
      node_ids: comp,
      evidence: finalEvidence,
      recommendation: "Break the circular reference chain by extracting shared guidance into a single canonical document.",
    });
  }
  return findings;
}

/**
 * Evaluates profile-defined `forbidden_patterns` regexes with exact line citations.
 */
export function findForbiddenPatterns(
  records: readonly PatternRecord[],
  profile: ProfileConfig,
): Omit<DeterministicFinding, "id">[] {
  const findings: Omit<DeterministicFinding, "id">[] = [];
  for (const rule of profile.forbidden_patterns ?? []) {
    const includeRe = compileGlob(rule.glob);
    const excludeRe = rule.exclude_glob ? compileGlob(rule.exclude_glob) : null;
    const regex = new RegExp(rule.regex);
    const severity = rule.severity ?? "medium";

    for (const rec of records) {
      if (!includeRe.test(rec.node.path)) continue;
      if (excludeRe && excludeRe.test(rec.node.path)) continue;
      const lines = rec.lfContent.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (!regex.test(line)) continue;
        const lineNum = i + 1;
        findings.push({
          source: "deterministic",
          category: "forbidden_pattern",
          severity,
          topic_key: makeTopicKey("forbidden", `${rule.id}_${rec.node.path}`),
          title: `Forbidden pattern '${rule.id}' in ${rec.node.path}`,
          summary: rule.message,
          node_ids: [rec.node.id],
          evidence: [
            {
              path: rec.node.path,
              line_start: lineNum,
              line_end: lineNum,
              quote: line.trim().slice(0, 500),
              grounding_status: "verified",
            },
          ],
          recommendation: `Remove or refactor the matched pattern at ${rec.node.path}:${lineNum}.`,
        });
      }
    }
  }
  return findings;
}
