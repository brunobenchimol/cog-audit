#!/usr/bin/env bash
set -euo pipefail

# Thin GitHub Release bootstrapper for cog-audit on Linux, macOS, and WSL.
# Verifies SHA256SUMS.txt before executing the downloaded binary, then delegates
# placement and inner .gitignore handling to `cog-audit install` while preserving
# any existing inner .gitignore unless --track-skill or --no-gitignore is passed.

REPO_SLUG="brunobenchimol/cog-audit"
SCOPE="repo"
IDE="all"
VERSION="latest"
TARGET_REPO=""
TRACK_SKILL="false"
NO_GITIGNORE="false"

usage() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  --scope repo|global            Install scope (default: repo)
  --ide antigravity|claude|all   Target agent skill directory (default: all)
  --version latest|vX.Y.Z        Release version to install (default: latest)
  --repo <dir>                   Target repository root when --scope repo
  --track-skill                  Write inner .gitignore as 'bin/' (Thin Skill mode)
  --no-gitignore                 Skip creating inner .gitignore (preserves existing on upgrade)
  --help                         Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --scope)
      SCOPE="${2:-}"; shift 2 ;;
    --ide)
      IDE="${2:-}"; shift 2 ;;
    --version)
      VERSION="${2:-}"; shift 2 ;;
    --repo)
      TARGET_REPO="${2:-}"; shift 2 ;;
    --track-skill)
      TRACK_SKILL="true"; shift ;;
    --no-gitignore)
      NO_GITIGNORE="true"; shift ;;
    --help|-h)
      usage; exit 0 ;;
    *)
      echo "Error: Unknown argument '$1'." >&2
      usage >&2
      exit 2 ;;
  esac
done

if [[ "$SCOPE" != "repo" && "$SCOPE" != "global" ]]; then
  echo "Error: --scope must be 'repo' or 'global', received '$SCOPE'." >&2
  exit 2
fi
if [[ "$IDE" != "antigravity" && "$IDE" != "claude" && "$IDE" != "all" ]]; then
  echo "Error: --ide must be 'antigravity', 'claude', or 'all', received '$IDE'." >&2
  exit 2
fi
if [[ "$TRACK_SKILL" == "true" && "$NO_GITIGNORE" == "true" ]]; then
  echo "Error: --track-skill and --no-gitignore are mutually exclusive." >&2
  exit 2
fi
if [[ "$SCOPE" == "global" && -n "$TARGET_REPO" ]]; then
  echo "Error: --repo cannot be combined with --scope global." >&2
  exit 2
fi

os_raw="$(uname -s)"
arch_raw="$(uname -m)"
case "${os_raw}:${arch_raw}" in
  Linux:x86_64|Linux:amd64)
    BINARY_NAME="cog-audit-linux-x64" ;;
  Darwin:arm64|Darwin:aarch64)
    BINARY_NAME="cog-audit-darwin-arm64" ;;
  Darwin:x86_64|Darwin:amd64)
    BINARY_NAME="cog-audit-darwin-x64" ;;
  *)
    echo "Error: Unsupported platform '${os_raw}/${arch_raw}'. Supported: linux-x64, darwin-arm64, darwin-x64." >&2
    exit 1 ;;
esac

if [[ "$VERSION" == "latest" ]]; then
  BASE_URL="https://github.com/${REPO_SLUG}/releases/latest/download"
else
  TAG="$VERSION"
  [[ "$TAG" == v* ]] || TAG="v${TAG}"
  if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
    echo "Error: Invalid version '$VERSION'. Expected 'latest' or semver 'vX.Y.Z'." >&2
    exit 2
  fi
  BASE_URL="https://github.com/${REPO_SLUG}/releases/download/${TAG}"
fi

download_file() {
  local url="$1"
  local dest="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$dest"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$dest" "$url"
  else
    echo "Error: Neither 'curl' nor 'wget' is available." >&2
    exit 1
  fi
}

compute_sha256() {
  local target="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target" | awk '{print tolower($1)}'
  else
    echo "Error: Neither 'sha256sum' nor 'shasum' is available." >&2
    exit 1
  fi
}

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

SUMS_PATH="${TMP_DIR}/SHA256SUMS.txt"
BIN_PATH="${TMP_DIR}/${BINARY_NAME}"

echo "Downloading SHA256SUMS.txt from ${BASE_URL}..."
download_file "${BASE_URL}/SHA256SUMS.txt" "$SUMS_PATH"

echo "Downloading ${BINARY_NAME}..."
download_file "${BASE_URL}/${BINARY_NAME}" "$BIN_PATH"

EXPECTED_HASH="$(awk -v f="$BINARY_NAME" '{
  name = $2
  sub(/^\*/, "", name)
  if (name == f) { print tolower($1); exit }
}' "$SUMS_PATH")"

