import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { compileScopeGlob } from "../src/glob.ts";
import {
  collectTopLevelDirs,
  extractHeadingSlugs,
  extractReferences,
  maskFencedCodeBlocks,
  slugifyHeading,
} from "../src/ref_extractor.ts";

const tempDirs: string[] = [];

function createTempRepo(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-ref-"));
  tempDirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("ref_extractor", () => {
  it("masks backtick and tilde fenced code blocks while preserving exact line indices", () => {
    const md = [
      "# Title",
      "```markdown",
      "[ghost](missing.md)",
      "```",
      "Real line",
      "~~~md",
      "`docs/nope.md`",
      "# Fake Heading",
      "~~~",
      "After fence",
    ].join("\n");

    const masked = maskFencedCodeBlocks(md);
    expect(masked.length).toBe(10);
    expect(masked[0]).toBe("# Title");
    expect(masked[1]).toBe("");
    expect(masked[2]).toBe("");
    expect(masked[3]).toBe("");
    expect(masked[4]).toBe("Real line");
    expect(masked[5]).toBe("");
    expect(masked[6]).toBe("");
    expect(masked[7]).toBe("");
    expect(masked[8]).toBe("");
    expect(masked[9]).toBe("After fence");

    const slugs = extractHeadingSlugs(md);
    expect(slugs.has("title")).toBe(true);
    expect(slugs.has("fake-heading")).toBe(false);
  });

  it("slugifies GitHub-style headings including duplicates", () => {
    expect(slugifyHeading("Getting Started!")).toBe("getting-started");
    expect(slugifyHeading("API & `Config` Options")).toBe("api--config-options");
    const slugs = extractHeadingSlugs("# Section\n## Section\n### Section");
    expect(Array.from(slugs)).toEqual(["section", "section-1", "section-2"]);
  });

  it("covers the full Spec 001 Section 5.3 extraction matrix", () => {
    const root = createTempRepo({
      "AGENTS.md": "# Agents\n\n## Overview\n\nSee links.",
      "docs/guide.md": "# Guide\n\n## Setup Steps\n\nContent.",
      "docs/ref.md": "# Reference\n\nDetails.",
      "docs/after.md": "# After Fence\n",
      "core/worker.md": "# Worker\n",
      "excluded/secret_note.md": "# Ignored\n",
      "README.md": "# Outside skeleton but on disk\n",
    });

    const sourcePath = "AGENTS.md";
    const content = [
      "# Agents",
      "",
      "## Overview",
      "",
      "1. Valid relative link: [Guide](docs/guide.md)",
      "2. Valid link + anchor: [Setup](docs/guide.md#setup-steps)",
      "3. Valid link + bad anchor: [Bad](docs/guide.md#no-such-section)",
      "4. Broken link: [Missing](docs/missing.md)",
      "5. Valid internal anchor: [Self](#overview)",
      "6. Broken internal anchor: [Nope](#does-not-exist)",
      "7. Valid backtick path: `docs/ref.md`",
      "8. Placeholder backtick: `docs/<id>/item.md` `{var}` `$VAR` `docs/.../x.md`",
      "9. Non-repo first segment: `imaginary/file.md`",
      "10. Broken backtick in real dir: `docs/ghost.md`",
      "11. Excluded broken backtick: `excluded/missing.md`",
      "12. Matching glob: `core/*.md`",
      "13. Empty glob in real dir: `docs/*.yaml`",
      "14. External URLs: [Web](https://example.com) [Http](http://example.org) [Mail](mailto:a@b.test)",
      "15. Inline code containing link syntax: `[NotALink](docs/fake.md)`",
      "16. Exists on disk outside skeleton: [Readme](README.md)",
      "```md",
      "[FencedLink](docs/fenced-missing.md)",
      "`docs/fenced-ref.md`",
      "```",
      "~~~md",
      "`docs/tilde-ref.md`",
      "~~~",
      "27. Final valid backtick after fences: `docs/after.md`",
    ].join("\n");

    const skeletonNodesByPath = new Map<string, string>([
      ["AGENTS.md", "architecture_rule:agents"],
      ["docs/guide.md", "doc:docs_guide"],
      ["docs/ref.md", "doc:docs_ref"],
      ["docs/after.md", "doc:docs_after"],
      ["core/worker.md", "doc:core_worker"],
    ]);
    const headingSlugsByPath = new Map<string, Set<string>>([
      ["AGENTS.md", extractHeadingSlugs(content)],
      ["docs/guide.md", extractHeadingSlugs("# Guide\n\n## Setup Steps\n")],
      ["docs/ref.md", extractHeadingSlugs("# Reference\n")],
      ["docs/after.md", extractHeadingSlugs("# After Fence\n")],
      ["core/worker.md", extractHeadingSlugs("# Worker\n")],
    ]);
    const topLevelDirs = collectTopLevelDirs(root);

    expect(topLevelDirs.has("docs")).toBe(true);
    expect(topLevelDirs.has("core")).toBe(true);
    expect(topLevelDirs.has("imaginary")).toBe(false);

    const { edges, findings } = extractReferences({
      sourceNodeId: "architecture_rule:agents",
      sourcePath,
      content,
      repoRoot: root,
      skeletonNodesByPath,
      headingSlugsByPath,
      topLevelDirs,
      excludePatterns: ["excluded/**"],
    });

    const edgeTargets = edges.map((e) => e.target).sort();
    expect(edgeTargets).toEqual(["doc:core_worker", "doc:docs_after", "doc:docs_guide", "doc:docs_ref"]);
    expect(edges.find((e) => e.target === "doc:core_worker")?.source_line).toBe(16);
    expect(edges.find((e) => e.target === "doc:docs_after")?.source_line).toBe(28);

    const byCat = findings.map((f) => ({
      category: f.category,
      severity: f.severity,
      line: f.evidence[0]?.line_start,
      summary: f.summary,
    }));

    expect(byCat).toEqual([
      {
        category: "broken_anchor",
        severity: "low",
        line: 7,
        summary: "Heading anchor '#no-such-section' was not found in 'docs/guide.md'.",
      },
      {
        category: "broken_link",
        severity: "high",
        line: 8,
        summary: "Link target 'docs/missing.md' does not exist on disk.",
      },
      {
        category: "broken_anchor",
        severity: "low",
        line: 10,
        summary: "Heading anchor '#does-not-exist' was not found in 'AGENTS.md'.",
      },
      {
        category: "broken_ref",
        severity: "medium",
        line: 14,
        summary: "Inline path reference 'docs/ghost.md' does not exist on disk.",
      },
      {
        category: "empty_glob",
        severity: "medium",
        line: 17,
        summary: "Backtick glob 'docs/*.yaml' matches zero files on disk.",
      },
    ]);
  });

  it("ignores symlinked top-level dirs escaping the repo root", () => {
    const root = createTempRepo({ "docs/a.md": "# A\n" });
    const outside = createTempRepo({ "outside.md": "# Outside\n" });
    const linkPath = path.join(root, "escape");
    try {
      fs.symlinkSync(outside, linkPath, "dir");
    } catch {
      return; // Skip if host disallows symlinks.
    }
    const topLevelDirs = collectTopLevelDirs(root);
    expect(topLevelDirs.has("docs")).toBe(true);
    expect(topLevelDirs.has("escape")).toBe(false);
  });

  it("strips line/col suffixes, ignores range placeholders, respects isExcludedPath, and downgrades read_only sources", () => {
    const root = createTempRepo({
      "specs/synced.md": "# Synced Spec\n",
      "docs/guide.md": "# Guide\n",
      "src/app.ts": "export const x = 1;\n",
      "docs/adr/ADR-001.md": "# ADR 001\n",
    });

    const content = [
      "1. Backtick line range: `docs/guide.md:L26-L27`",
      "2. Backtick line+col: `src/app.ts:12:4`",
      "3. Link with line suffix: [Guide](docs/guide.md:L10-L20)",
      "4. Range placeholder: `docs/adr/ADR-01..17` and `step01..05`",
      "5. Relative traversal still works: [Guide](../docs/guide.md)",
      "6. Ignored runtime path: `docs/runtime_ignored.md` and `docs/runtime/*.tmp`",
      "7. Genuine missing link: [Upstream](upstream/missing.md)",
      "8. Genuine missing ref: `docs/truly_missing.md`",
      "9. Genuine empty glob: `docs/*.nope`",
      "10. Link with range placeholder: [ADRs](docs/adr/ADR-01..17.md)",
    ].join("\n");

    const skeletonNodesByPath = new Map<string, string>([
      ["specs/synced.md", "spec:specs_synced"],
      ["docs/guide.md", "doc:docs_guide"],
      ["src/app.ts", "tool_dep:src_app"],
    ]);
    const headingSlugsByPath = new Map<string, Set<string>>([
      ["specs/synced.md", extractHeadingSlugs("# Synced Spec\n")],
      ["docs/guide.md", extractHeadingSlugs("# Guide\n")],
    ]);
    const topLevelDirs = collectTopLevelDirs(root);

    const { edges, findings } = extractReferences({
      sourceNodeId: "spec:specs_synced",
      sourcePath: "specs/synced.md",
      sourceReadOnly: true,
      content,
      repoRoot: root,
      skeletonNodesByPath,
      headingSlugsByPath,
      topLevelDirs,
      isExcludedPath: (rel) => rel === "docs/runtime_ignored.md" || rel.startsWith("docs/runtime/"),
    });

    const edgeTargets = edges.map((e) => e.target).sort();
    expect(edgeTargets).toEqual(["doc:docs_guide", "tool_dep:src_app"]);

    expect(findings.length).toBe(3);
    for (const f of findings) {
      expect(f.severity).toBe("low");
      expect(f.summary).toContain("[read-only / likely upstream ref]");
      expect(f.recommendation.toLowerCase()).toContain("do not edit read-only");
    }
    expect(findings.map((f) => f.category)).toEqual(["broken_link", "broken_ref", "empty_glob"]);
  });

  it("preserves relative ../ traversal while ignoring alphanumeric .. ranges", () => {
    const root = createTempRepo({
      "core/a.md": "# A\n",
      "docs/b.md": "# B\n",
    });
    const skeletonNodesByPath = new Map<string, string>([
      ["core/a.md", "doc:core_a"],
      ["docs/b.md", "doc:docs_b"],
    ]);
    const { edges, findings } = extractReferences({
      sourceNodeId: "doc:core_a",
      sourcePath: "core/a.md",
      content: "See `../docs/b.md` and `docs/ADR-01..17.md` and `core/item01..item05.md`.\n",
      repoRoot: root,
      skeletonNodesByPath,
      headingSlugsByPath: new Map(),
      topLevelDirs: collectTopLevelDirs(root),
    });
    expect(edges.map((e) => e.target)).toEqual(["doc:docs_b"]);
    expect(findings).toEqual([]);
  });

  it("masks strikethrough, ignores host/env/template paths, filters legacy table columns, and honors ignoreBrokenRefs", () => {
    const root = createTempRepo({
      "AGENTS.md": "# Agents\n",
      "docs/live.md": "# Live\n",
      "docs/note.md": "# Note\n",
      "work/evals/run1.md": "# Eval\n",
    });

    const content = [
      "1. Strikethrough link & ref: ~~[Old](docs/old.md)~~ and ~~`docs/struck.md`~~",
      "2. Host/env paths: `~/.config/tool.json`, `%TEMP%/out.txt`, `%APPDATA%/app/cfg.json`, `$HOME/foo.md`, `${TMPDIR}/bar.md`",
      "3. Template paths: `docs/<slug>/item.md` and `docs/{var}/item.md`",
      "4. Ignored broken ref glob: `work/evals/missing.md` and [EvalMissing](work/evals/nope.md) and `work/evals/*.tmp`",
      "",
      "| Legacy Path | Replacement | Notes |",
      "| --- | --- | --- |",
      "| `docs/legacy_old.md` and [OldLink](docs/old_link.md) | `docs/missing_new.md` | [Live](docs/live.md) |",
      "| [ExistingOld](docs/note.md) | `docs/live.md` | ok |",
      "",
      "| Caminho Legado | Novo |",
      "| --- | --- |",
      "| `docs/deprecated_pt.md` | `docs/pt_missing.md` |",
    ].join("\n");

    const skeletonNodesByPath = new Map<string, string>([
      ["AGENTS.md", "architecture_rule:agents"],
      ["docs/live.md", "doc:docs_live"],
      ["docs/note.md", "doc:docs_note"],
    ]);

    const { edges, findings } = extractReferences({
      sourceNodeId: "architecture_rule:agents",
      sourcePath: "AGENTS.md",
      content,
      repoRoot: root,
      skeletonNodesByPath,
      headingSlugsByPath: new Map(),
      topLevelDirs: collectTopLevelDirs(root),
      ignoreBrokenRefs: ["work/evals/**"],
    });

    // Valid links in both normal AND legacy columns still emit structural edges.
    expect(edges.map((e) => e.target).sort()).toEqual(["doc:docs_live", "doc:docs_note"]);

    // Non-legacy columns in the SAME rows still emit broken_ref!
    expect(findings.map((f) => ({ cat: f.category, line: f.evidence[0]?.line_start, ref: f.summary }))).toEqual([
      {
        cat: "broken_ref",
        line: 8,
        ref: "Inline path reference 'docs/missing_new.md' does not exist on disk.",
      },
      {
        cat: "broken_ref",
        line: 13,
        ref: "Inline path reference 'docs/pt_missing.md' does not exist on disk.",
      },
    ]);
  });

  it("matches bare directory prefixes for ignore_broken_refs dir/** without altering include/exclude globs", () => {
    const root = createTempRepo({
      "AGENTS.md": "# Agents\n",
      "tmp/anchor.txt": "keep\n",
      "docs/live.md": "# Live\n",
    });

    const content = [
      "1. Bare dir ref: `tmp/evals`",
      "2. Trailing slash dir ref: `tmp/evals/`",
      "3. Nested missing file ref: `tmp/evals/sub/a.json`",
      "4. Bare dir markdown link: [Evals](tmp/evals)",
      "5. Unrelated sibling broken ref: `tmp/evals2/miss.json`",
      "6. Unrelated dir broken ref: `docs/not_ignored.md`",
    ].join("\n");

    const { findings } = extractReferences({
      sourceNodeId: "architecture_rule:agents",
      sourcePath: "AGENTS.md",
      content,
      repoRoot: root,
      skeletonNodesByPath: new Map([
        ["AGENTS.md", "architecture_rule:agents"],
        ["docs/live.md", "doc:docs_live"],
      ]),
      headingSlugsByPath: new Map(),
      topLevelDirs: collectTopLevelDirs(root),
      ignoreBrokenRefs: ["tmp/evals/**"],
    });

    expect(findings.map((f) => ({ cat: f.category, line: f.evidence[0]?.line_start, summary: f.summary }))).toEqual([
      {
        cat: "broken_ref",
        line: 5,
        summary: "Inline path reference 'tmp/evals2/miss.json' does not exist on disk.",
      },
      {
        cat: "broken_ref",
        line: 6,
        summary: "Inline path reference 'docs/not_ignored.md' does not exist on disk.",
      },
    ]);

    // Ensure compileScopeGlob for include/exclude retains strict dir/** semantics.
    const scopeRe = compileScopeGlob("tmp/evals/**");
    expect(scopeRe.test("tmp/evals/sub/a.json")).toBe(true);
    expect(scopeRe.test("tmp/evals")).toBe(false);
  });
});
