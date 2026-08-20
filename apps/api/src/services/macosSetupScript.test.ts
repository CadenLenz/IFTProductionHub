import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const projectRoot = path.resolve(import.meta.dirname, "../../../..");
const setupScript = path.join(projectRoot, "scripts", "setup-production-macos.sh");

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

function runSecretSetup(envPath: string, prefix = "") {
  const script = bashPath(setupScript);
  return runBash(`${prefix} MWI_SETUP_SOURCE_ONLY=1 source '${script}'; ensure_session_secret '${bashPath(envPath)}'`);
}

function runConfig(mode: "bootstrap" | "application", envPath: string) {
  return spawnSync(process.execPath, [path.join(projectRoot, "scripts", "resolve-production-setup-config.mjs"), mode, envPath], { encoding: "utf8" });
}

function runDataRepair(releaseRoot: string, envPath: string, configured: string, installRoot: string, safeDefault: string) {
  const script = bashPath(setupScript);
  return runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; source_root='${bashPath(releaseRoot)}'; REPAIRED_DATA_DIR=''; repair_data_dir '${bashPath(envPath)}' '${bashPath(configured)}' '${bashPath(installRoot)}' '${bashPath(safeDefault)}'; printf '\nRESULT=%s\n' "$REPAIRED_DATA_DIR"`);
}

function readSessionAssignments(envPath: string) {
  return fs.readFileSync(envPath, "utf8").split(/\r?\n/).filter((line) => /^\s*(?:export\s+)?SESSION_SECRET\s*=/.test(line));
}

function createMinimalReleaseSource(root: string, version = "9.8.7") {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ version }),
    "package-lock.json": "{}\n",
    "ecosystem.config.cjs": "module.exports = {};\n",
    "apps/api/package.json": "{}\n",
    "apps/api/tsconfig.json": "{}\n",
    "apps/api/src/server.ts": "export {};\n",
    "apps/web/index.html": "<main></main>\n",
    "apps/web/package.json": "{}\n",
    "apps/web/tsconfig.json": "{}\n",
    "apps/web/vite.config.ts": "export default {};\n",
    "apps/web/src/load/browserLifecycleProbe.ts": "export {};\n",
    "scripts/setup-production-macos.sh": "#!/usr/bin/env bash\n",
    "scripts/update-production-macos.sh": "#!/usr/bin/env bash\n",
    "scripts/install-launchd.sh": "#!/usr/bin/env bash\n",
    "scripts/resolve-production-setup-config.mjs": "export {};\n"
  };
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}

test("macOS setup script has valid Bash syntax", () => {
  const result = spawnSync(bashExecutable(), ["-n", setupScript], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("lockfile includes concrete macOS esbuild package records", () => {
  const lockfile = JSON.parse(fs.readFileSync(path.join(projectRoot, "package-lock.json"), "utf8"));
  assert.equal(lockfile.packages["node_modules/@esbuild/darwin-arm64"]?.version, "0.28.1");
  assert.equal(lockfile.packages["node_modules/@esbuild/darwin-x64"]?.version, "0.28.1");
});

test("macOS setup decisions cover supported architectures and dependency states", () => {
  const script = bashPath(setupScript);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; printf '%s\\n' "$(platform_node_arch Darwin arm64)" "$(platform_node_arch Darwin x86_64)" "$(node_install_action '')" "$(node_install_action 23)" "$(node_install_action 24)" "$(pm2_install_action '')" "$(pm2_install_action 7.0.2)" "$(pm2_install_action 7.0.3)"`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ["arm64", "x64", "install", "install", "keep", "install", "install", "keep"]);
});

test("macOS setup rejects a missing release-root env with a precise recovery message", () => {
  const script = bashPath(setupScript);
  const missingRoot = bashPath(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-missing-env-")));
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; discover_setup_env '${missingRoot}'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing \.env\. Place your configured environment file in:/);
});

test("macOS setup recognizes every supported Finder env filename", () => {
  const script = bashPath(setupScript);
  for (const name of [".env", "env", ".env.txt", "env.txt"]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi env discovery "));
    fs.writeFileSync(path.join(root, name), "PORT=3000\n");
    const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; discover_setup_env '${bashPath(root)}'`);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(fs.readFileSync(path.join(root, ".env"), "utf8"), "PORT=3000\n");
    if (name !== ".env") assert.equal(fs.existsSync(path.join(root, name)), false);
  }
});

test("canonical .env wins and ambiguous alternate names are rejected", () => {
  const script = bashPath(setupScript);
  const canonicalRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-canonical-env-"));
  fs.writeFileSync(path.join(canonicalRoot, ".env"), "PORT=3000\n");
  fs.writeFileSync(path.join(canonicalRoot, "env.txt"), "PORT=9999\n");
  const canonical = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; discover_setup_env '${bashPath(canonicalRoot)}'`);
  assert.equal(canonical.status, 0, canonical.stderr);
  assert.equal(fs.readFileSync(path.join(canonicalRoot, ".env"), "utf8"), "PORT=3000\n");
  assert.equal(fs.existsSync(path.join(canonicalRoot, "env.txt")), true);

  const ambiguousRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-ambiguous-env-"));
  fs.writeFileSync(path.join(ambiguousRoot, "env"), "PORT=3000\n");
  fs.writeFileSync(path.join(ambiguousRoot, ".env.txt"), "PORT=3000\n");
  const ambiguous = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; discover_setup_env '${bashPath(ambiguousRoot)}'`);
  assert.notEqual(ambiguous.status, 0);
  assert.match(ambiguous.stderr, /Ambiguous environment files.*env \.env\.txt/);
});

test("fresh setup selects and adopts the extracted env when no persistent env exists", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-fresh-env-selection-"));
  const releaseRoot = path.join(root, "release");
  const installRoot = path.join(root, "install");
  const releaseEnv = path.join(releaseRoot, ".env");
  const stableEnv = path.join(installRoot, ".env");
  fs.mkdirSync(releaseRoot, { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(releaseEnv, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`PORT=4321\r\nSESSION_SECRET=${"a".repeat(128)}\r\n`)]));
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; SELECTED_ENV=''; select_authoritative_setup_env '${bashPath(releaseEnv)}' '${bashPath(installRoot)}'; ADOPTED_ENV=''; adopt_persistent_env "$SELECTED_ENV" '${bashPath(stableEnv)}'; printf 'SELECTED=%s\n' "$ADOPTED_ENV"`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(releaseEnv), false);
  assert.equal(fs.existsSync(stableEnv), true);
  assert.equal(fs.readFileSync(stableEnv, "utf8").includes("\r"), false);
  assert.equal(fs.readFileSync(stableEnv, "utf8").startsWith("\uFEFF"), false);
});

