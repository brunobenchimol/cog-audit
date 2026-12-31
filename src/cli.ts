#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";
import { EXIT_FATAL, EXIT_OK, EXIT_USAGE, HELP_TEXT, getSingleFlag, parseFlags } from "./cli_args.ts";
import { ProfileLoadError, collectRepository, type Skeleton } from "./collector.ts";
import { loadProfile, toWslWindowsPath } from "./config.ts";
import { discoverRepository } from "./discover.ts";
import { groundAndMerge } from "./grounding.ts";
import { DEFAULT_MAX_DEPTH } from "./presets/agentic_patterns.ts";
import { loadDelta } from "./schema_delta.ts";
import type { ValidationDiagnostic } from "./schema_profile.ts";

function printError(message: string, wantsJson: boolean): void {
  console.error(wantsJson ? JSON.stringify({ ok: false, error: message }) : `Error: ${message}`);
}

function runDiscover(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--repo", "--path", "--max-depth", "--out"]),
    new Set(["--json", "--help"]),
  );
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(HELP_TEXT); return EXIT_OK; }

  const wantsJson = parsed.booleans.has("--json");
  const repoFlag = getSingleFlag(parsed, "--repo");
  if (repoFlag.error || !repoFlag.value) {
    console.error(`Error: ${repoFlag.error ?? "Missing required flag '--repo <dir>'."}`);
    return EXIT_USAGE;
  }

  const repoRoot = path.resolve(repoFlag.value);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }

  let maxDepth = DEFAULT_MAX_DEPTH;
  const maxDepthFlag = getSingleFlag(parsed, "--max-depth");
  if (maxDepthFlag.error) { console.error(`Error: ${maxDepthFlag.error}`); return EXIT_USAGE; }
  if (maxDepthFlag.value !== undefined) {
    if (!/^[0-9]+$/.test(maxDepthFlag.value)) {
      console.error(`Error: Flag '--max-depth' must be a non-negative integer, received '${maxDepthFlag.value}'.`);
      return EXIT_USAGE;
    }
    maxDepth = Number.parseInt(maxDepthFlag.value, 10);
  }

  const outFlag = getSingleFlag(parsed, "--out");
  if (outFlag.error) { console.error(`Error: ${outFlag.error}`); return EXIT_USAGE; }

  try {
    const { repoMap, repoMapPath } = discoverRepository({
      repoRoot,
      paths: parsed.flags.get("--path") ?? [],
      maxDepth,
      outDir: outFlag.value,
    });
    const wslWindowsPath = toWslWindowsPath(repoMapPath);
    if (wantsJson) {
      console.log(JSON.stringify({
        ok: true,
        command: "discover",
        repo_map_path: repoMapPath,
        ...(wslWindowsPath ? { wsl_windows_path: wslWindowsPath } : {}),
        meta: repoMap.meta,
        counts: {
          candidates: repoMap.candidates.length,
          compacted_dirs: repoMap.compacted_dirs.length,
          truncated_dirs: repoMap.truncated_dirs.length,
          possible_data_dirs: repoMap.possible_data_dirs.length,
          ignored_by_repo_rules: repoMap.ignored_by_repo_rules.length,
        },
      }, null, 2));
    } else {
      console.log(`Discovery complete: ${repoMapPath}`);
      if (wslWindowsPath) console.log(`Windows path: ${wslWindowsPath}`);
      console.log(`Candidates: ${repoMap.candidates.length} (total scanned: ${repoMap.meta.total_candidates}, compacted: ${repoMap.meta.compacted})`);
      console.log(`Truncated dirs: ${repoMap.truncated_dirs.length} | Possible data dirs: ${repoMap.possible_data_dirs.length} | Ignored rules matched: ${repoMap.ignored_by_repo_rules.length}`);
    }
    return EXIT_OK;
  } catch (err) {
    printError(err instanceof Error ? err.message : String(err), wantsJson);
    return EXIT_FATAL;
  }
}

