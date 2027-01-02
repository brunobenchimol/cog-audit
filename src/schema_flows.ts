import * as fs from "node:fs";
import * as path from "node:path";
import { parseJsonText } from "./config.ts";
import type { ValidationDiagnostic } from "./schema_profile.ts";

/**
 * Closed-schema runtime validator for `flows.json` (Schema E).
 * Source of truth: .agents/spec/006-execution-flows-and-multi-subagent-orchestration.md (§3).
 */

export const MAX_FLOWS_ERRORS = 25;
export const MAX_FLOWS = 10;
export const MAX_STEPS_PER_FLOW = 15;

export interface FlowEvidenceRef {
  path: string;
  line_start: number;
  line_end: number;
  quote: string;
}

export interface FlowStep {
  step_id: string;
  phase: number;
  actor_node_id: string;
  action: string;
  loads_node_ids?: string[];
  reads_artifacts?: string[];
  writes_artifacts?: string[];
  isolation_boundary?: string | null;
  related_finding_ids?: string[];
  routing_evidence: FlowEvidenceRef[];
}

export interface ExecutionFlow {
  id: string;
  name: string;
  trigger: string;
  entry_node_id: string;
  steps: FlowStep[];
}

export interface FlowsDocument {
  schema_version: 1;
  flows_summary: string;
  flows: ExecutionFlow[];
}

const FLOW_ID_RE = /^FLOW-(0[1-9]|10)$/;
const STEP_ID_RE = /^S-\d{2}$/;

const ROOT_KEYS = ["schema_version", "flows_summary", "flows"] as const;
const FLOW_KEYS = ["id", "name", "trigger", "entry_node_id", "steps"] as const;
const STEP_ALLOWED_KEYS = [
  "step_id", "phase", "actor_node_id", "action",
  "loads_node_ids", "reads_artifacts", "writes_artifacts",
  "isolation_boundary", "related_finding_ids", "routing_evidence",
] as const;
const STEP_REQUIRED_KEYS = ["step_id", "phase", "actor_node_id", "action", "routing_evidence"] as const;
const EVIDENCE_KEYS = ["path", "line_start", "line_end", "quote"] as const;

type Diags = ValidationDiagnostic[];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function addDiag(diags: Diags, code: string, json_path: string, message: string, allowed_values?: readonly string[]): void {
  if (diags.length >= MAX_FLOWS_ERRORS) return;
  diags.push(allowed_values ? { code, json_path, message, allowed_values: [...allowed_values] } : { code, json_path, message });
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
    if (diags.length >= MAX_FLOWS_ERRORS) return;
    if (!allowedSet.has(key)) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${basePath}.${key}`, `Unlisted property '${key}' is not allowed (additionalProperties: false).`, allowed);
    }
  }
  for (const key of required) {
    if (diags.length >= MAX_FLOWS_ERRORS) return;
    if (!(key in obj) || obj[key] === undefined) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${basePath}.${key}`, `Missing required property '${key}'.`, allowed);
    }
  }
}

function checkString(
  v: unknown,
  jsonPath: string,
  diags: Diags,
  opts: { min?: number; max?: number; pattern?: RegExp; trimNonEmpty?: boolean } = {},
): v is string {
  if (typeof v !== "string") {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "Expected a string.");
    return false;
  }
  if (opts.trimNonEmpty && v.trim().length === 0) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "String must not be empty or whitespace-only.");
  }
  if (opts.min !== undefined && v.length < opts.min) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, `String length must be >= ${opts.min}.`);
  }
  if (opts.max !== undefined && v.length > opts.max) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, `String length must be <= ${opts.max}.`);
  }
  if (opts.pattern && !opts.pattern.test(v)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, `String '${v}' does not match required pattern ${opts.pattern}.`);
  }
  return true;
}

function checkSafePositiveInt(v: unknown, jsonPath: string, diags: Diags): number | undefined {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "Expected a safe integer >= 1.");
    return undefined;
  }
  return v;
}

function checkUniqueNonEmptyStringArray(v: unknown, jsonPath: string, diags: Diags): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "Expected an array of strings.");
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (diags.length >= MAX_FLOWS_ERRORS) return;
    const itemPath = `${jsonPath}[${i}]`;
    const item = v[i];
    if (!checkString(item, itemPath, diags, { min: 1, trimNonEmpty: true })) continue;
    if (seen.has(item)) addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, `Duplicate item '${item}' is not allowed.`);
    else seen.add(item);
  }
}

