import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const projectRoot = path.resolve(import.meta.dirname, "../../../..");
const updateScript = path.join(projectRoot, "scripts", "update-production-macos.sh");

function bashExecutable() {
  if (process.platform !== "win32") return "bash";
  const candidate = "C:\\Program Files\\Git\\bin\\bash.exe";
  return fs.existsSync(candidate) ? candidate : "bash";
}

function bashPath(value: string) {
  if (process.platform !== "win32") return value;
  return value.replace(/^([A-Za-z]):\\/, (_match, drive: string) => `/${drive.toLowerCase()}/`).replaceAll("\\", "/");
}

function runBash(command: string) {
  return spawnSync(bashExecutable(), ["-c", command], { encoding: "utf8" });
}

test("macOS ZIP updater has valid Bash syntax", () => {
  const result = spawnSync(bashExecutable(), ["-n", updateScript], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("updater validates supported release filenames including Finder duplicate suffixes", () => {
  const script = bashPath(updateScript);
  const result = runBash(`MWI_UPDATE_SOURCE_ONLY=1 source '${script}'; release_version_from_filename '/tmp/mwi-v1.0.4-macos.zip'; release_version_from_filename '/tmp/mwi-v1.0.4.zip'; release_version_from_filename '/tmp/mwi-v1.0.4 (1).zip'; ! release_version_from_filename '/tmp/mwi-v1.0.4-windows.zip'; ! release_version_from_filename '/tmp/release.zip'`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split("\n"), ["v1.0.4", "v1.0.4", "v1.0.4"]);
});

test("updater rejects missing inputs before any production operation", () => {
  const script = bashPath(updateScript);
  const missing = bashPath(path.join(os.tmpdir(), "definitely-missing-mwi-v1.0.4-macos.zip"));
  const result = runBash(`bash '${script}' '${missing}' '${missing}.sha'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Release ZIP is missing or unreadable/);
});

test("updater rejects a missing checksum independently of the ZIP", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-missing-checksum-"));
  const zipPath = path.join(root, "mwi-v1.0.4-macos.zip");
  fs.writeFileSync(zipPath, "release fixture");
  const result = runBash(`bash '${bashPath(updateScript)}' '${bashPath(zipPath)}' '${bashPath(path.join(root, "missing.txt"))}'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Checksum file is missing or unreadable/);
});

test("bad checksum fails before backup or extraction", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-bad-checksum-"));
  const zipPath = path.join(root, "mwi-v1.0.4-macos.zip");
  const checksumPath = path.join(root, "SHA256SUMS.txt");
  fs.writeFileSync(zipPath, "not-a-release");
  fs.writeFileSync(checksumPath, `${"0".repeat(64)}  mwi-v1.0.4-macos.zip\n`);
  const result = runBash(`MWI_UPDATE_SOURCE_ONLY=1 source '${bashPath(updateScript)}'; shasum(){ shift 2; sha256sum "$1"; }; verify_release_checksum '${bashPath(zipPath)}' '${bashPath(checksumPath)}'`);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /pre-update production backup|startOrReload/i);
});

test("checksum verification accepts the official filename entry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-good-checksum-"));
  const zipPath = path.join(root, "mwi-v1.0.4-macos.zip");
  const checksumPath = path.join(root, "SHA256SUMS.txt");
  fs.writeFileSync(zipPath, "verified release bytes");
  const checksum = crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
  fs.writeFileSync(checksumPath, `${checksum}  mwi-v1.0.4-macos.zip\n`);
  const result = runBash(`MWI_UPDATE_SOURCE_ONLY=1 source '${bashPath(updateScript)}'; shasum(){ shift 2; sha256sum "$1"; }; verify_release_checksum '${bashPath(zipPath)}' '${bashPath(checksumPath)}'`);
  assert.equal(result.status, 0, result.stderr);
});

test("ZIP traversal and absolute entries are rejected", () => {
  const script = bashPath(updateScript);
  for (const entry of ["../escape", "release/../../escape", "/absolute/path", "C:/absolute/path"]) {
    const encoded = Buffer.from(`${entry}\n`).toString("base64");
    const result = runBash(`MWI_UPDATE_SOURCE_ONLY=1 source '${script}'; unzip(){ if [[ "$1" == "-tq" ]]; then return 0; fi; printf '%s' '${encoded}' | base64 --decode; }; ! validate_zip_entries ignored.zip`);
    assert.equal(result.status, 0, `${entry}: ${result.stderr}`);
  }
});

test("atomic current switch keeps a valid versioned release target", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-release-switch-"));
  fs.mkdirSync(path.join(root, "releases", "v1.0.3"), { recursive: true });
  fs.mkdirSync(path.join(root, "releases", "v1.0.4"), { recursive: true });
  const script = bashPath(updateScript);
  const bashRoot = bashPath(root);
  const result = runBash(`MWI_UPDATE_SOURCE_ONLY=1 source '${script}'; mwi_atomic_switch '${bashRoot}' '${bashRoot}/releases/v1.0.3'; mwi_atomic_switch '${bashRoot}' '${bashRoot}/releases/v1.0.4'; readlink '${bashRoot}/current'`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "releases/v1.0.4");
});

test("updater stages all fallible work before switching current", () => {
  const source = fs.readFileSync(updateScript, "utf8");
  const ordered = [
    "verify_release_checksum",
    "validate_zip_entries",
    "preflight_release_contents",
    "update_version_status",
    "extract_verified_release",
    "npm ci",
    "npm run build",
    "npm run check:production",
    'probe_production_entrypoint "$staged_release"',
    "stop_launchd_service",
    "wait_for_port_free",
    "create_pre_update_backup",
    "npm run db:migrate",
    'mwi_atomic_switch "$install_root" "$target_release"',
    'install_launchd_service "$target_release"',
    "wait_for_update_health"
  ];
  let previous = -1;
  for (const marker of ordered) {
    const position = source.indexOf(marker, previous + 1);
    assert.ok(position > previous, `${marker} must appear after the prior update phase`);
    previous = position;
  }
  assert.doesNotMatch(source, /git (?:clone|fetch|switch|status|rev-parse)/);
  assert.match(source, /mwi_remove_nonactive_release "\$install_root" "\$target_release"/);
  assert.match(source, /Refusing to replace an active or unsafe release directory/);
  assert.doesNotMatch(source, /Ctrl\+C|pkill|killall|PM2|pm2/);
  assert.match(source, /MWI_ENV_FILE="\$stable_env" run_npm run db:migrate/);
  assert.match(source, /mwi_link_release_env "\$staged_release" "\$stable_env"/);
  assert.match(source, /sudo bash "\$release_root\/scripts\/install-launchd\.sh"/);
});

test("updater reuses explicit Node and npm runtimes without requiring PM2", () => {
  const source = fs.readFileSync(updateScript, "utf8");
  assert.match(source, /NODE_RUNTIME="\$\(mwi_default_node_runtime\)"/);
  assert.match(source, /NPM_RUNTIME="\$\(mwi_default_npm_runtime\)"/);
  assert.match(source, /PATH="\$\(dirname "\$NODE_RUNTIME"\):\$\{PATH:-\/usr\/bin:\/bin:\/usr\/sbin:\/sbin\}" "\$NODE_RUNTIME" "\$NPM_RUNTIME"/);
  assert.match(source, /probe_production_entrypoint "\$staged_release"/);
  assert.doesNotMatch(source, /command -v (?:node|npm|pm2)/);
  assert.doesNotMatch(source, /PM2|pm2/);
  assert.match(source, /Application: HEALTHY/);
});
