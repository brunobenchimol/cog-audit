/**
 * Closed-schema runtime validator for `.cog-audit.json` (Schema A).
 * Source of truth: .agents/spec/001-core-pipeline-and-schemas.md (Sections 3.1 & 3.2).
 */

export const CONCRETE_NODE_TYPES = [
  "architecture_rule", "persona", "playbook", "skill",
  "workflow", "spec", "tool_dep", "doc",
] as const;

export const VIRTUAL_NODE_TYPES = ["state_artifact", "gap_virtual"] as const;
export const CONTEXT_GROUP_MODES = ["co_loaded", "mutually_exclusive"] as const;
export const ANCHOR_INHERITANCE_MODES = ["inherited", "isolated", "unknown"] as const;
export const STRUCTURAL_EDGE_RELATIONS = ["depends_on", "triggers", "references"] as const;
export const SEMANTIC_EDGE_RELATIONS = [
  "contradicts", "overlaps", "drifts_from",
  "missing_coverage", "quarantined_from", "writes_conflict",
] as const;
export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export const DETERMINISTIC_CATEGORIES = [
  "broken_link", "broken_anchor", "broken_ref", "empty_glob",
  "orphan_node", "dependency_cycle", "budget_exceeded", "forbidden_pattern",
] as const;
export const COGNITIVE_CATEGORIES = [
  "contradiction", "overlap", "drift", "coverage_gap",
  "quarantine_violation", "unreachable_rule", "write_conflict",
] as const;
export const GROUNDING_STATUSES = ["verified", "auto_shifted", "unverified"] as const;
export const NODE_HEALTH_LEVELS = ["critical", "high", "medium", "low", "ok"] as const;

export type ConcreteNodeType = (typeof CONCRETE_NODE_TYPES)[number];
export type ContextGroupMode = (typeof CONTEXT_GROUP_MODES)[number];
export type AnchorInheritanceMode = (typeof ANCHOR_INHERITANCE_MODES)[number];
export type Severity = (typeof SEVERITIES)[number];

export interface NodeTypeRule { glob: string; type: ConcreteNodeType; }
export interface ContextGroupConfig {
  name: string;
  mode: ContextGroupMode;
  anchor_inheritance?: AnchorInheritanceMode;
  files: string[];
}
export interface BudgetRule {
  glob: string;
  max_bytes_lf?: number;
  max_bytes_crlf?: number;
  max_lines?: number;
  max_tokens?: number;
  budget_exempt?: boolean;
}
export interface ForbiddenPatternRule {
  id: string;
  glob: string;
  exclude_glob?: string;
  regex: string;
  severity?: Severity;
  message: string;
}
export interface CorpusPackingConfig {
  target_bytes?: number;
  grace_bytes?: number;
  hard_split_bytes?: number;
}
export interface ProfileConfig {
  schema_version: 1;
  profile_name: string;
  display_name?: string;
  output_dir?: string;
  report_lang?: string;
  single_pass_max_tokens?: number;
  anchors?: string[];
  include: string[];
  exclude?: string[];
  ignore_broken_refs?: string[];
  read_only?: string[];
  node_types?: NodeTypeRule[];
  context_groups?: ContextGroupConfig[];
  budgets?: BudgetRule[];
  forbidden_patterns?: ForbiddenPatternRule[];
  corpus_packing?: CorpusPackingConfig;
}
export interface ValidationDiagnostic {
  code: string;
  json_path: string;
  message: string;
  allowed_values?: string[];
}

export const DEFAULT_SINGLE_PASS_MAX_TOKENS = 1_000_000;
export const MIN_SINGLE_PASS_MAX_TOKENS = 1_000;

const DEFAULT_TARGET_BYTES = 32768;
const DEFAULT_GRACE_BYTES = 40960;
const DEFAULT_HARD_SPLIT_BYTES = 46080;

const REPORT_LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
const CONTEXT_GROUP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const FORBIDDEN_ID_RE = /^[a-z0-9_]{3,64}$/;

