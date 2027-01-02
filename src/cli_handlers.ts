import * as fs from "node:fs";
import * as path from "node:path";
import { BundleError, bundleAuditHtml, loadSkeletonFile } from "./bundler.ts";
import { EXIT_FATAL, EXIT_OK, EXIT_USAGE, getHelpText, getSingleFlag, parseFlags } from "./cli_args.ts";
import { MIN_SINGLE_PASS_MAX_TOKENS, loadProfile } from "./config.ts";
import { groundAndMerge } from "./grounding.ts";
import { groundFlows } from "./grounding_flows.ts";
import { type InstallIde, type InstallScope, installSkill } from "./install.ts";
import { loadDelta } from "./schema_delta.ts";
import { loadFlowsFile } from "./schema_flows.ts";
import type { ValidationDiagnostic } from "./schema_profile.ts";

export function printError(message: string, wantsJson: boolean): void {
  console.error(wantsJson ? JSON.stringify({ ok: false, error: message }) : `Error: ${message}`);
}

export function printCodedError(
  code: string,
  message: string,
  wantsJson: boolean,
  command?: string,
): void {
  if (wantsJson) {
    console.error(JSON.stringify({ ok: false, ...(command ? { command } : {}), code, error: message }));
    return;
  }
  console.error(`Error [${code}]: ${message}`);
}

/**
 * Parses and validates `--single-pass-max-tokens <int>` strictly as a safe
 * integer >= `MIN_SINGLE_PASS_MAX_TOKENS`. Returns `null` when invalid.
 */
export function parseSinglePassMaxTokensFlag(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < MIN_SINGLE_PASS_MAX_TOKENS) return null;
  return value;
}

export function printValidationErrors(
  command: string,
  diagnostics: readonly ValidationDiagnostic[],
  header: string,
  meta: Record<string, unknown>,
  wantsJson: boolean,
): void {
  if (wantsJson) {
    console.error(JSON.stringify({ ok: false, command, ...meta, errors: diagnostics }, null, 2));
    return;
  }
  console.error(`${header} (${diagnostics.length} error(s)):`);
  for (const d of diagnostics) {
    const hint = d.allowed_values ? ` Allowed: ${d.allowed_values.join(", ")}` : "";
    console.error(`  [${d.code}] ${d.json_path}: ${d.message}${hint}`);
  }
}

