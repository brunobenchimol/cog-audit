import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Skeleton } from "../src/collector.ts";
import { groundAndMerge } from "../src/grounding.ts";
import { MAX_DELTA_ERRORS, validateDelta, type DeltaDocument } from "../src/schema_delta.ts";

const tmpDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-m3a-"));
  tmpDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeCanonicalDelta(): DeltaDocument {
  return {
    schema_version: 1,
    report_lang: "en-US",
    audit_summary: "Found 1 high-severity singleton write conflict across worker personas.",
    virtual_nodes: [
      {
        id: "artifact:shared_report_md",
        type: "state_artifact",
        label: "state/report.md",
        description: "Singleton intermediate report written concurrently by two stages.",
      },
    ],
    semantic_edges: [
      {
        source: "persona:worker_a",
        target: "artifact:shared_report_md",
        relation: "writes_conflict",
        severity: "high",
        summary: "Worker A overwrites state/report.md in parallel with Worker B.",
      },
    ],
    findings: [
      {
        id: "F-001",
        category: "write_conflict",
        severity: "high",
        topic_key: "shared_report_md_parallel_overwrite",
        title: "Parallel write conflict on state/report.md",
        summary: "Both workers write directly to state/report.md during parallel fan-out.",
        node_ids: ["persona:worker_a", "persona:worker_b", "artifact:shared_report_md"],
        evidence: [
          {
            path: "core/personas/worker_a.md",
            line_start: 2,
            line_end: 3,
            quote: "Write the consolidated output directly to state/report.md.",
          },
          {
            path: "core/personas/worker_b.md",
            line_start: 2,
            line_end: 2,
            quote: "Persist your findings to state/report.md before returning.",
          },
        ],
        recommendation: "Assign distinct shard output files per worker and merge in a final step.",
      },
    ],
  };
}

function makeSkeleton(repoRoot: string): Skeleton {
  return {
    schema_version: 1,
    meta: {
      generated_at: "2026-12-30T21:05:00Z",
      cog_audit_version: "0.1.0",
      profile_name: "TestRepo",
      report_lang: "en-US",
      repo_root: repoRoot,
      commit_ref: "abc1234",
      branch: "main",
      total_files: 3,
      total_bytes_lf: 300,
      total_bytes_crlf: 315,
      total_lines: 12,
      total_estimated_tokens: 75,
    },
    anchors: ["persona:worker_a"],
    context_groups: [
      {
        name: "disjoint_workers",
        mode: "mutually_exclusive",
        node_ids: ["persona:worker_a", "persona:worker_b"],
        total_bytes_crlf: 210,
        total_estimated_tokens: 50,
      },
    ],
    nodes: [
      {
        id: "persona:worker_a",
        type: "persona",
        label: "worker_a.md",
        path: "core/personas/worker_a.md",
        is_anchor: true,
        read_only: false,
        sha256: "aaaa",
        bytes_lf: 100,
        bytes_crlf: 105,
        lines: 4,
        estimated_tokens: 25,
        context_groups: ["disjoint_workers"],
        budget: null,
      },
      {
        id: "persona:worker_b",
        type: "persona",
        label: "worker_b.md",
        path: "core/personas/worker_b.md",
        is_anchor: false,
        read_only: false,
        sha256: "bbbb",
        bytes_lf: 100,
        bytes_crlf: 105,
        lines: 4,
        estimated_tokens: 25,
        context_groups: ["disjoint_workers"],
        budget: null,
      },
      {
        id: "spec:generated_tool",
        type: "spec",
        label: "tool.md",
        path: "specs/tool.md",
        is_anchor: false,
        read_only: true,
        sha256: "cccc",
        bytes_lf: 100,
        bytes_crlf: 105,
        lines: 4,
        estimated_tokens: 25,
        context_groups: [],
        budget: null,
      },
    ],
    structural_edges: [
      {
        source: "persona:worker_a",
        target: "persona:worker_b",
        relation: "depends_on",
        source_line: 1,
        raw_ref: "core/personas/worker_b.md",
      },
    ],
    deterministic_findings: [
      {
        id: "D-001",
        source: "deterministic",
        category: "broken_link",
        severity: "medium",
        topic_key: "broken_link_specs_tool_md",
        title: "Broken link in specs/tool.md",
        summary: "Reference target does not exist.",
        node_ids: ["spec:generated_tool"],
        evidence: [
          {
            path: "specs/tool.md",
            line_start: 1,
            line_end: 1,
            quote: "# Generated Tool Spec",
            grounding_status: "verified",
          },
        ],
        recommendation: "Fix link in upstream generator source.",
      },
    ],
    chunks: [],
  };
}

