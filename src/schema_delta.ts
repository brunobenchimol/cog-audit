import * as fs from "node:fs";
import * as path from "node:path";
import { parseJsonText } from "./config.ts";
import {
  COGNITIVE_CATEGORIES,
  SEMANTIC_EDGE_RELATIONS,
  SEVERITIES,
  VIRTUAL_NODE_TYPES,
  type Severity,
  type ValidationDiagnostic,
} from "./schema_profile.ts";

/**
 * Closed-schema runtime validator for `delta.json` (Schema D).
 * Source of truth: .agents/spec/001-core-pipeline-and-schemas.md (Sections 3.1 & 3.5).
 */

export const MAX_DELTA_ERRORS = 25;

export type VirtualNodeType = (typeof VIRTUAL_NODE_TYPES)[number];
export type SemanticEdgeRelation = (typeof SEMANTIC_EDGE_RELATIONS)[number];
export type CognitiveCategory = (typeof COGNITIVE_CATEGORIES)[number];

export interface DeltaVirtualNode {
  id: string;
  type: VirtualNodeType;
  label: string;
  description: string;
}

export interface DeltaSemanticEdge {
  source: string;
  target: string;
  relation: SemanticEdgeRelation;
  severity: Severity;
  summary: string;
}

export interface DeltaEvidence {
  path: string;
  line_start: number;
  line_end: number;
  quote: string;
}

export interface DeltaFinding {
  id: string;
  category: CognitiveCategory;
  severity: Severity;
  topic_key: string;
  title: string;
  summary: string;
  node_ids: string[];
  evidence: DeltaEvidence[];
  recommendation: string;
}

export interface DeltaDocument {
  schema_version: 1;
  report_lang: string;
  audit_summary: string;
  virtual_nodes: DeltaVirtualNode[];
  semantic_edges: DeltaSemanticEdge[];
  findings: DeltaFinding[];
}

const REPORT_LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const VIRTUAL_NODE_ID_RE = /^(gap|artifact):[a-z0-9][a-z0-9_-]{1,62}$/;
const FINDING_ID_RE = /^F-[0-9]{3}$/;
const TOPIC_KEY_RE = /^[a-z0-9_]{3,64}$/;

const ROOT_KEYS = [
  "schema_version",
  "report_lang",
  "audit_summary",
  "virtual_nodes",
  "semantic_edges",
  "findings",
] as const;

const VIRTUAL_NODE_KEYS = ["id", "type", "label", "description"] as const;
const SEMANTIC_EDGE_KEYS = ["source", "target", "relation", "severity", "summary"] as const;
const FINDING_KEYS = [
  "id",
  "category",
  "severity",
  "topic_key",
  "title",
  "summary",
  "node_ids",
  "evidence",
  "recommendation",
] as const;
const EVIDENCE_KEYS = ["path", "line_start", "line_end", "quote"] as const;

type Diags = ValidationDiagnostic[];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function addDiag(
  diags: Diags,
  code: string,
  json_path: string,
  message: string,
  allowed_values?: readonly string[],
): void {
  if (diags.length >= MAX_DELTA_ERRORS) return;
  diags.push(
    allowed_values
      ? { code, json_path, message, allowed_values: [...allowed_values] }
      : { code, json_path, message },
  );
}

function checkObjectShape(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  basePath: string,
  diags: Diags,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (diags.length >= MAX_DELTA_ERRORS) return;
    if (!allowedSet.has(key)) {
      addDiag(
        diags,
        "SCHEMA_VIOLATION",
        `${basePath}.${key}`,
        `Unlisted property '${key}' is not allowed (additionalProperties: false).`,
        allowed,
      );
    }
  }
  for (const key of required) {
    if (diags.length >= MAX_DELTA_ERRORS) return;
    if (!(key in obj) || obj[key] === undefined) {
      addDiag(
        diags,
        "SCHEMA_VIOLATION",
        `${basePath}.${key}`,
        `Missing required property '${key}'.`,
        allowed,
      );
    }
  }
}

function checkString(
  v: unknown,
  jsonPath: string,
  diags: Diags,
  opts: { min?: number; max?: number; pattern?: RegExp } = {},
): v is string {
  if (typeof v !== "string") {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, "Expected a string.");
    return false;
  }
  if (opts.min !== undefined && v.length < opts.min) {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, `String length must be >= ${opts.min}.`);
  }
  if (opts.max !== undefined && v.length > opts.max) {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, `String length must be <= ${opts.max}.`);
  }
  if (opts.pattern && !opts.pattern.test(v)) {
    addDiag(
      diags,
      "SCHEMA_VIOLATION",
      jsonPath,
      `String '${v}' does not match required pattern ${opts.pattern}.`,
    );
  }
  return true;
}

