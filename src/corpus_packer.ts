import * as fs from "node:fs";
import * as path from "node:path";
import type { CorpusPackingConfig } from "./schema_profile.ts";

export const DEFAULT_TARGET_BYTES = 32768;
export const DEFAULT_GRACE_BYTES = 40960;
export const DEFAULT_HARD_SPLIT_BYTES = 46080;

export interface PackableNode {
  id: string;
  path: string;
  is_anchor: boolean;
  read_only: boolean;
  co_loaded_groups: string[];
  lf_content: string;
}

export interface ChunkEntry {
  node_id: string;
  path: string;
  line_start: number;
  line_end: number;
  part: number;
  total_parts: number;
}

export interface ChunkManifest {
  file: string;
  bytes: number;
  entries: ChunkEntry[];
}

export interface PackCorpusOptions {
  outDir: string;
  packing?: CorpusPackingConfig;
}

export interface PackCorpusResult {
  chunks: ChunkManifest[];
  filesWritten: string[];
}

interface FormattedBlock {
  node: PackableNode;
  entry: ChunkEntry;
  text: string;
  bytes: number;
}

interface OpenChunk {
  blocks: FormattedBlock[];
  bytes: number;
  coLoadedGroups: Set<string>;
  parentDirs: Set<string>;
}

const HEADING_SPLIT_RE = /^#{1,2} /;
const STALE_CHUNK_RE = /^corpus-\d+\.txt$/;

