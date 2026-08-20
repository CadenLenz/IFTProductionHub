import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(currentFile), "../../..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const fakeGoogleClientId = `${"123456789012"}-${"testonlyclientabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const fakeGoogleClientSecret = ["GOC", "SPX-", "testOnlySecret_123-ABCdef"].join("");

function runNpm(args: string[], env: Record<string, string | undefined> = {}) {
  const childEnv = { ...process.env };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete childEnv[key];
    else childEnv[key] = value;
  }
  const command = [npmCommand, ...args].join(" ");
  return spawnSync(process.platform === "win32" ? command : npmCommand, process.platform === "win32" ? [] : args, {
    cwd: repoRoot,
    env: childEnv,
    encoding: "utf8",
    shell: process.platform === "win32"
  });
}

function parseProbe(stdout: string) {
  const line = stdout.trim().split(/\r?\n/).find((item) => item.trim().startsWith("{"));
  assert.ok(line, stdout);
  return JSON.parse(line) as { nodeEnv: string };
}

test("npm run dev resolves backend mode to development", () => {
  const result = runNpm(["run", "dev", "--workspace", "apps/api"], {
    NODE_ENV: "production",
    MWI_MODE_PROBE: "1"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseProbe(result.stdout).nodeEnv, "development");
});

test("npm run check:production evaluates production mode before loading backend config", () => {
  const result = runNpm(["run", "check:production", "--workspace", "apps/api"], {
    NODE_ENV: "development",
    MWI_MODE_PROBE: "1",
    PORT: "4000",
    MWI_DATA_DIR: "C:\\mwi-test-data",
    PUBLIC_BASE_URL: "https://mwi.example.com",
    GOOGLE_PROJECT_ID: "project",
    GOOGLE_CLIENT_ID: fakeGoogleClientId,
    GOOGLE_CLIENT_SECRET: fakeGoogleClientSecret,
    GOOGLE_REDIRECT_URI: "https://mwi.example.com/api/auth/google/callback",
    VITE_GOOGLE_CLIENT_ID: fakeGoogleClientId,
    SESSION_SECRET: "abcdefghijklmnopqrstuvwxyz1234567890ABCDEFGHIJKL",
    OWNER_EMAIL: "owner.admin@example.com"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseProbe(result.stdout).nodeEnv, "production");
});

test("npm run start:production evaluates production mode before importing the backend server", () => {
  const build = runNpm(["run", "build", "--workspace", "apps/api"]);
  assert.equal(build.status, 0, build.stderr);

  const result = runNpm(["run", "start:production", "--workspace", "apps/api"], {
    NODE_ENV: "development",
    MWI_MODE_PROBE: "1"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseProbe(result.stdout).nodeEnv, "production");
});

test("npm start evaluates production mode before importing the backend server", () => {
  const build = runNpm(["run", "build", "--workspace", "apps/api"]);
  assert.equal(build.status, 0, build.stderr);

  const result = runNpm(["start", "--workspace", "apps/api"], {
    NODE_ENV: "development",
    MWI_MODE_PROBE: "1"
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(parseProbe(result.stdout).nodeEnv, "production");
});
