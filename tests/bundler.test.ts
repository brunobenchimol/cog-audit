import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  BundleError,
  bundleAuditHtml,
  verifyBundledHtml,
} from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";
import { extractPayloadFromHtml } from "../src/diff.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function writeFixtureRepo(repoDir: string): void {
  fs.mkdirSync(path.join(repoDir, "rules"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "specs"), { recursive: true });

  fs.writeFileSync(
    path.join(repoDir, "AGENTS.md"),
    [
      "# Root Governance",
      "Coordinate [alpha](rules/alpha.md) and [beta](rules/beta.md).",
      "Reference [spec](specs/locked.md).",
      "Literal quote: </script><!--test--> and $& stays intact.",
    ].join("\n") + "\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "rules", "alpha.md"),
    "# Alpha\nWrite state directly to shared/report.md.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "rules", "beta.md"),
    "# Beta\nOverwrite shared/report.md immediately.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, "specs", "locked.md"),
    "# Locked Spec\nThis synced specification is read-only.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(repoDir, ".cog-audit.json"),
    JSON.stringify({
      schema_version: 1,
      profile_name: "BundlerFixture",
      report_lang: "en-US",
      anchors: ["AGENTS.md"],
      include: ["AGENTS.md", "rules/*.md", "specs/*.md"],
      read_only: ["specs/*.md"],
      node_types: [
        { glob: "AGENTS.md", type: "architecture_rule" },
        { glob: "rules/*.md", type: "persona" },
        { glob: "specs/*.md", type: "spec" },
      ],
      context_groups: [
        { name: "startup", mode: "co_loaded", files: ["AGENTS.md", "rules/alpha.md"] },
        { name: "isolated_beta", mode: "mutually_exclusive", files: ["rules/beta.md"] },
      ],
      budgets: [
        { glob: "AGENTS.md", max_bytes_crlf: 4096, max_lines: 100 },
      ],
    }, null, 2),
    "utf8",
  );
}

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const cliPath = path.resolve(import.meta.dir, "..", "src", "cli.ts");
  const proc = Bun.spawnSync(["bun", "run", cliPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: proc.exitCode ?? -1,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
  };
}