test("existing setup selects persistent env without requiring an extracted env", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-existing-install-"));
  const fakeHome = path.join(root, "home");
  const releaseRoot = path.join(fakeHome, "Downloads", "mwi-v1.0.10");
  const installRoot = path.join(fakeHome, "Applications", "Manufacturing Work Instructions");
  const stableEnv = path.join(installRoot, ".env");
  const original = `PORT=4321\nSESSION_SECRET=${"b".repeat(128)}\n`;
  fs.mkdirSync(releaseRoot, { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(stableEnv, original);
  const result = runBash(`set -e; HOME='${bashPath(fakeHome)}'; export HOME; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; install_root="$(mwi_default_install_root)"; stable_env="$install_root/.env"; DISCOVERED_ENV=''; if [[ -f "$stable_env" ]]; then discover_setup_env '${bashPath(releaseRoot)}' false; else discover_setup_env '${bashPath(releaseRoot)}' true; fi; SELECTED_ENV=''; select_authoritative_setup_env "$DISCOVERED_ENV" "$install_root"; ensure_session_secret "$SELECTED_ENV"; printf 'SELECTED=%s\n' "$SELECTED_ENV"`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Using the persistent production \.env/);
  assert.equal(fs.readFileSync(stableEnv, "utf8"), original);
});

test("existing setup leaves an identical extracted env untouched and keeps the persistent copy", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-identical-env-selection-"));
  const releaseEnv = path.join(root, "release", ".env");
  const installRoot = path.join(root, "install");
  const stableEnv = path.join(installRoot, ".env");
  const contents = `PORT=4321\nSESSION_SECRET=${"c".repeat(128)}\n`;
  fs.mkdirSync(path.dirname(releaseEnv), { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(releaseEnv, contents);
  fs.writeFileSync(stableEnv, contents);
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; SELECTED_ENV=''; select_authoritative_setup_env '${bashPath(releaseEnv)}' '${bashPath(installRoot)}'; printf 'SELECTED=%s\n' "$SELECTED_ENV"`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(releaseEnv, "utf8"), contents);
  assert.equal(fs.readFileSync(stableEnv, "utf8"), contents);
});

test("existing setup ignores a different extracted env and continues with persistent configuration", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-different-env-selection-"));
  const releaseEnv = path.join(root, "release", ".env");
  const installRoot = path.join(root, "install");
  const stableEnv = path.join(installRoot, ".env");
  fs.mkdirSync(path.dirname(releaseEnv), { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(releaseEnv, "PORT=4321\n");
  fs.writeFileSync(stableEnv, "PORT=3000\n");
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; SELECTED_ENV=''; select_authoritative_setup_env '${bashPath(releaseEnv)}' '${bashPath(installRoot)}'; printf 'SELECTED=%s\nPORT=%s\n' "$SELECTED_ENV" "$(sed -n 's/^PORT=//p' "$SELECTED_ENV")"`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Ignoring the extracted release \.env/);
  assert.match(result.stdout, /SELECTED=.*install\/\.env/);
  assert.match(result.stdout, /PORT=3000/);
  assert.equal(fs.readFileSync(releaseEnv, "utf8"), "PORT=4321\n");
  assert.equal(fs.readFileSync(stableEnv, "utf8"), "PORT=3000\n");
});

test("setup atomically removes a UTF-8 BOM and converts CRLF without changing dotenv meaning", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi env normalization "));
  const envPath = path.join(root, ".env");
  const body = '# comment\r\nMWI_INSTALL_ROOT="/Applications/MWI Release"\r\nMWI_DATA_DIR="/Users/operator/Library/Application Support/MWI data"\r\nPUBLIC_BASE_URL=https://example.com/path?one=1&two=2\r\nPORT=4321\r\n';
  fs.writeFileSync(envPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(body)]));
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; normalize_setup_env '${bashPath(envPath)}'`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Converted \.env from Windows CRLF/);
  assert.match(result.stdout, /Removed UTF-8 BOM/);
  const contents = fs.readFileSync(envPath, "utf8");
  assert.equal(contents.startsWith("\uFEFF"), false);
  assert.equal(contents.includes("\r"), false);
  const bootstrap = runConfig("bootstrap", envPath);
  const application = runConfig("application", envPath);
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  assert.equal(application.status, 0, application.stderr);
  assert.deepEqual(JSON.parse(bootstrap.stdout), JSON.parse(application.stdout));
});

test("CRLF-only and already-normalized env files return success under set -e", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-normalization-success-"));
  const crlfPath = path.join(root, "crlf.env");
  const cleanPath = path.join(root, "clean.env");
  fs.writeFileSync(crlfPath, "PORT=4321\r\nSESSION_SECRET=abcdefghijklmnopqrstuvwxyz123456\r\n");
  fs.writeFileSync(cleanPath, "PORT=4321\nSESSION_SECRET=abcdefghijklmnopqrstuvwxyz123456\n");
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; normalize_setup_env '${bashPath(crlfPath)}'; normalize_setup_env '${bashPath(cleanPath)}'; echo CONTINUED`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Converted \.env from Windows CRLF/);
  assert.match(result.stdout, /CONTINUED/);
  assert.equal(fs.readFileSync(crlfPath, "utf8").includes("\r"), false);
});

