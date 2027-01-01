#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";
import { EXIT_FATAL, EXIT_OK, EXIT_USAGE, getHelpText, getSingleFlag, parseFlags } from "./cli_args.ts";
import { parseSinglePassMaxTokensFlag, printCodedError, printError, runBundle, runInstall, runValidate } from "./cli_handlers.ts";
import { ProfileLoadError, collectRepository } from "./collector.ts";
import { MIN_SINGLE_PASS_MAX_TOKENS, getCliVersion, toWslWindowsPath } from "./config.ts";
import { discoverRepository } from "./discover.ts";
import { DEFAULT_MAX_DEPTH } from "./presets/agentic_patterns.ts";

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
  if (parsed.booleans.has("--help")) { console.log(getHelpText()); return EXIT_OK; }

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
    new Set(["--repo", "--profile", "--out", "--report-lang", "--single-pass-max-tokens"]),
    new Set(["--json", "--help"]),
  );
  if (error || !parsed) {
    const wantsJson = args.includes("--json");
    printCodedError("INVALID_ARGUMENT", error ?? "Invalid arguments.", wantsJson, "collect");
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) { console.log(getHelpText()); return EXIT_OK; }

  const wantsJson = parsed.booleans.has("--json");
  const repoFlag = getSingleFlag(parsed, "--repo");
  const profileFlag = getSingleFlag(parsed, "--profile");
  const outFlag = getSingleFlag(parsed, "--out");
  const langFlag = getSingleFlag(parsed, "--report-lang");
  const maxTokensFlag = getSingleFlag(parsed, "--single-pass-max-tokens");
  for (const f of [repoFlag, profileFlag, outFlag, langFlag, maxTokensFlag]) {
    if (f.error) { printCodedError("INVALID_ARGUMENT", f.error, wantsJson, "collect"); return EXIT_USAGE; }
  }
  if (!repoFlag.value) {
    printCodedError("INVALID_ARGUMENT", "Missing required flag '--repo <dir>'.", wantsJson, "collect");
    return EXIT_USAGE;
  }

  let singlePassMaxTokens: number | undefined;
  if (maxTokensFlag.value !== undefined) {
    const parsedMax = parseSinglePassMaxTokensFlag(maxTokensFlag.value);
    if (parsedMax === null) {
      printCodedError(
        "INVALID_ARGUMENT",
        `Flag '--single-pass-max-tokens' must be a safe integer >= ${MIN_SINGLE_PASS_MAX_TOKENS}, received '${maxTokensFlag.value}'.`,
        wantsJson,
        "collect",
      );
      return EXIT_USAGE;
    }
    singlePassMaxTokens = parsedMax;
  }

  const repoRoot = path.resolve(repoFlag.value);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    printError(`Repository path '${repoRoot}' does not exist or is not a directory.`, wantsJson);
    return EXIT_FATAL;
  }

  try {
    const { skeleton, skeletonPath, skeletonBriefPath, chunkPaths } = collectRepository({
      repoRoot,
      profilePath: profileFlag.value,
      outDir: outFlag.value,
      reportLang: langFlag.value,
      singlePassMaxTokens,
    });
    const wslWindowsPath = toWslWindowsPath(skeletonPath);
    if (wantsJson) {
      console.log(JSON.stringify({
        ok: true,
        command: "collect",
        skeleton_path: skeletonPath,
        skeleton_brief_path: skeletonBriefPath,
        ...(wslWindowsPath ? { wsl_windows_path: wslWindowsPath } : {}),
        estimated_tokens: skeleton.meta.total_estimated_tokens,
        single_pass_max_tokens: skeleton.meta.single_pass_max_tokens,
        recommended_regime: skeleton.meta.recommended_regime,
        chunks: skeleton.chunks.map((c) => ({ file: c.file, bytes: c.bytes, entries: c.entries.length })),
        meta: {
          profile_name: skeleton.meta.profile_name,
          report_lang: skeleton.meta.report_lang,
          total_files: skeleton.meta.total_files,
          total_bytes_lf: skeleton.meta.total_bytes_lf,
          total_bytes_crlf: skeleton.meta.total_bytes_crlf,
          total_lines: skeleton.meta.total_lines,
          total_estimated_tokens: skeleton.meta.total_estimated_tokens,
          single_pass_max_tokens: skeleton.meta.single_pass_max_tokens,
          recommended_regime: skeleton.meta.recommended_regime,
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
      console.log(`Brief: ${skeletonBriefPath}`);
      if (wslWindowsPath) console.log(`Windows path: ${wslWindowsPath}`);
      console.log(`Nodes: ${skeleton.nodes.length} | Edges: ${skeleton.structural_edges.length} | Findings: ${skeleton.deterministic_findings.length} | Chunks: ${chunkPaths.length}`);
      console.log(`Bytes (LF/CRLF): ${skeleton.meta.total_bytes_lf}/${skeleton.meta.total_bytes_crlf} | Lines: ${skeleton.meta.total_lines} | Est. tokens: ${skeleton.meta.total_estimated_tokens} | Regime: ${skeleton.meta.recommended_regime} (max: ${skeleton.meta.single_pass_max_tokens})`);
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

export function runCli(argv: string[]): number {
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(getHelpText());
    return EXIT_OK;
  }
  if (argv[0] === "--version" || argv[0] === "-v") {
    console.log(getCliVersion());
    return EXIT_OK;
  }
  const [subcommand, ...rest] = argv;
  if (subcommand === "discover") return runDiscover(rest);
  if (subcommand === "collect") return runCollect(rest);
  if (subcommand === "validate") return runValidate(rest);
  if (subcommand === "bundle") return runBundle(rest);
  if (subcommand === "install") return runInstall(rest);
  console.error(`Error: Unknown subcommand '${subcommand}'. Run 'cog-audit --help' for usage.`);
  return EXIT_USAGE;
}

if (import.meta.main) {
  process.exit(runCli(process.argv.slice(2)));
}
