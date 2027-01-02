import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { bundleAuditHtml } from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";
import { DEFAULT_SINGLE_PASS_MAX_TOKENS } from "../src/config.ts";
import { extractPayloadFromHtml } from "../src/diff.ts";

const SCALE_CANARY_DIR = path.resolve(import.meta.dir, "fixtures", "scale-canary");
const CLI_PATH = path.resolve(import.meta.dir, "..", "src", "cli.ts");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runCli(args: string[]): { status: number; stdout: string; stderr: string } {
  const proc = Bun.spawnSync(["bun", "run", CLI_PATH, ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    status: proc.exitCode ?? -1,
    stdout: proc.stdout.toString("utf8"),
    stderr: proc.stderr.toString("utf8"),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("skeleton-brief.md, token gate, and scale-canary fixture", () => {
  test("collect on scale-canary writes compact ordered skeleton-brief.md and suppresses dir/** broken refs", () => {
    const outDir = makeTempDir("cog-audit-scale-brief-");
    const cliRes = runCli([
      "collect",
      "--repo", SCALE_CANARY_DIR,
      "--out", outDir,
      "--json",
    ]);
    expect(cliRes.status).toBe(0);
    const parsed = JSON.parse(cliRes.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.skeleton_brief_path).toBe(path.join(outDir, "skeleton-brief.md"));
    expect(parsed.single_pass_max_tokens).toBe(DEFAULT_SINGLE_PASS_MAX_TOKENS);
    expect(parsed.recommended_regime).toBe("single_pass");
    expect(parsed.estimated_tokens).toBe(parsed.meta.total_estimated_tokens);
    expect(parsed.counts.nodes).toBeGreaterThanOrEqual(12);
    expect(parsed.counts.context_groups).toBe(3);
    expect(parsed.counts.structural_edges).toBeGreaterThan(20);

    const skeletonRaw = fs.readFileSync(parsed.skeleton_path, "utf8");
    const briefRaw = fs.readFileSync(parsed.skeleton_brief_path, "utf8");
    const skeleton = JSON.parse(skeletonRaw);

    // Exact 5-section order per Spec 005 Section 2.2.
    const headings = [
      "## 1. Header & Regime Summary",
      "## 2. Context Groups",
      "## 3. Node Inventory Table",
      "## 4. Deterministic Findings Summary",
      "## 5. Topology Summary",
    ];
    let lastPos = -1;
    for (const heading of headings) {
      const idx = briefRaw.indexOf(heading);
      expect(idx).toBeGreaterThan(lastPos);
      lastPos = idx;
    }

    // Hard exclusions and compactness.
    expect(briefRaw).not.toContain('"structural_edges"');
    expect(briefRaw).not.toContain('"raw_ref"');
    expect(briefRaw).toContain("override the execution regime conversationally");
    expect(briefRaw).toContain("anchor_inheritance: `inherited`");
    expect(briefRaw).toContain("anchor_inheritance: `isolated`");
    expect(briefRaw).toContain("## 4. Deterministic Findings Summary\n\nNone.");
    expect(briefRaw).toContain("skeleton.json");
    expect(briefRaw).not.toContain("work/evals");
    expect(briefRaw.includes("\r\n")).toBe(false);
    expect(Buffer.byteLength(briefRaw, "utf8")).toBeLessThan(Buffer.byteLength(skeletonRaw, "utf8"));

    // Verify bare and nested dir/** refs in scale-canary produce zero broken_ref findings.
    const evalFindings = skeleton.deterministic_findings.filter((f: { summary: string }) =>
      f.summary.includes("work/evals"),
    );
    expect(evalFindings).toEqual([]);

    // Verify text summary echoes brief path and regime metadata.
    const textRes = runCli(["collect", "--repo", SCALE_CANARY_DIR, "--out", outDir]);
    expect(textRes.status).toBe(0);
    expect(textRes.stdout).toContain(`Brief: ${path.join(outDir, "skeleton-brief.md")}`);
    expect(textRes.stdout).toContain("Regime: single_pass (max: 1000000)");
  });

  test("enforces single_pass_max_tokens precedence (CLI > profile > default) and rejects invalid values", () => {
    const outDir = makeTempDir("cog-audit-scale-prec-");
    const profileDir = makeTempDir("cog-audit-scale-prof-");
    const baseProfile = JSON.parse(
      fs.readFileSync(path.join(SCALE_CANARY_DIR, ".cog-audit.json"), "utf8"),
    ) as Record<string, unknown>;

    // 1. Default 1000000 -> single_pass.
    const defRes = collectRepository({ repoRoot: SCALE_CANARY_DIR, outDir });
    expect(defRes.skeleton.meta.total_estimated_tokens).toBeGreaterThan(1000);
    expect(defRes.skeleton.meta.single_pass_max_tokens).toBe(1_000_000);
    expect(defRes.skeleton.meta.recommended_regime).toBe("single_pass");

    // 2. Profile override (1000) -> map_reduce.
    const lowProfilePath = path.join(profileDir, "low-threshold.json");
    fs.writeFileSync(
      lowProfilePath,
      JSON.stringify({ ...baseProfile, single_pass_max_tokens: 1000 }, null, 2),
      "utf8",
    );
    const profCli = runCli([
      "collect",
      "--repo", SCALE_CANARY_DIR,
      "--profile", lowProfilePath,
      "--out", outDir,
      "--json",
    ]);
    expect(profCli.status).toBe(0);
    const profJson = JSON.parse(profCli.stdout);
    expect(profJson.single_pass_max_tokens).toBe(1000);
    expect(profJson.recommended_regime).toBe("map_reduce");

    // 3. CLI override beats profile in both directions.
    const raiseCli = runCli([
      "collect",
      "--repo", SCALE_CANARY_DIR,
      "--profile", lowProfilePath,
      "--out", outDir,
      "--single-pass-max-tokens", "50000",
      "--json",
    ]);
    expect(raiseCli.status).toBe(0);
    const raiseJson = JSON.parse(raiseCli.stdout);
    expect(raiseJson.single_pass_max_tokens).toBe(50_000);
    expect(raiseJson.recommended_regime).toBe("single_pass");

    const highProfilePath = path.join(profileDir, "high-threshold.json");
    fs.writeFileSync(
      highProfilePath,
      JSON.stringify({ ...baseProfile, single_pass_max_tokens: 500_000 }, null, 2),
      "utf8",
    );
    const lowerCli = runCli([
      "collect",
      "--repo", SCALE_CANARY_DIR,
      "--profile", highProfilePath,
      "--out", outDir,
      "--single-pass-max-tokens", "1000",
      "--json",
    ]);
    expect(lowerCli.status).toBe(0);
    const lowerJson = JSON.parse(lowerCli.stdout);
    expect(lowerJson.single_pass_max_tokens).toBe(1000);
    expect(lowerJson.recommended_regime).toBe("map_reduce");

    // 4. Invalid CLI values exit non-zero with structured INVALID_ARGUMENT error.
    for (const bad of ["0", "-500", "999", "12.5", "abc"]) {
      const badRes = runCli([
        "collect",
        "--repo", SCALE_CANARY_DIR,
        "--out", outDir,
        "--single-pass-max-tokens", bad,
        "--json",
      ]);
      expect(badRes.status).toBe(2);
      const errJson = JSON.parse(badRes.stderr);
      expect(errJson.ok).toBe(false);
      expect(errJson.code).toBe("INVALID_ARGUMENT");
    }
  });

  test("bundle propagates threshold/regime into payload.meta and preserves legacy snapshots without those fields", () => {
    const outLegacy = makeTempDir("cog-audit-legacy-out-");
    const outModern = makeTempDir("cog-audit-modern-out-");

    // Modern snapshot with CLI override -> map_reduce.
    const modernCol = collectRepository({
      repoRoot: SCALE_CANARY_DIR,
      outDir: outModern,
      singlePassMaxTokens: 1000,
    });
    const deltaPath = path.join(outModern, "delta.json");
    fs.writeFileSync(
      deltaPath,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Scale canary regime propagation verification.",
        virtual_nodes: [],
        semantic_edges: [],
        findings: [],
      }),
      "utf8",
    );

    // Legacy v0.1.0-v0.1.3 skeleton lacking single_pass_max_tokens / recommended_regime.
    const legacySkeleton = JSON.parse(fs.readFileSync(modernCol.skeletonPath, "utf8"));
    delete legacySkeleton.meta.single_pass_max_tokens;
    delete legacySkeleton.meta.recommended_regime;
    const legacySkeletonPath = path.join(outLegacy, "skeleton.json");
    fs.writeFileSync(legacySkeletonPath, JSON.stringify(legacySkeleton, null, 2), "utf8");

    const legacyBundle = bundleAuditHtml({
      skeletonPath: legacySkeletonPath,
      deltaPath,
      outPath: path.join(outLegacy, "cog-audit.html"),
    });
    const legacyPayload = extractPayloadFromHtml(fs.readFileSync(legacyBundle.htmlPath, "utf8"));
    expect(legacyPayload.meta.single_pass_max_tokens).toBeUndefined();
    expect(legacyPayload.meta.recommended_regime).toBeUndefined();

    // Modern bundle comparing against legacy snapshot works cleanly.
    const modernBundle = bundleAuditHtml({
      skeletonPath: modernCol.skeletonPath,
      deltaPath,
      compareHtmlPath: legacyBundle.htmlPath,
      outPath: path.join(outModern, "cog-audit.html"),
    });
    const modernPayload = extractPayloadFromHtml(fs.readFileSync(modernBundle.htmlPath, "utf8"));
    expect(modernPayload.meta.single_pass_max_tokens).toBe(1000);
    expect(modernPayload.meta.recommended_regime).toBe("map_reduce");
    expect(modernPayload.diff).not.toBeNull();
  });
});