function cmpLex(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parentDirOf(relPath: string): string {
  const idx = relPath.lastIndexOf("/");
  return idx >= 0 ? relPath.slice(0, idx) : ".";
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function splitContentLines(lfContent: string): string[] {
  if (lfContent.length === 0) return [];
  const normalized = lfContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

function formatHeader(
  node: PackableNode,
  lineStart: number,
  lineEnd: number,
  part: number,
  totalParts: number,
): string {
  return `=== FILE: ${node.path} (node_id: ${node.id}, lines: ${lineStart}-${lineEnd}, read_only: ${String(node.read_only)}, part: ${part}/${totalParts}) ===`;
}

function formatPrefixedLine(lineNum: number, width: number, text: string): string {
  return `${String(lineNum).padStart(width, "0")} | ${text}`;
}

function renderBlock(
  node: PackableNode,
  prefixedLines: string[],
  lineStart: number,
  lineEnd: number,
  part: number,
  totalParts: number,
): string {
  const header = formatHeader(node, lineStart, lineEnd, part, totalParts);
  if (prefixedLines.length === 0) {
    return `${header}\n`;
  }
  return `${header}\n${prefixedLines.join("\n")}\n`;
}

/**
 * Deterministic affinity sort per Spec 001 Section 6.2:
 * 1. `is_anchor` (true first)
 * 2. First `co_loaded` context group name (grouped contiguously)
 * 3. Parent directory path (ascending)
 * 4. Relative POSIX path (ascending)
 */
export function sortNodesForPacking(nodes: readonly PackableNode[]): PackableNode[] {
  return [...nodes].sort((a, b) => {
    if (a.is_anchor !== b.is_anchor) {
      return a.is_anchor ? -1 : 1;
    }
    const aGroup = a.co_loaded_groups[0] ?? null;
    const bGroup = b.co_loaded_groups[0] ?? null;
    if (aGroup !== bGroup) {
      if (aGroup === null) return 1;
      if (bGroup === null) return -1;
      const groupCmp = cmpLex(aGroup, bGroup);
      if (groupCmp !== 0) return groupCmp;
    }
    const dirCmp = cmpLex(parentDirOf(a.path), parentDirOf(b.path));
    if (dirCmp !== 0) return dirCmp;
    return cmpLex(a.path, b.path);
  });
}

function hasChunkAffinity(chunk: OpenChunk, node: PackableNode): boolean {
  for (const g of node.co_loaded_groups) {
    if (chunk.coLoadedGroups.has(g)) return true;
  }
  return chunk.parentDirs.has(parentDirOf(node.path));
}

function sliceUtf8ToFit(text: string, maxBytes: number): [string, string] {
  if (maxBytes <= 0) return ["", text];
  let end = 0;
  let used = 0;
  for (const ch of text) {
    const chBytes = utf8Bytes(ch);
    if (used + chBytes > maxBytes) break;
    used += chBytes;
    end += ch.length;
  }
  if (end === 0 && text.length > 0) {
    // Guarantee forward progress for any single code point.
    const first = [...text][0] ?? "";
    return [first, text.slice(first.length)];
  }
  return [text.slice(0, end), text.slice(end)];
}

interface RawPartSegment {
  lineStart: number;
  lineEnd: number;
  prefixedLines: string[];
}

function splitSingleOversizedNode(
  node: PackableNode,
  rawLines: string[],
  hardSplitBytes: number,
): FormattedBlock[] {
  const width = Math.max(4, String(rawLines.length).length);
  const reserveHeaderBytes = utf8Bytes(
    `${formatHeader(node, rawLines.length, rawLines.length, 999, 999)}\n`,
  );
  const lineItems: { lineNum: number; raw: string; formatted: string; bytes: number }[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const lineNum = i + 1;
    const raw = rawLines[i] ?? "";
    const prefix = `${String(lineNum).padStart(width, "0")} | `;
    const prefixBytes = utf8Bytes(prefix);
    const fullLine = `${prefix}${raw}`;
    const fullBytes = utf8Bytes(fullLine) + 1; // trailing '\n'

    if (reserveHeaderBytes + fullBytes <= hardSplitBytes) {
      lineItems.push({ lineNum, raw, formatted: fullLine, bytes: fullBytes });
      continue;
    }

    // Extreme fallback: a single line exceeds hard_split_bytes on its own.
    const maxBodyBytes = Math.max(1, hardSplitBytes - reserveHeaderBytes - prefixBytes - 1);
    let remaining = raw;
    while (remaining.length > 0) {
      const [head, tail] = sliceUtf8ToFit(remaining, maxBodyBytes);
      const formatted = `${prefix}${head}`;
      lineItems.push({ lineNum, raw: head, formatted, bytes: utf8Bytes(formatted) + 1 });
      remaining = tail;
    }
  }

  const segments: RawPartSegment[] = [];
  let cursor = 0;

  while (cursor < lineItems.length) {
    let used = reserveHeaderBytes;
    let maxEnd = cursor;
    while (maxEnd < lineItems.length) {
      const itemBytes = lineItems[maxEnd]?.bytes ?? 0;
      if (maxEnd > cursor && used + itemBytes > hardSplitBytes) {
        break;
      }
      used += itemBytes;
      maxEnd += 1;
    }

    let splitEnd = maxEnd;
    if (maxEnd < lineItems.length) {
      // 1. Prefer splitting immediately before the last `# ` or `## ` heading in range.
      let headingCut = -1;
      for (let k = maxEnd - 1; k > cursor; k--) {
        if (HEADING_SPLIT_RE.test(lineItems[k]?.raw ?? "")) {
          headingCut = k;
          break;
        }
      }
      if (headingCut > cursor) {
        splitEnd = headingCut;
      } else {
        // 2. Fallback: last blank line fitting inside the ceiling.
        let blankCut = -1;
        for (let k = maxEnd - 1; k > cursor; k--) {
          if ((lineItems[k]?.raw ?? "").trim().length === 0) {
            blankCut = k;
            break;
          }
        }
        if (blankCut > cursor) {
          splitEnd = blankCut;
        }
      }
    }

    const slice = lineItems.slice(cursor, splitEnd);
    const firstLine = slice[0]?.lineNum ?? 1;
    const lastLine = slice[slice.length - 1]?.lineNum ?? firstLine;
    segments.push({
      lineStart: firstLine,
      lineEnd: lastLine,
      prefixedLines: slice.map((item) => item.formatted),
    });
    cursor = splitEnd;
  }

  const totalParts = segments.length;
  return segments.map((seg, idx) => {
    const part = idx + 1;
    const text = renderBlock(node, seg.prefixedLines, seg.lineStart, seg.lineEnd, part, totalParts);
    const bytes = utf8Bytes(text);
    if (bytes > hardSplitBytes) {
      throw new Error(
        `Corpus packer invariant violated for '${node.path}' part ${part}/${totalParts}: ${bytes} > ${hardSplitBytes} bytes.`,
      );
    }
    return {
      node,
      entry: {
        node_id: node.id,
        path: node.path,
        line_start: seg.lineStart,
        line_end: seg.lineEnd,
        part,
        total_parts: totalParts,
      },
      text,
      bytes,
    };
  });
}

function clearStaleChunks(outDir: string): void {
  if (!fs.existsSync(outDir)) return;
  for (const name of fs.readdirSync(outDir)) {
    if (!STALE_CHUNK_RE.test(name)) continue;
    try {
      fs.unlinkSync(path.join(outDir, name));
    } catch {
      // Ignore cleanup failures for non-file entries.
    }
  }
}

/**
 * Packs collected nodes into `corpus-01.txt .. corpus-NN.txt` using the
 * three-tier adaptive soft-ceiling algorithm (Spec 001 Section 6 & ADR-004).
 */
export function packCorpus(
  nodes: readonly PackableNode[],
  options: PackCorpusOptions,
): PackCorpusResult {
  const targetBytes = options.packing?.target_bytes ?? DEFAULT_TARGET_BYTES;
  const graceBytes = options.packing?.grace_bytes ?? DEFAULT_GRACE_BYTES;
  const hardSplitBytes = options.packing?.hard_split_bytes ?? DEFAULT_HARD_SPLIT_BYTES;

  const sorted = sortNodesForPacking(nodes);
  const completedChunks: OpenChunk[] = [];
  let current: OpenChunk | null = null;

  const flushCurrent = (): void => {
    if (current && current.blocks.length > 0) {
      completedChunks.push(current);
    }
    current = null;
  };

  const makeSingleChunk = (block: FormattedBlock): OpenChunk => ({
    blocks: [block],
    bytes: block.bytes,
    coLoadedGroups: new Set(block.node.co_loaded_groups),
    parentDirs: new Set([parentDirOf(block.node.path)]),
  });

  for (const node of sorted) {
    const rawLines = splitContentLines(node.lf_content);
    const width = Math.max(4, String(rawLines.length).length);
    const prefixedLines = rawLines.map((line, i) => formatPrefixedLine(i + 1, width, line));
    const lineStart = rawLines.length === 0 ? 0 : 1;
    const lineEnd = rawLines.length;
    const intactText = renderBlock(node, prefixedLines, lineStart, lineEnd, 1, 1);
    const intactBytes = utf8Bytes(intactText);

    // 1. Oversized single file (> hard_split_bytes): flush and split into dedicated parts.
    if (intactBytes > hardSplitBytes) {
      flushCurrent();
      const parts = splitSingleOversizedNode(node, rawLines, hardSplitBytes);
      for (const partBlock of parts) {
        completedChunks.push(makeSingleChunk(partBlock));
      }
      continue;
    }

    const intactBlock: FormattedBlock = {
      node,
      entry: {
        node_id: node.id,
        path: node.path,
        line_start: lineStart,
        line_end: lineEnd,
        part: 1,
        total_parts: 1,
      },
      text: intactText,
      bytes: intactBytes,
    };

    // 2. Large intact file (target_bytes < bytes <= hard_split_bytes): dedicated chunk.
    if (intactBytes > targetBytes) {
      flushCurrent();
      completedChunks.push(makeSingleChunk(intactBlock));
      continue;
    }

    // 3. Standard file (bytes <= target_bytes): aggregate with soft target + affinity grace.
    if (!current) {
      current = makeSingleChunk(intactBlock);
      continue;
    }

    const separatorBytes = 1; // '\n' between blocks (each block already ends with '\n')
    const projectedBytes = current.bytes + separatorBytes + intactBytes;
    const fitsTarget = projectedBytes <= targetBytes;
    const fitsGrace = hasChunkAffinity(current, node) && projectedBytes <= graceBytes;

    if (fitsTarget || fitsGrace) {
      current.blocks.push(intactBlock);
      current.bytes = projectedBytes;
      for (const g of node.co_loaded_groups) current.coLoadedGroups.add(g);
      current.parentDirs.add(parentDirOf(node.path));
    } else {
      flushCurrent();
      current = makeSingleChunk(intactBlock);
    }
  }

  flushCurrent();

  fs.mkdirSync(options.outDir, { recursive: true });
  clearStaleChunks(options.outDir);

  const digits = Math.max(2, String(completedChunks.length).length);
  const chunks: ChunkManifest[] = [];
  const filesWritten: string[] = [];

  completedChunks.forEach((chunk, idx) => {
    const fileName = `corpus-${String(idx + 1).padStart(digits, "0")}.txt`;
    const filePath = path.join(options.outDir, fileName);
    const body = chunk.blocks.map((b) => b.text).join("\n");
    const actualBytes = utf8Bytes(body);
    if (actualBytes > hardSplitBytes) {
      throw new Error(
        `Chunk '${fileName}' exceeded hard_split_bytes (${actualBytes} > ${hardSplitBytes}).`,
      );
    }
    fs.writeFileSync(filePath, body, "utf8");
    chunks.push({
      file: fileName,
      bytes: actualBytes,
      entries: chunk.blocks.map((b) => b.entry),
    });
    filesWritten.push(filePath);
  });

  return { chunks, filesWritten };
}