function checkEnum(
  v: unknown,
  allowed: readonly string[],
  jsonPath: string,
  diags: Diags,
): void {
  if (typeof v !== "string" || !allowed.includes(v)) {
    addDiag(
      diags,
      "SCHEMA_VIOLATION",
      jsonPath,
      `Invalid enum value '${String(v)}'.`,
      allowed,
    );
  }
}

function checkPositiveInt(
  v: unknown,
  jsonPath: string,
  diags: Diags,
): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, "Expected an integer >= 1.");
    return undefined;
  }
  if (v < 1) {
    addDiag(diags, "INVALID_LINE_RANGE", jsonPath, `Line number ${v} must be >= 1.`);
    return undefined;
  }
  return v;
}

function checkObjectArray(
  v: unknown,
  jsonPath: string,
  allowed: readonly string[],
  required: readonly string[],
  minItems: number,
  diags: Diags,
  visit: (obj: Record<string, unknown>, itemPath: string) => void,
): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, "Expected an array of objects.");
    return;
  }
  if (v.length < minItems) {
    addDiag(
      diags,
      "SCHEMA_VIOLATION",
      jsonPath,
      `Array must contain at least ${minItems} item(s).`,
    );
  }
  for (let i = 0; i < v.length; i++) {
    if (diags.length >= MAX_DELTA_ERRORS) return;
    const item = v[i];
    const itemPath = `${jsonPath}[${i}]`;
    if (!isPlainObject(item)) {
      addDiag(diags, "SCHEMA_VIOLATION", itemPath, "Expected an object.");
      continue;
    }
    checkObjectShape(item, allowed, required, itemPath, diags);
    visit(item, itemPath);
  }
}

function checkUniqueStringArray(
  v: unknown,
  jsonPath: string,
  minItems: number,
  itemMin: number,
  itemMax: number,
  diags: Diags,
): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "SCHEMA_VIOLATION", jsonPath, "Expected an array of strings.");
    return;
  }
  if (v.length < minItems) {
    addDiag(
      diags,
      "SCHEMA_VIOLATION",
      jsonPath,
      `Array must contain at least ${minItems} item(s).`,
    );
  }
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (diags.length >= MAX_DELTA_ERRORS) return;
    const itemPath = `${jsonPath}[${i}]`;
    const item = v[i];
    if (checkString(item, itemPath, diags, { min: itemMin, max: itemMax })) {
      if (seen.has(item)) {
        addDiag(
          diags,
          "SCHEMA_VIOLATION",
          itemPath,
          `Duplicate item '${item}' is not allowed (uniqueItems: true).`,
        );
      } else {
        seen.add(item);
      }
    }
  }
}

/**
 * Validates a parsed `delta.json` document against Schema D with strict
 * `additionalProperties: false` enforcement at every nesting level.
 * Returns at most `MAX_DELTA_ERRORS` (25) compact structured diagnostics.
 */