function runValidateFlowsOnly(
  flowsPathRaw: string,
  skeletonPathRaw: string,
  repoFlagValue: string | undefined,
  wantsJson: boolean,
): number {
  const flowsPath = path.resolve(flowsPathRaw);
  const skeletonPath = path.resolve(skeletonPathRaw);
  const meta = { flows_path: flowsPath, skeleton_path: skeletonPath };

  const loadedSkel = loadSkeletonFile(skeletonPath);
  if (!loadedSkel.skeleton || loadedSkel.diagnostics.length > 0) {
    printValidationErrors("validate", loadedSkel.diagnostics, `Invalid skeleton '${skeletonPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }
  const loadedFlows = loadFlowsFile(flowsPath);
  if (!loadedFlows.flows || loadedFlows.diagnostics.length > 0) {
    printValidationErrors("validate", loadedFlows.diagnostics, `Flows validation failed for '${flowsPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }
  const repoRoot = repoFlagValue ? path.resolve(repoFlagValue) : loadedSkel.skeleton.meta.repo_root;
  if (!repoRoot || !fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot || "(empty)"}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }
  const detIds = new Set(loadedSkel.skeleton.deterministic_findings.map((f) => f.id));
  const res = groundFlows(loadedSkel.skeleton, loadedFlows.flows, detIds, repoRoot);
  if (!res.execution_flows || !res.flows_grounding || res.diagnostics.length > 0) {
    printValidationErrors("validate", res.diagnostics, `Flows grounding failed for '${flowsPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }
  const fg = res.flows_grounding;
  if (wantsJson) {
    console.log(JSON.stringify({
      ok: true, command: "validate", audit_scope: "flows_only", ...meta,
      flows_count: res.execution_flows.length, flows_grounding: fg, errors: [],
    }, null, 2));
  } else {
    console.log(`Flows valid (flows_only): ${flowsPath}`);
    console.log(`Flows: ${res.execution_flows.length} | Flow grounding: ${fg.verified} verified | ${fg.auto_shifted} auto_shifted | ${fg.unverified} unverified | pruned: ${fg.pruned}`);
  }
  return EXIT_OK;
}

function runValidateDelta(
  deltaPathRaw: string,
  skeletonPathRaw: string,
  flowsPathRaw: string | undefined,
  repoFlagValue: string | undefined,
  wantsJson: boolean,
): number {
  const deltaPath = path.resolve(deltaPathRaw);
  const skeletonPath = path.resolve(skeletonPathRaw);
  const meta: Record<string, unknown> = { delta_path: deltaPath, skeleton_path: skeletonPath };
  if (flowsPathRaw) meta.flows_path = path.resolve(flowsPathRaw);

  const loadedSkel = loadSkeletonFile(skeletonPath);
  if (!loadedSkel.skeleton || loadedSkel.diagnostics.length > 0) {
    printValidationErrors("validate", loadedSkel.diagnostics, `Invalid skeleton '${skeletonPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }
  const loadedDelta = loadDelta(deltaPath);
  if (!loadedDelta.delta || loadedDelta.diagnostics.length > 0) {
    printValidationErrors("validate", loadedDelta.diagnostics, `Delta validation failed for '${deltaPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }
  const repoRoot = repoFlagValue ? path.resolve(repoFlagValue) : loadedSkel.skeleton.meta.repo_root;
  if (!repoRoot || !fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot || "(empty)"}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }
  const { payload, diagnostics } = groundAndMerge(loadedSkel.skeleton, loadedDelta.delta, { repoRoot });
  if (!payload || diagnostics.length > 0) {
    printValidationErrors("validate", diagnostics, `Delta grounding failed for '${deltaPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }

  let flowsCount: number | undefined;
  let flowsGrounding: { verified: number; auto_shifted: number; unverified: number; pruned: number } | undefined;
  if (flowsPathRaw) {
    const flowsPath = path.resolve(flowsPathRaw);
    const loadedFlows = loadFlowsFile(flowsPath);
    if (!loadedFlows.flows || loadedFlows.diagnostics.length > 0) {
      printValidationErrors("validate", loadedFlows.diagnostics, `Flows validation failed for '${flowsPath}'`, meta, wantsJson);
      return EXIT_FATAL;
    }
    const validIds = new Set(payload.findings.map((f) => f.id));
    const flowsRes = groundFlows(loadedSkel.skeleton, loadedFlows.flows, validIds, repoRoot);
    if (!flowsRes.execution_flows || !flowsRes.flows_grounding || flowsRes.diagnostics.length > 0) {
      printValidationErrors("validate", flowsRes.diagnostics, `Flows grounding failed for '${flowsPath}'`, meta, wantsJson);
      return EXIT_FATAL;
    }
    flowsCount = flowsRes.execution_flows.length;
    flowsGrounding = flowsRes.flows_grounding;
  }

  const gs = payload.meta.grounding_summary;
  if (wantsJson) {
    console.log(JSON.stringify({
      ok: true,
      command: "validate",
      ...(flowsGrounding ? { audit_scope: "full" } : {}),
      ...meta,
      grounding_summary: gs,
      ...(flowsGrounding ? { flows_count: flowsCount, flows_grounding: flowsGrounding } : {}),
      counts: payload.meta.counts,
      pruned_virtual_nodes: gs.pruned_virtual_nodes,
      errors: [],
    }, null, 2));
  } else {
    console.log(`Delta valid: ${deltaPath}`);
    console.log(`Grounding: ${gs.verified} verified | ${gs.auto_shifted} auto_shifted | ${gs.unverified} unverified (total: ${gs.total_evidences}) | pruned virtual nodes: ${gs.pruned_virtual_nodes}`);
    if (flowsGrounding) {
      console.log(`Scope: full | Flows: ${flowsCount} | Flow grounding: ${flowsGrounding.verified} verified | ${flowsGrounding.auto_shifted} auto_shifted | ${flowsGrounding.unverified} unverified | pruned: ${flowsGrounding.pruned}`);
    }
    console.log(`Counts: critical=${payload.meta.counts.critical} high=${payload.meta.counts.high} medium=${payload.meta.counts.medium} low=${payload.meta.counts.low} (det=${payload.meta.counts.deterministic}, cog=${payload.meta.counts.cognitive})`);
  }
  return EXIT_OK;
}

export function runValidate(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--profile", "--delta", "--skeleton", "--flows", "--repo"]),
    new Set(["--flows-only", "--json", "--help"]),
  );
  const wantsJson = args.includes("--json");
  if (error || !parsed) {
    printCodedError("INVALID_ARGUMENT", error ?? "Invalid arguments.", wantsJson, "validate");
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(getHelpText()); return EXIT_OK; }

  const profileFlag = getSingleFlag(parsed, "--profile");
  const deltaFlag = getSingleFlag(parsed, "--delta");
  const skeletonFlag = getSingleFlag(parsed, "--skeleton");
  const flowsFlag = getSingleFlag(parsed, "--flows");
  const repoFlag = getSingleFlag(parsed, "--repo");
  const flowsOnly = parsed.booleans.has("--flows-only");
  for (const f of [profileFlag, deltaFlag, skeletonFlag, flowsFlag, repoFlag]) {
    if (f.error) { printCodedError("INVALID_ARGUMENT", f.error, wantsJson, "validate"); return EXIT_USAGE; }
  }

  const hasProfile = profileFlag.value !== undefined;
  const hasArtifactMode =
    deltaFlag.value !== undefined || skeletonFlag.value !== undefined ||
    flowsFlag.value !== undefined || flowsOnly || repoFlag.value !== undefined;
  if (hasProfile && hasArtifactMode) {
    printCodedError("INVALID_ARGUMENT", "Cannot combine '--profile' with '--delta', '--skeleton', '--flows', '--flows-only', or '--repo'.", wantsJson, "validate");
    return EXIT_USAGE;
  }

  if (hasArtifactMode) {
    if (deltaFlag.value && flowsOnly) {
      printCodedError("INVALID_ARGUMENT", "Cannot combine '--delta' with '--flows-only'.", wantsJson, "validate");
      return EXIT_USAGE;
    }
    if (flowsOnly && !flowsFlag.value) {
      printCodedError("MISSING_ARGUMENT", "Flag '--flows-only' requires '--flows <path>'.", wantsJson, "validate");
      return EXIT_USAGE;
    }
    if (!deltaFlag.value && !flowsFlag.value) {
      printCodedError("MISSING_ARGUMENT", "Validation requires '--delta <path>' and/or '--flows <path> --flows-only'.", wantsJson, "validate");
      return EXIT_USAGE;
    }
    if (flowsFlag.value && !deltaFlag.value && !flowsOnly) {
      printCodedError("MISSING_ARGUMENT", "Passing '--flows' without '--delta' requires '--flows-only'.", wantsJson, "validate");
      return EXIT_USAGE;
    }
    if (!skeletonFlag.value) {
      printCodedError("MISSING_ARGUMENT", "Validation requires '--skeleton <path>'.", wantsJson, "validate");
      return EXIT_USAGE;
    }
    if (flowsOnly) return runValidateFlowsOnly(flowsFlag.value!, skeletonFlag.value, repoFlag.value, wantsJson);
    return runValidateDelta(deltaFlag.value!, skeletonFlag.value, flowsFlag.value, repoFlag.value, wantsJson);
  }

  if (!profileFlag.value) {
    printCodedError("MISSING_ARGUMENT", "Missing required flag '--profile <path>' (or '--skeleton <path> --delta <path>').", wantsJson, "validate");
    return EXIT_USAGE;
  }

  const profilePath = path.resolve(profileFlag.value);
  const { diagnostics } = loadProfile(profilePath);
  if (diagnostics.length > 0) {
    printValidationErrors("validate", diagnostics, `Validation failed for '${profilePath}'`, { profile_path: profilePath }, wantsJson);
    return EXIT_FATAL;
  }

  if (wantsJson) {
    console.log(JSON.stringify({ ok: true, command: "validate", profile_path: profilePath, errors: [] }, null, 2));
  } else {
    console.log(`Profile valid: ${profilePath}`);
  }
  return EXIT_OK;
}

export function runBundle(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--skeleton", "--delta", "--flows", "--repo", "--compare", "--out", "--report-lang"]),
    new Set(["--flows-only", "--json", "--help"]),
  );
  const wantsJson = args.includes("--json");
  if (error || !parsed) {
    printCodedError("INVALID_ARGUMENT", error ?? "Invalid arguments.", wantsJson, "bundle");
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(getHelpText()); return EXIT_OK; }

  const skeletonFlag = getSingleFlag(parsed, "--skeleton");
  const deltaFlag = getSingleFlag(parsed, "--delta");
  const flowsFlag = getSingleFlag(parsed, "--flows");
  const repoFlag = getSingleFlag(parsed, "--repo");
  const compareFlag = getSingleFlag(parsed, "--compare");
  const outFlag = getSingleFlag(parsed, "--out");
  const langFlag = getSingleFlag(parsed, "--report-lang");
  const flowsOnly = parsed.booleans.has("--flows-only");
  for (const f of [skeletonFlag, deltaFlag, flowsFlag, repoFlag, compareFlag, outFlag, langFlag]) {
    if (f.error) { printCodedError("INVALID_ARGUMENT", f.error, wantsJson, "bundle"); return EXIT_USAGE; }
  }
  if (!skeletonFlag.value) {
    printCodedError("MISSING_ARGUMENT", "Bundle requires '--skeleton <path>'.", wantsJson, "bundle");
    return EXIT_USAGE;
  }
  if (deltaFlag.value && flowsOnly) {
    printCodedError("INVALID_ARGUMENT", "Cannot combine '--delta' with '--flows-only'.", wantsJson, "bundle");
    return EXIT_USAGE;
  }
  if (flowsOnly && !flowsFlag.value) {
    printCodedError("MISSING_ARGUMENT", "Flag '--flows-only' requires '--flows <path>'.", wantsJson, "bundle");
    return EXIT_USAGE;
  }
  if (!deltaFlag.value && !flowsOnly) {
    printCodedError("MISSING_ARGUMENT", "Bundle requires '--delta <path>' (or pass '--flows <path> --flows-only').", wantsJson, "bundle");
    return EXIT_USAGE;
  }

  try {
    const result = bundleAuditHtml({
      skeletonPath: skeletonFlag.value,
      deltaPath: deltaFlag.value,
      flowsPath: flowsFlag.value,
      flowsOnly,
      repoRoot: repoFlag.value,
      compareHtmlPath: compareFlag.value,
      outPath: outFlag.value,
      reportLang: langFlag.value,
    });
    const { payload } = result;
    const auditScope = payload.meta.audit_scope ?? "defects_only";
    const flowsCount = payload.execution_flows?.length ?? 0;
    const flowsGrounding = payload.meta.flows_grounding ?? null;
    const diffSummary = payload.diff
      ? {
          baseline_commit_ref: payload.diff.baseline_meta.commit_ref,
          baseline_generated_at: payload.diff.baseline_meta.generated_at,
          baseline_audit_scope: payload.diff.baseline_meta.audit_scope,
          resolved: payload.diff.resolved.length,
          new: payload.diff.new.length,
          persistent: payload.diff.persistent.length,
          likely_ongoing: payload.diff.likely_ongoing?.length ?? 0,
          nodes_added: payload.diff.nodes_added.length,
          nodes_removed: payload.diff.nodes_removed.length,
          node_metric_deltas: payload.diff.node_metric_deltas.length,
          edges_added: payload.diff.edges_added.length,
          edges_removed: payload.diff.edges_removed.length,
        }
      : undefined;

    if (wantsJson) {
      console.log(JSON.stringify({
        ok: true,
        command: "bundle",
        html_path: result.htmlPath,
        ...(result.wslWindowsPath ? { wsl_windows_path: result.wslWindowsPath } : {}),
        bytes: result.byteSize,
        audit_scope: auditScope,
        flows_count: flowsCount,
        flows_grounding: flowsGrounding,
        grounding_summary: payload.meta.grounding_summary,
        counts: payload.meta.counts,
        ...(diffSummary ? { diff_summary: diffSummary } : {}),
      }, null, 2));
    } else {
      console.log(`Bundle complete: ${result.htmlPath} (${result.byteSize} bytes)`);
      if (result.wslWindowsPath) console.log(`Windows path: ${result.wslWindowsPath}`);
      console.log(`Scope: ${auditScope} | Flows: ${flowsCount}${flowsGrounding ? ` (${flowsGrounding.verified} verified | ${flowsGrounding.auto_shifted} auto_shifted | ${flowsGrounding.unverified} unverified | pruned: ${flowsGrounding.pruned})` : ""}`);
      const gs = payload.meta.grounding_summary;
      console.log(`Grounding: ${gs.verified} verified | ${gs.auto_shifted} auto_shifted | ${gs.unverified} unverified | pruned virtual nodes: ${gs.pruned_virtual_nodes}`);
      const c = payload.meta.counts;
      console.log(`Findings: critical=${c.critical} high=${c.high} medium=${c.medium} low=${c.low} (det=${c.deterministic}, cog=${c.cognitive})`);
      if (diffSummary) {
        console.log(`Diff: +${diffSummary.new} new | ${diffSummary.resolved} resolved | ${diffSummary.persistent} persistent | ${diffSummary.likely_ongoing} likely_ongoing`);
      }
    }
    return EXIT_OK;
  } catch (err) {
    if (err instanceof BundleError) {
      if (err.diagnostics.length > 0) {
        printValidationErrors("bundle", err.diagnostics, err.message, { code: err.code }, wantsJson);
      } else {
        printError(`[${err.code}] ${err.message}`, wantsJson);
      }
      return EXIT_FATAL;
    }
    printError(err instanceof Error ? err.message : String(err), wantsJson);
    return EXIT_FATAL;
  }
}

export function runInstall(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--scope", "--repo", "--ide"]),
    new Set(["--track-skill", "--no-gitignore", "--json", "--help"]),
  );
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(getHelpText()); return EXIT_OK; }

  const wantsJson = parsed.booleans.has("--json");
  const scopeFlag = getSingleFlag(parsed, "--scope");
  const repoFlag = getSingleFlag(parsed, "--repo");
  const ideFlag = getSingleFlag(parsed, "--ide");
  for (const f of [scopeFlag, repoFlag, ideFlag]) {
    if (f.error) { console.error(`Error: ${f.error}`); return EXIT_USAGE; }
  }

  const rawScope = scopeFlag.value ?? "repo";
  if (rawScope !== "repo" && rawScope !== "global") {
    console.error(`Error: Flag '--scope' must be 'repo' or 'global', received '${rawScope}'.`);
    return EXIT_USAGE;
  }
  const scope: InstallScope = rawScope;

  if (scope === "global" && repoFlag.value !== undefined) {
    console.error("Error: Flag '--repo' cannot be used with '--scope global'.");
    return EXIT_USAGE;
  }

  const rawIde = ideFlag.value ?? "all";
  if (rawIde !== "antigravity" && rawIde !== "claude" && rawIde !== "all") {
    console.error(`Error: Flag '--ide' must be 'antigravity', 'claude', or 'all', received '${rawIde}'.`);
    return EXIT_USAGE;
  }
  const ide: InstallIde = rawIde;

  const trackSkill = parsed.booleans.has("--track-skill");
  const noGitignore = parsed.booleans.has("--no-gitignore");
  if (trackSkill && noGitignore) {
    console.error("Error: Flags '--track-skill' and '--no-gitignore' are mutually exclusive.");
    return EXIT_USAGE;
  }

  try {
    const result = installSkill({
      scope,
      repoRoot: repoFlag.value,
      ide,
      trackSkill,
      noGitignore,
    });
    if (wantsJson) {
      console.log(JSON.stringify({ ok: true, command: "install", ...result }, null, 2));
    } else {
      console.log(`Install complete (v${result.version}, mode: ${result.mode}, scope: ${result.scope}, gitignore: ${result.gitignore_mode}):`);
      for (const entry of result.installed_dirs) {
        const binInfo = entry.binary_path ? ` | bin: ${entry.binary_path}` : "";
        const giInfo =
          entry.gitignore_status === "preserved"
            ? " | .gitignore: preserved"
            : entry.gitignore_path
              ? ` | .gitignore: ${result.gitignore_mode}`
              : " | .gitignore: skipped";
        console.log(`  [${entry.ide}] ${entry.path}${binInfo}${giInfo}`);
      }
      if (result.note) console.log(`Note: ${result.note}`);
    }
    return EXIT_OK;
  } catch (err) {
    printError(err instanceof Error ? err.message : String(err), wantsJson);
    return EXIT_FATAL;
  }
}
