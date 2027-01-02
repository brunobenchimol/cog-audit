import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { Skeleton } from "./collector.ts";
import { parseJsonText, toWslWindowsPath } from "./config.ts";
import { getEmbeddedAsset } from "./embedded_assets.ts";
import {
  PayloadExtractionError,
  computeSnapshotDiff,
  extractPayloadFromHtml,
} from "./diff.ts";
import {
  buildFlowsOnlyPayload,
  groundAndMerge,
  type BundlePayload,
} from "./grounding.ts";
import { groundFlows } from "./grounding_flows.ts";
import { loadDelta } from "./schema_delta.ts";
import { loadFlowsFile } from "./schema_flows.ts";
import type { ValidationDiagnostic } from "./schema_profile.ts";

/**
 * Stage 3c single-file offline HTML assembler (Spec 001 §2.3 & Spec 003 §7).
 */

const PLACEHOLDER_TITLE = "__COG_AUDIT_TITLE__";
const PLACEHOLDER_GENERATOR = "__COG_AUDIT_GENERATOR__";
const PLACEHOLDER_CSS = "/*__COG_AUDIT_CSS__*/";
const PLACEHOLDER_CYTOSCAPE = "/*__COG_AUDIT_CYTOSCAPE__*/";
const PLACEHOLDER_JS = "/*__COG_AUDIT_JS__*/";
const PLACEHOLDER_JSON = "__COG_AUDIT_JSON__";