function checkArtifactArray(v: unknown, jsonPath: string, diags: Diags): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "Expected an array of canonical POSIX path/glob strings.");
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    if (diags.length >= MAX_FLOWS_ERRORS) return;
    const itemPath = `${jsonPath}[${i}]`;
    const item = v[i];
    if (!checkString(item, itemPath, diags, { min: 1, trimNonEmpty: true })) continue;
    if (item.includes("\0")) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, "Artifact path must not contain null bytes.");
    } else if (item.includes("\\")) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, `Artifact path '${item}' must use canonical POSIX '/' separators (no backslashes).`);
    } else if (item.split("/").some((seg) => seg === "..")) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, `Artifact path '${item}' must not contain '..' path traversal.`);
    } else if (/[{}]/.test(item)) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, `Artifact path '${item}' must not use brace expansion ('{...}').`);
    }
    if (seen.has(item)) addDiag(diags, "SCHEMA_VALIDATION_ERROR", itemPath, `Duplicate artifact path '${item}' is not allowed.`);
    else seen.add(item);
  }
}

function validateEvidenceList(v: unknown, jsonPath: string, diags: Diags): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "Expected a non-empty array of evidence references.");
    return;
  }
  if (v.length < 1) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", jsonPath, "routing_evidence must contain at least 1 evidence reference.");
    return;
  }
  for (let i = 0; i < v.length; i++) {
    if (diags.length >= MAX_FLOWS_ERRORS) return;
    const ev = v[i];
    const evPath = `${jsonPath}[${i}]`;
    if (!isPlainObject(ev)) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", evPath, "Expected an evidence object.");
      continue;
    }
    checkObjectShape(ev, EVIDENCE_KEYS, EVIDENCE_KEYS, evPath, diags);
    if ("path" in ev) checkString(ev.path, `${evPath}.path`, diags, { min: 1, trimNonEmpty: true });
    const lineStart = "line_start" in ev ? checkSafePositiveInt(ev.line_start, `${evPath}.line_start`, diags) : undefined;
    const lineEnd = "line_end" in ev ? checkSafePositiveInt(ev.line_end, `${evPath}.line_end`, diags) : undefined;
    if (lineStart !== undefined && lineEnd !== undefined && lineEnd < lineStart) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", evPath, `line_end (${lineEnd}) must be >= line_start (${lineStart}).`);
    }
    if ("quote" in ev) checkString(ev.quote, `${evPath}.quote`, diags, { min: 1, max: 500, trimNonEmpty: true });
  }
}

function validateFlowStep(step: unknown, stepPath: string, seenStepIds: Set<string>, prevPhase: number, diags: Diags): number {
  if (!isPlainObject(step)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", stepPath, "Expected a step object.");
    return prevPhase;
  }
  checkObjectShape(step, STEP_ALLOWED_KEYS, STEP_REQUIRED_KEYS, stepPath, diags);

  if ("step_id" in step && checkString(step.step_id, `${stepPath}.step_id`, diags, { pattern: STEP_ID_RE })) {
    if (seenStepIds.has(step.step_id)) addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${stepPath}.step_id`, `Duplicate step_id '${step.step_id}' within flow.`);
    else seenStepIds.add(step.step_id);
  }
  let nextPrevPhase = prevPhase;
  if ("phase" in step) {
    const phase = checkSafePositiveInt(step.phase, `${stepPath}.phase`, diags);
    if (phase !== undefined) {
      if (phase < prevPhase) {
        addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${stepPath}.phase`, `Step phase (${phase}) must be non-decreasing (previous phase was ${prevPhase}).`);
      } else {
        nextPrevPhase = phase;
      }
    }
  }
  if ("actor_node_id" in step) checkString(step.actor_node_id, `${stepPath}.actor_node_id`, diags, { min: 1, trimNonEmpty: true });
  if ("action" in step) checkString(step.action, `${stepPath}.action`, diags, { min: 1, max: 120, trimNonEmpty: true });
  if (step.loads_node_ids !== undefined) checkUniqueNonEmptyStringArray(step.loads_node_ids, `${stepPath}.loads_node_ids`, diags);
  if (step.reads_artifacts !== undefined) checkArtifactArray(step.reads_artifacts, `${stepPath}.reads_artifacts`, diags);
  if (step.writes_artifacts !== undefined) checkArtifactArray(step.writes_artifacts, `${stepPath}.writes_artifacts`, diags);
  if (step.isolation_boundary !== undefined && step.isolation_boundary !== null) {
    checkString(step.isolation_boundary, `${stepPath}.isolation_boundary`, diags, { min: 1, max: 40, trimNonEmpty: true });
  }
  if (step.related_finding_ids !== undefined) checkUniqueNonEmptyStringArray(step.related_finding_ids, `${stepPath}.related_finding_ids`, diags);
  if ("routing_evidence" in step) validateEvidenceList(step.routing_evidence, `${stepPath}.routing_evidence`, diags);
  return nextPrevPhase;
}