function runCollect(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--repo", "--profile", "--out", "--report-lang"]),
    new Set(["--json", "--help"]),
  );
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(HELP_TEXT); return EXIT_OK; }

  const wantsJson = parsed.booleans.has("--json");
  const repoFlag = getSingleFlag(parsed, "--repo");
  const profileFlag = getSingleFlag(parsed, "--profile");
  const outFlag = getSingleFlag(parsed, "--out");
  const langFlag = getSingleFlag(parsed, "--report-lang");
  for (const f of [repoFlag, profileFlag, outFlag, langFlag]) {
    if (f.error) { console.error(`Error: ${f.error}`); return EXIT_USAGE; }
  }
  if (!repoFlag.value) {
    console.error("Error: Missing required flag '--repo <dir>'.");
    return EXIT_USAGE;
  }

  const repoRoot = path.resolve(repoFlag.value);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }

  try {
    const { skeleton, skeletonPath, chunkPaths } = collectRepository({
      repoRoot,
      profilePath: profileFlag.value,
      outDir: outFlag.value,
      reportLang: langFlag.value,
    });
    const wslWindowsPath = toWslWindowsPath(skeletonPath);
    if (wantsJson) {
      console.log(JSON.stringify({
        ok: true,
        command: "collect",
        skeleton_path: skeletonPath,
        ...(wslWindowsPath ? { wsl_windows_path: wslWindowsPath } : {}),
        chunks: skeleton.chunks.map((c) => ({ file: c.file, bytes: c.bytes, entries: c.entries.length })),
        meta: {
          profile_name: skeleton.meta.profile_name,
          report_lang: skeleton.meta.report_lang,
          total_files: skeleton.meta.total_files,
          total_bytes_lf: skeleton.meta.total_bytes_lf,
          total_bytes_crlf: skeleton.meta.total_bytes_crlf,
          total_lines: skeleton.meta.total_lines,
          total_estimated_tokens: skeleton.meta.total_estimated_tokens,
        },
        counts: {
          anchors: skeleton.anchors.length,
          context_groups: skeleton.context_groups.length,
          nodes: skeleton.nodes.length,
          structural_edges: skeleton.structural_edges.length,
          deterministic_findings: skeleton.deterministic_findings.length,
          chunks: chunkPaths.length,
        },
      }, null, 2));
    } else {
      console.log(`Collection complete: ${skeletonPath}`);
      if (wslWindowsPath) console.log(`Windows path: ${wslWindowsPath}`);
      console.log(`Nodes: ${skeleton.nodes.length} | Edges: ${skeleton.structural_edges.length} | Findings: ${skeleton.deterministic_findings.length} | Chunks: ${chunkPaths.length}`);
      console.log(`Bytes (LF/CRLF): ${skeleton.meta.total_bytes_lf}/${skeleton.meta.total_bytes_crlf} | Lines: ${skeleton.meta.total_lines} | Est. tokens: ${skeleton.meta.total_estimated_tokens}`);
    }
    return EXIT_OK;
  } catch (err) {
    if (err instanceof ProfileLoadError && err.diagnostics.length > 0 && wantsJson) {
      console.error(JSON.stringify({ ok: false, command: "collect", error: err.message, errors: err.diagnostics }, null, 2));
    } else {
      printError(err instanceof Error ? err.message : String(err), wantsJson);
      if (err instanceof ProfileLoadError && !wantsJson) {
        for (const d of err.diagnostics) console.error(`  [${d.code}] ${d.json_path}: ${d.message}`);
      }
    }
    return EXIT_FATAL;
  }
}

function printValidationErrors(
  diagnostics: readonly ValidationDiagnostic[],
  header: string,
  meta: Record<string, unknown>,
  wantsJson: boolean,
): void {
  if (wantsJson) {
    console.error(JSON.stringify({ ok: false, command: "validate", ...meta, errors: diagnostics }, null, 2));
    return;
  }
  console.error(`${header} (${diagnostics.length} error(s)):`);
  for (const d of diagnostics) {
    const hint = d.allowed_values ? ` Allowed: ${d.allowed_values.join(", ")}` : "";
    console.error(`  [${d.code}] ${d.json_path}: ${d.message}${hint}`);
  }
}