export function validateDelta(input: unknown): ValidationDiagnostic[] {
  const diags: Diags = [];
  if (!isPlainObject(input)) {
    addDiag(diags, "SCHEMA_VIOLATION", "$", "Delta root must be a JSON object.");
    return diags;
  }

  checkObjectShape(input, ROOT_KEYS, ROOT_KEYS, "$", diags);

  if ("schema_version" in input && input.schema_version !== 1) {
    addDiag(
      diags,
      "SCHEMA_VIOLATION",
      "$.schema_version",
      `Expected schema_version to be 1, received '${String(input.schema_version)}'.`,
      ["1"],
    );
  }
  if ("report_lang" in input) {
    checkString(input.report_lang, "$.report_lang", diags, { pattern: REPORT_LANG_RE });
  }
  if ("audit_summary" in input) {
    checkString(input.audit_summary, "$.audit_summary", diags, { min: 10, max: 1200 });
  }

  if ("virtual_nodes" in input) {
    checkObjectArray(
      input.virtual_nodes,
      "$.virtual_nodes",
      VIRTUAL_NODE_KEYS,
      VIRTUAL_NODE_KEYS,
      0,
      diags,
      (obj, itemPath) => {
        if ("id" in obj) {
          checkString(obj.id, `${itemPath}.id`, diags, { pattern: VIRTUAL_NODE_ID_RE });
        }
        if ("type" in obj) {
          checkEnum(obj.type, VIRTUAL_NODE_TYPES, `${itemPath}.type`, diags);
        }
        if ("label" in obj) {
          checkString(obj.label, `${itemPath}.label`, diags, { min: 2, max: 80 });
        }
        if ("description" in obj) {
          checkString(obj.description, `${itemPath}.description`, diags, { min: 5, max: 400 });
        }
      },
    );
  }

  if ("semantic_edges" in input) {
    checkObjectArray(
      input.semantic_edges,
      "$.semantic_edges",
      SEMANTIC_EDGE_KEYS,
      SEMANTIC_EDGE_KEYS,
      0,
      diags,
      (obj, itemPath) => {
        if ("source" in obj) {
          checkString(obj.source, `${itemPath}.source`, diags, { min: 3, max: 128 });
        }
        if ("target" in obj) {
          checkString(obj.target, `${itemPath}.target`, diags, { min: 3, max: 128 });
        }
        if ("relation" in obj) {
          checkEnum(obj.relation, SEMANTIC_EDGE_RELATIONS, `${itemPath}.relation`, diags);
        }
        if ("severity" in obj) {
          checkEnum(obj.severity, SEVERITIES, `${itemPath}.severity`, diags);
        }
        if ("summary" in obj) {
          checkString(obj.summary, `${itemPath}.summary`, diags, { min: 5, max: 300 });
        }
      },
    );
  }

  if ("findings" in input) {
    checkObjectArray(
      input.findings,
      "$.findings",
      FINDING_KEYS,
      FINDING_KEYS,
      0,
      diags,
      (obj, itemPath) => {
        if ("id" in obj) {
          checkString(obj.id, `${itemPath}.id`, diags, { pattern: FINDING_ID_RE });
        }
        if ("category" in obj) {
          checkEnum(obj.category, COGNITIVE_CATEGORIES, `${itemPath}.category`, diags);
        }
        if ("severity" in obj) {
          checkEnum(obj.severity, SEVERITIES, `${itemPath}.severity`, diags);
        }
        if ("topic_key" in obj) {
          checkString(obj.topic_key, `${itemPath}.topic_key`, diags, { pattern: TOPIC_KEY_RE });
        }
        if ("title" in obj) {
          checkString(obj.title, `${itemPath}.title`, diags, { min: 5, max: 160 });
        }
        if ("summary" in obj) {
          checkString(obj.summary, `${itemPath}.summary`, diags, { min: 10, max: 1000 });
        }
        if ("node_ids" in obj) {
          checkUniqueStringArray(obj.node_ids, `${itemPath}.node_ids`, 1, 3, 128, diags);
        }
        if ("evidence" in obj) {
          checkObjectArray(
            obj.evidence,
            `${itemPath}.evidence`,
            EVIDENCE_KEYS,
            EVIDENCE_KEYS,
            1,
            diags,
            (ev, evPath) => {
              if ("path" in ev) {
                checkString(ev.path, `${evPath}.path`, diags, { min: 1, max: 260 });
              }
              const lineStart = "line_start" in ev
                ? checkPositiveInt(ev.line_start, `${evPath}.line_start`, diags)
                : undefined;
              const lineEnd = "line_end" in ev
                ? checkPositiveInt(ev.line_end, `${evPath}.line_end`, diags)
                : undefined;
              if (lineStart !== undefined && lineEnd !== undefined && lineStart > lineEnd) {
                addDiag(
                  diags,
                  "INVALID_LINE_RANGE",
                  evPath,
                  `line_start (${lineStart}) must be <= line_end (${lineEnd}).`,
                );
              }
              if ("quote" in ev) {
                checkString(ev.quote, `${evPath}.quote`, diags, { min: 3, max: 500 });
              }
            },
          );
        }
        if ("recommendation" in obj) {
          checkString(obj.recommendation, `${itemPath}.recommendation`, diags, { min: 10, max: 800 });
        }
      },
    );
  }

  return diags.slice(0, MAX_DELTA_ERRORS);
}

export interface LoadedDeltaResult {
  delta?: DeltaDocument;
  diagnostics: ValidationDiagnostic[];
}

export function loadDelta(deltaPath: string): LoadedDeltaResult {
  const resolved = path.resolve(deltaPath);
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to read delta file.";
    return {
      diagnostics: [
        {
          code: "FILE_READ_ERROR",
          json_path: "$",
          message: `Failed to read delta '${resolved}': ${message}`,
        },
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = parseJsonText(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Malformed JSON.";
    return {
      diagnostics: [
        {
          code: "SCHEMA_VIOLATION",
          json_path: "$",
          message: `Invalid JSON in delta '${resolved}': ${message}`,
        },
      ],
    };
  }

  const diagnostics = validateDelta(parsed);
  if (diagnostics.length > 0) {
    return { diagnostics };
  }
  return { delta: parsed as DeltaDocument, diagnostics: [] };
}
