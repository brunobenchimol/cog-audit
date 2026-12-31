import { describe, expect, test } from "bun:test";
import {
  PayloadExtractionError,
  computeFindingFingerprint,
  computeSnapshotDiff,
  extractPayloadFromHtml,
} from "../src/diff.ts";
import type { BundlePayload } from "../src/grounding.ts";

function makePayload(overrides: Partial<BundlePayload> = {}): BundlePayload {
  return {
    schema_version: 1,
    meta: {
      generated_at: "2026-12-30T21:10:00Z",
      cog_audit_version: "0.1.0",
      profile_name: "DemoRepo",
      report_lang: "en-US",
      commit_ref: "1111111",
      branch: "main",
      audit_summary: "Baseline snapshot summary.",
      total_files: 2,
      total_bytes_lf: 200,
      total_bytes_crlf: 210,
      total_lines: 10,
      total_estimated_tokens: 50,
      counts: { critical: 0, high: 1, medium: 1, low: 0, deterministic: 0, cognitive: 2 },
      grounding_summary: {
        total_evidences: 2,
        verified: 2,
        auto_shifted: 0,
        unverified: 0,
        pruned_virtual_nodes: 0,
      },
    },
    context_groups: [],
    nodes: [
      {
        id: "persona:worker_a",
        type: "persona",
        virtual: false,
        label: "worker_a.md",
        path: "core/worker_a.md",
        is_anchor: true,
        read_only: false,
        sha256: "aaa",
        bytes_lf: 100,
        bytes_crlf: 105,
        lines: 5,
        estimated_tokens: 25,
        context_groups: [],
        budget: null,
        in_degree: 0,
        out_degree: 1,
        health: "high",
      },
      {
        id: "persona:worker_b",
        type: "persona",
        virtual: false,
        label: "worker_b.md",
        path: "core/worker_b.md",
        is_anchor: false,
        read_only: false,
        sha256: "bbb",
        bytes_lf: 100,
        bytes_crlf: 105,
        lines: 5,
        estimated_tokens: 25,
        context_groups: [],
        budget: null,
        in_degree: 1,
        out_degree: 0,
        health: "medium",
      },
    ],
    edges: [
      {
        id: "E-001",
        origin: "structural",
        source: "persona:worker_a",
        target: "persona:worker_b",
        relation: "depends_on",
        severity: null,
        summary: "Referenced at line 2",
        source_line: 2,
      },
      {
        id: "E-002",
        origin: "semantic",
        source: "persona:worker_a",
        target: "persona:worker_b",
        relation: "contradicts",
        severity: "high",
        summary: "Conflicting output rule.",
        source_line: null,
      },
    ],
    findings: [],
    diff: null,
    ...overrides,
  };
}

describe("computeFindingFingerprint", () => {
  test("is stable across finding ID renumbering, line shifts, node order, duplicates, and topic_key casing", () => {
    const fp1 = computeFindingFingerprint(
      "cognitive",
      "write_conflict",
      ["persona:worker_b", "persona:worker_a", "persona:worker_a"],
      "Shared_Report_Conflict",
    );
    const fp2 = computeFindingFingerprint(
      "cognitive",
      "write_conflict",
      ["persona:worker_a", "persona:worker_b"],
      "  shared_report_conflict  ",
    );
    expect(fp1).toMatch(/^[0-9a-f]{16}$/);
    expect(fp1).toBe(fp2);

    // Different source or category produces a different fingerprint.
    const fpDet = computeFindingFingerprint(
      "deterministic",
      "write_conflict",
      ["persona:worker_a", "persona:worker_b"],
      "shared_report_conflict",
    );
    expect(fpDet).not.toBe(fp1);
  });
});