function loadSkeletonFile(skeletonPath: string): { skeleton?: Skeleton; diagnostics: ValidationDiagnostic[] } {
  let rawText: string;
  try {
    rawText = fs.readFileSync(skeletonPath, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unable to read skeleton file.";
    return {
      diagnostics: [{ code: "FILE_READ_ERROR", json_path: "$", message: `Failed to read skeleton '${skeletonPath}': ${message}` }],
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Malformed JSON.";
    return {
      diagnostics: [{ code: "INVALID_JSON", json_path: "$", message: `Invalid JSON in skeleton '${skeletonPath}': ${message}` }],
    };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { diagnostics: [{ code: "INVALID_SKELETON", json_path: "$", message: "Skeleton root must be a JSON object." }] };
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
      diagnostics: [{ code: "INVALID_SKELETON", json_path: "$", message: "Skeleton is missing required v1 fields (meta, nodes, structural_edges, deterministic_findings)." }],
    };
  }
  return { skeleton: parsed as Skeleton, diagnostics: [] };
}

function runValidateDelta(
  deltaPathRaw: string,
  skeletonPathRaw: string,
  repoFlagValue: string | undefined,
  wantsJson: boolean,
): number {
  const deltaPath = path.resolve(deltaPathRaw);
  const skeletonPath = path.resolve(skeletonPathRaw);
  const meta = { delta_path: deltaPath, skeleton_path: skeletonPath };

  const loadedSkel = loadSkeletonFile(skeletonPath);
  if (!loadedSkel.skeleton || loadedSkel.diagnostics.length > 0) {
    printValidationErrors(loadedSkel.diagnostics, `Invalid skeleton '${skeletonPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }

  const loadedDelta = loadDelta(deltaPath);
  if (!loadedDelta.delta || loadedDelta.diagnostics.length > 0) {
    printValidationErrors(loadedDelta.diagnostics, `Delta validation failed for '${deltaPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }

  const repoRoot = repoFlagValue ? path.resolve(repoFlagValue) : loadedSkel.skeleton.meta.repo_root;
  if (!repoRoot || !fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot || "(empty)"}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }

  const { payload, diagnostics } = groundAndMerge(loadedSkel.skeleton, loadedDelta.delta, { repoRoot });
  if (!payload || diagnostics.length > 0) {
    printValidationErrors(diagnostics, `Delta grounding failed for '${deltaPath}'`, meta, wantsJson);
    return EXIT_FATAL;
  }

  const gs = payload.meta.grounding_summary;
  if (wantsJson) {
    console.log(JSON.stringify({
      ok: true,
      command: "validate",
      ...meta,
      grounding_summary: gs,
      counts: payload.meta.counts,
      pruned_virtual_nodes: gs.pruned_virtual_nodes,
      errors: [],
    }, null, 2));
  } else {
    console.log(`Delta valid: ${deltaPath}`);
    console.log(`Grounding: ${gs.verified} verified | ${gs.auto_shifted} auto_shifted | ${gs.unverified} unverified (total: ${gs.total_evidences}) | pruned virtual nodes: ${gs.pruned_virtual_nodes}`);
    console.log(`Counts: critical=${payload.meta.counts.critical} high=${payload.meta.counts.high} medium=${payload.meta.counts.medium} low=${payload.meta.counts.low} (det=${payload.meta.counts.deterministic}, cog=${payload.meta.counts.cognitive})`);
  }
  return EXIT_OK;
}

function runValidate(args: string[]): number {
  const { parsed, error } = parseFlags(
    args,
    new Set(["--profile", "--delta", "--skeleton", "--repo"]),
    new Set(["--json", "--help"]),
  );
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(HELP_TEXT); return EXIT_OK; }

  const wantsJson = parsed.booleans.has("--json");
  const profileFlag = getSingleFlag(parsed, "--profile");
  const deltaFlag = getSingleFlag(parsed, "--delta");
  const skeletonFlag = getSingleFlag(parsed, "--skeleton");
  const repoFlag = getSingleFlag(parsed, "--repo");
  for (const f of [profileFlag, deltaFlag, skeletonFlag, repoFlag]) {
    if (f.error) { console.error(`Error: ${f.error}`); return EXIT_USAGE; }
  }

  const hasProfile = profileFlag.value !== undefined;
  const hasDeltaMode = deltaFlag.value !== undefined || skeletonFlag.value !== undefined || repoFlag.value !== undefined;
  if (hasProfile && hasDeltaMode) {
    console.error("Error: Cannot combine '--profile' with '--delta', '--skeleton', or '--repo'.");
    return EXIT_USAGE;
  }

  if (hasDeltaMode) {
    if (!deltaFlag.value || !skeletonFlag.value) {
      console.error("Error: Delta validation requires both '--delta <path>' and '--skeleton <path>'.");
      return EXIT_USAGE;
    }
    return runValidateDelta(deltaFlag.value, skeletonFlag.value, repoFlag.value, wantsJson);
  }

  if (!profileFlag.value) {
    console.error("Error: Missing required flag '--profile <path>' (or '--delta <path> --skeleton <path>').");
    return EXIT_USAGE;
  }

  const profilePath = path.resolve(profileFlag.value);
  const { diagnostics } = loadProfile(profilePath);
  if (diagnostics.length > 0) {
    printValidationErrors(diagnostics, `Validation failed for '${profilePath}'`, { profile_path: profilePath }, wantsJson);
    return EXIT_FATAL;
  }

  if (wantsJson) {
    console.log(JSON.stringify({ ok: true, command: "validate", profile_path: profilePath, errors: [] }, null, 2));
  } else {
    console.log(`Profile valid: ${profilePath}`);
  }
  return EXIT_OK;
}

function main(argv: string[]): number {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(HELP_TEXT);
    return EXIT_OK;
  }
  const [subcommand, ...rest] = argv;
  if (subcommand === "discover") return runDiscover(rest);
  if (subcommand === "collect") return runCollect(rest);
  if (subcommand === "validate") return runValidate(rest);
  console.error(`Error: Unknown subcommand '${subcommand}'. Run 'cog-audit --help' for usage.`);
  return EXIT_USAGE;
}

process.exit(main(process.argv.slice(2)));
