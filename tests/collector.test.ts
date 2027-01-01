import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { bundleAuditHtml, loadSkeletonFile } from "../src/bundler.ts";
import { ProfileLoadError, collectRepository } from "../src/collector.ts";
import { COG_AUDIT_VERSION, getGitMetadata, loadProfile, parseOriginRepoName, readRepoName } from "../src/config.ts";
import { discoverRepository } from "../src/discover.ts";
import { loadDelta } from "../src/schema_delta.ts";
import type { ProfileConfig } from "../src/schema_profile.ts";

const tempDirs: string[] = [];

function createFixture(files: Record<string, string | Buffer>, profile?: ProfileConfig): {
  repoRoot: string;
  outDir: string;
  profilePath: string;
} {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-collect-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-out-"));
  tempDirs.push(repoRoot, outDir);

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoRoot, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }

  const profilePath = path.join(outDir, "profile.json");
  if (profile) {
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), "utf8");
  }
  return { repoRoot, outDir, profilePath };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("collector", () => {
  it("fails fast with guidance when no profile exists", () => {
    const { repoRoot, outDir } = createFixture({ "AGENTS.md": "# Root\n" });
    expect(() => collectRepository({ repoRoot, outDir })).toThrow(ProfileLoadError);
    try {
      collectRepository({ repoRoot, outDir });
    } catch (err) {
      expect(String(err)).toContain("cog-audit discover");
    }
  });

  it("collects metrics, groups, budgets, orphans, cycles, forbidden patterns, and packs out-of-tree", () => {
    const profile: ProfileConfig = {
      schema_version: 1,
      profile_name: "Fixture Repo",
      anchors: ["AGENTS.md"],
      include: ["AGENTS.md", "core/**/*.md", "docs/**/*.md", "skills/**/SKILL.md", "config/*.json"],
      exclude: ["docs/excluded/**"],
      read_only: ["docs/synced.md"],
      node_types: [{ glob: "core/*.md", type: "persona" }],
      context_groups: [
        { name: "bootstrap", mode: "co_loaded", files: ["AGENTS.md", "core/alpha.md"] },
      ],
      budgets: [
        { glob: "core/*.md", max_lines: 4 },
        { glob: "core/beta.md", max_lines: 10 },
        { glob: "docs/exempt.md", budget_exempt: true },
      ],
      forbidden_patterns: [
        {
          id: "no_todo_token",
          glob: "**/*.md",
          exclude_glob: "docs/exempt.md",
          regex: "TODO_BAN",
          severity: "high",
          message: "Remove banned placeholder token.",
        },
      ],
    };

    const { repoRoot, outDir, profilePath } = createFixture(
      {
        "AGENTS.md": "# Root\nRead [Alpha](core/alpha.md) and [Skill](skills/demo/SKILL.md).\n",
        "core/alpha.md": "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLink [Beta](beta.md)\n",
        "core/beta.md": "Beta line 1\nBack to [Alpha](alpha.md)\n",
        "skills/demo/SKILL.md": "# Skill\nSee [Synced](../../docs/synced.md).\n",
        "docs/synced.md": "# Synced\nRead-only doc.\n",
        "docs/warn.md": "1\n2\n3\n4\n5\n6\n7\n8\n9\n",
        "docs/orphan.md": "# Orphan\nContains TODO_BAN marker.\n",
        "docs/exempt.md": "# Exempt\nContains TODO_BAN marker ignored by exclude_glob.\n",
        "docs/excluded/skip.md": "# Should not be collected\n",
        "config/settings.json": '{"ok": true}\n',
        ".env": "SECRET=nope\n",
      },
      profile,
    );
    // Add budget rule checking 90% warning threshold on docs/warn.md.
    profile.budgets?.push({ glob: "docs/warn.md", max_lines: 10 });
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), "utf8");

    const { skeleton, skeletonPath, chunkPaths } = collectRepository({
      repoRoot,
      profilePath,
      outDir,
      reportLang: "en-US",
    });

    expect(skeletonPath).toBe(path.join(outDir, "skeleton.json"));
    expect(fs.existsSync(skeletonPath)).toBe(true);
    expect(chunkPaths.length).toBeGreaterThanOrEqual(1);
    expect(fs.existsSync(path.join(repoRoot, "skeleton.json"))).toBe(false);

    const byPath = new Map(skeleton.nodes.map((n) => [n.path, n]));
    expect(byPath.has("docs/excluded/skip.md")).toBe(false);
    expect(byPath.has(".env")).toBe(false);

    // Node types & canonical IDs.
    expect(byPath.get("AGENTS.md")?.id).toBe("architecture_rule:agents");
    expect(byPath.get("core/alpha.md")?.id).toBe("persona:core_alpha");
    expect(byPath.get("skills/demo/SKILL.md")?.type).toBe("skill");
    expect(byPath.get("config/settings.json")?.type).toBe("tool_dep");
    expect(byPath.get("docs/synced.md")?.read_only).toBe(true);

    // Exact LF/CRLF metrics.
    const alpha = byPath.get("core/alpha.md")!;
    expect(alpha.lines).toBe(6);
    expect(alpha.bytes_crlf).toBe(alpha.bytes_lf + alpha.lines);
    expect(alpha.estimated_tokens).toBe(Math.ceil(alpha.bytes_lf / 4));

    // Context group totals.
    const group = skeleton.context_groups.find((g) => g.name === "bootstrap")!;
    expect(group.mode).toBe("co_loaded");
    expect(group.node_ids).toEqual(["architecture_rule:agents", "persona:core_alpha"]);
    expect(group.total_bytes_crlf).toBe(
      byPath.get("AGENTS.md")!.bytes_crlf + alpha.bytes_crlf,
    );

    // Budgets: exceeded (alpha), ok via specific override (beta), warning (warn), exempt (exempt).
    expect(alpha.budget?.status).toBe("exceeded");
    expect(byPath.get("core/beta.md")?.budget?.status).toBe("ok");
    expect(byPath.get("docs/warn.md")?.budget?.status).toBe("warning");
    expect(byPath.get("docs/exempt.md")?.budget?.exempt).toBe(true);

    // Deterministic findings: budget_exceeded, orphan_node, forbidden_pattern (no dependency_cycle in v0.1.1).
    const cats = skeleton.deterministic_findings.map((f) => f.category);
    expect(cats).toContain("budget_exceeded");
    expect(cats).not.toContain("dependency_cycle");
    expect(cats).toContain("orphan_node");
    expect(cats).toContain("forbidden_pattern");

    // Bidirectional structural edges remain intact for Topology, Blast Radius, and orphan BFS.
    expect(
      skeleton.structural_edges.some(
        (e) => e.source === "persona:core_alpha" && e.target === "persona:core_beta",
      ),
    ).toBe(true);
    expect(
      skeleton.structural_edges.some(
        (e) => e.source === "persona:core_beta" && e.target === "persona:core_alpha",
      ),
    ).toBe(true);

    const orphanNodes = skeleton.deterministic_findings
      .filter((f) => f.category === "orphan_node")
      .flatMap((f) => f.node_ids);
    expect(orphanNodes).toContain(byPath.get("docs/orphan.md")!.id);
    expect(orphanNodes).not.toContain(byPath.get("docs/exempt.md")!.id);
    expect(orphanNodes).not.toContain("architecture_rule:agents");

    const forbidden = skeleton.deterministic_findings.filter((f) => f.category === "forbidden_pattern");
    expect(forbidden.length).toBe(1);
    expect(forbidden[0]?.evidence[0]?.path).toBe("docs/orphan.md");
    expect(forbidden[0]?.evidence[0]?.line_start).toBe(2);

    // Packed chunk preserves line prefixes and stays under ceiling.
    const firstChunk = fs.readFileSync(chunkPaths[0]!, "utf8");
    expect(firstChunk).toContain("0001 | # Root");
    expect(Buffer.byteLength(firstChunk, "utf8")).toBeLessThanOrEqual(46080);
  });

  it("ignores .gitignore'd runtime paths during ref extraction and downgrades read_only broken refs", () => {
    const profile: ProfileConfig = {
      schema_version: 1,
      profile_name: "IgnoreAndReadOnly",
      anchors: ["AGENTS.md"],
      include: ["AGENTS.md", "specs/*.md"],
      read_only: ["specs/upstream.md"],
    };
    const { repoRoot, outDir, profilePath } = createFixture(
      {
        ".gitignore": "runtime/\n",
        "runtime/state.json": "{}\n",
        "AGENTS.md": "# Root\nSee `runtime/missing.json`, `runtime/*.log`, and [Spec](specs/upstream.md).\n",
        "specs/upstream.md": "# Upstream\nBroken [ref](missing/upstream_doc.md) and `specs/gone.md`.\n",
      },
      profile,
    );

    const { skeleton } = collectRepository({ repoRoot, profilePath, outDir });
    const cats = skeleton.deterministic_findings.map((f) => f.category);
    expect(cats).not.toContain("empty_glob");

    const brokenOnIgnored = skeleton.deterministic_findings.filter((f) =>
      f.summary.includes("runtime/"),
    );
    expect(brokenOnIgnored).toEqual([]);

    const specFindings = skeleton.deterministic_findings.filter(
      (f) => f.evidence[0]?.path === "specs/upstream.md",
    );
    expect(specFindings.length).toBe(2);
    for (const f of specFindings) {
      expect(f.severity).toBe("low");
      expect(f.summary).toContain("[read-only / likely upstream ref]");
    }
  });

  it("handles CRLF files on disk using exact raw sha256 and normalized LF/CRLF counts", () => {
    const raw = Buffer.from("# Title\r\nLine 2\r\n", "utf8");
    const { repoRoot, outDir, profilePath } = createFixture(
      { "AGENTS.md": raw },
      { schema_version: 1, profile_name: "CRLF", include: ["AGENTS.md"], anchors: ["AGENTS.md"] },
    );
    const { skeleton } = collectRepository({ repoRoot, profilePath, outDir });
    const node = skeleton.nodes[0]!;
    expect(node.bytes_lf).toBe(Buffer.byteLength("# Title\nLine 2\n", "utf8"));
    expect(node.bytes_crlf).toBe(raw.byteLength);
    expect(node.lines).toBe(2);
    expect(node.sha256.length).toBe(64);
  });

  it("strips UTF-8 BOM when loading profile, skeleton.json, and delta.json and propagates anchor_inheritance", () => {
    const profile: ProfileConfig = {
      schema_version: 1,
      profile_name: "BomTest",
      anchors: ["AGENTS.md"],
      include: ["AGENTS.md"],
      context_groups: [
        { name: "explicit_group", mode: "co_loaded", anchor_inheritance: "inherited", files: ["AGENTS.md"] },
        { name: "omitted_group", mode: "mutually_exclusive", files: ["AGENTS.md"] },
      ],
    };
    const { repoRoot, outDir, profilePath } = createFixture({ "AGENTS.md": "# Root\nRule.\n" });
    fs.writeFileSync(profilePath, `\uFEFF${JSON.stringify(profile, null, 2)}`, "utf8");

    expect(loadProfile(profilePath).diagnostics).toEqual([]);
    const { skeleton, skeletonPath } = collectRepository({ repoRoot, profilePath, outDir });
    expect(skeleton.context_groups.find((g) => g.name === "explicit_group")?.anchor_inheritance).toBe("inherited");
    expect(skeleton.context_groups.find((g) => g.name === "omitted_group")?.anchor_inheritance).toBe("unknown");

    fs.writeFileSync(skeletonPath, `\uFEFF${fs.readFileSync(skeletonPath, "utf8")}`, "utf8");
    expect(loadSkeletonFile(skeletonPath).diagnostics).toEqual([]);

    const deltaPath = path.join(outDir, "delta.json");
    fs.writeFileSync(
      deltaPath,
      `\uFEFF${JSON.stringify({
        schema_version: 1,
        report_lang: "en-US",
        audit_summary: "Clean BOM round-trip verification.",
        virtual_nodes: [],
        semantic_edges: [],
        findings: [],
      })}`,
      "utf8",
    );
    expect(loadDelta(deltaPath).diagnostics).toEqual([]);

    const bundled = bundleAuditHtml({ skeletonPath, deltaPath });
    expect(bundled.payload.context_groups.find((g) => g.name === "explicit_group")?.anchor_inheritance).toBe("inherited");
    expect(bundled.payload.context_groups.find((g) => g.name === "omitted_group")?.anchor_inheritance).toBe("unknown");
  });

  it("captures commit_subject (capped at 200 chars) and git_tag cleanly, returning null when untagged or non-git", () => {
    const nonGit = createFixture({ "AGENTS.md": "# Root\n" });
    const nonGitMeta = getGitMetadata(nonGit.repoRoot);
    expect(nonGitMeta.commit_ref).toBeNull();
    expect(nonGitMeta.branch).toBeNull();
    expect(nonGitMeta.commit_subject).toBeNull();
    expect(nonGitMeta.git_tag).toBeNull();

    const { repoRoot, outDir, profilePath } = createFixture(
      { "AGENTS.md": "# Root\n" },
      { schema_version: 1, profile_name: "GitLabels", include: ["AGENTS.md"], anchors: ["AGENTS.md"] },
    );
    execFileSync("git", ["init"], { cwd: repoRoot, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoRoot, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoRoot, stdio: "ignore" });
    execFileSync("git", ["add", "AGENTS.md"], { cwd: repoRoot, stdio: "ignore" });
    const longSubject = `feat: ${"x".repeat(240)}`;
    execFileSync("git", ["commit", "-m", longSubject], { cwd: repoRoot, stdio: "ignore" });

    const untagged = getGitMetadata(repoRoot);
    expect(untagged.commit_subject?.length).toBe(200);
    expect(untagged.commit_subject).toBe(longSubject.slice(0, 200));
    expect(untagged.git_tag).toBeNull();

    execFileSync("git", ["tag", "-a", "v0.1.2-test", "-m", "test tag"], { cwd: repoRoot, stdio: "ignore" });
    const tagged = getGitMetadata(repoRoot);
    expect(tagged.git_tag).toBe("v0.1.2-test");

    const { skeleton } = collectRepository({ repoRoot, profilePath, outDir });
    expect(skeleton.meta.commit_subject).toBe(longSubject.slice(0, 200));
    expect(skeleton.meta.git_tag).toBe("v0.1.2-test");
  });

  it("preserves case-sensitive repo_name from HTTPS/SSH origin URLs, falls back to basename, and stamps version metadata", () => {
    expect(parseOriginRepoName("https://github.com/Org/MyCaseRepo.git")).toBe("MyCaseRepo");
    expect(parseOriginRepoName("https://github.com/Org/MyCaseRepo/")).toBe("MyCaseRepo");
    expect(parseOriginRepoName("git@github.com:Org/MySshRepo.git")).toBe("MySshRepo");
    expect(parseOriginRepoName("ssh://git@example.com/team/SubRepo.git")).toBe("SubRepo");

    // Detached folder named wt-test without remote falls back to basename.
    const wtRoot = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-wt-")), "wt-test");
    tempDirs.push(path.dirname(wtRoot));
    fs.mkdirSync(wtRoot, { recursive: true });
    fs.writeFileSync(path.join(wtRoot, "AGENTS.md"), "# Root\n", "utf8");
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-wt-out-"));
    tempDirs.push(outDir);
    const profilePath = path.join(outDir, "profile.json");
    fs.writeFileSync(
      profilePath,
      JSON.stringify({ schema_version: 1, profile_name: "CustomProfile", display_name: "Display Alias", anchors: ["AGENTS.md"], include: ["AGENTS.md"] }),
      "utf8",
    );
    expect(readRepoName(wtRoot)).toBe("wt-test");

    // With origin remote inside wt-test, repo_name comes from remote with case preserved.
    execFileSync("git", ["init"], { cwd: wtRoot, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/DocEngine.git"], { cwd: wtRoot, stdio: "ignore" });
    expect(readRepoName(wtRoot)).toBe("DocEngine");
    const discovered = discoverRepository({ repoRoot: wtRoot, outDir });
    expect(discovered.repoMap.meta.cog_audit_version).toBe(COG_AUDIT_VERSION);
    expect(discovered.repoMap.meta.repo_name).toBe("DocEngine");

    const { skeleton, skeletonPath } = collectRepository({ repoRoot: wtRoot, profilePath, outDir });
    expect(skeleton.meta.repo_name).toBe("DocEngine");
    expect(skeleton.meta.display_name).toBe("Display Alias");
    const deltaPath = path.join(outDir, "delta.json");
    fs.writeFileSync(deltaPath, JSON.stringify({ schema_version: 1, report_lang: "en-US", audit_summary: "Metadata check passed.", virtual_nodes: [], semantic_edges: [], findings: [] }), "utf8");
    const bundled = bundleAuditHtml({ skeletonPath, deltaPath });
    expect(bundled.payload.meta.repo_name).toBe("DocEngine");
    expect(bundled.payload.meta.display_name).toBe("Display Alias");

    // SSH origin format also preserves case.
    execFileSync("git", ["remote", "set-url", "origin", "git@github.com:acme/AgentStudio.git"], { cwd: wtRoot, stdio: "ignore" });
    expect(readRepoName(wtRoot)).toBe("AgentStudio");
  });
});
