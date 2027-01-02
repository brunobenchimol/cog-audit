#!/usr/bin/env bun
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { SKILL_TEXT_ASSETS } from "../src/embedded_assets.ts";
import { writeZipArchive } from "./archive_util.ts";

/**
 * Release builder for standalone compiled `cog-audit` binaries, flat Mode 3
 * skill archives, and `dist/SHA256SUMS.txt`.
 * Never mutates tracked files in `src/` or `ui/` (Spec 004 Section 2.4).
 */

type TargetName = "windows-x64" | "linux-x64" | "darwin-arm64" | "darwin-x64";

interface TargetSpec {
  name: TargetName;
  bunTarget: string;
  binaryFile: string;
  archiveFile: string;
  archiveFormat: "zip" | "tar.gz";
  innerBinName: string;
  isWindows: boolean;
}

const TARGET_SPECS: Readonly<Record<TargetName, TargetSpec>> = {
  "windows-x64": {
    name: "windows-x64",
    bunTarget: "bun-windows-x64",
    binaryFile: "cog-audit-windows-x64.exe",
    archiveFile: "cog-audit-skill-windows-x64.zip",
    archiveFormat: "zip",
    innerBinName: "cog-audit.exe",
    isWindows: true,
  },
  "linux-x64": {
    name: "linux-x64",
    bunTarget: "bun-linux-x64",
    binaryFile: "cog-audit-linux-x64",
    archiveFile: "cog-audit-skill-linux-x64.tar.gz",
    archiveFormat: "tar.gz",
    innerBinName: "cog-audit",
    isWindows: false,
  },
  "darwin-arm64": {
    name: "darwin-arm64",
    bunTarget: "bun-darwin-arm64",
    binaryFile: "cog-audit-darwin-arm64",
    archiveFile: "cog-audit-skill-darwin-arm64.tar.gz",
    archiveFormat: "tar.gz",
    innerBinName: "cog-audit",
    isWindows: false,
  },
  "darwin-x64": {
    name: "darwin-x64",
    bunTarget: "bun-darwin-x64",
    binaryFile: "cog-audit-darwin-x64",
    archiveFile: "cog-audit-skill-darwin-x64.tar.gz",
    archiveFormat: "tar.gz",
    innerBinName: "cog-audit",
    isWindows: false,
  },
};

const ALL_TARGETS: readonly TargetName[] = [
  "windows-x64",
  "linux-x64",
  "darwin-arm64",
  "darwin-x64",
];

const UI_ASSET_PATHS: readonly string[] = [
  "ui/template.html",
  "ui/styles.css",
  "ui/styles_panels.css",
  "ui/vendor/cytoscape.min.js",
  "ui/panels.js",
  "ui/inspector.js",
  "ui/diff_engine.js",
  "ui/diff_export.js",
  "ui/tooltip.js",
  "ui/layouts.js",
  "ui/flows.js",
  "ui/graph.js",
];

const REPO_ROOT = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.join(REPO_ROOT, "dist");

function detectCurrentTarget(): TargetName {
  const { platform, arch } = process;
  if (platform === "win32" && arch === "x64") return "windows-x64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "darwin" && arch === "x64") return "darwin-x64";
  throw new Error(
    `Unsupported host platform/arch '${platform}-${arch}'. Use --target <windows-x64|linux-x64|darwin-arm64|darwin-x64|all>.`,
  );
}

