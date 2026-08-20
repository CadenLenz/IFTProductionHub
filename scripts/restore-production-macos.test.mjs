import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const restore = fs.readFileSync(path.join(root, "scripts", "restore-production.sh"), "utf8");
const backup = fs.readFileSync(path.join(root, "scripts", "backup-production.sh"), "utf8");
const common = fs.readFileSync(path.join(root, "scripts", "launchd-production-common.sh"), "utf8");

test("restore stops launchd, waits for shutdown, verifies restore, then starts and health-checks", () => {
  const stop = restore.indexOf("mwi_launchd_stop");
  const portFree = restore.indexOf("mwi_launchd_wait_port_free", stop);
  const restoreData = restore.indexOf("run db:restore", portFree);
  const preflight = restore.indexOf("run check:production", restoreData);
  const start = restore.indexOf("mwi_launchd_start", preflight);
  const health = restore.indexOf("mwi_launchd_wait_healthy", start);
  assert.ok(stop >= 0 && stop < portFree && portFree < restoreData && restoreData < preflight && preflight < start && start < health);
  assert.match(common, /launchctl bootout "system\/\$MWI_LAUNCHD_LABEL"/);
  assert.match(common, /launchctl print "system\/\$MWI_LAUNCHD_LABEL"/);
  assert.match(common, /launchctl bootstrap system "\$MWI_LAUNCHD_PLIST"/);
  assert.match(common, /launchctl kickstart "system\/\$MWI_LAUNCHD_LABEL"/);
});

test("restore failure attempts service recovery and prints diagnostics", () => {
  assert.match(restore, /trap recover_service EXIT/);
  assert.match(restore, /mwi_launchd_start && mwi_launchd_wait_healthy/);
  assert.match(restore, /mwi_launchd_diagnostics/);
});

test("operator backup quiesces writes for a matched SQLite and artifact set", () => {
  const stop = backup.indexOf("mwi_launchd_stop");
  const portFree = backup.indexOf("mwi_launchd_wait_port_free", stop);
  const backupData = backup.indexOf("run db:backup", portFree);
  const start = backup.indexOf("mwi_launchd_start", backupData);
  const health = backup.indexOf("mwi_launchd_wait_healthy", start);
  assert.ok(stop >= 0 && stop < portFree && portFree < backupData && backupData < start && start < health);
  assert.doesNotMatch(`${restore}\n${backup}`, /\bpm2\b|Ctrl\+C|\bpkill\b|\bkillall\b/);
  assert.doesNotMatch(`${restore}\n${backup}`, /source "\$MWI_ENV_FILE"/);
});
