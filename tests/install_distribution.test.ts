import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeZipArchive } from "../scripts/archive_util.ts";
import { bundleAuditHtml } from "../src/bundler.ts";
import { collectRepository } from "../src/collector.ts";
import { COG_AUDIT_VERSION, getCliVersion, toPosixRelative } from "../src/config.ts";
import { discoverRepository } from "../src/discover.ts";
import {
  SKILL_TEXT_ASSETS,
  getEmbeddedAsset,
  isCompiledBinary,
  normalizeAssetKey,
  setEmbeddedAssets,
} from "../src/embedded_assets.ts";
import { normalizeRepoPath } from "../src/glob.ts";
import { isHardBlocked, isSelfSkillPath, isWithinRepoRoot } from "../src/ignore.ts";
import { installExecutableAtomically, installSkill } from "../src/install.ts";

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const CLI_PATH = path.join(REPO_ROOT, "src", "cli.ts");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeText(root: string, relPosix: string, content: string): string {
  const abs = path.join(root, ...relPosix.split("/"));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
  return abs;
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  writeText(dir, ".gitignore", "*.log\n");
  writeText(dir, "AGENTS.md", "# Test Repo\nInitial governance file.\n");
  execFileSync("git", ["add", ".gitignore", "AGENTS.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "chore: initial fixture"], { cwd: dir, stdio: "ignore" });
}

function gitStatus(dir: string): string {
  return execFileSync("git", ["status", "--porcelain", "-uall"], {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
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
  setEmbeddedAssets(null);
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("install inner .gitignore isolation", () => {
  test("default install writes '*' inner .gitignore leaving git status clean and target ignore untouched", () => {
    const repo = makeTempDir("cog-audit-gi-default-");
    initGitRepo(repo);
    const excludePath = path.join(repo, ".git", "info", "exclude");
    const rootIgnoreBefore = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
    const excludeBefore = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : null;

    const result = installSkill({ scope: "repo", repoRoot: repo, ide: "all" });
    expect(result.mode).toBe("dev_skill_only");
    expect(result.binary_copied).toBe(false);
    expect(result.gitignore_mode).toBe("ignore_all");
    expect(result.installed_dirs).toHaveLength(2);

    const agDir = path.join(repo, ".agents", "skills", "cog-audit");
    const ccDir = path.join(repo, ".claude", "skills", "cog-audit");
    expect(fs.readFileSync(path.join(agDir, ".gitignore"), "utf8")).toBe("*\n");
    expect(fs.readFileSync(path.join(ccDir, ".gitignore"), "utf8")).toBe("*\n");
    expect(fs.existsSync(path.join(agDir, "SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(agDir, "references", "cognitive-rules.md"))).toBe(true);
    expect(fs.existsSync(path.join(ccDir, "references", "cognitive-rules.md"))).toBe(true);
    expect(fs.existsSync(path.join(agDir, "references", "flow-extraction.md"))).toBe(true);
    expect(fs.existsSync(path.join(ccDir, "references", "flow-extraction.md"))).toBe(true);
    expect(fs.readFileSync(path.join(agDir, "VERSION"), "utf8").trim()).toBe(COG_AUDIT_VERSION);
    expect(fs.existsSync(path.join(agDir, "bin"))).toBe(false);

    expect(gitStatus(repo)).toBe("");
    expect(fs.readFileSync(path.join(repo, ".gitignore"), "utf8")).toBe(rootIgnoreBefore);
    const excludeAfter = fs.existsSync(excludePath) ? fs.readFileSync(excludePath, "utf8") : null;
    expect(excludeAfter).toBe(excludeBefore);
  });

  test("--track-skill writes 'bin/' inner .gitignore tracking skill files while ignoring bin/", () => {
    const repo = makeTempDir("cog-audit-gi-track-");
    initGitRepo(repo);
    const rootIgnoreBefore = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");

    const result = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity", trackSkill: true });
    expect(result.gitignore_mode).toBe("track_skill");
    const agDir = path.join(repo, ".agents", "skills", "cog-audit");
    expect(fs.readFileSync(path.join(agDir, ".gitignore"), "utf8")).toBe("bin/\n");

    // Simulate a downloaded platform binary inside bin/.
    writeText(agDir, "bin/cog-audit", "binary-stub");
    const statusLines = gitStatus(repo).split("\n").filter(Boolean);
    expect(statusLines).toContain("?? .agents/skills/cog-audit/.gitignore");
    expect(statusLines).toContain("?? .agents/skills/cog-audit/SKILL.md");
    expect(statusLines).toContain("?? .agents/skills/cog-audit/references/cognitive-rules.md");
    expect(statusLines).toContain("?? .agents/skills/cog-audit/references/flow-extraction.md");
    expect(statusLines).toContain("?? .agents/skills/cog-audit/VERSION");
    expect(statusLines.some((l) => l.includes("/bin/"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, ".gitignore"), "utf8")).toBe(rootIgnoreBefore);
  });

  test("--no-gitignore omits inner .gitignore and leaves files untracked", () => {
    const repo = makeTempDir("cog-audit-gi-none-");
    initGitRepo(repo);

    const result = installSkill({ scope: "repo", repoRoot: repo, ide: "claude", noGitignore: true });
    expect(result.gitignore_mode).toBe("none");
    const ccDir = path.join(repo, ".claude", "skills", "cog-audit");
    expect(fs.existsSync(path.join(ccDir, ".gitignore"))).toBe(false);

    const statusLines = gitStatus(repo).split("\n").filter(Boolean);
    expect(statusLines).toContain("?? .claude/skills/cog-audit/SKILL.md");
    expect(statusLines).toContain("?? .claude/skills/cog-audit/VERSION");
  });

  test("CLI install and --version enforce flag validation cleanly", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
    const ver = runCli(["--version"]);
    expect(ver.status).toBe(0);
    expect(ver.stdout.trim()).toBe(pkg.version);
    expect(runCli(["-v"]).stdout.trim()).toBe(pkg.version);

    expect(runCli(["install", "--track-skill", "--no-gitignore"]).status).toBe(2);
    expect(runCli(["install", "--scope", "global", "--repo", REPO_ROOT]).status).toBe(2);
    expect(runCli(["install", "--scope", "invalid"]).status).toBe(2);
    expect(runCli(["install", "--ide", "invalid"]).status).toBe(2);

    const repo = makeTempDir("cog-audit-cli-install-");
    const res = runCli(["install", "--scope", "repo", "--repo", repo, "--ide", "antigravity", "--json"]);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as {
      ok: boolean;
      command: string;
      gitignore_mode: string;
      installed_dirs: { gitignore_status: string }[];
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("install");
    expect(parsed.gitignore_mode).toBe("ignore_all");
    expect(parsed.installed_dirs).toHaveLength(1);
    expect(parsed.installed_dirs[0]?.gitignore_status).toBe("written");
  });

  test("reinstall/upgrade preserves existing inner .gitignore unless overridden", () => {
    const repo = makeTempDir("cog-audit-gi-preserve-");
    initGitRepo(repo);

    // First install with --track-skill writes 'bin/\n'.
    const first = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity", trackSkill: true });
    expect(first.installed_dirs[0]?.gitignore_status).toBe("written");
    const giPath = path.join(repo, ".agents", "skills", "cog-audit", ".gitignore");
    expect(fs.readFileSync(giPath, "utf8")).toBe("bin/\n");

    // Reinstall/upgrade without flags must preserve existing 'bin/\n' untouched.
    const upgrade = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity" });
    expect(upgrade.installed_dirs[0]?.gitignore_status).toBe("preserved");
    expect(fs.readFileSync(giPath, "utf8")).toBe("bin/\n");

    // Explicit --no-gitignore does not delete existing file and reports skipped.
    const noGi = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity", noGitignore: true });
    expect(noGi.installed_dirs[0]?.gitignore_status).toBe("skipped");
    expect(fs.readFileSync(giPath, "utf8")).toBe("bin/\n");

    // Custom .gitignore content is also preserved on upgrade without flags while rules update.
    fs.writeFileSync(giPath, "bin/\ncustom.local\n", "utf8");
    const refPath = path.join(repo, ".agents", "skills", "cog-audit", "references", "cognitive-rules.md");
    fs.writeFileSync(refPath, "# Outdated rules\n", "utf8");
    const upgradeCustom = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity" });
    expect(upgradeCustom.installed_dirs[0]?.gitignore_status).toBe("preserved");
    expect(fs.readFileSync(giPath, "utf8")).toBe("bin/\ncustom.local\n");
    expect(fs.readFileSync(refPath, "utf8")).toContain("BUG-01");
  });

  test("embedded memory-only install writes and upgrades reference assets while preserving .gitignore", () => {
    const repo = makeTempDir("cog-audit-emb-inst-");
    expect(SKILL_TEXT_ASSETS).toContain("references/cognitive-rules.md");
    expect(SKILL_TEXT_ASSETS).toContain("references/flow-extraction.md");
    setEmbeddedAssets(
      {
        VERSION: "0.2.0\n",
        "SKILL.md": "# Embedded Skill\n",
        "references/cognitive-rules.md": "# Embedded Cognitive Rules Sentinel\n",
        "references/flow-extraction.md": "# Embedded Flow Extraction Sentinel\n",
      },
      { compiled: false },
    );
    installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity" });
    const skillDir = path.join(repo, ".agents", "skills", "cog-audit");
    const refPath = path.join(skillDir, "references", "cognitive-rules.md");
    const flowRefPath = path.join(skillDir, "references", "flow-extraction.md");
    const giPath = path.join(skillDir, ".gitignore");
    expect(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8")).toBe("# Embedded Skill\n");
    expect(fs.readFileSync(refPath, "utf8")).toBe("# Embedded Cognitive Rules Sentinel\n");
    expect(fs.readFileSync(flowRefPath, "utf8")).toBe("# Embedded Flow Extraction Sentinel\n");

    fs.writeFileSync(giPath, "custom-keep\n", "utf8");
    setEmbeddedAssets(
      {
        VERSION: "0.2.0\n",
        "SKILL.md": "# Embedded Skill v2\n",
        "references/cognitive-rules.md": "# Embedded Cognitive Rules v2\n",
        "references/flow-extraction.md": "# Embedded Flow Extraction v2\n",
      },
      { compiled: false },
    );
    const upgraded = installSkill({ scope: "repo", repoRoot: repo, ide: "antigravity" });
    expect(upgraded.installed_dirs[0]?.gitignore_status).toBe("preserved");
    expect(fs.readFileSync(giPath, "utf8")).toBe("custom-keep\n");
    expect(fs.readFileSync(refPath, "utf8")).toBe("# Embedded Cognitive Rules v2\n");
    expect(fs.readFileSync(flowRefPath, "utf8")).toBe("# Embedded Flow Extraction v2\n");
  });

  test("installExecutableAtomically hardlinks second destination on same filesystem", () => {
    const root = makeTempDir("cog-audit-hardlink-");
    const srcBin = writeText(root, "src/cog-audit-stub", "fake-binary-payload-v0.1.1");
    const destA = path.join(root, "ide-a");
    const destB = path.join(root, "ide-b");

    const first = installExecutableAtomically(srcBin, destA);
    expect(first.linkMode).toBe("copied");
    const second = installExecutableAtomically(srcBin, destB, first.path);
    expect(second.linkMode).toBe("hardlinked");

    const statA = fs.statSync(first.path);
    const statB = fs.statSync(second.path);
    expect(statA.ino).toBe(statB.ino);
    expect(fs.readFileSync(second.path, "utf8")).toBe("fake-binary-payload-v0.1.1");
  });
});

describe("anti-self-audit exclusion", () => {
  test("isSelfSkillPath and isHardBlocked match all 4 installed roots without blocking siblings", () => {
    const blocked = [
      ".agents/skills/cog-audit",
      ".agents/skills/cog-audit/SKILL.md",
      ".agent/skills/cog-audit/VERSION",
      ".claude/skills/cog-audit/bin/cog-audit",
      ".gemini/skills/cog-audit/SKILL.md",
      "packages/sub/.agents/skills/cog-audit/SKILL.md",
      ".agents\\skills\\cog-audit\\SKILL.md",
      ".Agents/Skills/Cog-Audit/SKILL.md",
    ];
    for (const p of blocked) {
      expect(isSelfSkillPath(p)).toBe(true);
      expect(isHardBlocked(p, !p.includes("."))).toBe(true);
    }

    const allowed = [
      "SKILL.md",
      ".agents/skills/cog-audit-notes/SKILL.md",
      ".agents/skills/sample/SKILL.md",
      ".claude/rules/core.md",
    ];
    for (const p of allowed) {
      expect(isSelfSkillPath(p)).toBe(false);
      expect(isHardBlocked(p, false)).toBe(false);
    }
  });

  test("discover and collect exclude installed cog-audit skill files while keeping sibling skills", () => {
    const repo = makeTempDir("cog-audit-self-audit-");
    const outDisc = makeTempDir("cog-audit-self-disc-");
    const outCol = makeTempDir("cog-audit-self-col-");

    writeText(repo, "AGENTS.md", "# Root\nRules.\n");
    writeText(repo, ".agents/skills/cog-audit/SKILL.md", "# Self Skill\n");
    writeText(repo, ".agent/skills/cog-audit/SKILL.md", "# Self Skill Agent\n");
    writeText(repo, ".claude/skills/cog-audit/SKILL.md", "# Self Skill Claude\n");
    writeText(repo, ".gemini/skills/cog-audit/SKILL.md", "# Self Skill Gemini\n");
    writeText(repo, ".agents/skills/other-skill/SKILL.md", "# Other Skill\n");
    writeText(
      repo,
      ".cog-audit.json",
      JSON.stringify({
        schema_version: 1,
        profile_name: "SelfAuditTest",
        anchors: ["AGENTS.md"],
        include: ["AGENTS.md", ".agents/**", ".agent/**", ".claude/**", ".gemini/**"],
      }),
    );

    const discovered = discoverRepository({ repoRoot: repo, outDir: outDisc });
    const discPaths = discovered.repoMap.candidates.map((c) => c.path);
    expect(discPaths).toContain("AGENTS.md");
    expect(discPaths).toContain(".agents/skills/other-skill/SKILL.md");
    expect(discPaths.some((p) => p.includes("/skills/cog-audit/"))).toBe(false);

    const collected = collectRepository({ repoRoot: repo, outDir: outCol });
    const colPaths = collected.skeleton.nodes.map((n) => n.path);
    expect(colPaths).toContain("AGENTS.md");
    expect(colPaths).toContain(".agents/skills/other-skill/SKILL.md");
    expect(colPaths.some((p) => p.includes("/skills/cog-audit/"))).toBe(false);
  });
});

describe("embedded assets dual-mode bundling", () => {
  test("bundles from memory without reading ui/ on disk and normalizes backslash keys", () => {
    const repo = makeTempDir("cog-audit-emb-repo-");
    const outDir = makeTempDir("cog-audit-emb-out-");
    writeText(repo, "AGENTS.md", "# Root\nRule text.\n");
    writeText(
      repo,
      ".cog-audit.json",
      JSON.stringify({
        schema_version: 1,
        profile_name: "EmbeddedBundle",
        anchors: ["AGENTS.md"],
        include: ["AGENTS.md"],
      }),
    );
    const { skeletonPath, skeleton } = collectRepository({ repoRoot: repo, outDir });
    const deltaPath = path.join(outDir, "delta.json");
    fs.writeFileSync(
      deltaPath,
      JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Clean embedded asset round-trip verification.",
        virtual_nodes: [],
        semantic_edges: [],
        findings: [],
      }),
    );

    const uiDir = path.join(REPO_ROOT, "ui");
    const uiFiles = [
      "template.html", "styles.css", "styles_panels.css", "vendor/cytoscape.min.js",
      "panels.js", "inspector.js", "diff_engine.js", "diff_export.js",
      "tooltip.js", "layouts.js", "flows.js", "graph.js",
    ];
    const assetMap: Record<string, string> = { VERSION: "9.9.9\n" };
    for (const rel of uiFiles) {
      assetMap[`ui/${rel}`] = fs.readFileSync(path.join(uiDir, ...rel.split("/")), "utf8");
    }
    assetMap["ui/styles.css"] = `/* embedded-sentinel */\n${assetMap["ui/styles.css"]}`;
    assetMap["ui/styles_panels.css"] = `/* embedded-panels-sentinel */\n${assetMap["ui/styles_panels.css"]}`;

    setEmbeddedAssets(assetMap, { compiled: true });
    expect(isCompiledBinary()).toBe(true);
    expect(getCliVersion()).toBe("9.9.9");
    expect(getEmbeddedAsset("ui\\vendor\\cytoscape.min.js")).toBe(assetMap["ui/vendor/cytoscape.min.js"] ?? null);
    expect(skeleton.nodes).toHaveLength(1);

    const readSpy = spyOn(fs, "readFileSync");
    try {
      const bundled = bundleAuditHtml({ skeletonPath, deltaPath });
      const html = fs.readFileSync(bundled.htmlPath, "utf8");
      expect(html).toContain("/* embedded-sentinel */");
      expect(html).toContain("/* embedded-panels-sentinel */");
      expect(html).toContain("C.inspector =");
      expect(html).toContain("C.diffEngine =");
      expect(html).toContain("C.layouts =");
      expect(html).toContain("Include low/medium deterministic");
      const uiDiskReads = readSpy.mock.calls
        .map((c) => String(c[0]).replace(/\\/g, "/"))
        .filter((p) => p.includes("/cog-audit/ui/"));
      expect(uiDiskReads).toEqual([]);
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe("Win32 path parity, zip archive, llms.txt & governance invariants", () => {
  test("normalizes backslashes consistently across path helpers", () => {
    expect(normalizeAssetKey("./ui\\vendor\\cytoscape.min.js")).toBe("ui/vendor/cytoscape.min.js");
    expect(normalizeRepoPath(".\\rules\\alpha.md")).toBe("rules/alpha.md");
    expect(normalizeRepoPath("/docs\\guide.md")).toBe("docs/guide.md");
    const root = makeTempDir("cog-audit-winpath-");
    const nested = path.join(root, "a", "b.md");
    expect(toPosixRelative(nested, root)).toBe("a/b.md");
    expect(isWithinRepoRoot(nested, root)).toBe(true);
  });

  test("writeZipArchive emits valid local and EOCD ZIP headers", () => {
    const outDir = makeTempDir("cog-audit-zip-");
    const zipPath = path.join(outDir, "sample.zip");
    writeZipArchive(zipPath, [
      { name: "SKILL.md", data: Buffer.from("# Skill\n", "utf8"), mode: 0o100644 },
      { name: "bin\\cog-audit.exe", data: Buffer.from("MZ-stub", "utf8"), mode: 0o100755 },
    ]);
    const buf = fs.readFileSync(zipPath);
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    expect(buf.readUInt32LE(buf.length - 22)).toBe(0x06054b50);
    expect(buf.toString("latin1")).toContain("bin/cog-audit.exe");
  });

  test("llms.txt <= 2 KB, versions match, files <= 500L LF no BOM, and src/ui stay 100% offline", () => {
    const llmsPath = path.join(REPO_ROOT, "llms.txt");
    const llmsBuf = fs.readFileSync(llmsPath);
    const llmsText = llmsBuf.toString("utf8");
    expect(llmsBuf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
    expect(llmsText.includes("\r")).toBe(false);
    expect(llmsBuf.byteLength).toBeLessThanOrEqual(2048);
    expect(llmsText).toMatch(/git clone/i);
    expect(llmsText).toContain("active IDE");
    expect(llmsText).toContain("raw.githubusercontent.com");
    expect(llmsText).toContain("preserving inner `.gitignore`");
    expect(llmsText).toContain("references/cognitive-rules.md");
    expect(llmsText).toContain("references/flow-extraction.md");

    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { version: string };
    const skillText = fs.readFileSync(path.join(REPO_ROOT, "SKILL.md"), "utf8");
    expect(pkg.version).toBe("0.2.0");
    expect(COG_AUDIT_VERSION).toBe(pkg.version);
    expect(skillText).toMatch(new RegExp(`version:\\s*"${pkg.version.replace(/\./g, "\\.")}"`));

    const walkFiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "vendor" || entry.name === "fixtures") continue;
          out.push(...walkFiles(full));
        } else if (/\.(ts|js|css|html|sh|ps1)$/.test(entry.name)) {
          out.push(full);
        }
      }
      return out;
    };

    for (const rootName of ["src", "ui", "scripts", "tests"]) {
      for (const filePath of walkFiles(path.join(REPO_ROOT, rootName))) {
        const buf = fs.readFileSync(filePath);
        const text = buf.toString("utf8");
        expect(buf.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(false);
        expect(text.includes("\r")).toBe(false);
        const lineCount = text.replace(/\n$/, "").split("\n").length;
        expect(lineCount).toBeLessThanOrEqual(500);
        if (rootName === "src" || rootName === "ui") {
          expect(text).not.toMatch(/\bfetch\s*\(/);
          expect(text).not.toMatch(/https?:\/\//i);
        }
      }
    }
  });
});
