import { COG_AUDIT_VERSION } from "./config.ts";

export const EXIT_OK = 0;
export const EXIT_FATAL = 1;
export const EXIT_USAGE = 2;

export const HELP_TEXT = `cog-audit v${COG_AUDIT_VERSION} — Offline cognitive architecture auditor

Usage:
  cog-audit discover --repo <dir> [--path <subpath>...] [--max-depth <int>] [--out <dir>] [--json]
  cog-audit collect  --repo <dir> [--profile <path>] [--out <dir>] [--report-lang <bcp47>] [--json]
  cog-audit validate --profile <path> [--json]
  cog-audit validate --delta <path> --skeleton <path> [--repo <dir>] [--json]
  cog-audit bundle   --skeleton <path> --delta <path> [--repo <dir>] [--compare <prev.html>] [--out <path>] [--report-lang <bcp47>] [--json]
  cog-audit --help

Subcommands:
  discover   Scan a target repository safely without a profile and emit repo-map.json.
  collect    Run Stage 1 deterministic collection, reference extraction, and corpus packing.
  validate   Validate a .cog-audit.json profile or a Stage 2 delta.json (with Tier 1/2 grounding).
  bundle     Ground, diff (optional), and assemble a single-file offline cog-audit.html viewer.

Exit codes:
  0  Command succeeded
  1  Fatal validation, schema, filesystem, or I/O error
  2  Invalid CLI arguments or missing required flags
`;

export interface ParsedArgs {
  flags: Map<string, string[]>;
  booleans: Set<string>;
}

export function parseFlags(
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

export function getSingleFlag(
  parsed: ParsedArgs,
  name: string,
): { value?: string; error?: string } {
  const values = parsed.flags.get(name);
  if (!values || values.length === 0) return {};
  if (values.length > 1) return { error: `Flag '${name}' may only be specified once.` };
  return { value: values[0] };
}
