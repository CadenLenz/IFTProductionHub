import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const scriptPath = path.join(root, "scripts", "update-production-macos.sh");
const source = fs.readFileSync(scriptPath, "utf8");
const bash = process.platform === "win32" && fs.existsSync("C:\\Program Files\\Git\\bin\\bash.exe") ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";
const bashPath = (value) => process.platform === "win32" ? value.replace(/^([A-Za-z]):\\/, (_match, drive) => `/${drive.toLowerCase()}/`).replaceAll("\\", "/") : value;
const quote = (value) => `'${bashPath(value).replaceAll("'", `'"'"'`)}'`;

function run(body, env = {}) {
  return spawnSync(bash, ["-c", `MWI_UPDATE_SOURCE_ONLY=1 source ${quote(scriptPath)}; ${body}`], {
    encoding: "utf8",
    env: { ...process.env, ...env }
  });
}

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mwi updater artifacts "));
  return {
    directory,
    cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
    zip(version, content = `release-${version}`) {
      const target = path.join(directory, `mwi-v${version}.zip`);
      fs.writeFileSync(target, content);
      return target;
    },
    checksum(filename, zipPath, overrideHash) {
      const target = path.join(directory, filename);
      const hash = overrideHash ?? crypto.createHash("sha256").update(fs.readFileSync(zipPath)).digest("hex");
      fs.writeFileSync(target, `${hash}  ${path.basename(zipPath)}\n`);
      return target;
    }
  };
}

test("updater has valid Bash syntax", () => {
  const result = spawnSync(bash, ["-n", scriptPath], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("npm lifecycle scripts can resolve the managed Node runtime", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mwi updater runtime "));
  const bin = path.join(home, ".local", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "node"), `#!/usr/bin/env bash\nshift\nexec "${bashPath(path.join(bin, "npm"))}" "$@"\n`);
  fs.writeFileSync(path.join(bin, "npm"), "#!/usr/bin/env bash\ncommand -v node\n");
  fs.chmodSync(path.join(bin, "node"), 0o755);
  fs.chmodSync(path.join(bin, "npm"), 0o755);
  try {
    const result = run("run_npm ci", { HOME: bashPath(home), PATH: "/usr/bin:/bin" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), bashPath(path.join(bin, "node")));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("automatic discovery reports a missing release ZIP without changing anything", () => {
  const item = fixture();
  try {
    const result = run(`if discover_update_artifacts ${quote(item.directory)}; then exit 9; fi`);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /No MWI release ZIP was found/);
    assert.match(result.stderr, /No changes were made/);
  } finally { item.cleanup(); }
});

test("automatic discovery reports a missing checksum file", () => {
  const item = fixture();
  try {
    item.zip("1.0.30");
    const result = run(`if discover_update_artifacts ${quote(item.directory)}; then exit 9; fi`);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /checksum file was not found/);
    assert.match(result.stderr, /SHA256SUMS-\*\.txt/);
  } finally { item.cleanup(); }
});

test("automatic Downloads discovery handles spaces and selects the highest semantic version", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "mwi updater home "));
  const downloads = path.join(home, "Downloads");
  fs.mkdirSync(downloads);
  try {
    fs.writeFileSync(path.join(downloads, "mwi-v1.0.9.zip"), "older");
    const newest = path.join(downloads, "mwi-v1.0.10.zip");
    fs.writeFileSync(newest, "newer");
    const hash = crypto.createHash("sha256").update("newer").digest("hex");
    fs.writeFileSync(path.join(downloads, "sha256sums.txt"), `${hash}  mwi-v1.0.10.zip\n`);
    const result = run("resolve_update_arguments; printf '%s\\n%s\\n' \"$RESOLVED_ZIP_PATH\" \"$RESOLVED_CHECKSUM_FILE\"", { HOME: bashPath(home) });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /mwi-v1\.0\.10\.zip/);
    assert.match(result.stdout, /sha256sums\.txt/i);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("Finder-renamed release assets still match the official checksum record", () => {
  const item = fixture();
  try {
    const zip = path.join(item.directory, "mwi-v1.0.32 (1).zip");
    fs.writeFileSync(zip, "official release bytes");
    const hash = crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
    fs.writeFileSync(path.join(item.directory, "SHA256SUMS (1).txt"), `${hash}  dist-release/mwi-v1.0.32.zip\r\n`);
    const result = run(`discover_update_artifacts ${quote(item.directory)}; verify_release_checksum "$RESOLVED_ZIP_PATH" "$RESOLVED_CHECKSUM_FILE"; printf '%s|%s' "$(basename "$RESOLVED_ZIP_PATH")" "$(basename "$RESOLVED_CHECKSUM_FILE")"`);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "mwi-v1.0.32 (1).zip|SHA256SUMS (1).txt");
  } finally { item.cleanup(); }
});