const ROOT_KEYS = [
  "schema_version", "profile_name", "display_name", "output_dir", "report_lang",
  "single_pass_max_tokens", "anchors", "include", "exclude", "ignore_broken_refs",
  "read_only", "node_types", "context_groups", "budgets", "forbidden_patterns", "corpus_packing",
] as const;
const NODE_TYPE_KEYS = ["glob", "type"] as const;
const CONTEXT_GROUP_KEYS = ["name", "mode", "anchor_inheritance", "files"] as const;
const CONTEXT_GROUP_REQUIRED_KEYS = ["name", "mode", "files"] as const;
const BUDGET_KEYS = [
  "glob", "max_bytes_lf", "max_bytes_crlf", "max_lines", "max_tokens", "budget_exempt",
] as const;
const BUDGET_THRESHOLD_KEYS = ["max_bytes_lf", "max_bytes_crlf", "max_lines", "max_tokens"] as const;
const FORBIDDEN_KEYS = ["id", "glob", "exclude_glob", "regex", "severity", "message"] as const;
const CORPUS_PACKING_KEYS = ["target_bytes", "grace_bytes", "hard_split_bytes"] as const;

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
    if (!allowedSet.has(key)) {
      addDiag(diags, "UNKNOWN_PROPERTY", `${basePath}.${key}`, `Unknown property '${key}' is not allowed.`, allowed);
    }
  }
  for (const key of required) {
    if (!(key in obj) || obj[key] === undefined) {
      addDiag(diags, "MISSING_REQUIRED", `${basePath}.${key}`, `Missing required property '${key}'.`);
    }
  }
}

function checkString(
  v: unknown,
  path: string,
  diags: Diags,
  opts: { min?: number; max?: number; pattern?: RegExp; trimNonEmpty?: boolean } = {},
): v is string {
  if (typeof v !== "string") {
    addDiag(diags, "INVALID_TYPE", path, "Expected a string.");
    return false;
  }
  if (opts.trimNonEmpty && v.trim().length === 0) {
    addDiag(diags, "INVALID_LENGTH", path, "String must not be empty or whitespace-only.");
  }
  if (opts.min !== undefined && v.length < opts.min) {
    addDiag(diags, "INVALID_LENGTH", path, `String length must be >= ${opts.min}.`);
  }
  if (opts.max !== undefined && v.length > opts.max) {
    addDiag(diags, "INVALID_LENGTH", path, `String length must be <= ${opts.max}.`);
  }
  if (opts.pattern && !opts.pattern.test(v)) {
    addDiag(diags, "INVALID_PATTERN", path, `String '${v}' does not match required pattern ${opts.pattern}.`);
  }
  return true;
}

function checkStringArray(v: unknown, path: string, diags: Diags, minItems = 0): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "INVALID_TYPE", path, "Expected an array of strings.");
    return;
  }
  if (v.length < minItems) {
    addDiag(diags, "INVALID_LENGTH", path, `Array must contain at least ${minItems} item(s).`);
  }
  const seen = new Set<string>();
  v.forEach((item, i) => {
    const itemPath = `${path}[${i}]`;
    if (checkString(item, itemPath, diags, { min: 1 })) {
      if (seen.has(item)) {
        addDiag(diags, "DUPLICATE_ITEM", itemPath, `Duplicate value '${item}' is not allowed in this array.`);
      } else {
        seen.add(item);
      }
    }
  });
}

function checkInt(v: unknown, path: string, diags: Diags, min: number, max?: number): number | undefined {
  if (typeof v !== "number" || !Number.isInteger(v)) {
    addDiag(diags, "INVALID_TYPE", path, "Expected an integer.");
    return undefined;
  }
  if (v < min) addDiag(diags, "INVALID_RANGE", path, `Value ${v} must be >= ${min}.`);
  if (max !== undefined && v > max) addDiag(diags, "INVALID_RANGE", path, `Value ${v} must be <= ${max}.`);
  return v;
}

function checkEnum(v: unknown, allowed: readonly string[], path: string, diags: Diags): void {
  if (typeof v !== "string" || !allowed.includes(v)) {
    addDiag(diags, "INVALID_ENUM", path, `Invalid enum value '${String(v)}'.`, allowed);
  }
}

