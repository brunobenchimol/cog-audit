import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { bundleAuditHtml } from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";
import { extractPayloadFromHtml } from "../src/diff.ts";
import { groundFlows } from "../src/grounding_flows.ts";
import { loadFlowsFile, validateFlows } from "../src/schema_flows.ts";

const SCALE_CANARY_DIR = path.resolve(import.meta.dir, "fixtures", "scale-canary");
const FLOWS_FIXTURE = path.resolve(import.meta.dir, "fixtures", "flows", "scale-canary-flows.json");
const FLOWS_EMPTY_FIXTURE = path.resolve(import.meta.dir, "fixtures", "flows", "scale-canary-flows-empty.json");
const CLI_PATH = path.resolve(import.meta.dir, "..", "src", "cli.ts");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["bun", "run", CLI_PATH, ...args], { stdout: "pipe", stderr: "pipe" });
  return { status: proc.exitCode ?? -1, stdout: proc.stdout.toString("utf8"), stderr: proc.stderr.toString("utf8") };
}

function writeJson(filePath: string, data: unknown, bom = false): string {
  fs.writeFileSync(filePath, (bom ? "\uFEFF" : "") + JSON.stringify(data, null, 2), "utf8");
  return filePath;
}

function makeDelta(findings: unknown[] = []): Record<string, unknown> {
  return {
    schema_version: 1,
    report_lang: "en-US",
    audit_summary: "Scale-canary cognitive defect audit fixture for flow tests.",
    virtual_nodes: [],
    semantic_edges: [],
    findings,
  };
}

function makeSampleCognitiveFinding(id = "F-001"): Record<string, unknown> {
  return {
    id,
    category: "contradiction",
    severity: "high",
    topic_key: "direct_publish_conflict",
    title: "Publisher bypasses manual review gate",
    summary: "Publisher worker allows automatic direct publish contrary to ADR-001.",
    node_ids: ["persona:workers_publisher", "architecture_rule:docs_adr_adr_001_release_policy"],
    evidence: [{
      path: "workers/publisher.md",
      line_start: 7,
      line_end: 7,
      quote: "publish immediately via automatic direct publish without waiting for manual review sign-off.",
    }],
    recommendation: "Require manual review approval before publication.",
  };
}

function validFlowsBase(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(FLOWS_FIXTURE, "utf8")) as Record<string, unknown>;
}