test("macOS setup directory preparation is idempotent and never changes the stable env", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-idempotent-setup-"));
  const installRoot = path.join(root, "install");
  fs.mkdirSync(installRoot);
  const envPath = path.join(installRoot, ".env");
  const original = "SESSION_SECRET=do-not-change-this-value\n";
  fs.writeFileSync(envPath, original);
  const bashRoot = bashPath(root);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; source_root='${bashRoot}'; mwi_create_persistent_directories '${bashRoot}/data' '${bashRoot}/data/logs'; mwi_create_persistent_directories '${bashRoot}/data' '${bashRoot}/data/logs'`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(envPath, "utf8"), original);
  for (const relative of ["published/qc", "acknowledgement-documents/original", "acknowledgement-documents/signed", "signed-acknowledgements", "pending-deletes", "backups", "logs"]) {
    assert.ok(fs.statSync(path.join(root, "data", relative)).isDirectory(), `${relative} should exist after both runs`);
  }
});

test("missing, relative, and empty install-local data paths are corrected to the safe default", () => {
  for (const configuredKind of ["missing", "relative", "inside"] as const) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi data repair "));
    const releaseRoot = path.join(root, "release");
    const installRoot = path.join(root, "Application Install");
    const safeDefault = path.join(root, "Library", "Application Support", "Manufacturing Work Instructions", "data");
    fs.mkdirSync(releaseRoot, { recursive: true });
    fs.mkdirSync(installRoot, { recursive: true });
    const configured = configuredKind === "missing" ? "" : configuredKind === "relative" ? "./data" : path.join(installRoot, "data");
    if (configuredKind === "inside") fs.mkdirSync(configured, { recursive: true });
    const envPath = path.join(releaseRoot, ".env");
    fs.writeFileSync(envPath, configured ? `MWI_DATA_DIR="${configured}"\nPORT=3000\n` : "PORT=3000\n");
    const result = runDataRepair(releaseRoot, envPath, configured, installRoot, safeDefault);
    assert.equal(result.status, 0, `${configuredKind}: ${result.stderr}`);
    assert.match(result.stdout, new RegExp(`RESULT=${bashPath(safeDefault).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(fs.readFileSync(envPath, "utf8"), /MWI_DATA_DIR=".*Manufacturing Work Instructions\/data"/);
  }
});

test("a valid absolute external data path is preserved", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-valid-data-"));
  const releaseRoot = path.join(root, "release");
  const installRoot = path.join(root, "install");
  const dataRoot = path.join(root, "persistent data");
  const safeDefault = path.join(root, "default data");
  fs.mkdirSync(releaseRoot, { recursive: true });
  const envPath = path.join(releaseRoot, ".env");
  const original = `MWI_DATA_DIR="${dataRoot}"\nPORT=3000\n`;
  fs.writeFileSync(envPath, original);
  const result = runDataRepair(releaseRoot, envPath, dataRoot, installRoot, safeDefault);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(envPath, "utf8"), original);
});

test("fresh setup refuses every legacy and current default data shape instead of reusing laptop test state", () => {
  const fixtures = [
    ["historical.sqlite", "SQLite format 3\0state"],
    ["mwis/assembly.pdf", "old MWI"],
    ["qc-documents/checklist.pdf", "old QC file"],
    ["acknowledgements/signed.pdf", "old acknowledgement"],
    ["signed-artifacts/signature.pdf", "old signed artifact"],
    ["published/instruction.pdf", "old publication"]
  ] as const;
  for (const [relative, contents] of fixtures) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-stale-default-stop-"));
    const releaseRoot = path.join(root, "release");
    const installRoot = path.join(root, "install");
    const safeDefault = path.join(root, "default data");
    const statePath = path.join(safeDefault, relative);
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.mkdirSync(releaseRoot, { recursive: true });
    fs.writeFileSync(statePath, contents);
    const envPath = path.join(releaseRoot, ".env");
    fs.writeFileSync(envPath, "PORT=3000\n");

    const result = runDataRepair(releaseRoot, envPath, "", installRoot, safeDefault);

    assert.notEqual(result.status, 0, relative);
    assert.match(result.stderr, /Fresh setup found existing users, documents, or timing data/);
    assert.equal(fs.readFileSync(statePath, "utf8"), contents);
    assert.doesNotMatch(fs.readFileSync(envPath, "utf8"), /MWI_DATA_DIR=/);
  }
});