describe("validateDelta (Schema D closed schema)", () => {
  test("accepts valid canonical delta.json", () => {
    expect(validateDelta(makeCanonicalDelta())).toEqual([]);
  });

  test("rejects unlisted properties at every nesting level with SCHEMA_VIOLATION and allowed_values", () => {
    const delta = makeCanonicalDelta() as unknown as Record<string, unknown>;
    delta.nodes = [];
    delta.health = "ok";
    (delta.virtual_nodes as Record<string, unknown>[])[0]!.bytes = 120;
    (delta.semantic_edges as Record<string, unknown>[])[0]!.confidence = 0.9;
    const finding = (delta.findings as Record<string, unknown>[])[0]!;
    finding.fingerprint = "0123456789abcdef";
    (finding.evidence as Record<string, unknown>[])[0]!.sha256 = "deadbeef";

    const diags = validateDelta(delta);
    const byPath = new Map(diags.map((d) => [d.json_path, d]));
    for (const p of [
      "$.nodes",
      "$.health",
      "$.virtual_nodes[0].bytes",
      "$.semantic_edges[0].confidence",
      "$.findings[0].fingerprint",
      "$.findings[0].evidence[0].sha256",
    ]) {
      expect(byPath.get(p)?.code).toBe("SCHEMA_VIOLATION");
      expect((byPath.get(p)?.allowed_values?.length ?? 0) > 0).toBe(true);
    }
  });

  test("rejects invalid enums, regex patterns, duplicate node_ids, and line_start > line_end", () => {
    const delta = makeCanonicalDelta() as unknown as Record<string, unknown>;
    delta.report_lang = "english";
    const vn = (delta.virtual_nodes as Record<string, unknown>[])[0]!;
    vn.id = "bad_prefix:one";
    vn.type = "persona";
    const se = (delta.semantic_edges as Record<string, unknown>[])[0]!;
    se.relation = "depends_on";
    se.severity = "blocker";
    const f = (delta.findings as Record<string, unknown>[])[0]!;
    f.id = "F-1";
    f.category = "broken_link";
    f.topic_key = "Bad-Key!";
    f.node_ids = ["persona:worker_a", "persona:worker_a"];
    const ev = (f.evidence as Record<string, unknown>[])[0]!;
    ev.line_start = 10;
    ev.line_end = 5;

    const diags = validateDelta(delta);
    expect(diags.some((d) => d.json_path === "$.report_lang" && d.code === "SCHEMA_VIOLATION")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.virtual_nodes[0].id")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.virtual_nodes[0].type" && d.allowed_values?.includes("gap_virtual"))).toBe(true);
    expect(diags.some((d) => d.json_path === "$.semantic_edges[0].relation" && d.allowed_values?.includes("writes_conflict"))).toBe(true);
    expect(diags.some((d) => d.json_path === "$.semantic_edges[0].severity")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.findings[0].id")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.findings[0].category")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.findings[0].topic_key")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.findings[0].node_ids[1]")).toBe(true);
    expect(diags.some((d) => d.code === "INVALID_LINE_RANGE" && d.json_path === "$.findings[0].evidence[0]")).toBe(true);
  });

  test("caps returned diagnostics to MAX_DELTA_ERRORS (25)", () => {
    const delta = makeCanonicalDelta() as unknown as Record<string, unknown>;
    for (let i = 0; i < 40; i++) {
      delta[`extra_${i}`] = i;
    }
    const diags = validateDelta(delta);
    expect(diags.length).toBe(MAX_DELTA_ERRORS);
  });
});