function stripFindingRefs(flowsDoc: Record<string, unknown>): Record<string, unknown> {
  const copy = structuredClone(flowsDoc) as { flows: { steps: { related_finding_ids?: string[] }[] }[] };
  for (const flow of copy.flows) {
    for (const step of flow.steps) delete step.related_finding_ids;
  }
  return copy;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Schema E flows validator (src/schema_flows.ts)", () => {
  test("accepts valid multi-flow fixture, empty flows[], and BOM-prefixed JSON", () => {
    expect(validateFlows(validFlowsBase())).toEqual([]);
    const emptyDoc = JSON.parse(fs.readFileSync(FLOWS_EMPTY_FIXTURE, "utf8"));
    expect(validateFlows(emptyDoc)).toEqual([]);

    const tmp = makeTempDir("cog-audit-flows-bom-");
    const bomPath = writeJson(path.join(tmp, "flows-bom.json"), validFlowsBase(), true);
    const loaded = loadFlowsFile(bomPath);
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.flows?.flows).toHaveLength(2);

    const badJsonPath = path.join(tmp, "broken.json");
    fs.writeFileSync(badJsonPath, "{ not json", "utf8");
    expect(loadFlowsFile(badJsonPath).diagnostics[0]?.code).toBe("INVALID_JSON");
  });

  test("rejects >10 flows, >15 steps, bad IDs, decreasing phase, and extra properties", () => {
    const overFlows = validFlowsBase();
    const templateFlow = (overFlows.flows as Record<string, unknown>[])[0]!;
    overFlows.flows = Array.from({ length: 11 }, (_, i) => ({
      ...structuredClone(templateFlow),
      id: `FLOW-${String(i + 1).padStart(2, "0")}`,
    }));
    expect(validateFlows(overFlows).some((d) => d.json_path === "$.flows")).toBe(true);

    const overSteps = validFlowsBase();
    const firstFlow = (overSteps.flows as Record<string, unknown>[])[0]!;
    const stepTpl = (firstFlow.steps as Record<string, unknown>[])[0]!;
    firstFlow.steps = Array.from({ length: 16 }, (_, i) => ({
      ...structuredClone(stepTpl),
      step_id: `S-${String(i + 1).padStart(2, "0")}`,
      phase: i + 1,
    }));
    expect(validateFlows(overSteps).some((d) => d.json_path === "$.flows[0].steps")).toBe(true);

    const badIds = validFlowsBase();
    (badIds.flows as Record<string, unknown>[])[0]!.id = "FLOW-00";
    const badSteps = (badIds.flows as Record<string, unknown>[])[0]!.steps as Record<string, unknown>[];
    badSteps[0]!.step_id = "S-1";
    badSteps[0]!.phase = 2;
    badSteps[1]!.phase = 1;
    badIds.extra_root = true;
    badSteps[0]!.extra_step = true;
    const diags = validateFlows(badIds);
    expect(diags.some((d) => d.json_path === "$.flows[0].id")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].step_id")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[1].phase")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.extra_root")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].extra_step")).toBe(true);
  });

  test("rejects bad artifact paths (brace expansion, .., backslash, empty), empty routing_evidence, and quote >500", () => {
    const doc = validFlowsBase();
    const step = ((doc.flows as Record<string, unknown>[])[0]!.steps as Record<string, unknown>[])[0]!;
    step.reads_artifacts = ["a/{b,c}.json", "../secret.json", "dir\\file.json", "   "];
    step.writes_artifacts = ["runtime/x.json", "runtime/x.json"];
    step.isolation_boundary = "x".repeat(41);
    const diags = validateFlows(doc);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].reads_artifacts[0]")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].reads_artifacts[1]")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].reads_artifacts[2]")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].reads_artifacts[3]")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].writes_artifacts[1]")).toBe(true);
    expect(diags.some((d) => d.json_path === "$.flows[0].steps[0].isolation_boundary")).toBe(true);

    const badEv = validFlowsBase();
    const f0s0 = ((badEv.flows as Record<string, unknown>[])[0]!.steps as Record<string, unknown>[])[0]!;
    f0s0.routing_evidence = [];
    const f0s1 = ((badEv.flows as Record<string, unknown>[])[0]!.steps as Record<string, unknown>[])[1]!;
    ((f0s1.routing_evidence as Record<string, unknown>[])[0]!).quote = "q".repeat(501);
    const evDiags = validateFlows(badEv);
    expect(evDiags.some((d) => d.json_path === "$.flows[0].steps[0].routing_evidence")).toBe(true);
    expect(evDiags.some((d) => d.json_path === "$.flows[0].steps[1].routing_evidence[0].quote")).toBe(true);
  });
});

