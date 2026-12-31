import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { discoverRepository } from "../src/discover.ts";
import { IgnoreEngine, isHardBlocked, resolveSafeRealPath } from "../src/ignore.ts";
import {
  sanitizeProfileSlug,
  resolveOutputDir,
} from "../src/config.ts";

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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ignore rules & hard-blocks", () => {
  test("blocks universal dirs, secrets, and binary extensions", () => {
    expect(isHardBlocked("node_modules", true)).toBe(true);
    expect(isHardBlocked(".git", true)).toBe(true);
    expect(isHardBlocked("dist/bundle.js", false)).toBe(true);
    expect(isHardBlocked(".env", false)).toBe(true);
    expect(isHardBlocked(".env.local", false)).toBe(true);
    expect(isHardBlocked("certs/private.pem", false)).toBe(true);
    expect(isHardBlocked("certs/server.key", false)).toBe(true);
    expect(isHardBlocked("auth/service_credentials.json", false)).toBe(true);
    expect(isHardBlocked("auth/app-secret.json", false)).toBe(true);
    expect(isHardBlocked("docs/deck.pdf", false)).toBe(true);
    expect(isHardBlocked("assets/logo.png", false)).toBe(true);
    expect(isHardBlocked("docs/guide.md", false)).toBe(false);
    expect(isHardBlocked("AGENTS.md", false)).toBe(false);
  });

  test("parses .gitignore, .aiignore, .claudeignore, and .cursorignore", () => {
    const repo = makeTempDir("cog-audit-ignore-");
    writeText(repo, ".gitignore", "# comment\nscratch/\n*.tmp.md\n");
    writeText(repo, ".aiignore", "private_notes/\n");
    writeText(repo, ".claudeignore", "drafts/wip.md\n");
    writeText(repo, ".cursorignore", "legacy.txt\n");

    const engine = new IgnoreEngine();
    engine.loadDirectory(repo, "", fs.realpathSync(repo));

    expect(engine.isIgnored("scratch", true)).toBe(true);
    expect(engine.isIgnored("notes/foo.tmp.md", false)).toBe(true);
    expect(engine.isIgnored("private_notes", true)).toBe(true);
    expect(engine.isIgnored("drafts/wip.md", false)).toBe(true);
    expect(engine.isIgnored("legacy.txt", false)).toBe(true);
    expect(engine.isIgnored("docs/readme.md", false)).toBe(false);

    const skipped = engine.getSkippedRules();
    expect(skipped).toContain(".gitignore: scratch/");
    expect(skipped).toContain(".gitignore: *.tmp.md");
    expect(skipped).toContain(".aiignore: private_notes/");
    expect(skipped).toContain(".claudeignore: drafts/wip.md");
    expect(skipped).toContain(".cursorignore: legacy.txt");
  });

  test("rejects symlinks resolving outside canonical repo root", () => {
    const repo = makeTempDir("cog-audit-sym-repo-");
    const outside = makeTempDir("cog-audit-sym-out-");
    const outsideFile = writeText(outside, "escape.md", "# Secret");
    const linkPath = path.join(repo, "escape.md");

    fs.symlinkSync(outsideFile, linkPath);
    const canonicalRoot = fs.realpathSync(repo);
    expect(resolveSafeRealPath(linkPath, canonicalRoot)).toBeNull();
  });
});

describe("config helpers", () => {
  test("sanitizes profile slugs and resolves {tmp} via os.tmpdir()", () => {
    expect(sanitizeProfileSlug("My Agent Repo!")).toBe("my-agent-repo");
    expect(sanitizeProfileSlug("---")).toBe("repo");
    const resolved = resolveOutputDir("{tmp}/custom-out", "Demo Repo");
    expect(resolved).toBe(path.resolve(path.join(os.tmpdir(), "custom-out")));
    expect(resolved).not.toContain("%TEMP%");
    const defaultOut = resolveOutputDir(undefined, "Demo Repo");
    expect(defaultOut).toBe(
      path.join(os.tmpdir(), "cog-audit", "demo-repo"),
    );
  });
});

