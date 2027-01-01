import { compileScopeGlob, normalizeRepoPath } from "./glob.ts";

/**
 * Context-aware filters for Markdown reference extraction (Spec 001 Section 5.3).
 * Masks strikethrough spans, recognizes host/environment/template paths, and
 * tracks legacy pipe-table columns without hiding valid on-disk links.
 */

const PLACEHOLDER_RE = /<|>|\{|\}|\$|\.\.\./;
const RANGE_PLACEHOLDER_RE = /[A-Za-z0-9]\.\.[A-Za-z0-9]/;
const HOST_HOME_PREFIX_RE = /^~[\\/]/;
const ENV_PERCENT_RE = /%[A-Za-z_][A-Za-z0-9_]*%[\\/]/;
const ENV_DOLLAR_RE = /\$(?:\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)[\\/]/;
const TABLE_SEP_CELL_RE = /^:?-+:?$/;

export const LEGACY_TABLE_HEADER_RE =
  /\b(legacy|legado|deprecated|depreciado|obsolete|obsoleto|removed|removido|old|anterior|antes|before|replaced|substitu[ií]do)\b/i;

export interface LegacyColumnRange {
  start: number;
  end: number;
}

/**
 * Returns true if an inline backtick token represents a host-local, home,
 * environment-variable, template placeholder, or alphanumeric range path
 * rather than a concrete repository path.
 */
export function isHostOrTemplatePath(token: string): boolean {
  return (
    HOST_HOME_PREFIX_RE.test(token) ||
    ENV_PERCENT_RE.test(token) ||
    ENV_DOLLAR_RE.test(token) ||
    PLACEHOLDER_RE.test(token) ||
    RANGE_PLACEHOLDER_RE.test(token)
  );
}

/** Returns true if a path contains an alphanumeric `..` range placeholder. */
export function isRangePlaceholder(token: string): boolean {
  return RANGE_PLACEHOLDER_RE.test(token);
}

/**
 * Replaces Markdown strikethrough spans (`~~...~~`) with spaces, preserving
 * exact 1-based line numbers and column offsets for quote slicing.
 */
export function maskStrikethrough(line: string): string {
  if (!line.includes("~~")) return line;
  const chars = line.split("");
  let i = 0;
  let inCodeTick = 0;
  while (i < chars.length) {
    if (chars[i] === "`") {
      let tickLen = 0;
      while (i + tickLen < chars.length && chars[i + tickLen] === "`") tickLen += 1;
      if (inCodeTick === 0) inCodeTick = tickLen;
      else if (inCodeTick === tickLen) inCodeTick = 0;
      i += tickLen;
      continue;
    }
    if (inCodeTick === 0 && chars[i] === "~" && chars[i + 1] === "~") {
      const closeIdx = line.indexOf("~~", i + 2);
      if (closeIdx > i + 2) {
        const inner = line.slice(i + 2, closeIdx);
        if (inner.trim().length > 0 && !inner.startsWith(" ") && !inner.endsWith(" ")) {
          for (let k = i; k < closeIdx + 2; k++) chars[k] = " ";
          i = closeIdx + 2;
          continue;
        }
      }
    }
    i += 1;
  }
  return chars.join("");
}

interface TableCellSpan {
  text: string;
  start: number;
  end: number;
}

/**
 * Splits a Markdown pipe-table row on unescaped `|` delimiters outside inline
 * backticks, returning exact column start/end offsets for each cell.
 */