describe("bundler (Stage 3c)", () => {
  test("bundles self-contained offline HTML with XSS-safe round-trip and zero repo_root leak", () => {
    const repoDir = makeTempDir("cog-audit-bundle-repo-");
    const outDir = makeTempDir("cog-audit-bundle-out-");
    writeFixtureRepo(repoDir);

    const { skeletonPath, skeleton } = collectRepository({ repoRoot: repoDir, outDir });
    const alphaId = skeleton.nodes.find((n) => n.path === "rules/alpha.md")!.id;
    const betaId = skeleton.nodes.find((n) => n.path === "rules/beta.md")!.id;
    const specId = skeleton.nodes.find((n) => n.path === "specs/locked.md")!.id;
    const agentsId = skeleton.nodes.find((n) => n.path === "AGENTS.md")!.id;

    const deltaPath = path.join(outDir, "delta-v1.json");
    fs.writeFileSync(
      deltaPath,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Two findings including XSS quote test and read-only spec overlap.",
        virtual_nodes: [
          {
            id: "artifact:shared_report",
            type: "state_artifact",
            label: "shared/report.md",
            description: "Shared state file.",
          },
        ],
        semantic_edges: [
          {
            source: alphaId,
            target: "artifact:shared_report",
            relation: "writes_conflict",
            severity: "high",
            summary: "Alpha overwrites shared/report.md.",
          },
          {
            source: betaId,
            target: specId,
            relation: "overlaps",
            severity: "medium",
            summary: "Beta overlaps with read-only spec.",
          },
        ],
        findings: [
          {
            id: "F-001",
            category: "drift",
            severity: "low",
            topic_key: "xss_quote_test",
            title: "Quote with script break attempt",
            summary: "Contains </script><!--test--> literal tokens.",
            node_ids: [agentsId],
            evidence: [
              {
                path: "AGENTS.md",
                line_start: 4,
                line_end: 4,
                quote: "Literal quote: </script><!--test--> and $& stays intact.",
              },
            ],
            recommendation: "Escape script payload safely.",
          },
          {
            id: "F-002",
            category: "overlap",
            severity: "medium",
            topic_key: "beta_spec_overlap",
            title: "Overlap with read-only spec",
            summary: "Beta duplicates rules inside locked spec.",
            node_ids: [betaId, specId],
            evidence: [
              {
                path: "specs/locked.md",
                line_start: 2,
                line_end: 2,
                quote: "This synced specification is read-only.",
              },
            ],
            recommendation: "Reference specs/locked.md upstream instead.",
          },
        ],
      }, null, 2),
      "utf8",
    );

    const res = bundleAuditHtml({
      skeletonPath,
      deltaPath,
      reportLang: "en-US",
      generatedAt: "2026-12-30T22:00:00Z",
    });

    expect(res.htmlPath).toBe(path.join(outDir, "cog-audit.html"));
    expect(fs.existsSync(res.htmlPath)).toBe(true);

    const html = fs.readFileSync(res.htmlPath, "utf8");
    expect(html).not.toMatch(/\/\*__COG_AUDIT_[A-Z0-9_]+__\*\//);
    expect(html).not.toContain("__COG_AUDIT_JSON__");
    expect(html).not.toMatch(/<script\b[^>]*\bsrc\s*=\s*["']?https?:\/\//i);
    expect(html).not.toMatch(/<link\b[^>]*\bhref\s*=\s*["']?https?:\/\//i);
    expect(html).not.toContain(repoDir);

    const extracted = extractPayloadFromHtml(html);
    expect("repo_root" in (extracted.meta as Record<string, unknown>)).toBe(false);
    expect(extracted.meta.profile_name).toBe("BundlerFixture");
    expect(extracted.meta.grounding_summary.verified).toBe(2);
    expect(extracted.meta.grounding_summary.unverified).toBe(0);
    expect(extracted.findings[0]?.evidence[0]?.quote).toBe(
      "Literal quote: </script><!--test--> and $& stays intact.",
    );
    expect(extracted.findings[1]?.read_only_warning).toBe(true);
    expect(extracted.diff).toBeNull();
  });

  test("bundles with --compare embedding resolved, new, persistent, and metric deltas", () => {
    const repoDir = makeTempDir("cog-audit-cmp-repo-");
    const v1Out = makeTempDir("cog-audit-cmp-v1-");
    const v2Out = makeTempDir("cog-audit-cmp-v2-");
    writeFixtureRepo(repoDir);

    const v1Col = collectRepository({ repoRoot: repoDir, outDir: v1Out });
    const alphaId = v1Col.skeleton.nodes.find((n) => n.path === "rules/alpha.md")!.id;
    const betaId = v1Col.skeleton.nodes.find((n) => n.path === "rules/beta.md")!.id;

    const v1Delta = path.join(v1Out, "delta.json");
    fs.writeFileSync(
      v1Delta,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Baseline snapshot v1.",
        virtual_nodes: [],
        semantic_edges: [
          { source: alphaId, target: betaId, relation: "contradicts", severity: "medium", summary: "Conflict." },
        ],
        findings: [
          {
            id: "F-001",
            category: "contradiction",
            severity: "medium",
            topic_key: "alpha_beta_rule",
            title: "Alpha vs Beta rule",
            summary: "Persistent contradiction across snapshots.",
            node_ids: [alphaId, betaId],
            evidence: [{ path: "rules/alpha.md", line_start: 2, line_end: 2, quote: "Write state directly to shared/report.md." }],
            recommendation: "Unify ownership.",
          },
          {
            id: "F-002",
            category: "overlap",
            severity: "low",
            topic_key: "old_overlap_key",
            title: "Old overlap",
            summary: "Resolved in v2 snapshot.",
            node_ids: [betaId],
            evidence: [{ path: "rules/beta.md", line_start: 2, line_end: 2, quote: "Overwrite shared/report.md immediately." }],
            recommendation: "Clean up duplicate text.",
          },
        ],
      }),
      "utf8",
    );

    const v1Res = bundleAuditHtml({
      skeletonPath: v1Col.skeletonPath,
      deltaPath: v1Delta,
      generatedAt: "2026-12-30T21:00:00Z",
    });

    // Mutate alpha.md so byte/line delta is non-zero in v2.
    fs.appendFileSync(
      path.join(repoDir, "rules", "alpha.md"),
      "\nAdded new escalation policy note in v2.\n",
      "utf8",
    );

    const v2Col = collectRepository({ repoRoot: repoDir, outDir: v2Out });
    const v2Delta = path.join(v2Out, "delta.json");
    fs.writeFileSync(
      v2Delta,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Snapshot v2 with escalated persistent finding and one new finding.",
        virtual_nodes: [],
        semantic_edges: [
          { source: alphaId, target: betaId, relation: "contradicts", severity: "high", summary: "Escalated conflict." },
        ],
        findings: [
          {
            id: "F-009",
            category: "contradiction",
            severity: "high",
            topic_key: "alpha_beta_rule",
            title: "Alpha vs Beta rule",
            summary: "Escalated from medium to high.",
            node_ids: [alphaId, betaId],
            evidence: [{ path: "rules/alpha.md", line_start: 2, line_end: 2, quote: "Write state directly to shared/report.md." }],
            recommendation: "Unify ownership.",
          },
          {
            id: "F-010",
            category: "drift",
            severity: "low",
            topic_key: "new_drift_v2",
            title: "New drift in v2",
            summary: "Appears only in snapshot v2.",
            node_ids: [alphaId],
            evidence: [{ path: "rules/alpha.md", line_start: 4, line_end: 4, quote: "Added new escalation policy note in v2." }],
            recommendation: "Align policy with root.",
          },
        ],
      }),
      "utf8",
    );

    const cliOut = runCli([
      "bundle",
      "--skeleton", v2Col.skeletonPath,
      "--delta", v2Delta,
      "--compare", v1Res.htmlPath,
      "--out", path.join(v2Out, "cog-audit.html"),
      "--json",
    ]);
    expect(cliOut.status).toBe(0);
    const parsedCli = JSON.parse(cliOut.stdout);
    expect(parsedCli.ok).toBe(true);
    expect(parsedCli.command).toBe("bundle");
    expect(parsedCli.diff_summary.resolved).toBe(1);
    expect(parsedCli.diff_summary.new).toBe(1);
    expect(parsedCli.diff_summary.persistent).toBe(1);
    expect(parsedCli.diff_summary.node_metric_deltas).toBe(1);

    const v2Payload = extractPayloadFromHtml(fs.readFileSync(parsedCli.html_path, "utf8"));
    expect(v2Payload.diff?.persistent[0]?.severity_changed).toBe(true);
    expect(v2Payload.diff?.node_metric_deltas[0]?.path).toBe("rules/alpha.md");
    expect(v2Payload.diff?.node_metric_deltas[0]?.delta_bytes_crlf).toBeGreaterThan(0);
  });

  test("verifyBundledHtml rejects unreplaced tokens, external URLs, and repo_root leaks", () => {
    expect(() => verifyBundledHtml("<html>/*__COG_AUDIT_CSS__*/</html>")).toThrow(BundleError);
    expect(() => verifyBundledHtml("<script src=\"https://cdn.example.com/x.js\"></script>")).toThrow(BundleError);
    expect(() => verifyBundledHtml("<link rel=\"stylesheet\" href=\"https://fonts.example.com/a.css\">")).toThrow(BundleError);
    const leaked = `<script id="cog-audit-data" type="application/json">${JSON.stringify({
      schema_version: 1,
      meta: { repo_root: "/secret/host/path" },
      nodes: [],
      edges: [],
      findings: [],
    })}</script>`;
    expect(() => verifyBundledHtml(leaked)).toThrow(BundleError);
  });

  test("CLI bundle returns exit 2 on missing flags and exit 1 on Tier 1 error", () => {
    const missing = runCli(["bundle", "--skeleton", "only.json"]);
    expect(missing.status).toBe(2);

    const repoDir = makeTempDir("cog-audit-bad-repo-");
    const outDir = makeTempDir("cog-audit-bad-out-");
    writeFixtureRepo(repoDir);
    const { skeletonPath } = collectRepository({ repoRoot: repoDir, outDir });
    const badDelta = path.join(outDir, "bad-delta.json");
    fs.writeFileSync(
      badDelta,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Bad delta referencing unknown node.",
        virtual_nodes: [],
        semantic_edges: [],
        findings: [
          {
            id: "F-001",
            category: "drift",
            severity: "low",
            topic_key: "bad_ref",
            title: "Unknown node",
            summary: "References a nonexistent node.",
            node_ids: ["persona:does_not_exist"],
            evidence: [{ path: "AGENTS.md", line_start: 1, line_end: 1, quote: "# Root Governance" }],
            recommendation: "Fix node reference.",
          },
        ],
      }),
      "utf8",
    );
    const badRes = runCli(["bundle", "--skeleton", skeletonPath, "--delta", badDelta, "--json"]);
    expect(badRes.status).toBe(1);
    const errJson = JSON.parse(badRes.stderr);
    expect(errJson.ok).toBe(false);
    expect(errJson.errors.length).toBeGreaterThan(0);
  });

  test("every authored file under ui/ is <= 500 lines, UTF-8 no BOM, LF, and offline", () => {
    const uiDir = path.resolve(import.meta.dir, "..", "ui");
    const authored = ["template.html", "styles.css", "tooltip.js", "layouts.js", "graph.js", "panels.js", "diff_export.js"];
    for (const file of authored) {
      const full = path.join(uiDir, file);
      const buf = fs.readFileSync(full);
      expect(buf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
      const text = buf.toString("utf8");
      expect(text.includes("\r\n")).toBe(false);
      const lineCount = text.replace(/\n$/, "").split("\n").length;
      expect(lineCount).toBeLessThanOrEqual(500);
      expect(text).not.toMatch(/\bfetch\s*\(/);
      expect(text).not.toMatch(/https?:\/\//i);
    }
    const graphText = fs.readFileSync(path.join(uiDir, "graph.js"), "utf8");
    const layoutsText = fs.readFileSync(path.join(uiDir, "layouts.js"), "utf8");
    expect(graphText).not.toContain("wheelSensitivity");
    expect(layoutsText).not.toContain("wheelSensitivity");
    expect(layoutsText.replace(/\n$/, "").split("\n").length).toBeLessThanOrEqual(350);
    const tooltipLines = fs.readFileSync(path.join(uiDir, "tooltip.js"), "utf8").replace(/\n$/, "").split("\n").length;
    expect(tooltipLines).toBeLessThanOrEqual(200);
    expect(fs.existsSync(path.join(uiDir, "vendor", "cytoscape.min.js"))).toBe(true);
  });

  test("bundled HTML embeds ui/layouts.js and v0.1.1 UI controls without wheelSensitivity", () => {
    const repoDir = makeTempDir("cog-audit-v011-ui-repo-");
    const outDir = makeTempDir("cog-audit-v011-ui-out-");
    writeFixtureRepo(repoDir);
    const { skeletonPath } = collectRepository({ repoRoot: repoDir, outDir });
    const deltaPath = path.join(outDir, "delta.json");
    fs.writeFileSync(
      deltaPath,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Clean v0.1.1 UI smoke test.",
        virtual_nodes: [],
        semantic_edges: [],
        findings: [],
      }),
      "utf8",
    );
    const res = bundleAuditHtml({ skeletonPath, deltaPath });
    const html = fs.readFileSync(res.htmlPath, "utf8");
    expect(html).toContain("C.layouts =");
    expect(html).toContain("Include low/medium deterministic");
    expect(html).toContain("budget-fallback-banner");
    expect(html).toContain("No budget rules configured in profile");
    expect(html).toContain("btn-toggle-summary");
    expect(html).toContain("Show full summary");
    expect(html).toContain("Cognitive High+");
    expect(html).toContain("data-quick-focus=");
    expect(html).toContain("mkPill(\"deterministic\", \"Deterministic\")");
    expect(html).toContain("Click any finding card to zoom graph");
    // Assert zero custom wheelSensitivity in our authored app script block (vendored cytoscape.min.js defines the option).
    const appScripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
    expect(appScripts.length).toBeGreaterThanOrEqual(2);
    const authoredAppJs = appScripts[appScripts.length - 1]?.[1] ?? "";
    expect(authoredAppJs).not.toContain("wheelSensitivity");
  });
});
