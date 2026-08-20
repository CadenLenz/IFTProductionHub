$ErrorActionPreference = "Stop"

function Write-Step {
  param([string]$Message)
  Write-Host ""
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Fail {
  param([string]$Message)
  Write-Error $Message
  exit 1
}

function Invoke-Checked {
  param(
    [string]$Label,
    [scriptblock]$Command
  )
  Write-Step $Label
  $global:LASTEXITCODE = 0
  & $Command
  if ($LASTEXITCODE -ne $null -and $LASTEXITCODE -ne 0) {
    Fail "$Label failed with exit code $LASTEXITCODE."
  }
}

function Invoke-LocalBin {
  param(
    [string]$Name,
    [string[]]$Arguments = @()
  )

  $localBin = Join-Path $repoRoot "node_modules\.bin\$Name.cmd"
  if (-not (Test-Path -LiteralPath $localBin)) {
    Fail "$Name is not installed at $localBin. The clean install did not produce a usable local toolchain."
  }

  & $localBin @Arguments
  if ($LASTEXITCODE -ne 0) {
    Fail "$Name failed with exit code $LASTEXITCODE."
  }
}

function Invoke-NodeScript {
  param(
    [string]$Label,
    [string]$Script
  )

  Invoke-Checked $Label {
    & node.exe -e $Script
  }
}

function Get-ProcessAncestorIds {
  param([int]$ProcessId)

  $ancestors = New-Object System.Collections.Generic.HashSet[int]
  $current = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
  while ($current -and $current.ParentProcessId -and -not $ancestors.Contains([int]$current.ParentProcessId)) {
    [void]$ancestors.Add([int]$current.ParentProcessId)
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($current.ParentProcessId)" -ErrorAction SilentlyContinue
  }

  return $ancestors
}

function Test-ContainsPath {
  param(
    [AllowNull()][string]$Value,
    [string]$Path
  )

  if (-not $Value) { return $false }
  return $Value.IndexOf($Path, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
}

function Get-ProcessToolHint {
  param($Process)

  $text = "$($Process.Name) $($Process.ExecutablePath) $($Process.CommandLine)"
  if ($text -match "start-production\.js|dist[\\/](src[\\/])?server\.js") { return "API production server" }
  if ($text -match "vite") { return "Vite" }
  if ($text -match "tsx") { return "tsx" }
  if ($text -match "esbuild") { return "esbuild" }
  if ($text -match "lightningcss") { return "lightningcss" }
  if ($text -match "better-sqlite3|better_sqlite3") { return "better-sqlite3" }
  if ($text -match "npm|npx") { return "npm" }
  if ($text -match "node") { return "Node" }
  return "repository process"
}

function Get-ConfiguredApiPorts {
  $ports = New-Object System.Collections.Generic.HashSet[int]
  [void]$ports.Add(4000)

  if ($env:PORT -and $env:PORT -match "^\d+$") {
    [void]$ports.Add([int]$env:PORT)
  }

  return ,$ports
}

function Get-ListeningProcessIds {
  param([System.Collections.Generic.HashSet[int]]$Ports)

  $ids = New-Object System.Collections.Generic.HashSet[int]
  if (-not (Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue)) {
    return ,$ids
  }

  foreach ($port in $Ports) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
      ForEach-Object {
        if ($_.OwningProcess) {
          [void]$ids.Add([int]$_.OwningProcess)
        }
      }
  }

  return ,$ids
}

function Get-DescendantProcessIds {
  param([int[]]$RootProcessIds)

  $descendants = New-Object System.Collections.Generic.HashSet[int]
  if ($RootProcessIds.Count -eq 0) {
    return ,$descendants
  }

  $allProcesses = @(Get-CimInstance Win32_Process)
  $frontier = New-Object System.Collections.Generic.Queue[int]
  foreach ($processId in $RootProcessIds) {
    $frontier.Enqueue([int]$processId)
  }

  while ($frontier.Count -gt 0) {
    $parentId = $frontier.Dequeue()
    foreach ($child in ($allProcesses | Where-Object { $_.ParentProcessId -eq $parentId })) {
      if (-not $descendants.Contains([int]$child.ProcessId)) {
        [void]$descendants.Add([int]$child.ProcessId)
        $frontier.Enqueue([int]$child.ProcessId)
      }
    }
  }

  return ,$descendants
}

function Select-ProcessSummary {
  param($Process)

  $Process |
    Select-Object ProcessId, Name, ExecutablePath, CommandLine, @{Name = "Tool"; Expression = { Get-ProcessToolHint $_ }}
}

function Get-RepoProcesses {
  param([string]$RepoRoot)

  $candidateNames = @(
    "node.exe",
    "npm.exe",
    "npm.cmd",
    "npx.exe",
    "npx.cmd",
    "cmd.exe",
    "powershell.exe",
    "pwsh.exe",
    "tsx.exe",
    "vite.exe",
    "esbuild.exe",
    "lightningcss.exe",
    "better-sqlite3.exe"
  )
  $toolTokens = @(
    "node",
    "npm",
    "npx",
    "vite",
    "tsx",
    "esbuild",
    "lightningcss",
    "better-sqlite3",
    "better_sqlite3"
  )

  $apiPorts = Get-ConfiguredApiPorts
  $listeningProcessIds = Get-ListeningProcessIds -Ports $apiPorts
  $allProcesses = @(Get-CimInstance Win32_Process)
  $directMatches = @($allProcesses |
    Where-Object {
      $name = $_.Name
      $commandLine = $_.CommandLine
      $executablePath = $_.ExecutablePath
      $processText = "$name $executablePath $commandLine"
      $isCandidate = ($candidateNames -contains $name) -or ($toolTokens | Where-Object { $processText -match [regex]::Escape($_) })
      if (-not $isCandidate) { return $false }
      (Test-ContainsPath -Value $commandLine -Path $RepoRoot) -or (Test-ContainsPath -Value $executablePath -Path $RepoRoot)
    })

  $directIds = @($directMatches | ForEach-Object { [int]$_.ProcessId })
  $descendantIds = Get-DescendantProcessIds -RootProcessIds $directIds

  $relativeProductionServerMatches = @($allProcesses | Where-Object {
      $text = "$($_.Name) $($_.CommandLine)"
      ($_.Name -eq "node.exe") -and
      ($text -match "start-production\.js|dist[\\/](src[\\/])?server\.js") -and
      $listeningProcessIds.Contains([int]$_.ProcessId)
    })

  $matchedIds = New-Object System.Collections.Generic.HashSet[int]
  foreach ($process in $directMatches) {
    [void]$matchedIds.Add([int]$process.ProcessId)
  }
  foreach ($processId in $descendantIds) {
    [void]$matchedIds.Add([int]$processId)
  }
  foreach ($process in $relativeProductionServerMatches) {
    [void]$matchedIds.Add([int]$process.ProcessId)
  }

  $allProcesses |
    Where-Object { $matchedIds.Contains([int]$_.ProcessId) } |
    Sort-Object ProcessId |
    ForEach-Object { Select-ProcessSummary -Process $_ }
}

function Clear-ReadOnlyAttributes {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return }

  Get-ChildItem -LiteralPath $Path -Recurse -Force -ErrorAction SilentlyContinue |
    ForEach-Object {
      try {
        if ($_.Attributes -band [IO.FileAttributes]::ReadOnly) {
          $_.Attributes = $_.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly)
        }
      } catch {
        Write-Warning "Could not clear read-only attribute on $($_.FullName): $($_.Exception.Message)"
      }
    }
}

