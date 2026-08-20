import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assertPlaceholderEnvironment, assertReleaseEntries, assertSafeFileContent, assertWorkspaceRuntimeEmpty, packageRelease } from "./package-release.mjs";
import { isolatedValidationEnvironment } from "./validate-release-archive.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;

test("archive validation removes inherited application configuration", () => {
  const environment = isolatedValidationEnvironment({
    PATH: process.env.PATH,
    MWI_DATA_DIR: "C:\\production-data",
    MWI_ENV_FILE: "C:\\production.env",
    GOOGLE_CLIENT_SECRET: "real-production-secret",
    PORT: "4000"
  }, "C:\\isolated-home");
  assert.equal(environment.HOME, "C:\\isolated-home");
  assert.equal(environment.PATH, process.env.PATH);
  assert.equal(environment.MWI_DATA_DIR, undefined);
  assert.equal(environment.MWI_ENV_FILE, undefined);
  assert.equal(environment.GOOGLE_CLIENT_SECRET, undefined);
  assert.equal(environment.PORT, undefined);
});

test("release refuses even ignored runtime state in the workspace", () => {
  const fakeRoot = fs.mkdtempSync(path.join(path.dirname(root), "mwi-runtime-gate-"));
  const runtimeFile = path.join(fakeRoot, "apps", "api", "storage", "customer.sqlite");
  try {
    fs.mkdirSync(path.dirname(runtimeFile), { recursive: true });
    fs.writeFileSync(runtimeFile, "SQLite format 3\0fixture");
    assert.throws(() => assertWorkspaceRuntimeEmpty(fakeRoot), /workspace containing local runtime state/);
  } finally {
    fs.rmSync(fakeRoot, { recursive: true, force: true });
  }
});

test("Windows tunnel helper disables only the local connector and contains no token", () => {
  const helper = fs.readFileSync(path.join(root, "scripts", "windows-disable-cloudflare-replica.ps1"), "utf8");
  assert.match(helper, /Stop-Service -Name \$serviceName -Force/);
  assert.match(helper, /Set-Service -Name \$serviceName -StartupType Disabled/);
  assert.doesNotMatch(helper, /--token|tunnel run|eyJ[A-Za-z0-9_-]+/i);
});

test("production release includes safe tracked files without a source allowlist and excludes runtime state", async () => {
  const runtimeFixture = path.join(root, "apps", "api", "runtime-release-regression");
  const sourcePdfFixture = path.join(root, "apps", "api", "src", "old-production-document.pdf");
  assert.equal(path.relative(root, runtimeFixture).startsWith(".."), false);
  fs.mkdirSync(path.join(runtimeFixture, "backups"), { recursive: true });
  fs.writeFileSync(path.join(runtimeFixture, "test.sqlite"), "SQLite format 3\0fake");
  fs.writeFileSync(path.join(runtimeFixture, "application.error.log"), "fake log");
  fs.writeFileSync(path.join(runtimeFixture, "backups", "fake-backup.zip"), "fake backup");
  fs.writeFileSync(path.join(runtimeFixture, ".env"), "SESSION_SECRET=fake");
  fs.writeFileSync(sourcePdfFixture, "%PDF-1.7 fake production document");
  try {
    const result = await packageRelease({ root, validateBuild: false });
    assert.equal(result.archiveName, `mwi-v${version}.zip`);
    assert.equal(fs.readFileSync(result.checksumPath, "utf8").trim().split("\n").length, 1);
    const names = result.entries.map((entry) => entry.replace(/^mwi-v[^/]+\//, ""));
    for (const forbidden of ["test.sqlite", "old-production-document.pdf", "application.error.log", "fake-backup.zip"]) {
      assert.equal(names.some((name) => name.endsWith(forbidden)), false, forbidden);
    }
    assert.equal(names.includes(".env"), true);
    assert.equal(names.includes(".env.example"), false);
    assert.equal(names.includes(".github/CODEOWNERS"), true);
    assert.equal(names.includes("apps/api/src/services/macosSetupScript.test.ts"), true);
    assert.doesNotThrow(() => assertPlaceholderEnvironment(fs.readFileSync(path.join(root, ".env.example"), "utf8")));
    assert.throws(() => assertPlaceholderEnvironment("SESSION_SECRET=real-secret\nGOOGLE_CLIENT_SECRET=real-secret\n"), /placeholders|blank/);
    for (const required of [
      "apps/api/src/server.ts",
      "apps/api/assets/signature/LiberationSans-Regular.ttf",
      "apps/web/public/branding/ift-logo-black.avif",
      "apps/web/src/load/browserLifecycleProbe.ts",
      "scripts/update-production-macos.sh",
      "scripts/start-production.sh",
      "scripts/install-launchd.sh",
      "scripts/launchd-production-common.sh",
      "scripts/diagnose-production-macos.sh",
      "scripts/restart-production.sh",
      "scripts/uninstall-launchd.sh",
      "scripts/validate-release-archive.mjs",
      "scripts/windows-disable-cloudflare-replica.ps1"
    ]) assert.equal(names.includes(required), true, required);
    assert.throws(() => assertReleaseEntries(["mwi-v-test/storage/customer.sqlite"]), /forbidden entries/);
    assert.throws(() => assertReleaseEntries(["mwi-v-test/apps/api/src/old-production-document.pdf"]), /forbidden entries/);
    const seededFixture = path.join(runtimeFixture, "seeded-users.json");
    fs.writeFileSync(seededFixture, 'const user = "demo-user-technician"; const session = "demo-session-old";');
    assert.throws(() => assertSafeFileContent(seededFixture, "seeded-users.json"), /stored demo user\/time fixture/);
  } finally {
    fs.rmSync(runtimeFixture, { recursive: true, force: true });
    fs.rmSync(sourcePdfFixture, { force: true });
  }
});
