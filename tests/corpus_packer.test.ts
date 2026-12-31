import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  DEFAULT_HARD_SPLIT_BYTES,
  type PackableNode,
  packCorpus,
  sortNodesForPacking,
} from "../src/corpus_packer.ts";

const tempDirs: string[] = [];

function makeOutDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-pack-"));
  tempDirs.push(dir);
  return dir;
}

function makeNode(overrides: Partial<PackableNode> & { id: string; path: string }): PackableNode {
  return {
    is_anchor: false,
    read_only: false,
    co_loaded_groups: [],
    lf_content: "# Doc\nBody line.\n",
    ...overrides,
  };
}

function paddedLines(prefix: string, targetBytes: number): string {
  const line = `${prefix}: ${"x".repeat(70)}\n`;
  const count = Math.ceil(targetBytes / Buffer.byteLength(line, "utf8"));
  return Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}: ${"x".repeat(60)}`).join("\n") + "\n";
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("corpus_packer", () => {
  it("sorts deterministically by anchor, co_loaded group, parent dir, then path", () => {
    const nodes: PackableNode[] = [
      makeNode({ id: "doc:z", path: "z_dir/z.md" }),
      makeNode({ id: "doc:a", path: "a_dir/a.md" }),
      makeNode({ id: "doc:g2", path: "z_dir/g2.md", co_loaded_groups: ["alpha_group"] }),
      makeNode({ id: "doc:g1", path: "b_dir/g1.md", co_loaded_groups: ["alpha_group"] }),
      makeNode({ id: "doc:anchor", path: "AGENTS.md", is_anchor: true }),
      makeNode({ id: "doc:g3", path: "a_dir/g3.md", co_loaded_groups: ["beta_group"] }),
    ];

    const sorted = sortNodesForPacking(nodes);
    expect(sorted.map((n) => n.id)).toEqual([
      "doc:anchor",
      "doc:g1",
      "doc:g2",
      "doc:g3",
      "doc:a",
      "doc:z",
    ]);
  });

  it("keeps files sharing affinity together within the 40 KB grace band", () => {
    const outDir = makeOutDir();
    const nodes: PackableNode[] = [
      makeNode({
        id: "persona:a",
        path: "core/a.md",
        co_loaded_groups: ["runtime"],
        lf_content: paddedLines("A", 18000),
      }),
      makeNode({
        id: "persona:b",
        path: "core/b.md",
        co_loaded_groups: ["runtime"],
        lf_content: paddedLines("B", 15000),
      }),
      makeNode({
        id: "doc:c",
        path: "other/c.md",
        lf_content: paddedLines("C", 4000),
      }),
    ];

    const { chunks } = packCorpus(nodes, { outDir });
    // ~19.5 KB + ~16.5 KB = ~36 KB: exceeds 32 KB target but fits 40 KB affinity grace band.
    expect(chunks.length).toBe(2);
    expect(chunks[0]?.entries.map((e) => e.node_id)).toEqual(["persona:a", "persona:b"]);
    expect(chunks[0]!.bytes).toBeGreaterThan(32768);
    expect(chunks[0]!.bytes).toBeLessThanOrEqual(40960);
    expect(chunks[1]?.entries.map((e) => e.node_id)).toEqual(["doc:c"]);
  });

  it("gives a 40 KB single file a dedicated intact chunk without splitting", () => {
    const outDir = makeOutDir();
    const nodes: PackableNode[] = [
      makeNode({ id: "doc:small", path: "docs/small.md", lf_content: "# Small\nHello\n" }),
      makeNode({
        id: "spec:big_intact",
        path: "docs/big.md",
        lf_content: paddedLines("BIG", 35000),
      }),
      makeNode({ id: "doc:after", path: "docs/after.md", lf_content: "# After\nWorld\n" }),
    ];

    const { chunks } = packCorpus(nodes, { outDir });
    expect(chunks.length).toBe(3);
    const bigEntry = chunks[1]?.entries[0];
    expect(bigEntry?.node_id).toBe("spec:big_intact");
    expect(bigEntry?.part).toBe(1);
    expect(bigEntry?.total_parts).toBe(1);
    expect(chunks[1]!.bytes).toBeGreaterThan(32768);
    expect(chunks[1]!.bytes).toBeLessThanOrEqual(DEFAULT_HARD_SPLIT_BYTES);
  });

  it("splits files > 45 KB at heading boundaries and preserves exact original line numbers", () => {
    const outDir = makeOutDir();
    const sec1 = `# Section One\n${paddedLines("S1", 20000)}`;
    const sec2 = `## Section Two\n${paddedLines("S2", 20000)}`;
    const sec3 = `## Section Three\n${paddedLines("S3", 12000)}`;
    const content = `${sec1}${sec2}${sec3}`;
    const totalLines = content.split("\n").length - 1;

    const { chunks, filesWritten } = packCorpus(
      [makeNode({ id: "spec:huge", path: "specs/huge.md", lf_content: content })],
      { outDir },
    );

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(filesWritten.length).toBe(chunks.length);

    let expectedStart = 1;
    const sec3Line = content.split("\n").findIndex((l) => l === "## Section Three") + 1;

    chunks.forEach((chunk, idx) => {
      const diskBytes = fs.statSync(filesWritten[idx]!).size;
      expect(diskBytes).toBe(chunk.bytes);
      expect(diskBytes).toBeLessThanOrEqual(DEFAULT_HARD_SPLIT_BYTES);

      const entry = chunk.entries[0]!;
      expect(entry.part).toBe(idx + 1);
      expect(entry.total_parts).toBe(chunks.length);
      expect(entry.line_start).toBe(expectedStart);
      expectedStart = entry.line_end + 1;
    });

    expect(chunks[chunks.length - 1]!.entries[0]!.line_end).toBe(totalLines);
    // sec1 (~20 KB) + sec2 (~20 KB) fit in 45 KB, so the split occurs right before "## Section Three".
    expect(chunks[1]!.entries[0]!.line_start).toBe(sec3Line);

    const part2Text = fs.readFileSync(filesWritten[1]!, "utf8");
    expect(part2Text).toContain(`part: 2/${chunks.length}`);
    expect(part2Text).toContain(`${String(sec3Line).padStart(4, "0")} | ## Section Three`);
  });

  it("removes stale corpus-*.txt files from previous runs", () => {
    const outDir = makeOutDir();
    fs.writeFileSync(path.join(outDir, "corpus-09.txt"), "stale", "utf8");
    packCorpus([makeNode({ id: "doc:one", path: "one.md" })], { outDir });
    expect(fs.existsSync(path.join(outDir, "corpus-01.txt"))).toBe(true);
    expect(fs.existsSync(path.join(outDir, "corpus-09.txt"))).toBe(false);
  });
});