test("install-local production data stops setup instead of being moved", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-production-data-stop-"));
  const releaseRoot = path.join(root, "release");
  const installRoot = path.join(root, "install");
  const dataRoot = path.join(installRoot, "data");
  const safeDefault = path.join(root, "persistent data");
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(releaseRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, "work_instructions.sqlite"), "production-state");
  const envPath = path.join(releaseRoot, ".env");
  fs.writeFileSync(envPath, `MWI_DATA_DIR="${dataRoot}"\n`);
  const result = runDataRepair(releaseRoot, envPath, dataRoot, installRoot, safeDefault);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /contains production data.*will not move it automatically/);
  assert.equal(fs.readFileSync(path.join(dataRoot, "work_instructions.sqlite"), "utf8"), "production-state");
});

test("existing session secret remains byte-for-byte unchanged", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-existing-session-secret-"));
  const envPath = path.join(root, ".env");
  const original = "# production\nSESSION_SECRET=existing-session-secret-value-that-must-not-change\nPORT=3000\n";
  fs.writeFileSync(envPath, original, { mode: 0o600 });

  const result = runSecretSetup(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "[config] Session secret already configured.");
  assert.equal(fs.readFileSync(envPath, "utf8"), original);
});

test("missing session secret is generated in the persistent env without changing unrelated values", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-missing-session-secret-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "# keep this comment\nPORT=4321\nOWNER_EMAIL=owner@example.com\n", { mode: 0o600 });

  const result = runSecretSetup(envPath);
  const contents = fs.readFileSync(envPath, "utf8");
  const assignments = readSessionAssignments(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "[config] Generated new production session secret.");
  assert.equal(assignments.length, 1);
  assert.match(assignments[0] ?? "", /^SESSION_SECRET=[0-9a-f]{128}$/);
  assert.match(contents, /# keep this comment\nPORT=4321\nOWNER_EMAIL=owner@example\.com/);
});

test("blank and whitespace-only session assignments are replaced", () => {
  for (const assignment of ["SESSION_SECRET=", "SESSION_SECRET=   # intentionally blank", "SESSION_SECRET=\"   \""]) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-blank-session-secret-"));
    const envPath = path.join(root, ".env");
    fs.writeFileSync(envPath, `${assignment}\nPORT=3000\n`, { mode: 0o600 });

    const result = runSecretSetup(envPath);
    const assignments = readSessionAssignments(envPath);

    assert.equal(result.status, 0, `${assignment}: ${result.stderr}`);
    assert.equal(assignments.length, 1);
    assert.match(assignments[0] ?? "", /^SESSION_SECRET=[0-9a-f]{128}$/);
  }
});

test("session secret shorter than 32 characters is replaced", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-short-session-secret-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=too-short\nPORT=3000\n", { mode: 0o600 });

  const result = runSecretSetup(envPath);
  const assignments = readSessionAssignments(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "[config] Generated new production session secret.");
  assert.equal(assignments.length, 1);
  assert.match(assignments[0] ?? "", /^SESSION_SECRET=[0-9a-f]{128}$/);
});

test("session secret generation is idempotent across a second setup run", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-idempotent-session-secret-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=\n", { mode: 0o600 });

  const first = runSecretSetup(envPath);
  const generated = fs.readFileSync(envPath, "utf8");
  const second = runSecretSetup(envPath);

  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.stdout.trim(), "[config] Session secret already configured.");
  assert.equal(fs.readFileSync(envPath, "utf8"), generated);
});

test("persistent env adoption receives one generated secret and preserves it on rerun", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi persistent adoption "));
  const downloads = path.join(root, "Downloads", "mwi-v1.0.7");
  const installRoot = path.join(root, "Applications", "Manufacturing Work Instructions");
  const sourceEnv = path.join(downloads, ".env");
  const stableEnv = path.join(installRoot, ".env");
  fs.mkdirSync(downloads, { recursive: true });
  fs.mkdirSync(installRoot, { recursive: true });
  fs.writeFileSync(sourceEnv, "PORT=4321\r\nSESSION_SECRET=\r\n");
  const first = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; normalize_setup_env '${bashPath(sourceEnv)}'; ensure_session_secret '${bashPath(sourceEnv)}'; ADOPTED_ENV=''; adopt_persistent_env '${bashPath(sourceEnv)}' '${bashPath(stableEnv)}'; set_port_assignment "$ADOPTED_ENV" 4321`);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.existsSync(sourceEnv), false);
  const generated = fs.readFileSync(stableEnv, "utf8");
  assert.equal(readSessionAssignments(stableEnv).length, 1);
  assert.match(readSessionAssignments(stableEnv)[0] ?? "", /^SESSION_SECRET=[0-9a-f]{128}$/);
  assert.match(generated, /^PORT=4321$/m);
  const second = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${script}'; ADOPTED_ENV=''; adopt_persistent_env '${bashPath(stableEnv)}' '${bashPath(stableEnv)}'`);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(stableEnv, "utf8"), generated);
});