function parseTargets(argv: string[]): TargetName[] {
  let rawTarget = "current";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--target") {
      const next = argv[i + 1];
      if (!next) {
        throw new Error("Flag '--target' requires a value.");
      }
      rawTarget = next;
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument '${arg}'. Usage: build_release.ts --target <current|windows-x64|linux-x64|darwin-arm64|darwin-x64|all>`);
  }
  if (rawTarget === "current") return [detectCurrentTarget()];
  if (rawTarget === "all") return [...ALL_TARGETS];
  if (rawTarget in TARGET_SPECS) return [rawTarget as TargetName];
  throw new Error(
    `Invalid target '${rawTarget}'. Allowed: current, ${ALL_TARGETS.join(", ")}, all.`,
  );
}

function readVersion(): string {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
  ) as { version?: unknown };
  if (typeof pkg.version !== "string" || !pkg.version.trim()) {
    throw new Error("package.json is missing a valid 'version' string.");
  }
  return pkg.version.trim();
}

function collectEmbeddedAssets(version: string): Record<string, string> {
  const assets: Record<string, string> = {
    VERSION: `${version}\n`,
  };
  for (const rel of SKILL_TEXT_ASSETS) {
    const full = path.join(REPO_ROOT, ...rel.split("/"));
    assets[rel] = fs.readFileSync(full, "utf8");
  }
  for (const rel of UI_ASSET_PATHS) {
    const full = path.join(REPO_ROOT, ...rel.split("/"));
    assets[rel] = fs.readFileSync(full, "utf8");
  }
  return assets;
}

function writeTempEntrypoint(tempDir: string, assets: Record<string, string>): string {
  const embeddedPath = path
    .join(REPO_ROOT, "src", "embedded_assets.ts")
    .replace(/\\/g, "/");
  const cliPath = path.join(REPO_ROOT, "src", "cli.ts").replace(/\\/g, "/");
  const source = [
    `import { setEmbeddedAssets } from ${JSON.stringify(embeddedPath)};`,
    `import { runCli } from ${JSON.stringify(cliPath)};`,
    `const EMBEDDED_ASSETS: Record<string, string> = ${JSON.stringify(assets)};`,
    `setEmbeddedAssets(EMBEDDED_ASSETS, { compiled: true });`,
    `process.exit(runCli(process.argv.slice(2)));`,
    "",
  ].join("\n");
  const entryPath = path.join(tempDir, "cog-audit-compiled-entry.ts");
  fs.writeFileSync(entryPath, source, "utf8");
  return entryPath;
}

function sha256File(filePath: string): string {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function packageSkillArchive(
  spec: TargetSpec,
  binaryPath: string,
  version: string,
  tempDir: string,
): string {
  const outArchivePath = path.join(DIST_DIR, spec.archiveFile);
  const skillEntries = SKILL_TEXT_ASSETS.map((rel) => ({
    name: rel,
    data: fs.readFileSync(path.join(REPO_ROOT, ...rel.split("/"))),
    mode: 0o100644,
  }));
  const versionBuf = Buffer.from(`${version}\n`, "utf8");
  const gitignoreBuf = Buffer.from("*\n", "utf8");
  const binBuf = fs.readFileSync(binaryPath);

  if (spec.archiveFormat === "zip") {
    writeZipArchive(outArchivePath, [
      ...skillEntries,
      { name: "VERSION", data: versionBuf, mode: 0o100644 },
      { name: ".gitignore", data: gitignoreBuf, mode: 0o100644 },
      { name: `bin/${spec.innerBinName}`, data: binBuf, mode: 0o100755 },
    ]);
    return outArchivePath;
  }

  const stageDir = path.join(tempDir, `stage-${spec.name}`);
  const binDir = path.join(stageDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  for (const entry of skillEntries) {
    const dest = path.join(stageDir, ...entry.name.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, entry.data);
  }
  fs.writeFileSync(path.join(stageDir, "VERSION"), versionBuf);
  fs.writeFileSync(path.join(stageDir, ".gitignore"), gitignoreBuf);
  const stagedBin = path.join(binDir, spec.innerBinName);
  fs.writeFileSync(stagedBin, binBuf);
  if (process.platform !== "win32") {
    fs.chmodSync(stagedBin, 0o755);
  }

  const tarEntries = ["SKILL.md", "references", "VERSION", ".gitignore", "bin"];
  const tarProc = Bun.spawnSync(
    ["tar", "-czf", outArchivePath, "-C", stageDir, ...tarEntries],
    { stdout: "pipe", stderr: "pipe" },
  );
  if (tarProc.exitCode !== 0) {
    throw new Error(
      `Failed to create tar.gz archive '${outArchivePath}': ${tarProc.stderr.toString("utf8").trim()}`,
    );
  }
  return outArchivePath;
}

function writeChecksums(): string {
  const checksumPath = path.join(DIST_DIR, "SHA256SUMS.txt");
  const allowedFiles = new Set<string>(["install.ps1", "install.sh"]);
  for (const spec of Object.values(TARGET_SPECS)) {
    allowedFiles.add(spec.binaryFile);
    allowedFiles.add(spec.archiveFile);
  }

  const entries = fs
    .readdirSync(DIST_DIR)
    .filter((name) => allowedFiles.has(name))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const lines = entries.map((name) => `${sha256File(path.join(DIST_DIR, name))}  ${name}`);
  fs.writeFileSync(checksumPath, `${lines.join("\n")}\n`, "utf8");
  return checksumPath;
}

function main(): void {
  const targets = parseTargets(process.argv.slice(2));
  const version = readVersion();
  const assets = collectEmbeddedAssets(version);
  fs.mkdirSync(DIST_DIR, { recursive: true });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cog-audit-build-"));
  try {
    const entryPath = writeTempEntrypoint(tempDir, assets);
    for (const targetName of targets) {
      const spec = TARGET_SPECS[targetName];
      const outBinary = path.join(DIST_DIR, spec.binaryFile);
      console.log(`Building ${spec.binaryFile} (${spec.bunTarget}, v${version})...`);
      const proc = Bun.spawnSync(
        [
          "bun",
          "build",
          "--compile",
          "--minify",
          "--sourcemap=none",
          "--target",
          spec.bunTarget,
          entryPath,
          "--outfile",
          outBinary,
        ],
        { cwd: REPO_ROOT, stdout: "inherit", stderr: "inherit" },
      );
      if (proc.exitCode !== 0) {
        throw new Error(`Compilation failed for target '${spec.name}' (exit ${proc.exitCode}).`);
      }
      if (!spec.isWindows && process.platform !== "win32") {
        fs.chmodSync(outBinary, 0o755);
      }
      const archivePath = packageSkillArchive(spec, outBinary, version, tempDir);
      console.log(`Packaged ${path.basename(archivePath)}`);
    }

    const checksumPath = writeChecksums();
    console.log(`Wrote checksums: ${checksumPath}`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

main();
