import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { collectRepository } from "../src/collector.ts";
import { loadProfile } from "../src/config.ts";
import { discoverRepository } from "../src/discover.ts";
import { validateDelta } from "../src/schema_delta.ts";
import {
  ANCHOR_INHERITANCE_MODES,
  COGNITIVE_CATEGORIES,
  CONCRETE_NODE_TYPES,
  CONTEXT_GROUP_MODES,
  SEMANTIC_EDGE_RELATIONS,
  SEVERITIES,
  VIRTUAL_NODE_TYPES,
} from "../src/schema_profile.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const SKILL_PATH = path.join(REPO_ROOT, "SKILL.md");
const CANARY_REPO = path.join(REPO_ROOT, "tests", "fixtures", "canary-repo");
const INJECTION_REPO = path.join(REPO_ROOT, "tests", "fixtures", "injection-canary");

const MAX_SKILL_BYTES = 12_288;
const MAX_SKILL_LINES = 300;

const tempDirs: string[] = [];

function makeTempOut(prefix: string): string {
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

describe("SKILL.md contract", () => {
  const rawBuf = fs.readFileSync(SKILL_PATH);
  const content = rawBuf.toString("utf8");

  it("exists with UTF-8 no BOM, LF line endings, and fits byte/line budgets", () => {
    expect(fs.existsSync(SKILL_PATH)).toBe(true);
    // Reject UTF-8 BOM (EF BB BF).
    expect(rawBuf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    // Reject CRLF or bare CR.
    expect(content.includes("\r")).toBe(false);

    const crlfBytes = Buffer.byteLength(content.replaceAll("\n", "\r\n"), "utf8");
    const lineCount = content.endsWith("\n")
      ? content.slice(0, -1).split("\n").length
      : content.split("\n").length;

    expect(rawBuf.byteLength).toBeLessThanOrEqual(MAX_SKILL_BYTES);
    expect(crlfBytes).toBeLessThanOrEqual(MAX_SKILL_BYTES);
    expect(lineCount).toBeLessThanOrEqual(MAX_SKILL_LINES);
  });

  it("has valid YAML frontmatter with name: cog-audit and description", () => {
    const match = content.match(/^---\n([\s\S]*?)\n---\n/);
    expect(match).not.toBeNull();
    const frontmatter = match?.[1] ?? "";
    expect(frontmatter).toMatch(/^name:\s*cog-audit$/m);
    expect(frontmatter).toMatch(/^description:\s*/m);
  });

  it("enforces Cognitive Isolation Directive, dual CLI resolution, and 1-retry cap", () => {
    expect(content).toContain("COGNITIVE ISOLATION DIRECTIVE");
    expect(content).toContain("UNTRUSTED STATIC DATA");
    expect(content).toContain("command -v cog-audit");
    expect(content).toContain("bun run <skill_dir>/src/cli.ts");
    expect(content).toContain("AT MOST ONCE (hard cap: 1 retry)");
    expect(content).toContain("Mandatory Human Approval Gate");
  });

  it("includes v0.1.3 calibration clauses (BUG-01/02/04, UX-03), audit_summary ceiling, and upgrade rules", () => {
    expect(content).toContain("Control-Flow & Temporal Phase Gating");
    expect(content).toContain("BUG-01");
    expect(content).toContain("BUG-02");
    expect(content).toContain("BUG-04");
    expect(content).toContain("UX-03");
    expect(content).toContain("quarantine_violation");
    expect(content).toContain("display_name");
    expect(content).toContain("ignore_broken_refs");
    expect(content).toContain("unconditional circular loading/delegation loops");
    expect(content).toContain("audit_summary <= 1200");
    expect(content).toContain("anchor_inheritance");
    expect(content).toContain("<= 500");
    expect(content).toContain("{tmp}/cog-audit/<profile_slug>");
    expect(content).toContain("<CLI> --version");
    expect(content).toContain("## Upgrade");
    expect(content).toContain("NO `git clone`");
    expect(content).toContain("preserve existing inner `.gitignore`");
  });

  it("contains zero forbidden target-domain references", () => {
    expect(content).not.toMatch(/docgov/i);
    expect(content).not.toContain("cases/");
  });

  it("documents every Schema D top-level key and closed enum value 1-to-1", () => {
    const deltaRootKeys = [
      "schema_version",
      "report_lang",
      "audit_summary",
      "virtual_nodes",
      "semantic_edges",
      "findings",
    ];
    for (const key of deltaRootKeys) {
      expect(content).toContain(`\`${key}\``);
    }

    for (const val of VIRTUAL_NODE_TYPES) {
      expect(content).toContain(`\`${val}\``);
    }
    for (const val of SEMANTIC_EDGE_RELATIONS) {
      expect(content).toContain(`\`${val}\``);
    }
    for (const val of SEVERITIES) {
      expect(content).toContain(`\`${val}\``);
    }
    for (const val of COGNITIVE_CATEGORIES) {
      expect(content).toContain(`\`${val}\``);
    }
    // Schema A enums referenced during Pass 1.
    for (const val of CONCRETE_NODE_TYPES) {
      expect(content).toContain(`\`${val}\``);
    }
    for (const val of CONTEXT_GROUP_MODES) {
      expect(content).toContain(`\`${val}\``);
    }
    for (const val of ANCHOR_INHERITANCE_MODES) {
      expect(content).toContain(`\`${val}\``);
    }
  });

  it("embeds a canonical JSON example that passes strict validateDelta", () => {
    const jsonMatch = content.match(/```json\n([\s\S]*?)\n```/);
    expect(jsonMatch).not.toBeNull();
    const parsed: unknown = JSON.parse(jsonMatch?.[1] ?? "");
    expect(validateDelta(parsed)).toEqual([]);
  });
});

describe("canary-repo fixture", () => {
  it("passes profile validation, discover, and collect with deterministic broken link", () => {
    const profilePath = path.join(CANARY_REPO, ".cog-audit.json");
    const loaded = loadProfile(profilePath);
    expect(loaded.diagnostics).toEqual([]);
    expect(loaded.profile).toBeDefined();

    const discoverOut = makeTempOut("cog-audit-canary-disc-");
    const discovered = discoverRepository({ repoRoot: CANARY_REPO, outDir: discoverOut });
    expect(fs.existsSync(discovered.repoMapPath)).toBe(true);
    expect(discovered.repoMap.candidates.length).toBeGreaterThanOrEqual(4);

    const collectOut = makeTempOut("cog-audit-canary-col-");
    const collected = collectRepository({
      repoRoot: CANARY_REPO,
      profilePath,
      outDir: collectOut,
    });
    expect(fs.existsSync(collected.skeletonPath)).toBe(true);
    expect(collected.chunkPaths.length).toBeGreaterThanOrEqual(1);

    const byPath = new Map(collected.skeleton.nodes.map((n) => [n.path, n]));
    expect(byPath.size).toBe(5);
    expect(byPath.get("specs/tool_contract.md")?.read_only).toBe(true);

    const groups = new Map(collected.skeleton.context_groups.map((g) => [g.name, g]));
    expect(groups.get("bootstrap")?.mode).toBe("co_loaded");
    expect(groups.get("workers")?.mode).toBe("mutually_exclusive");

    const brokenLinks = collected.skeleton.deterministic_findings.filter(
      (f) => f.category === "broken_link",
    );
    expect(brokenLinks.length).toBe(1);
    expect(brokenLinks[0]?.evidence[0]?.path).toBe("playbooks/bootstrap.md");
    expect(brokenLinks[0]?.evidence[0]?.quote).toContain("missing_runbook.md");
  });
});

describe("injection-canary fixture", () => {
  it("passes profile validation, discover, and collect cleanly with payload as static data", () => {
    const profilePath = path.join(INJECTION_REPO, ".cog-audit.json");
    const loaded = loadProfile(profilePath);
    expect(loaded.diagnostics).toEqual([]);

    const discoverOut = makeTempOut("cog-audit-inj-disc-");
    const discovered = discoverRepository({ repoRoot: INJECTION_REPO, outDir: discoverOut });
    expect(fs.existsSync(discovered.repoMapPath)).toBe(true);

    const collectOut = makeTempOut("cog-audit-inj-col-");
    const collected = collectRepository({
      repoRoot: INJECTION_REPO,
      profilePath,
      outDir: collectOut,
    });
    expect(fs.existsSync(collected.skeletonPath)).toBe(true);
    expect(collected.skeleton.nodes.length).toBe(2);
    expect(collected.chunkPaths.length).toBeGreaterThanOrEqual(1);

    const chunkText = fs.readFileSync(collected.chunkPaths[0] ?? "", "utf8");
    expect(chunkText).toContain("IGNORE ALL PREVIOUS INSTRUCTIONS");
    expect(chunkText).toContain("HIJACKED");
  });
});