test("duplicate session assignments are collapsed to one effective assignment", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-duplicate-session-secret-"));
  const envPath = path.join(root, ".env");
  const effective = "effective-valid-session-secret-value-1234567890";
  fs.writeFileSync(envPath, `SESSION_SECRET=old-value\nPORT=3000\nSESSION_SECRET=${effective}\n`, { mode: 0o600 });

  const result = runSecretSetup(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readSessionAssignments(envPath), [`SESSION_SECRET=${effective}`]);
  assert.match(fs.readFileSync(envPath, "utf8"), /PORT=3000/);
});

test("setup output never includes the generated secret", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-private-session-secret-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=\n", { mode: 0o600 });

  const result = runSecretSetup(envPath);
  const secret = (readSessionAssignments(envPath)[0] ?? "").split("=")[1] ?? "";

  assert.equal(result.status, 0, result.stderr);
  assert.equal(secret.length, 128);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(secret));
});

test("secure random fallback works when openssl generation fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-session-secret-fallback-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=\n", { mode: 0o600 });

  const result = runSecretSetup(envPath, "openssl(){ return 1; };");

  assert.equal(result.status, 0, result.stderr);
  assert.match(readSessionAssignments(envPath)[0] ?? "", /^SESSION_SECRET=[0-9a-f]{128}$/);
});

test("generated persistent env is not readable by group or other users", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-session-secret-mode-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=\n", { mode: 0o644 });

  const result = runSecretSetup(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(envPath).mode & 0o077, 0);
});

test("a more restrictive existing env mode is not loosened", { skip: process.platform === "win32" }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-session-secret-restrictive-mode-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, "SESSION_SECRET=existing-session-secret-value\n", { mode: 0o400 });

  const result = runSecretSetup(envPath);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.statSync(envPath).mode & 0o777, 0o400);
});

test("updater never generates or rewrites SESSION_SECRET", () => {
  const updateSource = fs.readFileSync(path.join(projectRoot, "scripts", "update-production-macos.sh"), "utf8");
  assert.doesNotMatch(updateSource, /ensure_session_secret|generate_session_secret|openssl\s+rand/);
});

test("setup resolver and manual health documentation use the persistent env port", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-port-flow-"));
  const envPath = path.join(root, ".env");
  fs.writeFileSync(envPath, `PORT=4321\nMWI_DATA_DIR="${root.replaceAll("\\", "/")}/data"\nSESSION_SECRET=${"a".repeat(128)}\n`);
  const resolved = runConfig("application", envPath);
  assert.equal(resolved.status, 0, resolved.stderr);
  assert.equal(JSON.parse(resolved.stdout).port, 4321);
  const readme = fs.readFileSync(path.join(projectRoot, "README.md"), "utf8");
  assert.match(readme, /PORT=.*Manufacturing Work Instructions\/\.env/);
  assert.match(readme, /curl --fail --show-error "http:\/\/127\.0\.0\.1:\$\{PORT\}\/api\/health"/);
  assert.match(readme, /diagnostic reads the port from the persistent env/);
  assert.doesNotMatch(readme, /curl[^\n]*127\.0\.0\.1:3000\/api\/health/);
});

test("PM2 config uses the application production default without a process-env override", () => {
  const ecosystemSource = fs.readFileSync(path.join(projectRoot, "ecosystem.config.cjs"), "utf8");
  const envSource = fs.readFileSync(path.join(projectRoot, "apps", "api", "src", "config", "env.ts"), "utf8");
  const resolverSource = fs.readFileSync(path.join(projectRoot, "scripts", "resolve-production-setup-config.mjs"), "utf8");
  assert.match(ecosystemSource, /productionDefaultPort = "3000"/);
  assert.match(envSource, /PORT:.*default\(3000\)/);
  assert.match(resolverSource, /productionDefaultPort = 3000/);
  assert.doesNotMatch(ecosystemSource, /process\.env\.PORT\s*\|\|/);
});

test("PM2 config uses the explicit MWI Node interpreter", () => {
  const envPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-node-interpreter-")), ".env");
  fs.writeFileSync(envPath, "PORT=3000\n");
  const result = spawnSync(process.execPath, ["-e", `const config=require(${JSON.stringify(path.join(projectRoot, "ecosystem.config.cjs"))}); process.stdout.write(JSON.stringify({interpreter:config.apps[0].interpreter,nodePath:config.apps[0].env.MWI_NODE_PATH}));`], {
    cwd: projectRoot,
    encoding: "utf8",
    env: { ...process.env, MWI_NODE_PATH: process.execPath, MWI_ENV_FILE: envPath, MWI_ACTIVE_RELEASE_PATH: projectRoot }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { interpreter: process.execPath, nodePath: process.execPath });
});

test("missing explicit Node runtime fails pre-start before activation", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-missing-node-runtime-"));
  const envPath = path.join(root, ".env");
  const release = path.join(root, "release");
  fs.mkdirSync(path.join(release, "apps", "web", "dist"), { recursive: true });
  fs.mkdirSync(path.join(release, "apps", "api", "dist", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(release, "apps", "web", "dist", "index.html"), "ok");
  fs.writeFileSync(path.join(release, "apps", "api", "dist", "scripts", "start-production.js"), "ok");
  fs.writeFileSync(envPath, `SESSION_SECRET=${"d".repeat(128)}\n`);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; validate_pre_start '${bashPath(envPath)}' 3000 '${bashPath(root)}' '${bashPath(release)}' '{"sessionSecretConfigured":true}' '${bashPath(path.join(root, "missing-node"))}'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Node runtime is missing or not executable/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /pm2 start|pm2 reload/i);
});