if [[ -z "$EXPECTED_HASH" ]]; then
  echo "Error: Checksum entry for '${BINARY_NAME}' not found in SHA256SUMS.txt." >&2
  exit 1
fi

ACTUAL_HASH="$(compute_sha256 "$BIN_PATH")"
if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
  echo "Error: SHA-256 verification failed for '${BINARY_NAME}'. Expected ${EXPECTED_HASH}, got ${ACTUAL_HASH}." >&2
  exit 1
fi
echo "SHA-256 verified (${ACTUAL_HASH})."

chmod +x "$BIN_PATH"

# Snapshot existing inner .gitignore files unless caller explicitly overrides them.
BACKUP_DIR="${TMP_DIR}/gi-backup"
TARGET_DIRS=()
BACKUP_LIST=()
IDES=()
if [[ "$IDE" == "all" ]]; then IDES=("antigravity" "claude"); else IDES=("$IDE"); fi
if [[ "$SCOPE" == "global" ]]; then
  for i in "${IDES[@]}"; do
    if [[ "$i" == "antigravity" ]]; then
      d="${HOME}/.gemini/antigravity/skills/cog-audit"
    else
      d="${HOME}/.claude/skills/cog-audit"
    fi
    TARGET_DIRS+=("$d")
    if [[ "$TRACK_SKILL" != "true" && "$NO_GITIGNORE" != "true" && -f "${d}/.gitignore" ]]; then
      BACKUP_LIST+=("${d}/.gitignore")
    fi
  done
else
  BASE_REPO="${TARGET_REPO:-$PWD}"
  for i in "${IDES[@]}"; do
    if [[ "$i" == "antigravity" ]]; then
      d="${BASE_REPO}/.agents/skills/cog-audit"
    else
      d="${BASE_REPO}/.claude/skills/cog-audit"
    fi
    TARGET_DIRS+=("$d")
    if [[ "$TRACK_SKILL" != "true" && "$NO_GITIGNORE" != "true" && -f "${d}/.gitignore" ]]; then
      BACKUP_LIST+=("${d}/.gitignore")
    fi
  done
fi
if [[ ${#BACKUP_LIST[@]} -gt 0 ]]; then
  mkdir -p "$BACKUP_DIR"
  idx=0
  for gi in "${BACKUP_LIST[@]}"; do
    cp -p "$gi" "${BACKUP_DIR}/${idx}.gitignore"
    idx=$((idx + 1))
  done
fi

INSTALL_ARGS=("install" "--scope" "$SCOPE" "--ide" "$IDE")
[[ -n "$TARGET_REPO" ]] && INSTALL_ARGS+=("--repo" "$TARGET_REPO")
[[ "$TRACK_SKILL" == "true" ]] && INSTALL_ARGS+=("--track-skill")
[[ "$NO_GITIGNORE" == "true" ]] && INSTALL_ARGS+=("--no-gitignore")

"$BIN_PATH" "${INSTALL_ARGS[@]}"

# Restore preserved inner .gitignore if an older binary overwrote it.
if [[ ${#BACKUP_LIST[@]} -gt 0 ]]; then
  idx=0
  for gi in "${BACKUP_LIST[@]}"; do
    bkp="${BACKUP_DIR}/${idx}.gitignore"
    if [[ -f "$bkp" ]] && ! cmp -s "$bkp" "$gi" 2>/dev/null; then
      cp -p "$bkp" "$gi"
    fi
    idx=$((idx + 1))
  done
fi

# Verify Progressive Disclosure reference files were installed for v0.1.4+ / v0.2.0+ releases.
for d in "${TARGET_DIRS[@]}"; do
  if [[ -f "${d}/VERSION" ]]; then
    raw_ver="$(tr -d '[:space:]' < "${d}/VERSION")"
    clean_ver="${raw_ver#v}"
    clean_ver="${clean_ver%%-*}"
    if [[ "$clean_ver" =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)$ ]]; then
      maj="${BASH_REMATCH[1]}"
      min="${BASH_REMATCH[2]}"
      pat="${BASH_REMATCH[3]}"
      if (( maj > 0 || (maj == 0 && (min > 1 || (min == 1 && pat >= 4))) )); then
        if [[ ! -f "${d}/references/cognitive-rules.md" ]]; then
          echo "Error: Expected '${d}/references/cognitive-rules.md' to be installed for cog-audit v${clean_ver}." >&2
          exit 1
        fi
      fi
      if (( maj > 0 || (maj == 0 && min >= 2) )); then
        if [[ ! -f "${d}/references/flow-extraction.md" ]]; then
          echo "Error: Expected '${d}/references/flow-extraction.md' to be installed for cog-audit v${clean_ver}." >&2
          exit 1
        fi
      fi
    fi
  fi
done
