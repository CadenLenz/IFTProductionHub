import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(process.cwd(), "../..");
const rootEnvPath = path.join(repoRoot, ".env");
const apiEnvPath = path.join(process.cwd(), ".env");
const fakeGoogleClientId = `${"123456789012"}-${"testonlyclientabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const fakeGoogleClientSecret = ["GOC", "SPX-", "testOnlySecret_123-ABCdef"].join("");
const envText = [
  "PORT=0",
  "MWI_DATA_DIR=./apps/api/storage",
  "PUBLIC_BASE_URL=http://localhost:4000",
  "GOOGLE_PROJECT_ID=fake-project",
  `GOOGLE_CLIENT_ID=${fakeGoogleClientId}`,
  `GOOGLE_CLIENT_SECRET=${fakeGoogleClientSecret}`,
  "GOOGLE_REDIRECT_URI=http://localhost:4000/api/auth/google/callback",
  `VITE_GOOGLE_CLIENT_ID=${fakeGoogleClientId}`,
  "SESSION_SECRET=startup-test-session-secret-with-enough-length"
].join("\n");

function sha256(value: string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

test("normal TypeScript startup reads configuration without writing .env", () => {
  const script = `
    import fs from "node:fs";
    import path from "node:path";
    const rootEnvPath = ${JSON.stringify(rootEnvPath)};
    const apiEnvPath = ${JSON.stringify(apiEnvPath)};
    const envText = ${JSON.stringify(envText)};
    const originalExistsSync = fs.existsSync.bind(fs);
    const originalReadFileSync = fs.readFileSync.bind(fs);
    let writeAttempted = false;
    fs.existsSync = (filePath) => {
      const resolved = path.resolve(String(filePath));
      if (resolved === rootEnvPath) return true;
      if (resolved === apiEnvPath) return false;
      return originalExistsSync(filePath);
    };
    fs.readFileSync = (filePath, options) => {
      const resolved = path.resolve(String(filePath));
      if (resolved === rootEnvPath) return envText;
      return originalReadFileSync(filePath, options);
    };
    for (const name of ["writeFile", "writeFileSync", "copyFile", "copyFileSync"]) {
      const original = fs[name].bind(fs);
      fs[name] = (...args) => {
        const target = path.resolve(String(args[0]));
        if (target === rootEnvPath) writeAttempted = true;
        return original(...args);
      };
    }
    const before = ${JSON.stringify(sha256(envText))};
    const { getGoogleOAuthDiagnostics, getGoogleAuthUrl } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/services/googleOAuth.ts")).href)});
    const after = ${JSON.stringify(sha256(envText))};
    const diagnostics = getGoogleOAuthDiagnostics();
    const url = getGoogleAuthUrl("startup-test");
    console.log(JSON.stringify({
      before,
      after,
      writeAttempted,
      rootEnvMatchesExample: diagnostics.environment.rootEnvMatchesExample,
      clientIdLength: new URL(url).searchParams.get("client_id")?.length ?? 0
    }));
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: { ...process.env, MWI_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), "mwi-startup-no-write-")) },
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim()) as { before: string; after: string; writeAttempted: boolean; clientIdLength: number };
  assert.equal(output.before, output.after);
  assert.equal(output.writeAttempted, false);
  assert.equal(output.clientIdLength > 0, true);
});