function checkObjectArray(
  v: unknown,
  path: string,
  allowed: readonly string[],
  required: readonly string[],
  diags: Diags,
  visit: (obj: Record<string, unknown>, itemPath: string) => void,
): void {
  if (!Array.isArray(v)) {
    addDiag(diags, "INVALID_TYPE", path, "Expected an array of objects.");
    return;
  }
  v.forEach((item, i) => {
    const itemPath = `${path}[${i}]`;
    if (!isPlainObject(item)) {
      addDiag(diags, "INVALID_TYPE", itemPath, "Expected an object.");
      return;
    }
    checkObjectShape(item, allowed, required, itemPath, diags);
    visit(item, itemPath);
  });
}

function validateCorpusPacking(v: unknown, diags: Diags): void {
  const p = "$.corpus_packing";
  if (!isPlainObject(v)) {
    addDiag(diags, "INVALID_TYPE", p, "Expected an object.");
    return;
  }
  checkObjectShape(v, CORPUS_PACKING_KEYS, [], p, diags);
  const target = v.target_bytes !== undefined ? checkInt(v.target_bytes, `${p}.target_bytes`, diags, 8192, 40960) : DEFAULT_TARGET_BYTES;
  const grace = v.grace_bytes !== undefined ? checkInt(v.grace_bytes, `${p}.grace_bytes`, diags, 8192, 46080) : DEFAULT_GRACE_BYTES;
  const hard = v.hard_split_bytes !== undefined ? checkInt(v.hard_split_bytes, `${p}.hard_split_bytes`, diags, 16384, 46080) : DEFAULT_HARD_SPLIT_BYTES;
  if (target !== undefined && grace !== undefined && hard !== undefined && !(target <= grace && grace <= hard)) {
    addDiag(diags, "INVALID_CORPUS_PACKING", p, `Expected target_bytes (${target}) <= grace_bytes (${grace}) <= hard_split_bytes (${hard}).`);
  }
}

/**
 * Validates a parsed `.cog-audit.json` profile against Schema A with strict
 * `additionalProperties: false` enforcement at every nesting level.
 */
