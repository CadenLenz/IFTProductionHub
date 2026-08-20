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
    Fail "$Name is not installed at $localBin. Run npm run install:clean:windows first."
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

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$currentRoot = (Resolve-Path ".").Path
$packageJsonPath = Join-Path $repoRoot "package.json"

if ($currentRoot -ne $repoRoot) {
  Fail "Run this script from the repository root: $repoRoot"
}

if (-not (Test-Path -LiteralPath $packageJsonPath)) {
  Fail "package.json was not found at $packageJsonPath."
}

Write-Step "Repository"
Write-Host $repoRoot

Write-Step "Dependency verification"
$nodeModules = Join-Path $repoRoot "node_modules"
if (-not (Test-Path -LiteralPath $nodeModules)) {
  Fail "node_modules is missing. Run npm run install:clean:windows first."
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
    Fail "better-sqlite3 is not installed at $packagePath. Run npm run install:clean:windows first."
  }
}

Invoke-NodeScript "Verifying better-sqlite3 in-memory database" "const Database = require('better-sqlite3'); const db = new Database(':memory:'); const row = db.prepare('select 1 as ok').get(); db.close(); if (!row || row.ok !== 1) throw new Error('unexpected better-sqlite3 query result'); console.log('better-sqlite3 ok');"

Invoke-Checked "Verifying dependency preflight" {
  & node.exe (Join-Path $repoRoot "scripts\preflight-dependencies.cjs")
}

Invoke-Checked "Running migrations" {
  & npm.cmd run migrate
}

Invoke-Checked "Building project" {
  & npm.cmd run build
}

Invoke-Checked "Checking production configuration" {
  & npm.cmd run check:production
}

$packageJson = Get-Content -Raw -LiteralPath $packageJsonPath | ConvertFrom-Json
$hasTestCommand = $packageJson.scripts.PSObject.Properties.Name -contains "test"
if ($hasTestCommand) {
  Invoke-Checked "Running tests" {
    & npm.cmd run test
  }
} else {
  Write-Step "Tests"
  Write-Host "No root test script found."
}

Write-Step "Verification complete"
Write-Host "Project toolchain, migrations, build, production check, and tests completed successfully." -ForegroundColor Green