/**
 * Validates a parsed `flows.json` document against Schema E with strict
 * `additionalProperties: false` enforcement at every nesting level.
 */
export function validateFlows(input: unknown): ValidationDiagnostic[] {
  const diags: Diags = [];
  if (!isPlainObject(input)) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", "$", "Flows root must be a JSON object.");
    return diags;
  }
  checkObjectShape(input, ROOT_KEYS, ROOT_KEYS, "$", diags);
  if ("schema_version" in input && input.schema_version !== 1) {
    addDiag(diags, "SCHEMA_VALIDATION_ERROR", "$.schema_version", `Expected schema_version to be 1, received '${String(input.schema_version)}'.`, ["1"]);
  }
  if ("flows_summary" in input) {
    checkString(input.flows_summary, "$.flows_summary", diags, { min: 1, max: 600, trimNonEmpty: true });
  }
  if ("flows" in input) {
    if (!Array.isArray(input.flows)) {
      addDiag(diags, "SCHEMA_VALIDATION_ERROR", "$.flows", "Expected an array of ExecutionFlow objects.");
    } else {
      if (input.flows.length > MAX_FLOWS) {
        addDiag(diags, "SCHEMA_VALIDATION_ERROR", "$.flows", `flows must contain at most ${MAX_FLOWS} item(s), received ${input.flows.length}.`);
      }
      const seenFlowIds = new Set<string>();
      for (let i = 0; i < input.flows.length; i++) {
        if (diags.length >= MAX_FLOWS_ERRORS) break;
        const flow = input.flows[i];
        const flowPath = `$.flows[${i}]`;
        if (!isPlainObject(flow)) {
          addDiag(diags, "SCHEMA_VALIDATION_ERROR", flowPath, "Expected a flow object.");
          continue;
        }
        checkObjectShape(flow, FLOW_KEYS, FLOW_KEYS, flowPath, diags);
        if ("id" in flow && checkString(flow.id, `${flowPath}.id`, diags, { pattern: FLOW_ID_RE })) {
          if (seenFlowIds.has(flow.id)) addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${flowPath}.id`, `Duplicate flow id '${flow.id}' in flows[].`);
          else seenFlowIds.add(flow.id);
        }
        if ("name" in flow) checkString(flow.name, `${flowPath}.name`, diags, { min: 1, max: 80, trimNonEmpty: true });
        if ("trigger" in flow) checkString(flow.trigger, `${flowPath}.trigger`, diags, { min: 1, max: 120, trimNonEmpty: true });
        if ("entry_node_id" in flow) checkString(flow.entry_node_id, `${flowPath}.entry_node_id`, diags, { min: 1, trimNonEmpty: true });
        if ("steps" in flow) {
          if (!Array.isArray(flow.steps)) {
            addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${flowPath}.steps`, "Expected an array of FlowStep objects.");
          } else {
            if (flow.steps.length < 1 || flow.steps.length > MAX_STEPS_PER_FLOW) {
              addDiag(diags, "SCHEMA_VALIDATION_ERROR", `${flowPath}.steps`, `steps must contain 1..${MAX_STEPS_PER_FLOW} item(s), received ${flow.steps.length}.`);
            }
            const seenStepIds = new Set<string>();
            let prevPhase = 1;
            for (let j = 0; j < flow.steps.length; j++) {
              if (diags.length >= MAX_FLOWS_ERRORS) break;
              prevPhase = validateFlowStep(flow.steps[j], `${flowPath}.steps[${j}]`, seenStepIds, prevPhase, diags);
            }
          }
        }
      }
    }
  }
  return diags.slice(0, MAX_FLOWS_ERRORS);
}

export interface LoadedFlowsResult {
  flows?: FlowsDocument;
  diagnostics: ValidationDiagnostic[];
}

export function loadFlowsFile(flowsPath: string): LoadedFlowsResult {
  const resolved = path.resolve(flowsPath);
  let rawText: string;
  try {
    rawText = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to read flows file.";
    return { diagnostics: [{ code: "FILE_READ_ERROR", json_path: "$", message: `Failed to read flows '${resolved}': ${message}` }] };
  }
  let parsed: unknown;
  try {
    parsed = parseJsonText(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Malformed JSON.";
    return { diagnostics: [{ code: "INVALID_JSON", json_path: "$", message: `Invalid JSON in flows '${resolved}': ${message}` }] };
  }
  const diagnostics = validateFlows(parsed);
  if (diagnostics.length > 0) return { diagnostics };
  return { flows: parsed as FlowsDocument, diagnostics: [] };
}