function parseTableRow(line: string): TableCellSpan[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return null;

  const pipePositions: number[] = [];
  let inCodeTick = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "`") {
      let tickLen = 0;
      while (i + tickLen < line.length && line[i + tickLen] === "`") tickLen += 1;
      if (inCodeTick === 0) inCodeTick = tickLen;
      else if (inCodeTick === tickLen) inCodeTick = 0;
      i += tickLen - 1;
      continue;
    }
    if (inCodeTick === 0 && ch === "|") pipePositions.push(i);
  }
  if (pipePositions.length === 0) return null;

  const firstPipe = pipePositions[0]!;
  const lastPipe = pipePositions[pipePositions.length - 1]!;
  const hasLeadingPipe = line.slice(0, firstPipe).trim().length === 0;
  const hasTrailingPipe = line.slice(lastPipe + 1).trim().length === 0;

  const boundaries: [number, number][] = [];
  if (!hasLeadingPipe) boundaries.push([0, firstPipe]);
  for (let i = 0; i < pipePositions.length - 1; i++) {
    boundaries.push([pipePositions[i]! + 1, pipePositions[i + 1]!]);
  }
  if (!hasTrailingPipe) boundaries.push([lastPipe + 1, line.length]);

  if (boundaries.length < 2) return null;
  return boundaries.map(([start, end]) => ({
    text: line.slice(start, end).trim(),
    start,
    end,
  }));
}

function isSeparatorRow(cells: readonly TableCellSpan[]): boolean {
  return cells.length >= 2 && cells.every((c) => TABLE_SEP_CELL_RE.test(c.text));
}

/**
 * Precomputes legacy-column character ranges for each line inside Markdown
 * pipe tables whose header row contains a matching legacy column header.
 */
export function buildLegacyTableRanges(maskedLines: readonly string[]): (LegacyColumnRange[] | null)[] {
  const result: (LegacyColumnRange[] | null)[] = new Array(maskedLines.length).fill(null);
  let i = 0;
  while (i < maskedLines.length - 1) {
    const headerCells = parseTableRow(maskedLines[i] ?? "");
    const sepCells = headerCells ? parseTableRow(maskedLines[i + 1] ?? "") : null;
    if (!headerCells || !sepCells || headerCells.length !== sepCells.length || !isSeparatorRow(sepCells)) {
      i += 1;
      continue;
    }

    const legacyCols = new Set<number>();
    headerCells.forEach((cell, colIdx) => {
      const cleanHeader = cell.text.replace(/[*_`~]/g, "");
      if (LEGACY_TABLE_HEADER_RE.test(cleanHeader)) legacyCols.add(colIdx);
    });

    let rowIdx = i + 2;
    while (rowIdx < maskedLines.length) {
      const rowCells = parseTableRow(maskedLines[rowIdx] ?? "");
      if (!rowCells) break;
      if (legacyCols.size > 0) {
        const ranges: LegacyColumnRange[] = [];
        for (const colIdx of legacyCols) {
          const cell = rowCells[colIdx];
          if (cell) ranges.push({ start: cell.start, end: cell.end });
        }
        if (ranges.length > 0) result[rowIdx] = ranges;
      }
      rowIdx += 1;
    }
    i = rowIdx;
  }
  return result;
}

/** Returns true when a match offset falls inside a legacy table column cell. */
export function isInLegacyRange(ranges: readonly LegacyColumnRange[] | null | undefined, pos: number): boolean {
  return ranges ? ranges.some((r) => pos >= r.start && pos < r.end) : false;
}

/**
 * Compiles an `ignore_broken_refs` pattern matcher (Spec 005 Section 2.3).
 * Patterns ending with `/**` match both descendant paths (`dir/a.json`) and
 * the bare directory prefix itself (`dir` or `dir/`).
 */
export function compileIgnoreBrokenRefMatcher(rawPattern: string): (relPath: string) => boolean {
  const norm = normalizeRepoPath(rawPattern.trim());
  if (!norm) return () => false;
  if (norm.endsWith("/**")) {
    const dirPrefix = norm.slice(0, -3).replace(/\/+$/, "");
    if (!dirPrefix) return () => true;
    const prefixRe = compileScopeGlob(`${dirPrefix}/`);
    return (relPath: string): boolean => {
      const clean = normalizeRepoPath(relPath).replace(/\/+$/, "");
      return prefixRe.test(clean);
    };
  }
  const re = compileScopeGlob(norm);
  return (relPath: string): boolean => re.test(normalizeRepoPath(relPath));
}