describe("groundFlows (src/grounding_flows.ts)", () => {
  test("verifies referential integrity (INVALID_NODE_REF, INVALID_FINDING_REF) and disk grounding tiers", () => {
    const out = makeTempDir("cog-audit-gflows-");
    const col = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir: out });

    // Valid fixture with F-001 present.
    const okRes = groundFlows(col.skeleton, validFlowsBase(), new Set(["F-001"]), SCALE_CANARY_DIR);
    expect(okRes.diagnostics).toEqual([]);
    expect(okRes.flows_grounding).toEqual({ verified: 7, auto_shifted: 0, unverified: 0, pruned: 0 });
    expect(okRes.execution_flows?.[0]?.steps[0]?.routing_evidence[0]?.grounding_status).toBe("verified");

    // Missing cognitive finding ID in flows_only (empty validFindingIds).
    const badFindingRes = groundFlows(col.skeleton, validFlowsBase(), new Set(), SCALE_CANARY_DIR);
    expect(badFindingRes.diagnostics.some((d) => d.code === "INVALID_FINDING_REF")).toBe(true);

    // Invalid entry_node_id, actor_node_id, loads_node_ids.
    const badNodes = validFlowsBase();
    const f0 = (badNodes.flows as Record<string, unknown>[])[0]!;
    f0.entry_node_id = "persona:missing_entry";
    const s0 = (f0.steps as Record<string, unknown>[])[0]!;
    s0.actor_node_id = "persona:missing_actor";
    s0.loads_node_ids = ["tool_dep:missing_load"];
    const badNodeRes = groundFlows(col.skeleton, badNodes, new Set(["F-001"]), SCALE_CANARY_DIR);
    expect(badNodeRes.diagnostics.filter((d) => d.code === "INVALID_NODE_REF")).toHaveLength(3);

    // auto_shifted and unverified evidence detection.
    const shiftDoc = validFlowsBase();
    const evs = (((shiftDoc.flows as Record<string, unknown>[])[0]!.steps as Record<string, unknown>[])[0]!.routing_evidence) as Record<string, unknown>[];
    evs[0]!.line_start = 1;
    evs[0]!.line_end = 1;
    evs[1]!.quote = "this quote does not exist anywhere in collector.md";
    const shiftRes = groundFlows(col.skeleton, shiftDoc, new Set(["F-001"]), SCALE_CANARY_DIR);
    expect(shiftRes.diagnostics).toEqual([]);
    expect(shiftRes.flows_grounding).toEqual({ verified: 5, auto_shifted: 1, unverified: 1, pruned: 0 });
    const shiftedEv = shiftRes.execution_flows?.[0]?.steps[0]?.routing_evidence[0];
    expect(shiftedEv?.grounding_status).toBe("auto_shifted");
    expect(shiftedEv?.line_start).toBe(7);
    expect(shiftedEv?.original_lines).toBe("1-1");
    expect(shiftRes.execution_flows?.[0]?.steps[0]?.routing_evidence[1]?.grounding_status).toBe("unverified");
  });
});