test("explicit archive and checksum arguments take precedence", () => {
  const item = fixture();
  try {
    const zip = item.zip("2.0.0");
    const checksum = item.checksum("custom-checksums.txt", zip);
    const result = run(`resolve_update_arguments ${quote(zip)} ${quote(checksum)}; printf '%s|%s' \"$RESOLVED_ZIP_PATH\" \"$RESOLVED_CHECKSUM_FILE\"`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /mwi-v2\.0\.0\.zip\|.*custom-checksums\.txt/);
  } finally { item.cleanup(); }
});

test("checksum validation distinguishes mismatch, missing entry, and malformed files", () => {
  const item = fixture();
  try {
    const zip = item.zip("1.2.3");
    const mismatch = item.checksum("SHA256SUMS.txt", zip, "0".repeat(64));
    const missing = path.join(item.directory, "SHA256SUMS-missing.txt");
    fs.writeFileSync(missing, `${"1".repeat(64)}  mwi-v9.9.9.zip\n`);
    const malformed = path.join(item.directory, "SHA256SUMS-malformed.txt");
    fs.writeFileSync(malformed, "not a checksum file\n");
    const result = run(`
      if verify_release_checksum ${quote(zip)} ${quote(mismatch)}; then exit 9; else printf 'mismatch=%s\\n' "$?"; fi
      if checksum_record_for ${quote(missing)} mwi-v1.2.3.zip; then exit 9; else printf 'missing=%s\\n' "$?"; fi
      if checksum_record_for ${quote(malformed)} mwi-v1.2.3.zip; then exit 9; else printf 'malformed=%s\\n' "$?"; fi
    `);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /mismatch=1/);
    assert.match(result.stdout, /missing=3/);
    assert.match(result.stdout, /malformed=2/);
  } finally { item.cleanup(); }
});

test("valid checksum representation succeeds", () => {
  const item = fixture();
  try {
    const zip = item.zip("1.2.3");
    const checksum = item.checksum("SHA256SUMS-1.2.3.txt", zip);
    const result = run(`verify_release_checksum ${quote(zip)} ${quote(checksum)}`);
    assert.equal(result.status, 0, result.stderr);
  } finally { item.cleanup(); }
});

test("checksum records may include a release-directory prefix", () => {
  const item = fixture();
  try {
    const zip = item.zip("1.2.3");
    const hash = crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex");
    const checksum = path.join(item.directory, "SHA256SUMS.txt");
    fs.writeFileSync(checksum, `${hash}  dist-release/mwi-v1.2.3.zip\n`);
    const result = run(`verify_release_checksum ${quote(zip)} ${quote(checksum)}`);
    assert.equal(result.status, 0, result.stderr);
  } finally { item.cleanup(); }
});