function Get-LockedPaths {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) { return @() }

  $locked = New-Object System.Collections.Generic.List[string]

  $priorityPatterns = @(
    "lightningcss*.node",
    "better_sqlite3.node",
    "esbuild.exe"
  )

  foreach ($pattern in $priorityPatterns) {
    Get-ChildItem -LiteralPath $Path -Recurse -Force -File -Filter $pattern -ErrorAction SilentlyContinue |
      ForEach-Object {
        try {
          $stream = [System.IO.File]::Open($_.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
          $stream.Close()
        } catch {
          if (-not $locked.Contains($_.FullName)) {
            $locked.Add($_.FullName)
          }
        }
      }
  }

  Get-ChildItem -LiteralPath $Path -Recurse -Force -File -ErrorAction SilentlyContinue |
    ForEach-Object {
      try {
        $stream = [System.IO.File]::Open($_.FullName, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
        $stream.Close()
      } catch {
        if (-not $locked.Contains($_.FullName)) {
          $locked.Add($_.FullName)
        }
      }
    }

  return @($locked.ToArray() | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -First 50)
}

function Get-LikelyLockingProcesses {
  param(
    [string]$LockedPath,
    [string]$RepoRoot,
    [bool]$InsideOneDrive
  )

  $packageHint = ""
  if ($LockedPath -match "lightningcss") { $packageHint = "lightningcss" }
  elseif ($LockedPath -match "better[_-]sqlite3") { $packageHint = "better-sqlite3|better_sqlite3" }
  elseif ($LockedPath -match "esbuild") { $packageHint = "esbuild" }

  $repoProcesses = @(Get-RepoProcesses -RepoRoot $RepoRoot)
  $matches = @($repoProcesses | Where-Object {
      $text = "$($_.Name) $($_.ExecutablePath) $($_.CommandLine)"
      (Test-ContainsPath -Value $text -Path $LockedPath) -or
      ($packageHint -and $text -match $packageHint) -or
      (Test-ContainsPath -Value $text -Path $RepoRoot)
    })

  if ($matches.Count -gt 0) {
    return $matches
  }

  if ($InsideOneDrive) {
    $oneDriveProcesses = @(Get-CimInstance Win32_Process |
        Where-Object { $_.Name -like "OneDrive*" -or $_.ExecutablePath -match "\\OneDrive\\" } |
        Sort-Object ProcessId |
        Select-Object ProcessId, Name, ExecutablePath, CommandLine, @{Name = "Tool"; Expression = { "OneDrive sync" } })
    if ($oneDriveProcesses.Count -gt 0) {
      return $oneDriveProcesses
    }
  }

  return @()
}

function Get-PathsFromRemovalError {
  param(
    [string]$NodeModulesPath,
    [AllowNull()][string]$RemovalError
  )

  if (-not $RemovalError) { return @() }

  $leafMatches = [regex]::Matches($RemovalError, "'([^']+)'")
  if ($leafMatches.Count -eq 0) { return @() }

  $paths = New-Object System.Collections.Generic.List[string]
  foreach ($match in $leafMatches) {
    $leaf = $match.Groups[1].Value
    if ([string]::IsNullOrWhiteSpace($leaf)) { continue }

    if ([System.IO.Path]::IsPathRooted($leaf) -and (Test-Path -LiteralPath $leaf)) {
      $paths.Add((Resolve-Path -LiteralPath $leaf).Path)
      continue
    }

    Get-ChildItem -LiteralPath $NodeModulesPath -Recurse -Force -File -Filter $leaf -ErrorAction SilentlyContinue |
      ForEach-Object {
        if (-not $paths.Contains($_.FullName)) {
          $paths.Add($_.FullName)
        }
      }
  }

  return @($paths.ToArray() | Select-Object -First 50)
}

function Remove-NodeModulesWithRetry {
  param(
    [string]$NodeModulesPath,
    [bool]$InsideOneDrive
  )

  if (-not (Test-Path -LiteralPath $NodeModulesPath)) {
    Write-Host "node_modules is already absent."
    return
  }

  Clear-ReadOnlyAttributes -Path $NodeModulesPath

  $maxAttempts = 8
  $baseDelayMilliseconds = 750
  $lastRemovalError = $null
  for ($attempt = 1; $attempt -le $maxAttempts; $attempt++) {
    Write-Host "Removing node_modules, attempt $attempt of $maxAttempts..."
    try {
      Remove-Item -LiteralPath $NodeModulesPath -Recurse -Force -ErrorAction Stop
    } catch {
      $lastRemovalError = $_.Exception.Message
      Write-Warning "Removal attempt $attempt failed: $($_.Exception.Message)"
    }

    if (-not (Test-Path -LiteralPath $NodeModulesPath)) {
      Write-Host "node_modules removed."
      return
    }

    $delayMilliseconds = $baseDelayMilliseconds * $attempt
    Write-Host "Waiting $delayMilliseconds ms before retry..."
    Start-Sleep -Milliseconds $delayMilliseconds
    Clear-ReadOnlyAttributes -Path $NodeModulesPath
  }

  $lockedPaths = @(Get-LockedPaths -Path $NodeModulesPath)
  if ($lockedPaths.Count -eq 0) {
    $lockedPaths = @(Get-PathsFromRemovalError -NodeModulesPath $NodeModulesPath -RemovalError $lastRemovalError)
  }
  Write-Host ""
  Write-Host "node_modules could not be removed." -ForegroundColor Red
  if ($lastRemovalError) {
    Write-Host "Last removal error: $lastRemovalError" -ForegroundColor Yellow
  }
  if ($lockedPaths.Count -gt 0) {
    Write-Host "Locked or undeletable paths:" -ForegroundColor Yellow
    foreach ($lockedPath in ($lockedPaths | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
      Write-Host "  $lockedPath"
      $likelyProcesses = @(Get-LikelyLockingProcesses -LockedPath $lockedPath -RepoRoot $repoRoot -InsideOneDrive $InsideOneDrive)
      if ($likelyProcesses.Count -gt 0) {
        Write-Host "    Likely locking process:"
        $likelyProcesses |
          Select-Object -First 5 ProcessId, Name, Tool, ExecutablePath, CommandLine |
          Format-Table -AutoSize -Wrap
      } else {
        Write-Host "    Likely locking process: not visible from PowerShell. Check OneDrive sync, VS Code/Codex terminals, and File Locksmith."
      }
    }
  } else {
    Write-Host "Remaining paths:" -ForegroundColor Yellow
    Get-ChildItem -LiteralPath $NodeModulesPath -Force -ErrorAction SilentlyContinue |
      Select-Object -First 20 -ExpandProperty FullName |
      ForEach-Object { Write-Host "  $_" }
  }

  Write-Host ""
  Write-Host "Close VS Code/Codex terminals that are running this repository, pause OneDrive sync, use PowerToys File Locksmith on the locked path above, or reboot Windows before retrying." -ForegroundColor Yellow
  Write-Host "Because this repository is inside OneDrive, sync activity is a likely source of EPERM locks. Pause OneDrive or copy the repository to C:\Development\IFTProductionHub before retrying." -ForegroundColor Yellow
  Fail "Could not safely remove node_modules."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$currentRoot = (Resolve-Path ".").Path
$packageJson = Join-Path $repoRoot "package.json"
$apiPackageJson = Join-Path $repoRoot "apps\api\package.json"

if ($currentRoot -ne $repoRoot) {
  Fail "Run this script from the repository root: $repoRoot"
}

if (-not (Test-Path -LiteralPath $packageJson) -or -not (Test-Path -LiteralPath $apiPackageJson)) {
  Fail "This script must be run from the IFTProductionHub repository root."
}

Set-Location -LiteralPath $repoRoot
Write-Step "Repository"
Write-Host $repoRoot

$oneDriveRoots = @($env:OneDrive, $env:OneDriveCommercial, $env:OneDriveConsumer) | Where-Object { $_ }
$insideOneDrive = ($repoRoot -match "\\OneDrive\\") -or ($oneDriveRoots | Where-Object { $repoRoot.StartsWith($_, [System.StringComparison]::OrdinalIgnoreCase) })
if ($insideOneDrive) {
  Write-Host ""
  Write-Host "WARNING: This repository is inside OneDrive." -ForegroundColor Yellow
  Write-Host "Native Node modules such as esbuild.exe and better_sqlite3.node are frequently locked by sync tools on Windows." -ForegroundColor Yellow
  Write-Host "For reliable development, copy the repo to a non-synchronized folder such as C:\Development\IFTProductionHub." -ForegroundColor Yellow
}

Write-Step "Stopping repository-owned Node/npm processes"
$currentPid = $PID
$ancestorPids = Get-ProcessAncestorIds -ProcessId $currentPid
$processes = @(Get-RepoProcesses -RepoRoot $repoRoot | Where-Object { $_.ProcessId -ne $currentPid -and -not $ancestorPids.Contains([int]$_.ProcessId) })
if ($processes.Count -eq 0) {
  Write-Host "No repository-owned Node/npm/Vite/tsx/esbuild/API server processes found."
} else {
  $processes |
    Select-Object ProcessId, Name, Tool, ExecutablePath, CommandLine |
    Format-Table -AutoSize -Wrap

  foreach ($process in $processes) {
    try {
      Write-Host "Stopping PID $($process.ProcessId) $($process.Name)..."
      Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
    } catch {
      Fail "Failed to stop PID $($process.ProcessId): $($_.Exception.Message)"
    }
  }
}

Write-Step "Removing node_modules"
$nodeModules = Join-Path $repoRoot "node_modules"
Remove-NodeModulesWithRetry -NodeModulesPath $nodeModules -InsideOneDrive ([bool]$insideOneDrive)

if (Test-Path -LiteralPath $nodeModules) {
  Fail "node_modules still exists after cleanup. npm ci will not run until it is fully removed."
}

Invoke-Checked "Installing dependencies with npm ci" {
  & npm.cmd ci
}

Invoke-Checked "Verifying tsx" {
  Invoke-LocalBin -Name "tsx" -Arguments @("--version")
}

Invoke-Checked "Verifying TypeScript compiler" {
  Invoke-LocalBin -Name "tsc" -Arguments @("--version")
}

Invoke-Checked "Verifying esbuild" {
  Invoke-LocalBin -Name "esbuild" -Arguments @("--version")
}

Invoke-NodeScript "Verifying lightningcss native module" "const { transform } = require('lightningcss'); const result = transform({ filename: 'verify.css', code: Buffer.from('.verify { color: #D96A22; }') }); if (!result || !result.code || result.code.length === 0) throw new Error('lightningcss transform returned no output'); console.log('lightningcss ok');"

Invoke-Checked "Verifying better-sqlite3 package" {
  $packagePath = Join-Path $repoRoot "node_modules\better-sqlite3\package.json"
  if (-not (Test-Path -LiteralPath $packagePath)) {
    Fail "better-sqlite3 is not installed at $packagePath."
  }
}

Invoke-NodeScript "Verifying better-sqlite3 in-memory database" "const Database = require('better-sqlite3'); const db = new Database(':memory:'); const row = db.prepare('select 1 as ok').get(); db.close(); if (!row || row.ok !== 1) throw new Error('unexpected better-sqlite3 query result'); console.log('better-sqlite3 ok');"

Invoke-Checked "Verifying dependency preflight" {
  & node.exe (Join-Path $repoRoot "scripts\preflight-dependencies.cjs")
}

Write-Step "Clean install complete"
Write-Host "Dependencies and native toolchain verified." -ForegroundColor Green