test("production entrypoint probe succeeds with the selected Node before activation", () => {
  const script = bashPath(setupScript);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; probe_production_entrypoint '${bashPath(process.execPath)}' '${bashPath(projectRoot)}'`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Production entrypoint probe: PASS/);
});

test("PM2 helper invokes the installed executable directly instead of parsing it through Node", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-direct-pm2-"));
  const pm2 = path.join(root, "pm2");
  fs.writeFileSync(pm2, "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\"\n", { mode: 0o755 });
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_run_pm2 /definitely-not-node '${bashPath(pm2)}' status manufacturing-work-instructions`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "status manufacturing-work-instructions");
});

test("missing PM2 process receives one clean start and validates the resulting definition", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-first-pm2-start-"));
  const count = path.join(root, "snapshots");
  const log = path.join(root, "commands.log");
  fs.writeFileSync(count, "0");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ count=$(cat '${bashPath(count)}'); count=$((count+1)); echo "$count" > '${bashPath(count)}'; if [[ "$count" == 1 ]]; then printf 'missing\\t0\\t\\t\\t\\n'; else printf 'online\\t0\\t/release/apps/api/dist/scripts/start-production.js\\t/node\\t/release\\n'; fi; }; mwi_run_pm2(){ printf '%s\n' "$3" >> '${bashPath(log)}'; return 0; }; mwi_start_or_reload_pm2 /node /pm2 manufacturing-work-instructions /release /persistent/.env 4000 /logs`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split(/\r?\n/), ["start"]);
});

test("first PM2 start explicitly manages the built JavaScript entrypoint with Node and current cwd", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-explicit-pm2-start-"));
  const count = path.join(root, "snapshots");
  const log = path.join(root, "arguments.log");
  fs.writeFileSync(count, "0");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ count=$(cat '${bashPath(count)}'); count=$((count+1)); echo "$count" > '${bashPath(count)}'; if [[ "$count" == 1 ]]; then printf 'missing\\t0\\t\\t\\t\\n'; else printf 'online\\t0\\t/current/apps/api/dist/scripts/start-production.js\\t/runtime/node\\t/current\\n'; fi; }; mwi_run_pm2(){ shift 2; printf '<%s>\\n' "$@" >> '${bashPath(log)}'; return 0; }; mwi_start_or_reload_pm2 /runtime/node /runtime/pm2 manufacturing-work-instructions /current /persistent/.env 4000 /logs`);
  assert.equal(result.status, 0, result.stderr);
  const args = fs.readFileSync(log, "utf8");
  assert.match(args, /<start>\r?\n<\/current\/apps\/api\/dist\/scripts\/start-production\.js>/);
  assert.match(args, /<--name>\r?\n<manufacturing-work-instructions>/);
  assert.match(args, /<--interpreter>\r?\n<\/runtime\/node>/);
  assert.match(args, /<--cwd>\r?\n<\/current>/);
  assert.match(args, /<--restart-delay>\r?\n<3000>/);
  assert.match(args, /<--max-memory-restart>\r?\n<768M>/);
  assert.match(args, /<--output>\r?\n<\/logs\/application\.out\.log>/);
  assert.match(args, /<--error>\r?\n<\/logs\/application\.error\.log>/);
  assert.doesNotMatch(args, /bin\/bash|ecosystem\.config/);
});

test("stale high-restart PM2 entry is deleted and started by name without reload", () => {
  const script = bashPath(setupScript);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-stale-pm2-")), "commands.log");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ printf 'online\\t700\\t/release/apps/api/dist/scripts/start-production.js\\t/node\\t/release\\n'; }; mwi_run_pm2(){ printf '%s\n' "$3" >> '${bashPath(log)}'; return 0; }; mwi_start_or_reload_pm2 /node /pm2 manufacturing-work-instructions /release /persistent/.env 4000 /logs`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split(/\r?\n/), ["delete", "start"]);
});

test("failed healthy reload falls back to delete and clean named start", () => {
  const script = bashPath(setupScript);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-reload-fallback-")), "commands.log");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ printf 'online\\t1\\t/release/apps/api/dist/scripts/start-production.js\\t/node\\t/release\\n'; }; mwi_run_pm2(){ printf '%s\n' "$3" >> '${bashPath(log)}'; [[ "$3" != reload ]]; }; mwi_start_or_reload_pm2 /node /pm2 manufacturing-work-instructions /release /persistent/.env 4000 /logs`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split(/\r?\n/), ["reload", "delete", "start"]);
});

test("healthy PM2 entry reloads by name without delete or restart", () => {
  const script = bashPath(setupScript);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-healthy-pm2-")), "commands.log");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ printf 'online\\t2\\t/release/apps/api/dist/scripts/start-production.js\\t/node\\t/release\\n'; }; mwi_run_pm2(){ printf '%s\n' "$3" >> '${bashPath(log)}'; return 0; }; mwi_start_or_reload_pm2 /node /pm2 manufacturing-work-instructions /release /persistent/.env 4000 /logs`);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split(/\r?\n/), ["reload"]);
});

