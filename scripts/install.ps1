<#
.SYNOPSIS
  Thin GitHub Release bootstrapper for cog-audit on Windows.
  Verifies SHA256SUMS.txt before executing the downloaded binary, then delegates
  placement and inner .gitignore handling to `cog-audit install` while
  preserving any existing inner .gitignore unless -TrackSkill or -NoGitignore
  is explicitly passed.
#>
[CmdletBinding()]
param(
  [ValidateSet("repo", "global")]
  [string]$Scope = "repo",

  [ValidateSet("antigravity", "claude", "all")]
  [string]$Ide = "all",

  [string]$Version = "latest",

  [string]$Repo = "",

  [switch]$TrackSkill,

  [switch]$NoGitignore
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Ensure TLS 1.2 is enabled on Windows PowerShell 5.1.
if ($PSVersionTable.PSEdition -ne "Core") {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
}

if ($TrackSkill -and $NoGitignore) {
  throw "Parameters -TrackSkill and -NoGitignore are mutually exclusive."
}
if ($Scope -eq "global" -and -not [string]::IsNullOrWhiteSpace($Repo)) {
  throw "Parameter -Repo cannot be combined with -Scope global."
}

$arch = if ($env:PROCESSOR_ARCHITECTURE -eq "AMD64" -or [Environment]::Is64BitOperatingSystem) {
  "x64"
} else {
  throw "Unsupported Windows architecture '$($env:PROCESSOR_ARCHITECTURE)'. Only windows-x64 is published."
}
$binaryName = "cog-audit-windows-$arch.exe"
$repoSlug = "brunobenchimol/cog-audit"

if ($Version -eq "latest") {
  $baseUrl = "https://github.com/$repoSlug/releases/latest/download"
} else {
  $tag = if ($Version.StartsWith("v")) { $Version } else { "v$Version" }
  if ($tag -notmatch "^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$") {
    throw "Invalid version '$Version'. Expected 'latest' or semver 'vX.Y.Z'."
  }
  $baseUrl = "https://github.com/$repoSlug/releases/download/$tag"
}

$tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("cog-audit-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tempDir | Out-Null

try {
  $sumsPath = Join-Path $tempDir "SHA256SUMS.txt"
  $binPath = Join-Path $tempDir $binaryName

  Write-Host "Downloading SHA256SUMS.txt from $baseUrl..."
  Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/SHA256SUMS.txt" -OutFile $sumsPath

  Write-Host "Downloading $binaryName..."
  Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$binaryName" -OutFile $binPath

  $expectedHash = $null
  foreach ($line in Get-Content -Path $sumsPath) {
    if ($line -match "^([0-9a-fA-F]{64})\s+\*?(.+)$") {
      if ($Matches[2].Trim() -eq $binaryName) {
        $expectedHash = $Matches[1].ToLowerInvariant()
        break
      }
    }
  }
  if (-not $expectedHash) {
    throw "Checksum entry for '$binaryName' not found in SHA256SUMS.txt."
  }

  $actualHash = (Get-FileHash -Algorithm SHA256 -Path $binPath).Hash.ToLowerInvariant()
  if ($actualHash -ne $expectedHash) {
    throw "SHA-256 verification failed for '$binaryName'. Expected $expectedHash, got $actualHash."
  }
  Write-Host "SHA-256 verified ($actualHash)."

  $targetDirs = @()
  $ides = if ($Ide -eq "all") { @("antigravity", "claude") } else { @($Ide) }
  if ($Scope -eq "global") {
    $homeDir = [Environment]::GetFolderPath("UserProfile")
    foreach ($i in $ides) {
      $targetDirs += if ($i -eq "antigravity") {
        Join-Path $homeDir ".gemini\antigravity\skills\cog-audit"
      } else {
        Join-Path $homeDir ".claude\skills\cog-audit"
      }
    }
  } else {
    $repoBase = if ([string]::IsNullOrWhiteSpace($Repo)) { (Get-Location).Path } else { $Repo }
    foreach ($i in $ides) {
      $targetDirs += if ($i -eq "antigravity") {
        Join-Path $repoBase ".agents\skills\cog-audit"
      } else {
        Join-Path $repoBase ".claude\skills\cog-audit"
      }
    }
  }

  # Snapshot existing inner .gitignore files unless caller explicitly overrides them.
  $giBackups = @{}
  if (-not $TrackSkill -and -not $NoGitignore) {
    foreach ($dir in $targetDirs) {
      $giPath = Join-Path $dir ".gitignore"
      if (Test-Path -LiteralPath $giPath -PathType Leaf) {
        $giBackups[$giPath] = [System.IO.File]::ReadAllBytes($giPath)
      }
    }
  }

  $installArgs = @("install", "--scope", $Scope, "--ide", $Ide)
  if (-not [string]::IsNullOrWhiteSpace($Repo)) {
    $installArgs += @("--repo", $Repo)
  }
  if ($TrackSkill) {
    $installArgs += "--track-skill"
  }
  if ($NoGitignore) {
    $installArgs += "--no-gitignore"
  }

  & $binPath @installArgs
  if ($LASTEXITCODE -ne 0) {
    throw "cog-audit install failed with exit code $LASTEXITCODE."
  }

  # Restore preserved inner .gitignore if an older binary overwrote it.
  foreach ($giPath in $giBackups.Keys) {
    $origBytes = $giBackups[$giPath]
    $currentBytes = if (Test-Path -LiteralPath $giPath -PathType Leaf) {
      [System.IO.File]::ReadAllBytes($giPath)
    } else {
      $null
    }
    if ($null -eq $currentBytes -or ([Convert]::ToBase64String($currentBytes) -ne [Convert]::ToBase64String($origBytes))) {
      [System.IO.File]::WriteAllBytes($giPath, $origBytes)
    }
  }

  # Verify Progressive Disclosure reference files were installed for v0.1.4+ / v0.2.0+ releases.
  foreach ($dir in $targetDirs) {
    $verPath = Join-Path $dir "VERSION"
    if (Test-Path -LiteralPath $verPath -PathType Leaf) {
      $rawVer = ([System.IO.File]::ReadAllText($verPath)).Trim() -replace "^v", "" -replace "-.*$", ""
      $parsedVer = $null
      if ([Version]::TryParse($rawVer, [ref]$parsedVer)) {
        if ($parsedVer -ge [Version]"0.1.4") {
          $refPath = Join-Path $dir "references\cognitive-rules.md"
          if (-not (Test-Path -LiteralPath $refPath -PathType Leaf)) {
            throw "Expected '$refPath' to be installed for cog-audit v$rawVer."
          }
        }
        if ($parsedVer -ge [Version]"0.2.0") {
          $flowRefPath = Join-Path $dir "references\flow-extraction.md"
          if (-not (Test-Path -LiteralPath $flowRefPath -PathType Leaf)) {
            throw "Expected '$flowRefPath' to be installed for cog-audit v$rawVer."
          }
        }
      }
    }
  }
} finally {
  if (Test-Path $tempDir) {
    Remove-Item -Path $tempDir -Recurse -Force
  }
}
