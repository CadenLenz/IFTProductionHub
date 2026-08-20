#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");

const FAILURE_MESSAGE =
  "Dependencies are missing or incomplete. Run npm ci before continuing.";

function fail() {
  console.error(FAILURE_MESSAGE);
  process.exit(1);
}

function exists(filePath) {
  try {
    return fs.existsSync(filePath);
  } catch {
    return false;
  }
}

function findRepoRoot(startDirectory) {
  let current = startDirectory;
  while (true) {
    const packageJsonPath = path.join(current, "package.json");
    if (exists(packageJsonPath)) {
      try {
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
        if (packageJson.name === "manufacturing-work-instructions") {
          return current;
        }
      } catch {
        fail();
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      fail();
    }
    current = parent;
  }
}

function hasLocalExecutable(repoRoot, name) {
  const binDir = path.join(repoRoot, "node_modules", ".bin");
  const candidates =
    process.platform === "win32"
      ? [`${name}.cmd`, `${name}.ps1`, name]
      : [name];

  return candidates.some((candidate) => exists(path.join(binDir, candidate)));
}

function hasPackage(repoRoot, packagePath) {
  return exists(path.join(repoRoot, "node_modules", ...packagePath.split("/"), "package.json"));
}

const repoRoot = findRepoRoot(process.cwd());
const nodeModules = path.join(repoRoot, "node_modules");

if (!exists(nodeModules)) {
  fail();
}

for (const executable of ["tsx", "tsc"]) {
  if (!hasLocalExecutable(repoRoot, executable)) {
    fail();
  }
}

if (!hasLocalExecutable(repoRoot, "esbuild")) {
  fail();
}

for (const packageName of ["better-sqlite3", "lightningcss"]) {
  if (!hasPackage(repoRoot, packageName)) {
    fail();
  }
}
