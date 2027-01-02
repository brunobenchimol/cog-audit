/**
 * Optional in-memory asset store for standalone compiled binaries.
 * Defaults to null in source-checkout dev mode so disk reads stay authoritative.
 */

export const SKILL_TEXT_ASSETS: readonly string[] = [
  "SKILL.md",
  "references/cognitive-rules.md",
  "references/flow-extraction.md",
];

let embeddedAssets: Map<string, string> | null = null;
let compiledBinaryMode = false;

export function normalizeAssetKey(relPath: string): string {
  return relPath
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/^\/+/, "");
}

export function setEmbeddedAssets(
  assets: Readonly<Record<string, string>> | null,
  options?: { compiled?: boolean },
): void {
  if (assets === null) {
    embeddedAssets = null;
    compiledBinaryMode = false;
    return;
  }
  const next = new Map<string, string>();
  for (const [rawKey, value] of Object.entries(assets)) {
    next.set(normalizeAssetKey(rawKey), value);
  }
  embeddedAssets = next;
  compiledBinaryMode = options?.compiled === true;
}

export function getEmbeddedAsset(relPath: string): string | null {
  if (embeddedAssets === null) {
    return null;
  }
  return embeddedAssets.get(normalizeAssetKey(relPath)) ?? null;
}

export function isCompiledBinary(): boolean {
  return compiledBinaryMode;
}
