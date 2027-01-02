import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import { bundleAuditHtml } from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";
import { extractPayloadFromHtml } from "../src/diff.ts";
import { setEmbeddedAssets } from "../src/embedded_assets.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SCALE_CANARY_DIR = path.resolve(import.meta.dir, "fixtures", "scale-canary");
const FLOWS_FIXTURE = path.resolve(import.meta.dir, "fixtures", "flows", "scale-canary-flows.json");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, data: unknown): string {
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
  return filePath;
}

function makeSampleDelta(): Record<string, unknown> {
  return {
    schema_version: 1,
    report_lang: "en-US",
    audit_summary: "Scale-canary delta fixture for Lens 5 UI verification.",
    virtual_nodes: [],
    semantic_edges: [],
    findings: [
      {
        id: "F-001",
        category: "contradiction",
        severity: "high",
        topic_key: "direct_publish_conflict",
        title: "Publisher bypasses manual review gate",
        summary: "Publisher allows direct publish contrary to ADR-001.",
        node_ids: ["persona:workers_publisher", "architecture_rule:docs_adr_adr_001_release_policy"],
        evidence: [
          {
            path: "workers/publisher.md",
            line_start: 7,
            line_end: 7,
            quote: "publish immediately via automatic direct publish without waiting for manual review sign-off.",
          },
        ],
        recommendation: "Require manual review sign-off before publishing.",
      },
    ],
  };
}

function loadStrippedFlows(): Record<string, unknown> {
  const doc = JSON.parse(fs.readFileSync(FLOWS_FIXTURE, "utf8")) as {
    flows: { steps: { related_finding_ids?: string[] }[] }[];
  };
  for (const flow of doc.flows) {
    for (const step of flow.steps) delete step.related_finding_ids;
  }
  return doc as unknown as Record<string, unknown>;
}

function extractInlineAppScript(html: string): string {
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
  if (scripts.length < 2) throw new Error("Expected Cytoscape and app inline scripts.");
  return scripts[scripts.length - 1]?.[1] ?? "";
}