describe("extractPayloadFromHtml", () => {
  test("round-trips payload containing </script> and --> sequences safely", () => {
    const payload = makePayload({
      findings: [
        {
          id: "F-001",
          fingerprint: computeFindingFingerprint("cognitive", "drift", ["persona:worker_a"], "tag_escape"),
          source: "cognitive",
          category: "drift",
          severity: "low",
          topic_key: "tag_escape",
          title: "Contains script end tag",
          summary: "Quote includes literal </script> and <!-- comment -->.",
          node_ids: ["persona:worker_a"],
          read_only_warning: false,
          evidence: [
            {
              path: "core/worker_a.md",
              line_start: 1,
              line_end: 1,
              quote: "Literal </script> and <!-- x --> plus \\u003c",
              grounding_status: "verified",
              original_lines: null,
            },
          ],
          recommendation: "Escape embedded HTML sequences safely.",
        },
      ],
    });

    const escapedJson = JSON.stringify(payload)
      .replace(/</g, "\\u003c")
      .replace(/-->/g, "--\\u003e");
    const html = `<!doctype html><html><body><script id="cog-audit-data" type="application/json">${escapedJson}</script></body></html>`;

    const extracted = extractPayloadFromHtml(html);
    expect(extracted.schema_version).toBe(1);
    expect(extracted.findings[0]?.evidence[0]?.quote).toBe(
      "Literal </script> and <!-- x --> plus \\u003c",
    );
  });

  test("throws PayloadExtractionError on missing, corrupt, or unsupported payload", () => {
    expect(() => extractPayloadFromHtml("<html><body>no data</body></html>")).toThrow(PayloadExtractionError);
    expect(() => extractPayloadFromHtml(`<script id="cog-audit-data" type="application/json">{bad json</script>`)).toThrow(PayloadExtractionError);
    expect(() => extractPayloadFromHtml(`<script id="cog-audit-data" type="application/json">{"schema_version":2}</script>`)).toThrow(PayloadExtractionError);
  });
});

describe("computeSnapshotDiff", () => {
  test("classifies resolved, new, persistent (with severity_changed), node deltas, and edge deltas", () => {
    const fpPersistent = computeFindingFingerprint("cognitive", "contradiction", ["persona:worker_a", "persona:worker_b"], "rule_conflict");
    const fpResolved = computeFindingFingerprint("cognitive", "overlap", ["persona:worker_a"], "old_overlap");
    const fpNew = computeFindingFingerprint("cognitive", "drift", ["persona:worker_b"], "new_drift");

    const prev = makePayload({
      findings: [
        {
          id: "F-001",
          fingerprint: fpPersistent,
          source: "cognitive",
          category: "contradiction",
          severity: "medium",
          topic_key: "rule_conflict",
          title: "Rule conflict",
          summary: "Old summary.",
          node_ids: ["persona:worker_a", "persona:worker_b"],
          read_only_warning: false,
          evidence: [{ path: "core/worker_a.md", line_start: 1, line_end: 1, quote: "Rule", grounding_status: "verified", original_lines: null }],
          recommendation: "Resolve conflict.",
        },
        {
          id: "F-002",
          fingerprint: fpResolved,
          source: "cognitive",
          category: "overlap",
          severity: "low",
          topic_key: "old_overlap",
          title: "Resolved overlap",
          summary: "Fixed in current commit.",
          node_ids: ["persona:worker_a"],
          read_only_warning: false,
          evidence: [{ path: "core/worker_a.md", line_start: 2, line_end: 2, quote: "Dup", grounding_status: "verified", original_lines: null }],
          recommendation: "Remove duplication.",
        },
      ],
    });

    const curr = makePayload({
      meta: {
        ...makePayload().meta,
        commit_ref: "2222222",
        generated_at: "2026-12-30T22:00:00Z",
      },
      nodes: [
        {
          ...makePayload().nodes[0]!,
          bytes_lf: 140,
          bytes_crlf: 150,
          lines: 10,
          estimated_tokens: 35,
        },
        {
          id: "persona:worker_c",
          type: "persona",
          virtual: false,
          label: "worker_c.md",
          path: "core/worker_c.md",
          is_anchor: false,
          read_only: false,
          sha256: "ccc",
          bytes_lf: 80,
          bytes_crlf: 84,
          lines: 4,
          estimated_tokens: 20,
          context_groups: [],
          budget: null,
          in_degree: 1,
          out_degree: 0,
          health: "ok",
        },
      ],
      edges: [
        {
          id: "E-001",
          origin: "structural",
          source: "persona:worker_a",
          target: "persona:worker_c",
          relation: "depends_on",
          severity: null,
          summary: "Referenced at line 3",
          source_line: 3,
        },
        {
          id: "E-002",
          origin: "semantic",
          source: "persona:worker_a",
          target: "persona:worker_b",
          relation: "contradicts",
          severity: "high",
          summary: "Conflicting output rule.",
          source_line: null,
        },
      ],
      findings: [
        {
          // Renumbered F-001 -> F-004 and severity escalated medium -> high
          id: "F-004",
          fingerprint: fpPersistent,
          source: "cognitive",
          category: "contradiction",
          severity: "high",
          topic_key: "rule_conflict",
          title: "Rule conflict",
          summary: "Updated summary.",
          node_ids: ["persona:worker_a", "persona:worker_b"],
          read_only_warning: false,
          evidence: [{ path: "core/worker_a.md", line_start: 8, line_end: 9, quote: "Rule", grounding_status: "verified", original_lines: null }],
          recommendation: "Resolve conflict.",
        },
        {
          id: "F-005",
          fingerprint: fpNew,
          source: "cognitive",
          category: "drift",
          severity: "low",
          topic_key: "new_drift",
          title: "New drift finding",
          summary: "Appeared in current commit.",
          node_ids: ["persona:worker_b"],
          read_only_warning: false,
          evidence: [{ path: "core/worker_b.md", line_start: 1, line_end: 1, quote: "Drift", grounding_status: "verified", original_lines: null }],
          recommendation: "Align docs.",
        },
      ],
    });

    const diff = computeSnapshotDiff(prev, curr);
    expect(diff.baseline_meta).toEqual({
      profile_name: "DemoRepo",
      commit_ref: "1111111",
      branch: "main",
      commit_subject: null,
      git_tag: null,
      generated_at: "2026-12-30T21:10:00Z",
    });

    expect(diff.resolved.map((f) => f.fingerprint)).toEqual([fpResolved]);
    expect(diff.resolved[0]?.title).toBe("Resolved overlap");
    expect(diff.new.map((f) => f.fingerprint)).toEqual([fpNew]);
    expect(diff.persistent).toHaveLength(1);
    expect(diff.persistent[0]?.id).toBe("F-004");
    expect(diff.persistent[0]?.severity_changed).toBe(true);
    expect(diff.persistent[0]?.previous_severity).toBe("medium");
    expect(diff.persistent[0]?.severity).toBe("high");

    expect(diff.nodes_added.map((n) => n.id)).toEqual(["persona:worker_c"]);
    expect(diff.nodes_removed.map((n) => n.id)).toEqual(["persona:worker_b"]);
    expect(diff.node_metric_deltas).toEqual([
      {
        id: "persona:worker_a",
        path: "core/worker_a.md",
        delta_bytes_crlf: 45,
        delta_lines: 5,
        delta_tokens: 10,
      },
    ]);

    expect(diff.edges_added.map((e) => `${e.origin}|${e.source}|${e.relation}|${e.target}`)).toEqual([
      "structural|persona:worker_a|depends_on|persona:worker_c",
    ]);
    expect(diff.edges_removed.map((e) => `${e.origin}|${e.source}|${e.relation}|${e.target}`)).toEqual([
      "structural|persona:worker_a|depends_on|persona:worker_b",
    ]);
    expect(diff.likely_ongoing).toEqual([]);
  });
});