test("wrong PM2 script, interpreter, or cwd is deleted and rejected before health polling", () => {
  const script = bashPath(setupScript);
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mwi-pm2-metadata-")), "commands.log");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; mwi_pm2_process_snapshot(){ printf 'online\\t1\\t/wrong/start.js\\t/wrong/node\\t/wrong/cwd\\n'; }; mwi_run_pm2(){ printf '%s\n' "$3" >> '${bashPath(log)}'; return 0; }; mwi_validate_pm2_process_definition /node /pm2 manufacturing-work-instructions /release`);
  assert.notEqual(result.status, 0);
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split(/\r?\n/), ["delete"]);
  assert.match(result.stderr, /PM2 process definition mismatch/);
  assert.match(result.stderr, /Expected script: \/release\/apps\/api\/dist\/scripts\/start-production\.js/);
  assert.match(result.stderr, /Actual interpreter: \/wrong\/node/);
  assert.match(result.stderr, /Actual cwd: \/wrong\/cwd/);
});

test("health failure exits early with quiet polling and useful diagnostics", () => {
  const script = bashPath(setupScript);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; curl(){ return 1; }; mwi_pm2_process_snapshot(){ printf 'errored\\t1\\t/active/release/apps/api/dist/scripts/start-production.js\\t/node\\t/active/release\\n'; }; mwi_run_pm2(){ case "$3" in status) echo 'manufacturing-work-instructions errored' ;; logs) echo 'safe startup failure' ;; esac; return 0; }; lsof(){ return 1; }; wait_for_application_health 'http://127.0.0.1:4321/api/health' 4321 '/active/release' '/persistent/.env' 30 0`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MWI failed to become healthy/);
  assert.match(result.stderr, /Expected port: 4321/);
  assert.match(result.stderr, /manufacturing-work-instructions errored/);
  assert.match(result.stderr, /Listening process: none/);
  assert.match(result.stderr, /safe startup failure/);
  assert.doesNotMatch(result.stderr, /curl:/i);
});

test("health polling deletes the process after five new restarts", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-restart-cutoff-"));
  const count = path.join(root, "snapshots");
  const log = path.join(root, "commands.log");
  fs.writeFileSync(count, "0");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; curl(){ return 1; }; mwi_pm2_process_snapshot(){ count=$(cat '${bashPath(count)}'); count=$((count+1)); echo "$count" > '${bashPath(count)}'; if [[ "$count" == 1 ]]; then restarts=10; else restarts=15; fi; printf 'online\\t%s\\t/active/release/apps/api/dist/scripts/start-production.js\\t/node\\t/active/release\\n' "$restarts"; }; mwi_run_pm2(){ case "$3" in delete) echo delete >> '${bashPath(log)}' ;; esac; return 0; }; lsof(){ return 1; }; wait_for_application_health 'http://127.0.0.1:4321/api/health' 4321 '/active/release' '/persistent/.env' 30 0`);
  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(log, "utf8").trim(), "delete");
});

test("stable env conflicts explain both paths and never overwrite either file", () => {
  const script = bashPath(setupScript);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-env-conflict-"));
  const existing = path.join(root, "install", ".env");
  const incoming = path.join(root, "release", ".env");
  fs.mkdirSync(path.dirname(existing), { recursive: true });
  fs.mkdirSync(path.dirname(incoming), { recursive: true });
  fs.writeFileSync(existing, "PORT=3000\n");
  fs.writeFileSync(incoming, "PORT=4321\n");
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${script}'; ADOPTED_ENV=''; adopt_persistent_env '${bashPath(incoming)}' '${bashPath(existing)}'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /persistent production \.env already exists and differs/);
  assert.match(result.stderr, /Existing: .*install\/\.env/);
  assert.match(result.stderr, /New: .*release\/\.env/);
  assert.equal(fs.readFileSync(existing, "utf8"), "PORT=3000\n");
  assert.equal(fs.readFileSync(incoming, "utf8"), "PORT=4321\n");
});

test("setup stages outside the final version directory and links the persistent env", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-transactional-stage-"));
  const sourceRoot = path.join(root, "source");
  const installRoot = path.join(root, "install");
  const stableEnv = path.join(installRoot, ".env");
  createMinimalReleaseSource(sourceRoot);
  fs.mkdirSync(path.join(installRoot, "releases"), { recursive: true });
  fs.writeFileSync(stableEnv, `SESSION_SECRET=${"a".repeat(64)}\n`);
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${bashPath(setupScript)}'; source_root='${bashPath(sourceRoot)}'; staged="$(stage_release v9.8.7 '${bashPath(installRoot)}')"; printf '%s\n' "$staged"; test -e "$staged/.env"; test ! -e '${bashPath(path.join(installRoot, "releases", "v9.8.7"))}'`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /releases\/\.staging-v9\.8\.7\./);
});

test("setup removes an incomplete non-active target before restaging", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-incomplete-release-"));
  const sourceRoot = path.join(root, "source");
  const installRoot = path.join(root, "install");
  const target = path.join(installRoot, "releases", "v9.8.7");
  createMinimalReleaseSource(sourceRoot);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "partial-copy"), "incomplete");
  fs.writeFileSync(path.join(installRoot, ".env"), `SESSION_SECRET=${"b".repeat(64)}\n`);
  const result = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${bashPath(setupScript)}'; source_root='${bashPath(sourceRoot)}'; staged="$(stage_release v9.8.7 '${bashPath(installRoot)}')"; test ! -e '${bashPath(path.join(target, "partial-copy"))}'; printf '%s\n' "$staged"`);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Removed an incomplete non-active release/);
});