const UNREPLACED_TOKEN_RE = /\/\*__COG_AUDIT_[A-Z0-9_]+__\*\/|__COG_AUDIT_(?:JSON|TITLE|GENERATOR)__/;
const EXTERNAL_SCRIPT_SRC_RE = /<script\b[^>]*\bsrc\s*=\s*(?:"https?:\/\/|'https?:\/\/|https?:\/\/)/i;
const EXTERNAL_LINK_HREF_RE = /<link\b[^>]*\bhref\s*=\s*(?:"https?:\/\/|'https?:\/\/|https?:\/\/)/i;

export const DEFAULT_HTML_FILENAME = "cog-audit.html";

export class BundleError extends Error {
  public readonly code: string;
  public readonly diagnostics: ValidationDiagnostic[];

  constructor(code: string, message: string, diagnostics: ValidationDiagnostic[] = []) {
    super(message);
    this.name = "BundleError";
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export interface BundleOptions {
  skeletonPath: string;
  deltaPath?: string;
  flowsPath?: string;
  flowsOnly?: boolean;
  repoRoot?: string;
  compareHtmlPath?: string;
  outPath?: string;
  reportLang?: string;
  generatedAt?: string;
}

export interface BundleResult {
  htmlPath: string;
  wslWindowsPath?: string;
  byteSize: number;
  payload: BundlePayload;
}

/**
 * Resolves the repository's `ui/` asset directory relative to this module so
 * bundling works regardless of current working directory or Skill install path.
 */
export function resolveUiDir(): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "..", "ui");
}

/**
 * Serializes a `BundlePayload` safely for inline embedding inside
 * `<script id="cog-audit-data" type="application/json">`.
 */
export function serializePayloadForScript(payload: BundlePayload): string {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/-->/g, "--\\u003e");
}

/**
 * Loads and performs structural v1 checks on a Stage 1 `skeleton.json` file.
 */
export function loadSkeletonFile(
  skeletonPath: string,
): { skeleton?: Skeleton; diagnostics: ValidationDiagnostic[] } {
  const resolved = path.resolve(skeletonPath);
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to read skeleton file.";
    return {
      diagnostics: [{ code: "FILE_READ_ERROR", json_path: "$", message: `Failed to read skeleton '${resolved}': ${message}` }],
    };
  }
  let parsed: unknown;
  try {
    parsed = parseJsonText(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Malformed JSON.";
    return {
      diagnostics: [{ code: "INVALID_JSON", json_path: "$", message: `Invalid JSON in skeleton '${resolved}': ${message}` }],
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      diagnostics: [{ code: "INVALID_SKELETON", json_path: "$", message: "Skeleton root must be a JSON object." }],
    };
  }
  const rec = parsed as Record<string, unknown>;
  if (
    rec.schema_version !== 1 ||
    typeof rec.meta !== "object" ||
    rec.meta === null ||
    !Array.isArray(rec.nodes) ||
    !Array.isArray(rec.structural_edges) ||
    !Array.isArray(rec.deterministic_findings)
  ) {
    return {
      diagnostics: [{
        code: "INVALID_SKELETON",
        json_path: "$",
        message: "Skeleton is missing required v1 fields (meta, nodes, structural_edges, deterministic_findings).",
      }],
    };
  }
  return { skeleton: parsed as Skeleton, diagnostics: [] };
}

/**
 * Verifies post-bundle offline integrity before writing `cog-audit.html`.
 */
export function verifyBundledHtml(html: string): BundlePayload {
  const tokenMatch = UNREPLACED_TOKEN_RE.exec(html);
  if (tokenMatch) {
    throw new BundleError(
      "UNREPLACED_PLACEHOLDER",
      `Bundled HTML still contains unreplaced placeholder token '${tokenMatch[0]}'.`,
    );
  }
  if (EXTERNAL_SCRIPT_SRC_RE.test(html)) {
    throw new BundleError(
      "EXTERNAL_SCRIPT_URL",
      "Bundled HTML contains a forbidden external http(s) <script src=...> reference.",
    );
  }
  if (EXTERNAL_LINK_HREF_RE.test(html)) {
    throw new BundleError(
      "EXTERNAL_LINK_URL",
      "Bundled HTML contains a forbidden external http(s) <link href=...> reference.",
    );
  }
  let roundTripped: BundlePayload;
  try {
    roundTripped = extractPayloadFromHtml(html);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to round-trip embedded payload.";
    throw new BundleError("PAYLOAD_ROUNDTRIP_FAILED", msg);
  }
  if ("repo_root" in (roundTripped.meta as Record<string, unknown>)) {
    throw new BundleError(
      "REPO_ROOT_LEAK",
      "Embedded HTML payload leaked host-absolute 'repo_root' inside meta.",
    );
  }
  return roundTripped;
}

function resolveTargetHtmlPath(skeletonPath: string, outPath?: string): string {
  if (!outPath || outPath.trim().length === 0) {
    return path.join(path.dirname(skeletonPath), DEFAULT_HTML_FILENAME);
  }
  const trimmed = outPath.trim();
  const resolved = path.resolve(trimmed);
  if (trimmed.endsWith("/") || trimmed.endsWith("\\")) {
    return path.join(resolved, DEFAULT_HTML_FILENAME);
  }
  if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
    return path.join(resolved, DEFAULT_HTML_FILENAME);
  }
  return resolved;
}

function readUiAsset(uiDir: string, relPath: string): string {
  const posixRel = relPath
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
  const embedded = getEmbeddedAsset(`ui/${posixRel}`);
  if (embedded !== null) {
    return embedded;
  }
  const fullPath = path.join(uiDir, posixRel);
  try {
    return fs.readFileSync(fullPath, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to read UI asset.";
    throw new BundleError("UI_ASSET_MISSING", `Failed to read UI asset '${fullPath}': ${message}`);
  }
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatEngineVersion(raw?: string | null): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^[vV]+/, "");
  return cleaned ? `v${cleaned}` : "";
}

function resolveDisplayRepoName(meta: BundlePayload["meta"]): string {
  if (typeof meta.display_name === "string" && meta.display_name.trim()) {
    return meta.display_name.trim();
  }
  if (typeof meta.repo_name === "string" && meta.repo_name.trim()) {
    return meta.repo_name.trim();
  }
  if (typeof meta.profile_name === "string" && meta.profile_name.trim()) {
    return meta.profile_name.trim();
  }
  return "unknown";
}

/**
 * Assembles the self-contained offline `cog-audit.html` deliverable.
 */
