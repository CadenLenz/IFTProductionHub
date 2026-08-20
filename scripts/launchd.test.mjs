import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const read = (name) => fs.readFileSync(path.join(root, "scripts", name), "utf8");
const bash = process.platform === "win32" && fs.existsSync("C:\\Program Files\\Git\\bin\\bash.exe")
  ? "C:\\Program Files\\Git\\bin\\bash.exe"
  : "bash";
const bashPath = (value) => process.platform === "win32"
  ? value.replace(/^([A-Za-z]):\\/, (_match, drive) => `/${drive.toLowerCase()}/`).replaceAll("\\", "/")
  : value;

test("all launchd scripts have valid Bash syntax", () => {
  for (const name of ["install-launchd.sh", "restart-production.sh", "start-production.sh", "diagnose-production-macos.sh", "uninstall-launchd.sh"]) {
    const result = spawnSync(bash, ["-n", path.join(root, "scripts", name)], { encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});

test("generated plist launches absolute Node and production entrypoint with persistent paths", () => {
  const script = bashPath(path.join(root, "scripts", "install-launchd.sh"));
  const result = spawnSync(bash, ["-c", `MWI_LAUNCHD_SOURCE_ONLY=1 source '${script}'; render_launchd_plist '/Users/mwi/.local/bin/node' '/Users/mwi/Applications/Manufacturing Work Instructions/current/apps/api/dist/scripts/start-production.js' 'mwi' '/Users/mwi/Applications/Manufacturing Work Instructions/current' '/Users/mwi/Applications/Manufacturing Work Instructions/.env' '/Users/mwi/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin' '/Users/mwi/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stdout.log' '/Users/mwi/Library/Application Support/Manufacturing Work Instructions/data/logs/production.stderr.log'`], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const plist = result.stdout;
  assert.match(plist, /<array>\s*<string>\/Users\/mwi\/\.local\/bin\/node<\/string>\s*<string>--input-type=module<\/string>\s*<string>--eval<\/string>/);
  assert.match(plist, /MWI launchd startup blocked/);
  assert.match(plist, /current\/apps\/api\/dist\/scripts\/start-production\.js/);
  assert.match(plist, /current\/apps\/web\/dist\/index\.html/);
  assert.match(plist, /<key>WorkingDirectory<\/key><string>\/Users\/mwi\/Applications\/Manufacturing Work Instructions<\/string>/);
  assert.match(plist, /<key>MWI_ENV_FILE<\/key><string>\/Users\/mwi\/Applications\/Manufacturing Work Instructions\/\.env<\/string>/);
  assert.match(plist, /<key>NODE_ENV<\/key><string>production<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key><dict><key>SuccessfulExit<\/key><false\/><\/dict>/);
  assert.match(plist, /<key>ThrottleInterval<\/key><integer>10<\/integer>/);
  assert.match(plist, /data\/logs\/production\.stdout\.log/);
  assert.match(plist, /data\/logs\/production\.stderr\.log/);
  assert.doesNotMatch(plist, /SESSION_SECRET|GOOGLE_CLIENT_SECRET|CLOUDFLARE_ACCESS_AUD/);
  assert.doesNotMatch(plist, /start-production\.sh|<string>npm<\/string>|PM2/i);
});

test("launch guard logs a missing build artifact once and exits successfully to stop restart looping", () => {
  const script = bashPath(path.join(root, "scripts", "install-launchd.sh"));
  const guardResult = spawnSync(bash, ["-c", `MWI_LAUNCHD_SOURCE_ONLY=1 source '${script}'; launch_guard_source`], { encoding: "utf8" });
  assert.equal(guardResult.status, 0, guardResult.stderr);
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "mwi launch guard "));
  try {
    const entrypoint = path.join(fixture, "start.mjs");
    const dependencies = path.join(fixture, "node_modules");
    const envFile = path.join(fixture, ".env");
    fs.mkdirSync(dependencies);
    fs.writeFileSync(entrypoint, 'console.log("started")');
    fs.writeFileSync(envFile, "PORT=4000\n");
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", guardResult.stdout, fixture, entrypoint, path.join(fixture, "missing-index.html"), dependencies, envFile], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /MWI launchd startup blocked: frontend build is missing/);
    assert.doesNotMatch(result.stdout, /started/);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

function runLoadScenario(body) {
  const script = bashPath(path.join(root, "scripts", "install-launchd.sh"));
  return spawnSync(bash, ["-c", `MWI_LAUNCHD_SOURCE_ONLY=1 source '${script}'; ${body}`], { encoding: "utf8" });
}

test("installer waits for the old service to disappear before settling and bootstrapping", () => {
  const result = runLoadScenario(`
    calls=''
    prints=0
    registered=0
    launchctl_command(){
      calls="\${calls}launchctl $*\n"
      if [ "$1" = bootstrap ]; then registered=1; return 0; fi
      if [ "$1" = print ]; then
        prints=$((prints + 1))
        [ "$registered" -eq 1 ] && return 0
        [ "$prints" -le 2 ] && return 0
        return 1
      fi
      return 0
    }
    plist_lint_command(){ calls="\${calls}plutil $*\n"; return 0; }
    sleep_seconds(){ calls="\${calls}sleep $1\n"; }
    load_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist'
    printf '%b' "$calls"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /launchctl bootout[\s\S]*launchctl print[\s\S]*sleep 1[\s\S]*launchctl print[\s\S]*sleep 1[\s\S]*launchctl print[\s\S]*sleep 1[\s\S]*plutil[\s\S]*launchctl bootstrap/);
  assert.match(result.stdout, /launchctl enable system\/com\.inspiredflight\.mwi/);
});

test("installer retries bootstrap after transient error 5", () => {
  const result = runLoadScenario(`
    bootstraps=0
    registered=0
    launchctl_command(){
      case "$1" in
        bootout) return 0;;
        bootstrap) bootstraps=$((bootstraps + 1)); if [ "$bootstraps" -eq 1 ]; then return 5; else registered=1; return 0; fi;;
        print) [ "$registered" -eq 1 ];;
      esac
    }
    plist_lint_command(){ return 0; }
    sleep_seconds(){ :; }
    load_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist'
    printf 'bootstraps=%s\n' "$bootstraps"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /attempt 1\/3 did not register.*exit 5/);
  assert.match(result.stdout, /bootstraps=2/);
});

test("installer succeeds when a later errored bootstrap attempt registers the service", () => {
  const result = runLoadScenario(`
    bootstraps=0
    prints=0
    launchctl_command(){
      case "$1" in
        bootout) return 0;;
        bootstrap) bootstraps=$((bootstraps + 1)); return 5;;
        print) prints=$((prints + 1)); [ "$prints" -ge 4 ];;
      esac
    }
    plist_lint_command(){ return 0; }
    sleep_seconds(){ :; }
    load_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist'
    printf 'bootstraps=%s\n' "$bootstraps"
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /bootstraps=3/);
});

test("installer returns an error after repeated bootstrap failures", () => {
  const result = runLoadScenario(`
    launchctl_command(){ case "$1" in bootout) return 0;; bootstrap) return 5;; print) return 1;; esac; }
    plist_lint_command(){ return 0; }
    sleep_seconds(){ :; }
    print_failure_diagnostics(){ echo launchd-status-and-recent-logs >&2; }
    load_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist'
  `);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /attempt 3\/3 did not register/);
  assert.match(result.stderr, /launchd-status-and-recent-logs/);
});

test("installer attempts to restore the previous plist after final bootstrap failure", () => {
  const savedPlist = bashPath(path.join(root, "scripts", "install-launchd.sh"));
  const result = runLoadScenario(`
    phase=new
    new_bootstraps=0
    old_bootstraps=0
    launchctl_command(){
      case "$1" in
        bootout) return 0;;
        bootstrap) if [ "$phase" = new ]; then new_bootstraps=$((new_bootstraps + 1)); return 5; else old_bootstraps=$((old_bootstraps + 1)); return 0; fi;;
        print) [ "$phase" = old ];;
      esac
    }
    plist_lint_command(){ return 0; }
    install_plist_command(){ phase=old; printf 'restore=%s->%s\n' "$1" "$2"; }
    sleep_seconds(){ :; }
    wait_for_application_health(){ return 0; }
    print_failure_diagnostics(){ :; }
    if load_launchd_service '/Library/LaunchDaemons/com.inspiredflight.mwi.plist' '${savedPlist}'; then status=0; else status=$?; fi
    printf 'new=%s old=%s status=%s\n' "$new_bootstraps" "$old_bootstraps" "$status"
    exit "$status"
  `);
  assert.notEqual(result.status, 0);
  assert.match(result.stdout, /restore=.*install-launchd\.sh->\/Library\/LaunchDaemons\/com\.inspiredflight\.mwi\.plist/);
  assert.match(result.stdout, /new=3 old=1 status=1/);
  assert.match(result.stderr, /previous service restored and healthy/);
});

test("installer fails closed before plist installation when prerequisites or preflight fail", () => {
  const source = read("install-launchd.sh");
  const main = source.slice(source.indexOf("main() {"));
  const ordered = [
    'active_release="$install_root/current"',
    '[ -r "$env_file" ]',
    '[ -d "$active_release/node_modules" ]',
    '[ -f "$entrypoint" ]',
    'run db:migrate',
    'run check:production',
    'render_launchd_plist',
    'install_plist_command "$temp_plist" "$plist_path"',
    'load_launchd_service "$plist_path"',
    'wait_for_application_health 30'
  ];
  let previous = -1;
  for (const marker of ordered) {
    const position = main.indexOf(marker, previous + 1);
    assert.ok(position > previous, `${marker} must occur after the prior protected step`);
    previous = position;
  }
  assert.match(source, /SUDO_USER/);
  assert.match(source, /NFSHomeDirectory/);
  assert.match(source, /launchctl_command bootout/);
  assert.match(source, /launchctl_command enable "system\/\$label"/);
  assert.match(source, /print-disabled system/);
  assert.doesNotMatch(source, /\/bin\/zsh|-lc 'command -v/);
  assert.match(source, /launchctl print/);
  assert.match(source, /Expected port/);
  assert.match(source, /Persistent data/);
  assert.doesNotMatch(source, /\/opt\/homebrew|\/usr\/local/);
});

test("restart and uninstall remain narrowly scoped to the MWI LaunchDaemon", () => {
  const restart = read("restart-production.sh");
  const uninstall = read("uninstall-launchd.sh");
  assert.match(restart, /launchctl enable "system\/\$label"/);
  assert.match(restart, /launchctl kickstart -k "system\/\$label"/);
  assert.match(restart, /EnvironmentVariables\.MWI_ENV_FILE/);
  assert.match(restart, /\/api\/health/);
  assert.match(restart, /attempt.*-le 30/);
  assert.match(uninstall, /launchctl bootout "system\/\$label"/);
  assert.match(uninstall, /rm -f "\$plist_path"/);
  assert.doesNotMatch(uninstall, /rm -r|MWI_DATA_DIR|uploads.*rm|backups.*rm/);
});

test("diagnostic reports stable paths, launchd, origin, tunnel, health, and logs without secrets", () => {
  const diagnostic = read("diagnose-production-macos.sh");
  for (const marker of ["print-disabled system", 'print "system/$label"', "MWI_NODE_PATH", "MWI_ENV_FILE", "MWI_ACTIVE_RELEASE_PATH", "apps/api/dist/scripts/start-production.js", "apps/web/dist/index.html", "Public base URL", "lsof", "/api/health", "Recent stdout", "Recent stderr", "com.cloudflare.cloudflared", "Expected origin", "pgrep -x cloudflared", "cloudflared_tunnel_(ha_connections|request_errors)"]) {
    assert.match(diagnostic, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
  assert.doesNotMatch(diagnostic, /SESSION_SECRET|GOOGLE_CLIENT_SECRET|CLOUDFLARE_ACCESS_AUD|--token|ProgramArguments/);
});