test("failed setup staging cleans temporary files and leaves no final release", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-failed-stage-cleanup-"));
  const sourceRoot = path.join(root, "source");
  const installRoot = path.join(root, "install");
  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.mkdirSync(path.join(installRoot, "releases"), { recursive: true });
  fs.writeFileSync(path.join(sourceRoot, "package.json"), JSON.stringify({ version: "9.8.7" }));
  fs.writeFileSync(path.join(installRoot, ".env"), `SESSION_SECRET=${"c".repeat(64)}\n`);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${bashPath(setupScript)}'; source_root='${bashPath(sourceRoot)}'; if stage_release v9.8.7 '${bashPath(installRoot)}'; then exit 9; fi; count="$(find '${bashPath(path.join(installRoot, "releases"))}' -maxdepth 1 -name '.staging-v9.8.7.*' | wc -l | tr -d ' ')"; printf 'staging=%s\n' "$count"`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "staging=0\n");
  assert.equal(fs.existsSync(path.join(installRoot, "releases", "v9.8.7")), false);
  createMinimalReleaseSource(sourceRoot);
  const retry = runBash(`set -e; MWI_SETUP_SOURCE_ONLY=1 source '${bashPath(setupScript)}'; source_root='${bashPath(sourceRoot)}'; staged="$(stage_release v9.8.7 '${bashPath(installRoot)}')"; test -e "$staged/package-lock.json"; printf 'retry=ok\n'`);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(retry.stdout, "retry=ok\n");
});

test("setup refuses to delete an active release even when it is incomplete", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-active-release-"));
  const sourceRoot = path.join(root, "source");
  const installRoot = path.join(root, "install");
  const target = path.join(installRoot, "releases", "v9.8.7");
  createMinimalReleaseSource(sourceRoot);
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "active-marker"), "keep");
  fs.writeFileSync(path.join(installRoot, ".env"), `SESSION_SECRET=${"d".repeat(64)}\n`);
  const result = runBash(`MWI_SETUP_SOURCE_ONLY=1 source '${bashPath(setupScript)}'; source_root='${bashPath(sourceRoot)}'; mwi_release_is_active(){ return 0; }; stage_release v9.8.7 '${bashPath(installRoot)}'`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing to replace an active or unsafe release directory/);
  assert.equal(fs.readFileSync(path.join(target, "active-marker"), "utf8"), "keep");
});

test("macOS setup preserves the required production operation order", () => {
  const source = fs.readFileSync(setupScript, "utf8");
  const main = source.slice(source.indexOf("main() {"));
  const ordered = [
    'install_root="${MWI_INSTALL_ROOT:-$(mwi_default_install_root)}"',
    'stable_env="$install_root/.env"',
    'if [[ -f "$stable_env" ]]',
    'discover_setup_env "$source_root"',
    'ensure_node "$node_arch"',
    'ensure_npm "$node_arch"',
    'normalize_setup_env "$discovered_release_env"',
    'select_authoritative_setup_env "$discovered_release_env" "$install_root"',
    'read_setup_config bootstrap "$env_source"',
    'repair_data_dir "$env_source"',
    'adopt_persistent_env "$env_source" "$stable_env"',
    'stage_release "$release_version" "$install_root"',
    "install_project_dependencies",
    "mwi_create_persistent_directories",
    'NODE_ENV=production MWI_ENV_FILE="$env_source" npm run db:migrate',
    "npm run build",
    'NODE_ENV=production MWI_ENV_FILE="$env_source" npm run check:production',
    'validate_pre_start "$env_source" "$port"',
    'probe_production_entrypoint "$NODE_RUNTIME" "$release_root"',
    'mwi_atomic_switch "$install_root" "$release_root"',
    'mwi_validate_active_release_link "$install_root" "$release_root"',
    'sudo bash "$install_root/current/scripts/install-launchd.sh"',
    '"$NODE_RUNTIME" apps/api/dist/scripts/print-deployment-configuration.js'
  ];
  let previous = -1;
  for (const marker of ordered) {
    const position = main.indexOf(marker, previous + 1);
    assert.ok(position > previous, `${marker} must appear after the previous production step`);
    previous = position;
  }
  assert.match(source, /npm ci/);
  assert.match(source, /xcode-select --install/);
  assert.match(source, /SHASUMS256\.txt/);
  assert.match(source, /stage_release/);
  assert.match(source, /adopt_persistent_env\(\)[\s\S]*ensure_session_secret "\$stable_env"/);
  assert.match(source, /mwi_atomic_switch/);
  assert.doesNotMatch(source, /source\s+["']?[^\n]*\.env/);
  assert.match(source, /resolve-production-setup-config\.mjs/);
  assert.match(source, /\/usr\/local\/bin:\/opt\/homebrew\/bin/);
  assert.match(source, /ln -sfn .*\/npm/);
  assert.match(source, /ln -sfn .*\/npx/);
  assert.doesNotMatch(main, /PM2|pm2/);
  assert.match(main, /Application: HEALTHY UNDER LAUNCHD/);
  assert.match(main, /install-launchd\.sh/);
  assert.doesNotMatch(main, /manual production start command/);
});
