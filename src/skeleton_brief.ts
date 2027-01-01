import type { Skeleton } from "./collector.ts";
import { DEFAULT_SINGLE_PASS_MAX_TOKENS, resolveRecommendedRegime } from "./config.ts";

/**
 * Deterministic Stage 1 context-diet briefing renderer (`skeleton-brief.md`).
 * Source of truth: .agents/spec/005-scale-map-reduce-and-zero-binary-edition.md (Section 2.2).
 * Hard exclusion: never dumps raw `structural_edges` JSON arrays.
 */

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sanitizeCell(raw: string): string {
  return raw.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
}

function formatOptional(value: string | null | undefined): string {
  const cleaned = typeof value === "string" ? value.trim() : "";
  return cleaned.length > 0 ? sanitizeCell(cleaned) : "none";
}

function parseChunkIndex(chunkFile: string): number {
  const match = /corpus-(\d+)\.txt$/i.exec(chunkFile);
  return match?.[1] ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

/**
 * Renders a compact, deterministic Markdown briefing (`skeleton-brief.md`)
 * following the exact 5-section order required by Spec 005 Section 2.2.
 */
export function renderSkeletonBrief(skeleton: Skeleton): string {
  const meta = skeleton.meta;
  const displayName =
    meta.display_name && meta.display_name.trim().length > 0
      ? meta.display_name.trim()
      : meta.repo_name && meta.repo_name.trim().length > 0
        ? meta.repo_name.trim()
        : meta.profile_name;

  const singlePassMaxTokens = meta.single_pass_max_tokens ?? DEFAULT_SINGLE_PASS_MAX_TOKENS;
  const recommendedRegime =
    meta.recommended_regime ??
    resolveRecommendedRegime(meta.total_estimated_tokens, singlePassMaxTokens);

  const nodeById = new Map(skeleton.nodes.map((n) => [n.id, n]));
  const nodeChunks = new Map<string, { file: string; index: number }[]>();

  for (const chunk of skeleton.chunks) {
    const idx = parseChunkIndex(chunk.file);
    const seenInChunk = new Set<string>();
    for (const entry of chunk.entries) {
      if (seenInChunk.has(entry.node_id)) continue;
      seenInChunk.add(entry.node_id);
      const list = nodeChunks.get(entry.node_id) ?? [];
      list.push({ file: chunk.file, index: idx });
      nodeChunks.set(entry.node_id, list);
    }
  }

  for (const list of nodeChunks.values()) {
    list.sort((a, b) => a.index - b.index || cmpLex(a.file, b.file));
  }

  const lines: string[] = [];

  // Section 1: Header & Regime Summary
  lines.push(`# Skeleton Brief — ${sanitizeCell(displayName)}`);
  lines.push("");
  lines.push("## 1. Header & Regime Summary");
  lines.push("");
  lines.push(`- **Repository:** ${sanitizeCell(displayName)}`);
  lines.push(`- **Profile:** ${sanitizeCell(meta.profile_name)}`);
  lines.push(`- **Engine Version:** ${sanitizeCell(meta.cog_audit_version)}`);
  lines.push(`- **Git Tag:** ${formatOptional(meta.git_tag)}`);
  lines.push(`- **Branch:** ${formatOptional(meta.branch)}`);
  lines.push(`- **Commit:** ${formatOptional(meta.commit_ref)}`);
  lines.push(`- **Commit Subject:** ${formatOptional(meta.commit_subject)}`);
  lines.push(`- **Total Nodes:** ${skeleton.nodes.length}`);
  lines.push(`- **Total Chunks:** ${skeleton.chunks.length}`);
  lines.push(`- **Estimated Tokens:** ${meta.total_estimated_tokens}`);
  lines.push(`- **Single-Pass Max Tokens:** ${singlePassMaxTokens}`);
  lines.push(`- **Recommended Regime:** \`${recommendedRegime}\``);
  lines.push("");
  lines.push("> Note: Operators may override the execution regime conversationally at Pass 2 (e.g., requesting `map_reduce` on tight compaction windows or `single_pass` when desired).");
  lines.push("");

  // Section 2: Context Groups
  lines.push("## 2. Context Groups");
  lines.push("");
  if (skeleton.context_groups.length === 0) {
    lines.push("None.");
  } else {
    for (const group of skeleton.context_groups) {
      const inheritance = group.anchor_inheritance ?? "unknown";
      const paths = group.node_ids
        .map((id) => nodeById.get(id)?.path ?? id)
        .sort(cmpLex);
      const pathList = paths.length > 0 ? paths.map((p) => `\`${sanitizeCell(p)}\``).join(", ") : "(none)";
      lines.push(
        `- **\`${sanitizeCell(group.name)}\`** — mode: \`${group.mode}\`, anchor_inheritance: \`${inheritance}\`, members: ${paths.length} (${pathList})`,
      );
    }
  }
  lines.push("");

  // Section 3: Node Inventory Table (sorted by chunk ascending, then path ascending)
  lines.push("## 3. Node Inventory Table");
  lines.push("");
  lines.push("| node_id | path | type | anchor | ro | bytes | tokens | chunk |");
  lines.push("| --- | --- | --- | --- | --- | ---: | ---: | --- |");

  const sortedNodes = [...skeleton.nodes].sort((a, b) => {
    const aFirst = nodeChunks.get(a.id)?.[0]?.index ?? Number.MAX_SAFE_INTEGER;
    const bFirst = nodeChunks.get(b.id)?.[0]?.index ?? Number.MAX_SAFE_INTEGER;
    if (aFirst !== bFirst) return aFirst - bFirst;
    return cmpLex(a.path, b.path);
  });

  for (const node of sortedNodes) {
    const assigned = nodeChunks.get(node.id);
    const chunkLabel =
      assigned && assigned.length > 0
        ? assigned.map((c) => c.file).join(", ")
        : "-";
    lines.push(
      `| \`${sanitizeCell(node.id)}\` | \`${sanitizeCell(node.path)}\` | ${node.type} | ${node.is_anchor ? "yes" : "no"} | ${node.read_only ? "yes" : "no"} | ${node.bytes_crlf} | ${node.estimated_tokens} | ${sanitizeCell(chunkLabel)} |`,
    );
  }
  lines.push("");

  // Section 4: Deterministic Findings Summary
  lines.push("## 4. Deterministic Findings Summary");
  lines.push("");
  if (skeleton.deterministic_findings.length === 0) {
    lines.push("None.");
  } else {
    for (const finding of skeleton.deterministic_findings) {
      const nodeList = finding.node_ids.length > 0 ? finding.node_ids.join(", ") : "-";
      lines.push(
        `- \`${sanitizeCell(finding.id)}\` | \`${finding.severity}\` | \`${finding.category}\` | ${sanitizeCell(nodeList)} | ${sanitizeCell(finding.summary)}`,
      );
    }
  }
  lines.push("");

  // Section 5: Topology Summary
  lines.push("## 5. Topology Summary");
  lines.push("");
  const orphanNodeIds = new Set<string>();
  for (const finding of skeleton.deterministic_findings) {
    if (finding.category === "orphan_node") {
      for (const id of finding.node_ids) orphanNodeIds.add(id);
    }
  }
  lines.push(`- **Structural Edge Count:** ${skeleton.structural_edges.length}`);
  lines.push(`- **Anchor Count:** ${skeleton.anchors.length}`);
  lines.push(`- **Orphan Count:** ${orphanNodeIds.size}`);
  lines.push("");
  lines.push("> Full structural edge adjacency remains in `skeleton.json` for Stage 3 `bundle`, Blast Radius computation, and snapshot diffing.");
  lines.push("");

  return lines.join("\n");
}
