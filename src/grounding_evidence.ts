import * as fs from "node:fs";
import * as path from "node:path";
import { isWithinRepoRoot, resolveSafeRealPath } from "./ignore.ts";

/**
 * Shared Tier 1 path-safety and Tier 2 disk quote verification helpers reused
 * by both defect grounding (`src/grounding.ts`) and execution-flow grounding
 * (`src/grounding_flows.ts`).
 */

export type GroundingStatus = "verified" | "auto_shifted" | "unverified";

export interface EvidenceRefInput {
  path: string;
  line_start: number;
  line_end: number;
  quote: string;
}

export interface VerifiedEvidence {
  path: string;
  line_start: number;
  line_end: number;
  quote: string;
  grounding_status: GroundingStatus;
  original_lines: string | null;
}

export function isTraversalOrAbsolute(rawPath: string): boolean {
  if (
    rawPath.includes("\0") ||
    rawPath.startsWith("/") ||
    rawPath.startsWith("\\") ||
    /^[A-Za-z]:/.test(rawPath)
  ) {
    return true;
  }
  return rawPath.replace(/\\/g, "/").split("/").some((seg) => seg === "..");
}

export function checkEvidencePathSafe(
  rawPath: string,
  skeletonPaths: ReadonlySet<string>,
  canonicalRepoRoot: string,
): string | null {
  if (isTraversalOrAbsolute(rawPath)) {
    return `Evidence path '${rawPath}' attempts absolute access or path traversal outside repo root.`;
  }
  if (!skeletonPaths.has(rawPath)) {
    return `Evidence path '${rawPath}' does not exist in skeleton.nodes[].path.`;
  }
  const candidateAbs = path.resolve(canonicalRepoRoot, rawPath);
  if (!isWithinRepoRoot(candidateAbs, canonicalRepoRoot)) {
    return `Evidence path '${rawPath}' resolves outside repository root.`;
  }
  if (fs.existsSync(candidateAbs) && !resolveSafeRealPath(candidateAbs, canonicalRepoRoot)) {
    return `Evidence path '${rawPath}' escapes repository root via symlink.`;
  }
  return null;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function splitFileLines(absPath: string): string[] | null {
  let raw: string;
  try {
    raw = fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
  const lf = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (lf.length === 0) return [];
  const parts = lf.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function spanContainsQuote(
  normLines: readonly string[],
  startLine: number,
  endLine: number,
  normQuote: string,
): boolean {
  if (!normQuote || startLine < 1 || endLine < startLine) return false;
  for (let l = startLine; l <= endLine; l++) {
    if (normLines[l - 1]?.includes(normQuote)) return true;
  }
  return normLines
    .slice(startLine - 1, endLine)
    .filter((l) => l.length > 0)
    .join(" ")
    .includes(normQuote);
}

function findQuoteLineRange(
  normLines: readonly string[],
  normQuote: string,
): { start: number; end: number } | null {
  if (!normQuote) return null;
  for (let i = 0; i < normLines.length; i++) {
    if (normLines[i]?.includes(normQuote)) return { start: i + 1, end: i + 1 };
  }
  const segments: { lineNum: number; start: number; end: number }[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (let i = 0; i < normLines.length; i++) {
    const line = normLines[i];
    if (!line) continue;
    if (parts.length > 0) cursor += 1;
    segments.push({ lineNum: i + 1, start: cursor, end: cursor + line.length - 1 });
    parts.push(line);
    cursor += line.length;
  }
  if (parts.length === 0) return null;
  const idx = parts.join(" ").indexOf(normQuote);
  if (idx < 0) return null;
  const matchEnd = idx + normQuote.length - 1;
  let startLine = segments[0]?.lineNum ?? 1;
  let endLine = segments[segments.length - 1]?.lineNum ?? startLine;
  for (const seg of segments) {
    if (seg.start <= idx && idx <= seg.end) startLine = seg.lineNum;
    if (seg.start <= matchEnd && matchEnd <= seg.end) {
      endLine = seg.lineNum;
      break;
    }
  }
  return { start: startLine, end: endLine };
}

/**
 * Verifies a single evidence reference against disk using Tier 1 exact span
 * match (with <= 2-line EOF clamp) and Tier 2 file-wide `auto_shifted` match.
 */
export function verifyEvidenceOnDisk(
  ev: EvidenceRefInput,
  fileLinesCache: Map<string, string[] | null>,
  canonicalRepoRoot: string,
): VerifiedEvidence {
  let rawLines = fileLinesCache.get(ev.path);
  if (rawLines === undefined) {
    const safePath = resolveSafeRealPath(path.resolve(canonicalRepoRoot, ev.path), canonicalRepoRoot);
    rawLines = safePath ? splitFileLines(safePath) : null;
    fileLinesCache.set(ev.path, rawLines);
  }
  if (!rawLines || rawLines.length === 0) {
    return {
      path: ev.path,
      line_start: 1,
      line_end: 1,
      quote: ev.quote,
      grounding_status: "unverified",
      original_lines: null,
    };
  }

  const totalLines = rawLines.length;
  const normLines = rawLines.map(normalizeWhitespace);
  const normQuote = normalizeWhitespace(ev.quote);

  // Case 1: Exact match within [line_start..line_end] (allowing EOF clamp <= 2 lines).
  if (ev.line_start >= 1 && ev.line_start <= totalLines && ev.line_end <= totalLines + 2) {
    const clampedEnd = Math.min(ev.line_end, totalLines);
    if (spanContainsQuote(normLines, ev.line_start, clampedEnd, normQuote)) {
      return {
        path: ev.path,
        line_start: ev.line_start,
        line_end: clampedEnd,
        quote: ev.quote,
        grounding_status: "verified",
        original_lines: null,
      };
    }
  }

  // Case 2: Quote found elsewhere in the same file -> auto_shifted.
  const shifted = findQuoteLineRange(normLines, normQuote);
  if (shifted) {
    return {
      path: ev.path,
      line_start: shifted.start,
      line_end: shifted.end,
      quote: ev.quote,
      grounding_status: "auto_shifted",
      original_lines: `${ev.line_start}-${ev.line_end}`,
    };
  }

  // Case 3: Not found -> clamp out-of-bounds lines and mark unverified.
  const clampedStart = Math.min(Math.max(1, ev.line_start), totalLines);
  const clampedEnd = Math.min(Math.max(clampedStart, ev.line_end), totalLines);
  return {
    path: ev.path,
    line_start: clampedStart,
    line_end: clampedEnd,
    quote: ev.quote,
    grounding_status: "unverified",
    original_lines: null,
  };
}