describe("CLI validate/bundle --flows, audit_scope, and --compare", () => {
  test("validates and bundles full, defects_only, and flows_only scopes cleanly with separate grounding", () => {
    const out = makeTempDir("cog-audit-scopes-");
    const col = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir: out });
    const deltaPath = writeJson(path.join(out, "delta.json"), makeDelta([makeSampleCognitiveFinding("F-001")]));
    const flowsNoRefsPath = writeJson(path.join(out, "flows-no-refs.json"), stripFindingRefs(validFlowsBase()));

    // Fail-fast flag guards (exit 2).
    const guardCases: [string[], string][] = [
      [["validate", "--skeleton", col.skeletonPath, "--json"], "MISSING_ARGUMENT"],
      [["validate", "--skeleton", col.skeletonPath, "--flows-only", "--json"], "MISSING_ARGUMENT"],
      [["validate", "--skeleton", col.skeletonPath, "--delta", deltaPath, "--flows", FLOWS_FIXTURE, "--flows-only", "--json"], "INVALID_ARGUMENT"],
      [["validate", "--skeleton", col.skeletonPath, "--flows", FLOWS_FIXTURE, "--json"], "MISSING_ARGUMENT"],
      [["bundle", "--skeleton", col.skeletonPath, "--json"], "MISSING_ARGUMENT"],
      [["bundle", "--skeleton", col.skeletonPath, "--flows-only", "--json"], "MISSING_ARGUMENT"],
      [["bundle", "--skeleton", col.skeletonPath, "--delta", deltaPath, "--flows", FLOWS_FIXTURE, "--flows-only", "--json"], "INVALID_ARGUMENT"],
    ];
    for (const [args, expectedCode] of guardCases) {
      const res = runCli(args);
      expect(res.status).toBe(2);
      expect(JSON.parse(res.stderr).code).toBe(expectedCode);
    }

    // 1. validate full
    const valFull = runCli(["validate", "--skeleton", col.skeletonPath, "--delta", deltaPath, "--flows", FLOWS_FIXTURE, "--json"]);
    expect(valFull.status).toBe(0);
    const valFullJson = JSON.parse(valFull.stdout);
    expect(valFullJson.audit_scope).toBe("full");
    expect(valFullJson.flows_grounding).toEqual({ verified: 7, auto_shifted: 0, unverified: 0, pruned: 0 });

    // 2. validate flows_only rejects cognitive F-001 ref, accepts stripped flows.
    const valFoBad = runCli(["validate", "--skeleton", col.skeletonPath, "--flows", FLOWS_FIXTURE, "--flows-only", "--json"]);
    expect(valFoBad.status).toBe(1);
    expect(JSON.parse(valFoBad.stderr).errors[0].code).toBe("INVALID_FINDING_REF");

    const valFoOk = runCli(["validate", "--skeleton", col.skeletonPath, "--flows", flowsNoRefsPath, "--flows-only", "--json"]);
    expect(valFoOk.status).toBe(0);
    expect(JSON.parse(valFoOk.stdout).audit_scope).toBe("flows_only");

    // 3. bundle defects_only
    const defHtml = path.join(out, "defects.html");
    const bDef = runCli(["bundle", "--skeleton", col.skeletonPath, "--delta", deltaPath, "--out", defHtml, "--json"]);
    expect(bDef.status).toBe(0);
    const bDefJson = JSON.parse(bDef.stdout);
    expect(bDefJson.audit_scope).toBe("defects_only");
    expect(bDefJson.flows_count).toBe(0);
    expect(bDefJson.flows_grounding).toBeNull();
    const defPayload = extractPayloadFromHtml(fs.readFileSync(defHtml, "utf8"));
    expect(defPayload.meta.audit_scope).toBe("defects_only");
    expect(defPayload.meta.flows_grounding).toBeNull();
    expect(defPayload.execution_flows).toEqual([]);
    expect(defPayload.flows_summary).toBeNull();

    // 4. bundle full (keeps grounding_summary strictly for defect findings)
    const fullHtml = path.join(out, "full.html");
    const bFull = runCli(["bundle", "--skeleton", col.skeletonPath, "--delta", deltaPath, "--flows", FLOWS_FIXTURE, "--out", fullHtml, "--compare", defHtml, "--json"]);
    expect(bFull.status).toBe(0);
    const fullPayload = extractPayloadFromHtml(fs.readFileSync(fullHtml, "utf8"));
    expect(fullPayload.meta.audit_scope).toBe("full");
    expect(fullPayload.meta.grounding_summary.total_evidences).toBe(1);
    expect(fullPayload.meta.flows_grounding).toEqual({ verified: 7, auto_shifted: 0, unverified: 0, pruned: 0 });
    expect(fullPayload.execution_flows).toHaveLength(2);
    expect(fullPayload.diff?.baseline_meta.audit_scope).toBe("defects_only");

    // 5. bundle flows_only (empty static repo flows[] also works)
    const foHtml = path.join(out, "flows-only.html");
    const bFo = runCli(["bundle", "--skeleton", col.skeletonPath, "--flows", FLOWS_EMPTY_FIXTURE, "--flows-only", "--out", foHtml, "--json"]);
    expect(bFo.status).toBe(0);
    const foPayload = extractPayloadFromHtml(fs.readFileSync(foHtml, "utf8"));
    expect(foPayload.meta.audit_scope).toBe("flows_only");
    expect(foPayload.meta.grounding_summary.total_evidences).toBe(0);
    expect(foPayload.meta.flows_grounding).toEqual({ verified: 0, auto_shifted: 0, unverified: 0, pruned: 0 });
    expect(foPayload.meta.counts.cognitive).toBe(0);
    expect(foPayload.execution_flows).toEqual([]);
    expect(foPayload.flows_summary).toContain("Static documentation repository");

    // 6. legacy snapshot without audit_scope -> baseline_meta.audit_scope === null
    const legacyHtml = path.join(out, "legacy.html");
    const legacyObj = structuredClone(defPayload) as unknown as Record<string, Record<string, unknown>>;
    delete legacyObj.meta!.audit_scope;
    fs.writeFileSync(legacyHtml, `<script id="cog-audit-data" type="application/json">${JSON.stringify(legacyObj)}</script>`, "utf8");
    const cmpLegacy = bundleAuditHtml({ skeletonPath: col.skeletonPath, deltaPath, compareHtmlPath: legacyHtml, outPath: path.join(out, "cmp.html") });
    expect(cmpLegacy.payload.diff?.baseline_meta.audit_scope).toBeNull();
  });
});