describe("groundAndMerge (Stage 3a Hybrid Grounding & Merge)", () => {
  test("rejects Tier 1 fatal structural errors", () => {
    const repoRoot = createTempRepo({
      "core/personas/worker_a.md": "# Worker A\nRule line.\n",
      "core/personas/worker_b.md": "# Worker B\nRule line.\n",
      "specs/tool.md": "# Generated Tool Spec\n",
    });
    const skeleton = makeSkeleton(repoRoot);

    // DUPLICATE_NODE_ID (duplicate within virtual_nodes)
    const dupVirtual = makeCanonicalDelta();
    dupVirtual.virtual_nodes.push({ ...dupVirtual.virtual_nodes[0]! });
    expect(groundAndMerge(skeleton, dupVirtual, { repoRoot }).diagnostics.some((d) => d.code === "DUPLICATE_NODE_ID")).toBe(true);

    // UNKNOWN_NODE_ID (edge target + finding node_ids)
    const unknownNode = makeCanonicalDelta();
    unknownNode.semantic_edges[0]!.target = "persona:ghost";
    unknownNode.findings[0]!.node_ids.push("persona:missing");
    const uDiags = groundAndMerge(skeleton, unknownNode, { repoRoot }).diagnostics;
    expect(uDiags.filter((d) => d.code === "UNKNOWN_NODE_ID").length).toBe(2);

    // UNKNOWN_EVIDENCE_PATH (missing from skeleton + traversal attempt)
    const badPath = makeCanonicalDelta();
    badPath.findings[0]!.evidence[0]!.path = "core/personas/unknown.md";
    badPath.findings[0]!.evidence[1]!.path = "../secret.txt";
    const pDiags = groundAndMerge(skeleton, badPath, { repoRoot }).diagnostics;
    expect(pDiags.filter((d) => d.code === "UNKNOWN_EVIDENCE_PATH").length).toBe(2);

    // DUPLICATE_FINDING_ID
    const dupFinding = makeCanonicalDelta();
    dupFinding.findings.push({ ...dupFinding.findings[0]! });
    expect(groundAndMerge(skeleton, dupFinding, { repoRoot }).diagnostics.some((d) => d.code === "DUPLICATE_FINDING_ID")).toBe(true);
  });

  test("verifies Tier 2 disk quotes (verified, auto_shifted, unverified with clamping)", () => {
    const repoRoot = createTempRepo({
      "core/personas/worker_a.md": [
        "# Worker A",
        "Write the consolidated output",
        "directly to   state/report.md.",
        "Done.",
      ].join("\n") + "\n",
      "core/personas/worker_b.md": [
        "# Worker B",
        "Header line.",
        "Intermediate line.",
        "Another line.",
        "Persist your findings to state/report.md before returning.",
        "End.",
      ].join("\n") + "\n",
      "specs/tool.md": "# Generated Tool Spec\nDo not edit manually.\n",
    });
    const skeleton = makeSkeleton(repoRoot);
    const delta = makeCanonicalDelta();
    // Quote 0: multi-line whitespace-normalized match within lines 2-3 -> verified
    // Quote 1: actually on line 5, claimed line 2 -> auto_shifted (original_lines: "2-2")
    // Quote 2: nonexistent quote with out-of-bounds lines -> unverified, clamped to EOF
    delta.findings[0]!.evidence.push({
      path: "specs/tool.md",
      line_start: 50,
      line_end: 60,
      quote: "This sentence does not appear anywhere in the file.",
    });

    const { payload, diagnostics } = groundAndMerge(skeleton, delta, { repoRoot });
    expect(diagnostics).toEqual([]);
    expect(payload).toBeDefined();

    const cog = payload!.findings.find((f) => f.id === "F-001")!;
    expect(cog.evidence[0]?.grounding_status).toBe("verified");
    expect(cog.evidence[0]?.original_lines).toBeNull();

    expect(cog.evidence[1]?.grounding_status).toBe("auto_shifted");
    expect(cog.evidence[1]?.line_start).toBe(5);
    expect(cog.evidence[1]?.line_end).toBe(5);
    expect(cog.evidence[1]?.original_lines).toBe("2-2");

    expect(cog.evidence[2]?.grounding_status).toBe("unverified");
    expect(cog.evidence[2]?.line_start).toBe(2);
    expect(cog.evidence[2]?.line_end).toBe(2);
    expect(cog.evidence[2]?.original_lines).toBeNull();

    expect(payload!.meta.grounding_summary).toEqual({
      total_evidences: 3,
      verified: 1,
      auto_shifted: 1,
      unverified: 1,
      pruned_virtual_nodes: 0,
    });
  });

  test("prunes orphan virtual nodes, sets read_only_warning, preserves metric authority, strips repo_root, and computes node health", () => {
    const repoRoot = createTempRepo({
      "core/personas/worker_a.md": "# Worker A\nWrite the consolidated output directly to state/report.md.\n",
      "core/personas/worker_b.md": "# Worker B\nPersist your findings to state/report.md before returning.\n",
      "specs/tool.md": "# Generated Tool Spec\n",
    });
    const skeleton = makeSkeleton(repoRoot);
    const delta = makeCanonicalDelta();
    delta.virtual_nodes.push({
      id: "gap:orphan_idea",
      type: "gap_virtual",
      label: "Orphan Gap",
      description: "Unreferenced virtual node that must be pruned.",
    });
    delta.semantic_edges.push({
      source: "persona:worker_a",
      target: "spec:generated_tool",
      relation: "contradicts",
      severity: "critical",
      summary: "Worker A contradicts generated tool spec contract.",
    });

    const { payload, diagnostics } = groundAndMerge(skeleton, delta, { repoRoot });
    expect(diagnostics).toEqual([]);
    expect(payload).toBeDefined();

    // Orphan virtual node pruned
    expect(payload!.meta.grounding_summary.pruned_virtual_nodes).toBe(1);
    expect(payload!.nodes.some((n) => n.id === "gap:orphan_idea")).toBe(false);
    expect(payload!.nodes.some((n) => n.id === "artifact:shared_report_md" && n.virtual)).toBe(true);

    // Metric authority preserved from skeleton
    const workerA = payload!.nodes.find((n) => n.id === "persona:worker_a")!;
    expect(workerA.bytes_crlf).toBe(105);
    expect(workerA.lines).toBe(4);
    expect(workerA.sha256).toBe("aaaa");
    expect(workerA.out_degree).toBe(3); // 1 structural + 2 semantic
    expect(workerA.health).toBe("critical"); // critical > high

    const workerB = payload!.nodes.find((n) => n.id === "persona:worker_b")!;
    expect(workerB.in_degree).toBe(1);
    expect(workerB.health).toBe("high");

    // Read-only guardrail propagated to findings referencing read_only node
    const det = payload!.findings.find((f) => f.id === "D-001")!;
    expect(det.read_only_warning).toBe(true);
    expect(det.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    const cog = payload!.findings.find((f) => f.id === "F-001")!;
    expect(cog.read_only_warning).toBe(false);
    expect(cog.fingerprint).toMatch(/^[0-9a-f]{16}$/);

    // host-absolute repo_root stripped from payload.meta
    expect("repo_root" in (payload!.meta as Record<string, unknown>)).toBe(false);
  });
});