export function validateProfile(input: unknown): ValidationDiagnostic[] {
  const diags: Diags = [];
  if (!isPlainObject(input)) {
    addDiag(diags, "INVALID_TYPE", "$", "Profile root must be a JSON object.");
    return diags;
  }

  checkObjectShape(input, ROOT_KEYS, ["schema_version", "profile_name", "include"], "$", diags);

  if ("schema_version" in input && input.schema_version !== 1) {
    addDiag(diags, "INVALID_CONST", "$.schema_version", `Expected schema_version to be 1, received '${String(input.schema_version)}'.`, ["1"]);
  }
  if ("profile_name" in input) checkString(input.profile_name, "$.profile_name", diags, { min: 1, max: 80 });
  if (input.display_name !== undefined) checkString(input.display_name, "$.display_name", diags, { min: 1, max: 80, trimNonEmpty: true });
  if (input.output_dir !== undefined) checkString(input.output_dir, "$.output_dir", diags, { min: 1, max: 260 });
  if (input.report_lang !== undefined) checkString(input.report_lang, "$.report_lang", diags, { pattern: REPORT_LANG_RE });
  if (input.single_pass_max_tokens !== undefined) {
    if (typeof input.single_pass_max_tokens !== "number" || !Number.isSafeInteger(input.single_pass_max_tokens)) {
      addDiag(diags, "INVALID_TYPE", "$.single_pass_max_tokens", "Expected a safe integer.");
    } else if (input.single_pass_max_tokens < MIN_SINGLE_PASS_MAX_TOKENS) {
      addDiag(diags, "INVALID_RANGE", "$.single_pass_max_tokens", `Value ${input.single_pass_max_tokens} must be >= ${MIN_SINGLE_PASS_MAX_TOKENS}.`);
    }
  }
  if (input.anchors !== undefined) checkStringArray(input.anchors, "$.anchors", diags);
  if ("include" in input) checkStringArray(input.include, "$.include", diags, 1);
  if (input.exclude !== undefined) checkStringArray(input.exclude, "$.exclude", diags);
  if (input.ignore_broken_refs !== undefined) checkStringArray(input.ignore_broken_refs, "$.ignore_broken_refs", diags);
  if (input.read_only !== undefined) checkStringArray(input.read_only, "$.read_only", diags);

  if (input.node_types !== undefined) {
    checkObjectArray(input.node_types, "$.node_types", NODE_TYPE_KEYS, NODE_TYPE_KEYS, diags, (o, p) => {
      if ("glob" in o) checkString(o.glob, `${p}.glob`, diags, { min: 1 });
      if ("type" in o) checkEnum(o.type, CONCRETE_NODE_TYPES, `${p}.type`, diags);
    });
  }

  if (input.context_groups !== undefined) {
    const seenNames = new Set<string>();
    checkObjectArray(input.context_groups, "$.context_groups", CONTEXT_GROUP_KEYS, CONTEXT_GROUP_REQUIRED_KEYS, diags, (o, p) => {
      if ("name" in o && checkString(o.name, `${p}.name`, diags, { pattern: CONTEXT_GROUP_NAME_RE })) {
        if (seenNames.has(o.name)) {
          addDiag(diags, "DUPLICATE_CONTEXT_GROUP", `${p}.name`, `Duplicate context group name '${o.name}'.`);
        } else {
          seenNames.add(o.name);
        }
      }
      if ("mode" in o) checkEnum(o.mode, CONTEXT_GROUP_MODES, `${p}.mode`, diags);
      if (o.anchor_inheritance !== undefined) checkEnum(o.anchor_inheritance, ANCHOR_INHERITANCE_MODES, `${p}.anchor_inheritance`, diags);
      if ("files" in o) checkStringArray(o.files, `${p}.files`, diags, 1);
    });
  }

  if (input.budgets !== undefined) {
    checkObjectArray(input.budgets, "$.budgets", BUDGET_KEYS, ["glob"], diags, (o, p) => {
      if ("glob" in o) checkString(o.glob, `${p}.glob`, diags, { min: 1 });
      let hasThreshold = false;
      for (const k of BUDGET_THRESHOLD_KEYS) {
        if (o[k] !== undefined) {
          checkInt(o[k], `${p}.${k}`, diags, 1);
          hasThreshold = true;
        }
      }
      let isExempt = false;
      if (o.budget_exempt !== undefined) {
        if (typeof o.budget_exempt !== "boolean") {
          addDiag(diags, "INVALID_TYPE", `${p}.budget_exempt`, "Expected a boolean.");
        } else {
          isExempt = o.budget_exempt;
        }
      }
      if (!isExempt && !hasThreshold) {
        addDiag(diags, "INVALID_BUDGET_RULE", p, "Budget entry must specify 'budget_exempt: true' or at least one 'max_*' threshold.");
      }
    });
  }

  if (input.forbidden_patterns !== undefined) {
    checkObjectArray(input.forbidden_patterns, "$.forbidden_patterns", FORBIDDEN_KEYS, ["id", "glob", "regex", "message"], diags, (o, p) => {
      if ("id" in o) checkString(o.id, `${p}.id`, diags, { pattern: FORBIDDEN_ID_RE });
      if ("glob" in o) checkString(o.glob, `${p}.glob`, diags, { min: 1 });
      if (o.exclude_glob !== undefined) checkString(o.exclude_glob, `${p}.exclude_glob`, diags, { min: 1 });
      if ("regex" in o && checkString(o.regex, `${p}.regex`, diags, { min: 1 })) {
        try {
          new RegExp(o.regex);
        } catch (err) {
          const detail = err instanceof Error ? err.message : "Invalid regular expression.";
          addDiag(diags, "INVALID_REGEX", `${p}.regex`, `Invalid RegExp '${o.regex}': ${detail}`);
        }
      }
      if (o.severity !== undefined) checkEnum(o.severity, SEVERITIES, `${p}.severity`, diags);
      if ("message" in o) checkString(o.message, `${p}.message`, diags, { min: 5, max: 240 });
    });
  }

  if (input.corpus_packing !== undefined) validateCorpusPacking(input.corpus_packing, diags);
  return diags;
}