export function bundleAuditHtml(options: BundleOptions): BundleResult {
  if (options.flowsOnly && !options.flowsPath) {
    throw new BundleError("MISSING_ARGUMENT", "Flag '--flows-only' requires '--flows <path>'.");
  }
  if (options.flowsOnly && options.deltaPath) {
    throw new BundleError("INVALID_ARGUMENT", "Cannot combine '--delta' with '--flows-only'.");
  }
  if (!options.flowsOnly && !options.deltaPath) {
    throw new BundleError("MISSING_ARGUMENT", "Bundle requires '--delta <path>' (or pass '--flows <path> --flows-only').");
  }

  const skeletonPath = path.resolve(options.skeletonPath);
  const loadedSkel = loadSkeletonFile(skeletonPath);
  if (!loadedSkel.skeleton || loadedSkel.diagnostics.length > 0) {
    throw new BundleError(
      "INVALID_SKELETON",
      `Invalid skeleton '${skeletonPath}'.`,
      loadedSkel.diagnostics,
    );
  }

  const repoRoot = options.repoRoot
    ? path.resolve(options.repoRoot)
    : loadedSkel.skeleton.meta.repo_root;
  if (!repoRoot || !fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    throw new BundleError(
      "REPO_ROOT_ERROR",
      `Repository path '${repoRoot || "(empty)"}' does not exist or is not a directory.`,
    );
  }

  let payload: BundlePayload;
  if (options.flowsOnly) {
    const flowsPath = path.resolve(options.flowsPath!);
    const loadedFlows = loadFlowsFile(flowsPath);
    if (!loadedFlows.flows || loadedFlows.diagnostics.length > 0) {
      throw new BundleError("INVALID_FLOWS", `Flows validation failed for '${flowsPath}'.`, loadedFlows.diagnostics);
    }
    const detFindingIds = new Set(loadedSkel.skeleton.deterministic_findings.map((f) => f.id));
    const flowsRes = groundFlows(loadedSkel.skeleton, loadedFlows.flows, detFindingIds, repoRoot);
    if (!flowsRes.execution_flows || !flowsRes.flows_grounding || flowsRes.flows_summary === undefined || flowsRes.diagnostics.length > 0) {
      throw new BundleError("GROUNDING_FAILED", `Flows grounding failed for '${flowsPath}'.`, flowsRes.diagnostics);
    }
    payload = buildFlowsOnlyPayload(
      loadedSkel.skeleton,
      { execution_flows: flowsRes.execution_flows, flows_summary: flowsRes.flows_summary, flows_grounding: flowsRes.flows_grounding },
      { repoRoot, reportLang: options.reportLang, generatedAt: options.generatedAt },
    );
  } else {
    const deltaPath = path.resolve(options.deltaPath!);
    const loadedDelta = loadDelta(deltaPath);
    if (!loadedDelta.delta || loadedDelta.diagnostics.length > 0) {
      throw new BundleError(
        "INVALID_DELTA",
        `Delta validation failed for '${deltaPath}'.`,
        loadedDelta.diagnostics,
      );
    }

    const merged = groundAndMerge(loadedSkel.skeleton, loadedDelta.delta, {
      repoRoot,
      reportLang: options.reportLang,
      generatedAt: options.generatedAt,
    });
    if (!merged.payload || merged.diagnostics.length > 0) {
      throw new BundleError(
        "GROUNDING_FAILED",
        `Delta grounding failed for '${deltaPath}'.`,
        merged.diagnostics,
      );
    }
    payload = merged.payload;

    if (options.flowsPath) {
      const flowsPath = path.resolve(options.flowsPath);
      const loadedFlows = loadFlowsFile(flowsPath);
      if (!loadedFlows.flows || loadedFlows.diagnostics.length > 0) {
        throw new BundleError("INVALID_FLOWS", `Flows validation failed for '${flowsPath}'.`, loadedFlows.diagnostics);
      }
      const validFindingIds = new Set(payload.findings.map((f) => f.id));
      const flowsRes = groundFlows(loadedSkel.skeleton, loadedFlows.flows, validFindingIds, repoRoot);
      if (!flowsRes.execution_flows || !flowsRes.flows_grounding || flowsRes.flows_summary === undefined || flowsRes.diagnostics.length > 0) {
        throw new BundleError("GROUNDING_FAILED", `Flows grounding failed for '${flowsPath}'.`, flowsRes.diagnostics);
      }
      payload.meta.audit_scope = "full";
      payload.meta.flows_grounding = flowsRes.flows_grounding;
      payload.execution_flows = flowsRes.execution_flows;
      payload.flows_summary = flowsRes.flows_summary;
    }
  }
  if (options.compareHtmlPath && options.compareHtmlPath.trim().length > 0) {
    const comparePath = path.resolve(options.compareHtmlPath);
    let prevHtml: string;
    try {
      prevHtml = fs.readFileSync(comparePath, "utf8");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to read comparison HTML.";
      throw new BundleError("COMPARE_READ_ERROR", `Failed to read baseline HTML '${comparePath}': ${msg}`);
    }
    try {
      const prevPayload = extractPayloadFromHtml(prevHtml);
      payload.diff = computeSnapshotDiff(prevPayload, payload);
    } catch (err) {
      if (err instanceof PayloadExtractionError) {
        throw new BundleError(err.code, `Invalid baseline HTML '${comparePath}': ${err.message}`);
      }
      throw err;
    }
  }

  const uiDir = resolveUiDir();
  const template = readUiAsset(uiDir, "template.html");
  const css = [
    readUiAsset(uiDir, "styles.css"),
    readUiAsset(uiDir, "styles_panels.css"),
  ].join("\n");
  const cytoscapeJs = readUiAsset(uiDir, "vendor/cytoscape.min.js");
  const panelsJs = readUiAsset(uiDir, "panels.js");
  const inspectorJs = readUiAsset(uiDir, "inspector.js");
  const diffEngineJs = readUiAsset(uiDir, "diff_engine.js");
  const diffExportJs = readUiAsset(uiDir, "diff_export.js");
  const tooltipJs = readUiAsset(uiDir, "tooltip.js");
  const layoutsJs = readUiAsset(uiDir, "layouts.js");
  const flowsJs = readUiAsset(uiDir, "flows.js");
  const graphJs = readUiAsset(uiDir, "graph.js");
  const appJs = [panelsJs, inspectorJs, diffEngineJs, diffExportJs, tooltipJs, layoutsJs, flowsJs, graphJs].join("\n");
  const safeJson = serializePayloadForScript(payload);
  const displayName = resolveDisplayRepoName(payload.meta);
  const engineVer = formatEngineVersion(payload.meta.cog_audit_version);
  const htmlTitle = escapeHtmlText(`cog-audit \u2014 ${displayName}`);
  const htmlGenerator = escapeHtmlText(engineVer ? `cog-audit ${engineVer}` : "cog-audit");

  // Use replacer callbacks so `$` sequences inside minified JS or quotes stay literal.
  const html = template
    .replace(PLACEHOLDER_TITLE, () => htmlTitle)
    .replace(PLACEHOLDER_GENERATOR, () => htmlGenerator)
    .replace(PLACEHOLDER_CSS, () => css)
    .replace(PLACEHOLDER_JSON, () => safeJson)
    .replace(PLACEHOLDER_CYTOSCAPE, () => cytoscapeJs)
    .replace(PLACEHOLDER_JS, () => appJs);

  const verifiedPayload = verifyBundledHtml(html);

  const htmlPath = resolveTargetHtmlPath(skeletonPath, options.outPath);
  fs.mkdirSync(path.dirname(htmlPath), { recursive: true });
  fs.writeFileSync(htmlPath, html, "utf8");

  return {
    htmlPath,
    wslWindowsPath: toWslWindowsPath(htmlPath),
    byteSize: Buffer.byteLength(html, "utf8"),
    payload: verifiedPayload,
  };
}