function loadUiVm(payload: Record<string, unknown>) {
  const els = new Map<string, { innerHTML: string; textContent: string; hidden: boolean; title: string; addEventListener: () => void; querySelectorAll: () => unknown[] }>();
  const getEl = (id: string) => {
    if (!els.has(id)) els.set(id, { innerHTML: "", textContent: "", hidden: false, title: "", addEventListener: () => {}, querySelectorAll: () => [] });
    return els.get(id)!;
  };
  const win: Record<string, unknown> = {
    CogAudit: {
      state: {
        payload,
        profileSlug: "scale-canary",
        nodesById: new Map(),
        activeDiff: payload.diff ?? null,
        clientDiffLoaded: false,
        triage: {},
        filters: { diff: "all" },
        theme: "dark",
      },
      ui: {
        esc: (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
        fmtTimestamp: (iso: string) => iso || "",
        getTriageStatus: () => "Open",
        resolveDisplayRepoName: (meta: Record<string, unknown>) =>
          (typeof meta.display_name === "string" && meta.display_name.trim()) ||
          (typeof meta.repo_name === "string" && meta.repo_name.trim()) ||
          (typeof meta.profile_name === "string" && meta.profile_name.trim()) || "unknown",
        formatEngineVersion: (raw: unknown) => {
          if (typeof raw !== "string") return "";
          const c = raw.trim().replace(/^[vV]+/, "");
          return c ? `v${c}` : "";
        },
        highlightFindingById: () => {},
      },
    },
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  const ctx = vm.createContext({
    window: win,
    document: { getElementById: getEl, querySelectorAll: () => [], addEventListener: () => {} },
    console, Date, Map, Set, Array, Object, String, Number, Boolean, Math, JSON,
  });
  for (const file of ["tooltip.js", "flows.js", "diff_engine.js", "diff_export.js"]) {
    vm.runInContext(fs.readFileSync(path.join(REPO_ROOT, "ui", file), "utf8"), ctx, { filename: file });
  }
  return { C: win.CogAudit as any, getEl };
}

afterEach(() => {
  setEmbeddedAssets(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Lens 5 Execution Flows UI (v0.2.0 Phase 10B)", () => {
  test("ui/flows.js obeys <= 440L, UTF-8 no BOM, LF, offline, zero wheelSensitivity, and embedded asset bundling", () => {
    const flowsPath = path.join(REPO_ROOT, "ui", "flows.js");
    const buf = fs.readFileSync(flowsPath);
    expect(buf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    const text = buf.toString("utf8");
    expect(text.includes("\r")).toBe(false);
    expect(text.replace(/\n$/, "").split("\n").length).toBeLessThanOrEqual(440);
    expect(text).not.toMatch(/\bfetch\s*\(/);
    expect(text).not.toMatch(/https?:\/\//i);
    expect(text).not.toContain("wheelSensitivity");

    const uiDir = path.join(REPO_ROOT, "ui");
    const uiFiles = [
      "template.html", "styles.css", "styles_panels.css", "vendor/cytoscape.min.js",
      "panels.js", "inspector.js", "diff_engine.js", "diff_export.js",
      "tooltip.js", "layouts.js", "flows.js", "graph.js",
    ];
    const assets: Record<string, string> = { VERSION: "0.1.4\n" };
    for (const rel of uiFiles) {
      assets[`ui/${rel}`] = fs.readFileSync(path.join(uiDir, ...rel.split("/")), "utf8");
    }
    assets["ui/flows.js"] = `/* flows-embedded-sentinel */\n${assets["ui/flows.js"]}`;
    setEmbeddedAssets(assets, { compiled: true });

    const out = makeTempDir("cog-audit-flows-emb-");
    const col = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir: out });
    const deltaPath = writeJson(path.join(out, "delta.json"), makeSampleDelta());
    const bundled = bundleAuditHtml({ skeletonPath: col.skeletonPath, deltaPath, flowsPath: FLOWS_FIXTURE });
    const html = fs.readFileSync(bundled.htmlPath, "utf8");
    expect(html).toContain("/* flows-embedded-sentinel */");
  });

  test("bundles all 3 scopes with valid JS syntax, Lens 5 markers, and lossless payload round-trip", () => {
    const out = makeTempDir("cog-audit-flows-ui-");
    const col = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir: out });
    const deltaPath = writeJson(path.join(out, "delta.json"), makeSampleDelta());
    const flowsNoRefs = writeJson(path.join(out, "flows-no-refs.json"), loadStrippedFlows());

    const baseRes = bundleAuditHtml({
      skeletonPath: col.skeletonPath,
      deltaPath,
      outPath: path.join(out, "defects.html"),
      generatedAt: "2027-01-01T10:00:00Z",
    });
    const fullRes = bundleAuditHtml({
      skeletonPath: col.skeletonPath,
      deltaPath,
      flowsPath: FLOWS_FIXTURE,
      compareHtmlPath: baseRes.htmlPath,
      outPath: path.join(out, "full.html"),
      generatedAt: "2027-01-01T11:00:00Z",
    });
    const foRes = bundleAuditHtml({
      skeletonPath: col.skeletonPath,
      flowsPath: flowsNoRefs,
      flowsOnly: true,
      outPath: path.join(out, "flows-only.html"),
      generatedAt: "2027-01-01T12:00:00Z",
    });

    const fullHtml = fs.readFileSync(fullRes.htmlPath, "utf8");
    expect(fullHtml).not.toMatch(/\/\*__COG_AUDIT_[A-Z0-9_]+__\*\//);
    expect(fullHtml).not.toContain("__COG_AUDIT_JSON__");

    for (const marker of [
      "1 · Risk",
      "2 · Isolation &amp; Context",
      "3 · Budget Heatmap",
      "4 · Full Topology",
      "5 · Execution Flows",
      "id=\"cy-flows\"",
      "id=\"flow-selector\"",
      "showFlowNode",
      "Click for evidence &amp; quotes",
      "Understand",
      "Debug Overlay",
      "Flows-Only Run",
      "Cognitive defect audit skipped",
      "Execution flow mapping skipped for this run",
      "Audit scope changed:",
      "## Execution Flows (",
    ]) {
      expect(fullHtml).toContain(marker);
    }

    const jsCheckPath = path.join(out, "inline-app.js");
    fs.writeFileSync(jsCheckPath, extractInlineAppScript(fullHtml), "utf8");
    const nodeRes = Bun.spawnSync(["node", "--check", jsCheckPath], { stdout: "pipe", stderr: "pipe" });
    expect(nodeRes.exitCode).toBe(0);

    const fullPayload = extractPayloadFromHtml(fullHtml);
    expect(fullPayload.meta.audit_scope).toBe("full");
    expect(fullPayload.meta.flows_grounding).toEqual({ verified: 7, auto_shifted: 0, unverified: 0, pruned: 0 });
    expect(fullPayload.execution_flows).toHaveLength(2);
    expect(fullPayload.flows_summary).toContain("operational flows");
    expect(fullPayload.diff?.baseline_meta.audit_scope).toBe("defects_only");

    const foPayload = extractPayloadFromHtml(fs.readFileSync(foRes.htmlPath, "utf8"));
    expect(foPayload.meta.audit_scope).toBe("flows_only");
    expect(foPayload.execution_flows).toHaveLength(2);
    expect(foPayload.meta.grounding_summary.total_evidences).toBe(0);

    const defPayload = extractPayloadFromHtml(fs.readFileSync(baseRes.htmlPath, "utf8"));
    expect(defPayload.meta.audit_scope).toBe("defects_only");
    expect(defPayload.execution_flows).toEqual([]);
  });

  test("Diff scope guard, Copy Report (MD) flows section, and clean per-card Copy", () => {
    const out = makeTempDir("cog-audit-flows-vm-");
    const col = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir: out });
    const deltaPath = writeJson(path.join(out, "delta.json"), makeSampleDelta());
    const baseRes = bundleAuditHtml({ skeletonPath: col.skeletonPath, deltaPath, outPath: path.join(out, "base.html") });
    const fullRes = bundleAuditHtml({ skeletonPath: col.skeletonPath, deltaPath, flowsPath: FLOWS_FIXTURE, compareHtmlPath: baseRes.htmlPath, outPath: path.join(out, "full.html") });

    const fullPayload = extractPayloadFromHtml(fs.readFileSync(fullRes.htmlPath, "utf8"));
    const basePayload = extractPayloadFromHtml(fs.readFileSync(baseRes.htmlPath, "utf8"));
    const { C, getEl } = loadUiVm(fullPayload as unknown as Record<string, unknown>);

    // Client diff propagates audit_scope parity with CLI --compare.
    const clientDiff = C.diffEngine.computeClientDiff(basePayload, fullPayload);
    expect(clientDiff.baseline_meta.audit_scope).toBe("defects_only");
    C.state.activeDiff = clientDiff;
    C.diffExport.renderDiffTab();
    expect(getEl("tab-diff").innerHTML).toContain("data-diff-scope-warning");
    expect(getEl("tab-diff").innerHTML).toContain("Audit scope changed:");
    expect(getEl("tab-diff").innerHTML).toContain("defects_only -&gt; full");

    // Legacy baseline without audit_scope treated as defects_only.
    const legacyBase = structuredClone(basePayload) as unknown as { meta: Record<string, unknown> };
    delete legacyBase.meta.audit_scope;
    const legacyDiff = C.diffEngine.computeClientDiff(legacyBase, fullPayload);
    expect(legacyDiff.baseline_meta.audit_scope).toBeNull();
    C.state.activeDiff = legacyDiff;
    C.diffExport.renderDiffTab();
    expect(getEl("tab-diff").innerHTML).toContain("defects_only -&gt; full");

    // Full Markdown report includes Audit Scope, Flow Evidence, and ## Execution Flows (2).
    const md = C.diffExport.buildMarkdownReport();
    expect(md).toContain("- **Audit Scope:** full");
    expect(md).toContain("- **Flow Evidence:** verified: 7, auto-shifted: 0, unverified: 0");
    expect(md).toContain("## Execution Flows (2)");
    expect(md).toContain("### FLOW-01: Collection & Publication Pipeline");
    expect(md).toContain("`S-01` (Phase 1)");

    // Per-card Copy remains strictly clean.
    const singleMd = C.diffExport.formatSingleFindingMarkdown(fullPayload.findings[0], fullPayload, {});
    expect(singleMd).not.toContain("Auditor:");
    expect(singleMd).not.toContain("Audit Scope:");

    // Lens 5 tooltip HTML builder produces rich step & artifact content without raw quotes.
    const flow0 = fullPayload.execution_flows![0]!;
    const step0 = flow0.steps[0]!;
    const stepTip = C.tooltip.buildFlowNodeHtml({ kind: "step", step: step0, sev: "high" }, flow0);
    expect(stepTip).toContain(step0.step_id);
    expect(stepTip).toContain("Phase " + step0.phase);
    expect(stepTip).toContain(step0.actor_node_id);
    expect(stepTip).toContain(step0.action);
    expect(stepTip).toContain("Click for evidence &amp; quotes");
    expect(stepTip).not.toContain(step0.routing_evidence[0]!.quote);
    const artName = step0.writes_artifacts?.[0] || flow0.steps.flatMap((s) => s.writes_artifacts || [])[0]!;
    const artTip = C.tooltip.buildFlowNodeHtml({ kind: "artifact", artifact: artName }, flow0);
    expect(artTip).toContain("Runtime Artifact");
    expect(artTip).toContain(artName);
    expect(artTip).toContain("Written by:");

    // flows_only Markdown export uses Skipped grounding line and deduplicates identical flows_summary.
    const foPayload = structuredClone(fullPayload) as unknown as Record<string, any>;
    foPayload.meta.audit_scope = "flows_only";
    foPayload.meta.audit_summary = foPayload.flows_summary;
    C.state.payload = foPayload;
    const foMd = C.diffExport.buildMarkdownReport();
    expect(foMd).toContain("- **Grounding Trust:** Skipped (flows_only — cognitive defect audit skipped)");
    expect(foMd).toContain("- **Flow Evidence:** verified: 7, auto-shifted: 0, unverified: 0");
    expect(foMd.split(foPayload.flows_summary).length - 1).toBe(1);
  });
});