test("same version, downgrade, malformed filename, and semantic ordering are deterministic", () => {
  const result = run(`
    printf '%s\\n' "$(update_version_status v1.0.30 v1.0.30)"
    printf '%s\\n' "$(update_version_status v1.0.30 v1.0.29)"
    printf '%s\\n' "$(update_version_status v1.0.9 v1.0.10)"
    if release_version_from_filename mwi-latest.zip; then exit 9; else printf 'malformed\\n'; fi
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "same\ndowngrade\nupgrade\nmalformed\n");
});

test("release preparation stays online and launchd cutover is ordered safely", () => {
  const main = source.slice(source.indexOf("main() {"));
  const checksum = main.indexOf("verify_release_checksum");
  const zipSafety = main.indexOf("validate_zip_entries", checksum);
  const archiveContents = main.indexOf("preflight_release_contents", zipSafety);
  const version = main.indexOf("update_version_status", archiveContents);
  const extraction = main.indexOf("extract_verified_release", version);
  const npmCi = main.indexOf("run_npm ci", extraction);
  const build = main.indexOf("run_npm run build", npmCi);
  const productionCheck = main.indexOf("run_npm run check:production", build);
  const bootout = main.indexOf("stop_launchd_service", productionCheck);
  const freePort = main.indexOf("wait_for_port_free", bootout);
  const backup = main.indexOf("create_pre_update_backup", freePort);
  const migration = main.indexOf("run_npm run db:migrate", backup);
  const switchNew = main.indexOf('mwi_atomic_switch "$install_root" "$target_release"', migration);
  const installLaunchd = main.indexOf('install_launchd_service "$target_release"', switchNew);
  const health = main.indexOf('wait_for_update_health "$health_url"', installLaunchd);
  assert.ok(checksum >= 0 && checksum < zipSafety && zipSafety < archiveContents && archiveContents < version && version < bootout);
  assert.ok(version < extraction && extraction < npmCi && npmCi < build && build < productionCheck && productionCheck < bootout);
  assert.ok(bootout < freePort && freePort < backup && backup < migration && migration < switchNew && switchNew < installLaunchd && installLaunchd < health);
  assert.match(source, /find "\$extracted_root" -type l/);
  assert.match(source, /unzip -Z -l/);
  assert.match(source, /mwi_link_release_env "\$staged_release" "\$stable_env"/);
  assert.match(source, /mktemp -d "\$install_root\/releases\/\.staging-\$\{release_version\}\.XXXXXX"[\s\S]*trap "mwi_cleanup_release_staging/);
  assert.match(source, /create_pre_update_backup\(\)[\s\S]*MWI_ENV_FILE="\$env_file" run_npm run db:backup/);
  assert.doesNotMatch(source, /Ctrl\+C|\bpkill\b|\bkillall\b|\bPM2\b/);
});

test("updater safely replaces only a non-active target from an earlier failed attempt", () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi updater replacement "));
  const installRoot = path.join(fixtureRoot, "install");
  const target = path.join(installRoot, "releases", "v2.0.0");
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, "partial"), "failed update");
  try {
    const result = run(`mwi_remove_nonactive_release ${quote(installRoot)} ${quote(target)}; test ! -e ${quote(target)}`);
    assert.equal(result.status, 0, result.stderr);
  } finally { fs.rmSync(fixtureRoot, { recursive: true, force: true }); }
});

test("updater staging cleanup removes temporary preparation without touching releases", () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi updater cleanup "));
  const installRoot = path.join(fixtureRoot, "install");
  const staging = path.join(installRoot, "releases", ".staging-v2.0.0.fixture");
  const preserved = path.join(installRoot, "releases", "v1.0.0");
  fs.mkdirSync(staging, { recursive: true });
  fs.mkdirSync(preserved, { recursive: true });
  fs.writeFileSync(path.join(staging, "partial"), "remove");
  fs.writeFileSync(path.join(preserved, "active"), "keep");
  try {
    const result = run(`mwi_cleanup_release_staging ${quote(installRoot)} ${quote(staging)}; test ! -e ${quote(staging)}; test -f ${quote(path.join(preserved, "active"))}`);
    assert.equal(result.status, 0, result.stderr);
  } finally { fs.rmSync(fixtureRoot, { recursive: true, force: true }); }
});

test("launchd cutover boots out only MWI and waits without killing a port owner", () => {
  const result = run(`
    calls=''
    loaded=1
    launchctl_command() {
      calls="\${calls}launchctl $*\\n"
      if [ "$1" = print ]; then [ "$loaded" -eq 1 ]; return; fi
      if [ "$1" = bootout ]; then loaded=0; return 0; fi
    }
    sleep_seconds() { :; }
    stop_launchd_service
    lsof() { calls="\${calls}lsof $*\\n"; return 0; }
    if wait_for_port_free 4000; then exit 9; fi
    printf '%b' "$calls"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /launchctl bootout system\/com\.inspiredflight\.mwi/);
  assert.match(result.stdout, /lsof -nP -iTCP:4000 -sTCP:LISTEN/);
  assert.doesNotMatch(result.stdout, /kill|pkill/);
});

test("launchd startup bootstraps the installed plist and verifies registration", () => {
  const result = run(`
    calls=''
    loaded=0
    launchctl_command() {
      calls="\${calls}launchctl $*\\n"
      if [ "$1" = bootstrap ]; then loaded=1; return 0; fi
      if [ "$1" = print ]; then [ "$loaded" -eq 1 ]; return; fi
    }
    sleep_seconds() { :; }
    start_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist'
    printf '%b' "$calls"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /launchctl bootstrap system \/Library\/LaunchDaemons\/com\.inspiredflight\.mwi\.plist/);
  assert.match(result.stdout, /launchctl enable system\/com\.inspiredflight\.mwi/);
  assert.match(result.stdout, /launchctl print system\/com\.inspiredflight\.mwi/);
});

test("successful cutover installs the new release launchd definition", () => {
  assert.match(source, /install_launchd_service\(\)[\s\S]*sudo bash "\$release_root\/scripts\/install-launchd\.sh"/);
  const main = source.slice(source.indexOf("main() {"));
  assert.match(main, /mwi_validate_active_release_link "\$install_root" "\$target_release"[\s\S]*install_launchd_service "\$target_release"[\s\S]*wait_for_update_health/);
});