describe("discoverRepository (Pass 1)", () => {
  test("discovers agentic bypass at depth 3, excludes ephemeral dirs, and flags truncated_dirs", () => {
    const repo = makeTempDir("cog-audit-disc-");
    const outDir = makeTempDir("cog-audit-out-");
    const outside = makeTempDir("cog-audit-outside-");

    writeText(repo, ".gitignore", "ignored_dir/\n");
    writeText(repo, "ignored_dir/skip.md", "# Ignored\nShould not appear.");
    writeText(repo, ".env", "API_KEY=secret\n");
    writeText(repo, "AGENTS.md", "# Repo Rules\nAlways follow specs.\n");
    writeText(
      repo,
      ".agents/skills/sample/SKILL.md",
      "---\nname: sample\ndescription: demo\n---\n# Sample Skill\nRuns cleanly.\n",
    );
    writeText(repo, ".claude/cache/session.md", "# Ephemeral cache\n");
    writeText(repo, ".claude/notes.local.md", "# Ephemeral local\n");
    writeText(repo, ".claude/rules/core.md", "# Core Rule\nStay deterministic.\n");
    writeText(repo, "docs/archive/2025/old.md", "# Old Doc\n");
    writeText(repo, "docs/archive/2026/new.md", "# New Doc\n");
    writeText(repo, "docs/archive/index.md", "# Archive Index\n");

    const outsideSecret = writeText(outside, "leak.md", "# Outside Secret\n");
    fs.symlinkSync(outsideSecret, path.join(repo, "outside-link.md"));

    const { repoMap, repoMapPath } = discoverRepository({
      repoRoot: repo,
      outDir,
      maxDepth: 2,
    });

    expect(fs.existsSync(repoMapPath)).toBe(true);
    const paths = repoMap.candidates.map((c) => c.path);

    // High-signal root doc
    const agents = repoMap.candidates.find((c) => c.path === "AGENTS.md");
    expect(agents?.signal).toBe("agentic_standard");
    expect(agents?.via_agentic_bypass).toBe(false);

    // Depth 3 agentic bypass
    const skill = repoMap.candidates.find(
      (c) => c.path === ".agents/skills/sample/SKILL.md",
    );
    expect(skill).toBeDefined();
    expect(skill?.depth).toBe(3);
    expect(skill?.signal).toBe("agentic_standard");
    expect(skill?.via_agentic_bypass).toBe(true);
    expect(skill?.frontmatter_keys).toEqual(["name", "description"]);
    expect(skill?.h1).toBe("Sample Skill");

    // Non-ephemeral agentic rule included
    expect(paths).toContain(".claude/rules/core.md");

    // Ephemeral, ignored, secret, and escaping symlink excluded
    expect(paths).not.toContain(".claude/cache/session.md");
    expect(paths).not.toContain(".claude/notes.local.md");
    expect(paths).not.toContain("ignored_dir/skip.md");
    expect(paths).not.toContain(".env");
    expect(paths).not.toContain("outside-link.md");
    expect(repoMap.ignored_by_repo_rules).toContain(".gitignore: ignored_dir/");

    // Depth 2 truncation (docs/archive has child dirs at depth 3)
    expect(paths).toContain("docs/archive/index.md");
    expect(paths).not.toContain("docs/archive/2025/old.md");
    const truncated = repoMap.truncated_dirs.find(
      (d) => d.path === "docs/archive",
    );
    expect(truncated).toBeDefined();
    expect(truncated?.depth).toBe(2);
    expect(truncated?.child_dirs).toEqual(["2025", "2026"]);
    expect(truncated?.text_file_count).toBe(3);

    // Targeted --path override expands truncated subtree
    const targeted = discoverRepository({
      repoRoot: repo,
      outDir,
      maxDepth: 2,
      paths: ["docs/archive"],
    });
    const targetedPaths = targeted.repoMap.candidates.map((c) => c.path);
    expect(targetedPaths).toContain("docs/archive/2025/old.md");
    expect(targetedPaths).toContain("docs/archive/2026/new.md");
  });

  test("flags possible_data_dirs using metadata only with zero file reads inside", () => {
    const repo = makeTempDir("cog-audit-data-");
    const outDir = makeTempDir("cog-audit-data-out-");

    // high_binary_ratio: 3 PDFs + 2 MDs = 60% binary
    writeText(repo, "exports/a.pdf", "pdf");
    writeText(repo, "exports/b.pdf", "pdf");
    writeText(repo, "exports/c.docx", "docx");
    writeText(repo, "exports/summary.md", "# Sensitive Summary\n");
    writeText(repo, "exports/notes.md", "# Sensitive Notes\n");

    // date_or_uuid_subfolders: 3 ISO-date subdirectories
    writeText(repo, "records/2026-01-alpha/entry.md", "# Entry 1\n");
    writeText(repo, "records/2026-02-beta/entry.md", "# Entry 2\n");
    writeText(repo, "records/2026-03-gamma/entry.md", "# Entry 3\n");

    writeText(repo, "README.md", "# Safe Root\n");

    const readSpy = spyOn(fs, "readFileSync");
    try {
      const { repoMap } = discoverRepository({ repoRoot: repo, outDir });

      const exportsDir = repoMap.possible_data_dirs.find(
        (d) => d.path === "exports",
      );
      expect(exportsDir?.reason).toBe("high_binary_ratio");
      expect(exportsDir?.total_files).toBe(5);
      expect(exportsDir?.extension_counts[".pdf"]).toBe(2);
      expect(exportsDir?.extension_counts[".docx"]).toBe(1);
      expect(exportsDir?.extension_counts[".md"]).toBe(2);

      const recordsDir = repoMap.possible_data_dirs.find(
        (d) => d.path === "records",
      );
      expect(recordsDir?.reason).toBe("date_or_uuid_subfolders");

      const readPaths = readSpy.mock.calls.map((call) => String(call[0]));
      expect(readPaths.some((p) => p.includes(`${path.sep}exports${path.sep}`))).toBe(false);
      expect(readPaths.some((p) => p.includes(`${path.sep}records${path.sep}`))).toBe(false);
      expect(repoMap.candidates.map((c) => c.path)).toEqual(["README.md"]);
    } finally {
      readSpy.mockRestore();
    }
  });

  test("caps preview_lines at 10 non-empty lines and 700 chars total", () => {
    const repo = makeTempDir("cog-audit-prev-");
    const outDir = makeTempDir("cog-audit-prev-out-");

    const longLines = Array.from(
      { length: 20 },
      (_, idx) => `Line ${String(idx + 1).padStart(2, "0")}: ${"x".repeat(120)}`,
    );
    writeText(repo, "long.md", `# Big Header\n\n${longLines.join("\n\n")}\n`);

    const { repoMap } = discoverRepository({ repoRoot: repo, outDir });
    const item = repoMap.candidates.find((c) => c.path === "long.md");
    expect(item).toBeDefined();
    expect((item?.preview_lines.length ?? 0) <= 10).toBe(true);
    const totalChars = (item?.preview_lines ?? []).reduce(
      (sum, line) => sum + line.length,
      0,
    );
    expect(totalChars).toBeLessThanOrEqual(700);
  });

  test("compacts large non-root directories when total candidates exceed 100", () => {
    const repo = makeTempDir("cog-audit-compact-");
    const outDir = makeTempDir("cog-audit-compact-out-");

    writeText(repo, "AGENTS.md", "# Root Agents\n");
    for (let i = 1; i <= 105; i++) {
      writeText(
        repo,
        `docs/item-${String(i).padStart(3, "0")}.md`,
        `# Item ${i}\nBody.\n`,
      );
    }

    const { repoMap } = discoverRepository({ repoRoot: repo, outDir });
    expect(repoMap.meta.total_candidates).toBe(106);
    expect(repoMap.meta.compacted).toBe(true);
    expect(repoMap.candidates.map((c) => c.path)).toEqual(["AGENTS.md"]);
    expect(repoMap.compacted_dirs).toHaveLength(1);
    expect(repoMap.compacted_dirs[0]?.path).toBe("docs");
    expect(repoMap.compacted_dirs[0]?.total_files).toBe(105);
    expect(repoMap.compacted_dirs[0]?.sample_paths).toHaveLength(2);
  });
});
