import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vm from "node:vm";
import { BundleError, bundleAuditHtml, verifyBundledHtml } from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createMinimalFixture(repoDir: string, profileOverrides: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.join(repoDir, "specs"), { recursive: true });
  fs.writeFileSync(path.join(repoDir, "AGENTS.md"), "# Root\nRules here.\n", "utf8");
  fs.writeFileSync(path.join(repoDir, "specs", "s.md"), "# Spec\nRead-only spec line.\n", "utf8");
  fs.writeFileSync(
    path.join(repoDir, ".cog-audit.json"),
    JSON.stringify({
      schema_version: 1,
      profile_name: "samplerepo",
      report_lang: "en-US",
      anchors: ["AGENTS.md"],
      include: ["AGENTS.md", "specs/*.md"],
      read_only: ["specs/*.md"],
      ...profileOverrides,
    }),
    "utf8",
  );
}

function loadUiModules(payload: Record<string, unknown>) {
  const els = new Map<string, { innerHTML: string; textContent: string; hidden: boolean; title: string; addEventListener: () => void; querySelectorAll: () => unknown[] }>();
  const getEl = (id: string) => {
    if (!els.has(id)) els.set(id, { innerHTML: "", textContent: "", hidden: false, title: "", addEventListener: () => {}, querySelectorAll: () => [] });
    return els.get(id)!;
  };
  const win: Record<string, unknown> = {
    CogAudit: {
      state: {
        payload,
        profileSlug: "samplerepo",
        nodesById: new Map(),
        activeDiff: payload.diff ?? null,
        clientDiffLoaded: false,
        triage: {},
        filters: { diff: "all" },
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
    console,
    Date,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    JSON,
  });
  for (const file of ["diff_engine.js", "diff_export.js"]) {
    vm.runInContext(fs.readFileSync(path.join(REPO_ROOT, "ui", file), "utf8"), ctx, { filename: file });
  }
  return { C: win.CogAudit as any, getEl };
}

describe("v0.1.3 HTML viewer metadata, neutrality, and diff version checks", () => {
  test("title honors display_name > repo_name > profile_name and generator omits duplicate v", () => {
    const repoDir = makeTempDir("cog-audit-v013-title-");
    const outDir = makeTempDir("cog-audit-v013-out-");
    createMinimalFixture(repoDir);
    const { skeletonPath, skeleton } = collectRepository({ repoRoot: repoDir, outDir });
    const deltaPath = path.join(outDir, "delta.json");
    fs.writeFileSync(deltaPath, JSON.stringify({
      schema_version: 1,
      report_lang: "en-US",
      audit_summary: "Title precedence check.",
      virtual_nodes: [],
      semantic_edges: [],
      findings: [],
    }), "utf8");

    skeleton.meta.repo_name = "SampleRepo";
    skeleton.meta.display_name = "My Display Name";
    skeleton.meta.cog_audit_version = "v0.1.3";
    fs.writeFileSync(skeletonPath, JSON.stringify(skeleton), "utf8");
    const html1 = fs.readFileSync(bundleAuditHtml({ skeletonPath, deltaPath }).htmlPath, "utf8");
    expect(html1).toContain("<title>cog-audit \u2014 My Display Name</title>");
    expect(html1).toContain("<meta name=\"generator\" content=\"cog-audit v0.1.3\">");

    skeleton.meta.display_name = null;
    skeleton.meta.cog_audit_version = "0.1.3";
    fs.writeFileSync(skeletonPath, JSON.stringify(skeleton), "utf8");
    const html2 = fs.readFileSync(bundleAuditHtml({ skeletonPath, deltaPath }).htmlPath, "utf8");
    expect(html2).toContain("<title>cog-audit \u2014 SampleRepo</title>");
    expect(html2).toContain("<meta name=\"generator\" content=\"cog-audit v0.1.3\">");

    delete (skeleton.meta as Record<string, unknown>).repo_name;
    fs.writeFileSync(skeletonPath, JSON.stringify(skeleton), "utf8");
    const html3 = fs.readFileSync(bundleAuditHtml({ skeletonPath, deltaPath }).htmlPath, "utf8");
    expect(html3).not.toContain("__COG_AUDIT_TITLE__");
    expect(html3).not.toContain("__COG_AUDIT_GENERATOR__");
  });

  test("verifyBundledHtml rejects unreplaced title or generator placeholders", () => {
    expect(() => verifyBundledHtml("<title>__COG_AUDIT_TITLE__</title>")).toThrow(BundleError);
    expect(() => verifyBundledHtml("<meta name=\"generator\" content=\"__COG_AUDIT_GENERATOR__\">")).toThrow(BundleError);
  });

  test("single-finding Copy stays clean while full MD report includes Auditor and neutral warning", () => {
    const finding = {
      id: "F-001",
      fingerprint: "abcd1234abcd1234",
      source: "cognitive",
      category: "drift",
      severity: "medium",
      topic_key: "spec_sync_check",
      title: "Potential spec drift",
      summary: "Summary text.",
      node_ids: ["spec:s"],
      read_only_warning: true,
      evidence: [{ path: "specs/s.md", line_start: 2, line_end: 2, quote: "Read-only spec line.", grounding_status: "verified", original_lines: null }],
      recommendation: "Verify upstream source before editing.",
    };
    const payload = {
      schema_version: 1,
      meta: {
        profile_name: "samplerepo",
        repo_name: "SampleRepo",
        cog_audit_version: "0.1.3",
        generated_at: "2026-12-31T10:00:00Z",
        branch: "main",
        commit_ref: "abc1234",
        git_tag: "v1.2.0",
        report_lang: "en-US",
        counts: { critical: 0, high: 0, medium: 1, low: 0, deterministic: 0, cognitive: 1 },
        grounding_summary: { total_evidences: 1, verified: 1, auto_shifted: 0, unverified: 0, pruned_virtual_nodes: 0 },
        audit_summary: "Executive summary.",
      },
      nodes: [],
      edges: [],
      findings: [finding],
      diff: null,
    };
    const { C } = loadUiModules(payload);
    const singleMd = C.diffExport.formatSingleFindingMarkdown(finding, payload, {});
    expect(singleMd).not.toContain("Auditor:");
    expect(singleMd).not.toContain("cog-audit v0.1.3");
    expect(singleMd).toContain("Involves read-only synced spec(s) \u2014 verify upstream source of truth before editing referencing instruction files or regenerating specs.");

    const reportMd = C.diffExport.buildMarkdownReport();
    expect(reportMd).toContain("# Cognitive Architecture Audit \u2014 SampleRepo (v1.2.0 (abc1234))");
    expect(reportMd).toContain("- **Auditor:** cog-audit v0.1.3");
    expect(reportMd).toContain("verify upstream source of truth before editing referencing instruction files or regenerating specs.");
  });

  test("client diff propagates cog_audit_version and Diff tab flags version mismatch and legacy baseline", () => {
    const legacyBase = {
      schema_version: 1,
      meta: { profile_name: "samplerepo", generated_at: "2026-12-20T10:00:00Z", branch: "main", commit_ref: "1111111", git_tag: "v1.0.0" },
      nodes: [],
      edges: [],
      findings: [],
    };
    const v012Base = {
      schema_version: 1,
      meta: { profile_name: "samplerepo", cog_audit_version: "0.1.2", generated_at: "2026-12-25T10:00:00Z", branch: "main", commit_ref: "2222222", git_tag: "v1.1.0" },
      nodes: [],
      edges: [],
      findings: [],
    };
    const curr = {
      schema_version: 1,
      meta: { profile_name: "samplerepo", repo_name: "SampleRepo", cog_audit_version: "0.1.3", generated_at: "2026-12-31T10:00:00Z", branch: "main", commit_ref: "3333333", git_tag: "v1.2.0" },
      nodes: [],
      edges: [],
      findings: [],
      diff: null,
    };
    const { C, getEl } = loadUiModules(curr);

    const legacyDiff = C.diffEngine.computeClientDiff(legacyBase, curr);
    expect(legacyDiff.baseline_meta.cog_audit_version).toBeNull();
    C.state.activeDiff = legacyDiff;
    C.diffExport.renderDiffTab();
    expect(getEl("tab-diff").innerHTML).toContain("legacy &rarr; v0.1.3");

    const v012Diff = C.diffEngine.computeClientDiff(v012Base, curr);
    expect(v012Diff.baseline_meta.cog_audit_version).toBe("0.1.2");
    C.state.activeDiff = v012Diff;
    C.diffExport.renderDiffTab();
    expect(getEl("tab-diff").innerHTML).toContain("v0.1.2 &rarr; v0.1.3");

    const sameDiff = C.diffEngine.computeClientDiff(curr, curr);
    C.state.activeDiff = sameDiff;
    C.diffExport.renderDiffTab();
    expect(getEl("tab-diff").innerHTML).not.toContain("data-diff-version-notice");
  });
});