function makeFinding(
  id: string,
  source: "deterministic" | "cognitive",
  category: string,
  severity: "critical" | "high" | "medium" | "low",
  topicKey: string,
  nodeIds: string[],
) {
  return {
    id,
    fingerprint: computeFindingFingerprint(source, category, nodeIds, topicKey),
    source,
    category,
    severity,
    topic_key: topicKey,
    title: `Finding ${id}`,
    summary: `Summary for ${id}.`,
    node_ids: nodeIds,
    read_only_warning: false,
    evidence: [
      {
        path: "core/worker_a.md",
        line_start: 1,
        line_end: 1,
        quote: "Sample quote",
        grounding_status: "verified" as const,
        original_lines: null,
      },
    ],
    recommendation: "Adjust the affected rule.",
  };
}

describe("likely_ongoing 1-to-N cognitive matching", () => {
  test("keeps exact fingerprint matches in persistent[] and never in likely_ongoing[]", () => {
    const f = makeFinding("F-001", "cognitive", "drift", "medium", "exact_topic", ["persona:worker_a"]);
    const diff = computeSnapshotDiff(
      makePayload({ findings: [f] }),
      makePayload({ findings: [{ ...f, id: "F-009" }] }),
    );
    expect(diff.persistent).toHaveLength(1);
    expect(diff.likely_ongoing).toEqual([]);
    expect(diff.resolved).toEqual([]);
    expect(diff.new).toEqual([]);
  });

  test("pairs 1-to-1 renamed cognitive findings (Jaccard >= 0.5) and tracks severity_changed", () => {
    const prevF = makeFinding(
      "F-001",
      "cognitive",
      "contradiction",
      "medium",
      "old_conflict_name",
      ["persona:worker_a", "persona:worker_b"],
    );
    const currF = makeFinding(
      "F-003",
      "cognitive",
      "contradiction",
      "high",
      "renamed_conflict_slug",
      ["persona:worker_a", "persona:worker_b", "persona:worker_c"],
    );
    const diff = computeSnapshotDiff(
      makePayload({ findings: [prevF] }),
      makePayload({ findings: [currF] }),
    );
    expect(diff.resolved).toEqual([]);
    expect(diff.new).toEqual([]);
    expect(diff.likely_ongoing).toHaveLength(1);
    expect(diff.likely_ongoing?.[0]).toMatchObject({
      match_kind: "renamed",
      max_jaccard: 0.67,
      severity_changed: true,
    });
    expect(diff.likely_ongoing?.[0]?.previous.id).toBe("F-001");
    expect(diff.likely_ongoing?.[0]?.current.map((c) => c.id)).toEqual(["F-003"]);
  });

  test("pairs 1-to-2 split cognitive findings into a single split entry and removes all claimed cards", () => {
    const prevBroad = makeFinding(
      "F-002",
      "cognitive",
      "quarantine_violation",
      "high",
      "handoff_quarantine_leak",
      ["node:a", "node:b", "node:c"],
    );
    const currPart1 = makeFinding(
      "F-004",
      "cognitive",
      "quarantine_violation",
      "high",
      "worker_ab_issue",
      ["node:a", "node:b"],
    );
    const currPart2 = makeFinding(
      "F-005",
      "cognitive",
      "quarantine_violation",
      "medium",
      "quarantine_stage_c",
      ["node:c"],
    );
    const prev = makePayload({ findings: [prevBroad] });
    const diff = computeSnapshotDiff(prev, makePayload({ findings: [currPart1, currPart2] }));

    expect(diff.resolved).toEqual([]);
    expect(diff.new).toEqual([]);
    expect(diff.likely_ongoing).toHaveLength(1);
    const match = diff.likely_ongoing?.[0]!;
    expect(match.match_kind).toBe("split");
    expect(match.max_jaccard).toBe(0.67);
    expect(match.severity_changed).toBe(true);
    expect(match.current.map((c) => c.id)).toEqual(["F-004", "F-005"]);
    expect(diff.resolved.length + (diff.likely_ongoing?.length ?? 0) + diff.persistent.length).toBe(prev.findings.length);
  });

  test("prevents false positives for unrelated findings sharing only 1 anchor node, stopwords, different category, or deterministic source", () => {
    const prevAnchor = makeFinding("F-001", "cognitive", "drift", "low", "alpha_rule_spec", ["architecture_rule:agents", "persona:x"]);
    const currAnchor = makeFinding("F-002", "cognitive", "drift", "low", "beta_rule_file", ["architecture_rule:agents", "persona:y"]);
    const prevSubsetStopword = makeFinding("F-003", "cognitive", "drift", "low", "gamma_rule_check", ["architecture_rule:governance"]);
    const currSubsetStopword = makeFinding("F-004", "cognitive", "drift", "low", "delta_rule_sync", ["architecture_rule:governance", "persona:z", "persona:w"]);
    const prevCat = makeFinding("F-005", "cognitive", "overlap", "medium", "shared_topic_name", ["persona:m"]);
    const currCat = makeFinding("F-006", "cognitive", "drift", "medium", "shared_topic_name", ["persona:m"]);
    const prevDet = makeFinding("D-001", "deterministic", "broken_link", "high", "missing_target_a", ["persona:d"]);
    const currDet = makeFinding("D-002", "deterministic", "broken_link", "high", "missing_target_b", ["persona:d"]);

    const diff = computeSnapshotDiff(
      makePayload({ findings: [prevAnchor, prevSubsetStopword, prevCat, prevDet] }),
      makePayload({ findings: [currAnchor, currSubsetStopword, currCat, currDet] }),
    );
    expect(diff.likely_ongoing).toEqual([]);
    expect(diff.resolved).toHaveLength(4);
    expect(diff.new).toHaveLength(4);
  });

  test("diffs legacy v0.1.0/v0.1.1 baselines missing commit_subject and git_tag cleanly", () => {
    const legacy = makePayload();
    delete (legacy.meta as Record<string, unknown>).commit_subject;
    delete (legacy.meta as Record<string, unknown>).git_tag;
    const diff = computeSnapshotDiff(legacy, makePayload());
    expect(diff.baseline_meta.commit_subject).toBeNull();
    expect(diff.baseline_meta.git_tag).toBeNull();
  });
});
