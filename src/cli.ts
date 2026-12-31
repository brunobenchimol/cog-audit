#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";
import { COG_AUDIT_VERSION, loadProfile, toWslWindowsPath } from "./config.ts";
import { discoverRepository } from "./discover.ts";
import { DEFAULT_MAX_DEPTH } from "./presets/agentic_patterns.ts";

const EXIT_OK = 0;
const EXIT_FATAL = 1;
const EXIT_USAGE = 2;

const HELP_TEXT = `cog-audit v${COG_AUDIT_VERSION} — Offline cognitive architecture auditor

Usage:
  cog-audit discover --repo <dir> [--path <subpath>...] [--max-depth <int>] [--out <dir>] [--json]
  cog-audit validate --profile <path> [--json]
  cog-audit --help

Subcommands:
  discover   Scan a target repository safely without a profile and emit repo-map.json.
  validate   Validate a .cog-audit.json profile against the strict closed schema.

Exit codes:
  0  Command succeeded
  1  Fatal validation, schema, filesystem, or I/O error
  2  Invalid CLI arguments or missing required flags
`;

interface ParsedArgs {
  flags: Map<string, string[]>;
  booleans: Set<string>;
}

function parseFlags(
  args: string[],
  valueFlags: ReadonlySet<string>,
  booleanFlags: ReadonlySet<string>,
): { parsed?: ParsedArgs; error?: string } {
  const flags = new Map<string, string[]>();
  const booleans = new Set<string>();

  for (let i = 0; i < args.length; i++) {
    const token = args[i] ?? "";
    if (!token.startsWith("--")) {
      return { error: `Unexpected positional argument '${token}'.` };
    }
    if (booleanFlags.has(token)) {
      booleans.add(token);
      continue;
    }
    if (valueFlags.has(token)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith("--")) {
        return { error: `Flag '${token}' requires a value.` };
      }
      const existing = flags.get(token) ?? [];
      existing.push(value);
      flags.set(token, existing);
      i += 1;
      continue;
    }
    return { error: `Unknown flag '${token}'.` };
  }

  return { parsed: { flags, booleans } };
}

function runDiscover(args: string[]): number {
  const valueFlags = new Set(["--repo", "--path", "--max-depth", "--out"]);
  const booleanFlags = new Set(["--json", "--help"]);
  const { parsed, error } = parseFlags(args, valueFlags, booleanFlags);
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) {
    console.log(HELP_TEXT);
    return EXIT_OK;
  }

  const wantsJson = parsed.booleans.has("--json");
  const repoValues = parsed.flags.get("--repo");
  if (!repoValues || repoValues.length === 0 || !repoValues[0]) {
    console.error("Error: Missing required flag '--repo <dir>'.");
    return EXIT_USAGE;
  }
  if (repoValues.length > 1) {
    console.error("Error: Flag '--repo' may only be specified once.");
    return EXIT_USAGE;
  }

  const repoRoot = path.resolve(repoValues[0]);
  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    const message = `Repository path '${repoRoot}' does not exist or is not a directory.`;
    if (wantsJson) {
      console.error(JSON.stringify({ ok: false, error: message }));
    } else {
      console.error(`Error: ${message}`);
    }
    return EXIT_FATAL;
  }

  let maxDepth = DEFAULT_MAX_DEPTH;
  const maxDepthValues = parsed.flags.get("--max-depth");
  if (maxDepthValues && maxDepthValues.length > 0) {
    const raw = maxDepthValues[maxDepthValues.length - 1] ?? "";
    if (!/^[0-9]+$/.test(raw)) {
      console.error(
        `Error: Flag '--max-depth' must be a non-negative integer, received '${raw}'.`,
      );
      return EXIT_USAGE;
    }
    maxDepth = Number.parseInt(raw, 10);
  }

  const outValues = parsed.flags.get("--out");
  const outDir = outValues ? outValues[outValues.length - 1] : undefined;
  const subpaths = parsed.flags.get("--path") ?? [];

  try {
    const { repoMap, repoMapPath } = discoverRepository({
      repoRoot,
      paths: subpaths,
      maxDepth,
      outDir,
    });
    const wslWindowsPath = toWslWindowsPath(repoMapPath);

    if (wantsJson) {
      const payload: Record<string, unknown> = {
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
      };
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`Discovery complete: ${repoMapPath}`);
      if (wslWindowsPath) {
        console.log(`Windows path: ${wslWindowsPath}`);
      }
      console.log(
        `Candidates: ${repoMap.candidates.length} (total scanned: ${repoMap.meta.total_candidates}, compacted: ${repoMap.meta.compacted})`,
      );
      console.log(
        `Truncated dirs: ${repoMap.truncated_dirs.length} | Possible data dirs: ${repoMap.possible_data_dirs.length} | Ignored rules matched: ${repoMap.ignored_by_repo_rules.length}`,
      );
    }
    return EXIT_OK;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (wantsJson) {
      console.error(JSON.stringify({ ok: false, error: message }));
    } else {
      console.error(`Error: ${message}`);
    }
    return EXIT_FATAL;
  }
}

function runValidate(args: string[]): number {
  const valueFlags = new Set(["--profile"]);
  const booleanFlags = new Set(["--json", "--help"]);
  const { parsed, error } = parseFlags(args, valueFlags, booleanFlags);
  if (error || !parsed) {
    console.error(`Error: ${error ?? "Invalid arguments."}`);
    return EXIT_USAGE;
  }
  if (parsed.booleans.has("--help")) {
    console.log(HELP_TEXT);
    return EXIT_OK;
  }

  const wantsJson = parsed.booleans.has("--json");
  const profileValues = parsed.flags.get("--profile");
  if (!profileValues || profileValues.length === 0 || !profileValues[0]) {
    console.error("Error: Missing required flag '--profile <path>'.");
    return EXIT_USAGE;
  }
  if (profileValues.length > 1) {
    console.error("Error: Flag '--profile' may only be specified once.");
    return EXIT_USAGE;
  }

  const profilePath = path.resolve(profileValues[0]);
  const { diagnostics } = loadProfile(profilePath);
  if (diagnostics.length > 0) {
    if (wantsJson) {
      console.error(
        JSON.stringify(
          {
            ok: false,
            command: "validate",
            profile_path: profilePath,
            errors: diagnostics,
          },
          null,
          2,
        ),
      );
    } else {
      console.error(
        `Validation failed for '${profilePath}' (${diagnostics.length} error(s)):`,
      );
      for (const diag of diagnostics) {
        const hint = diag.allowed_values
          ? ` Allowed: ${diag.allowed_values.join(", ")}`
          : "";
        console.error(
          `  [${diag.code}] ${diag.json_path}: ${diag.message}${hint}`,
        );
      }
    }
    return EXIT_FATAL;
  }

  if (wantsJson) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          command: "validate",
          profile_path: profilePath,
          errors: [],
        },
        null,
        2,
      ),
    );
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
  if (subcommand === "discover") {
    return runDiscover(rest);
  }
  if (subcommand === "validate") {
    return runValidate(rest);
  }

  console.error(
    `Error: Unknown subcommand '${subcommand}'. Run 'cog-audit --help' for usage.`,
  );
  return EXIT_USAGE;
}

process.exit(main(process.argv.slice(2)));
