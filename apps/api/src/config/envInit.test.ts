import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initializeEnvFile } from "./envInit.js";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mwi-env-init-test-"));
}

const fakeGoogleClientId = `${"123456789012"}-${"testonlyclientabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const fakeGoogleClientSecret = ["GOC", "SPX-", "testOnlySecret_123-ABCdef"].join("");

const populatedEnv = [
  "GOOGLE_PROJECT_ID=fake-project",
  `GOOGLE_CLIENT_ID=${fakeGoogleClientId}`,
  `GOOGLE_CLIENT_SECRET=${fakeGoogleClientSecret}`,
  "GOOGLE_REDIRECT_URI=http://localhost:4000/api/auth/google/callback"
].join("\n");

const exampleEnv = [
  "GOOGLE_PROJECT_ID=your-google-cloud-project-id",
  "GOOGLE_CLIENT_ID=your-oauth-client-id.apps.googleusercontent.com",
  "GOOGLE_CLIENT_SECRET=your-oauth-client-secret",
  "GOOGLE_REDIRECT_URI=http://localhost:4000/api/auth/google/callback"
].join("\n");

test("env initialization leaves an existing populated .env byte-for-byte unchanged", () => {
  const root = tempDir();
  const envPath = path.join(root, ".env");
  const examplePath = path.join(root, ".env.example");
  fs.writeFileSync(envPath, populatedEnv);
  fs.writeFileSync(examplePath, exampleEnv);
  const before = fs.readFileSync(envPath);

  const result = initializeEnvFile(envPath, examplePath);
  const after = fs.readFileSync(envPath);

  assert.equal(result.created, false);
  assert.equal(after.equals(before), true);
});

test("env initialization is idempotent and never overwrites an existing .env", () => {
  const root = tempDir();
  const envPath = path.join(root, ".env");
  const examplePath = path.join(root, ".env.example");
  fs.writeFileSync(envPath, populatedEnv);
  fs.writeFileSync(examplePath, exampleEnv);
  const before = fs.readFileSync(envPath);

  initializeEnvFile(envPath, examplePath);
  initializeEnvFile(envPath, examplePath);

  assert.equal(fs.readFileSync(envPath).equals(before), true);
});

test("env initialization copies .env.example only when .env is absent", () => {
  const root = tempDir();
  const envPath = path.join(root, ".env");
  const examplePath = path.join(root, ".env.example");
  fs.writeFileSync(examplePath, exampleEnv);

  const result = initializeEnvFile(envPath, examplePath);

  assert.equal(result.created, true);
  assert.equal(fs.readFileSync(envPath).equals(fs.readFileSync(examplePath)), true);
});
