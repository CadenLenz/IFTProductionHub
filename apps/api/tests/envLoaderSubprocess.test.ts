import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(process.cwd(), "../..");
const rootEnvPath = path.join(repoRoot, ".env");
const apiEnvPath = path.join(process.cwd(), ".env");
const placeholderClientId = "your-oauth-client-id.apps.googleusercontent.com";
const realisticClientId = `${"123456789012"}-${"abcdefghijklmnopqrstuvwxyz123456"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const realisticSecret = ["GOC", "SPX-", "fakeSecret_123-ABCdef"].join("");
const realisticViteClientId = `${"987654321098"}-${"viteabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;

function writeRootEnv(overrides: Record<string, string> = {}) {
  const values = {
    MWI_HOST: "127.0.0.1",
    GOOGLE_PROJECT_ID: "root-project",
    GOOGLE_CLIENT_ID: realisticClientId,
    GOOGLE_CLIENT_SECRET: realisticSecret,
    GOOGLE_REDIRECT_URI: "http://localhost:4000/api/auth/google/callback",
    PUBLIC_BASE_URL: "http://localhost:4000",
    VITE_GOOGLE_CLIENT_ID: realisticViteClientId,
    VITE_API_BASE_URL: "http://localhost:4000/api",
    SESSION_SECRET: "root-session-secret-never-output",
    MWI_DATA_DIR: "./apps/api/storage",
    ...overrides
  };
  return Object.entries(values).map(([key, value]) => `${key}=${value}`).join("\n");
}

function runEnvProbe(cwd: string, extraEnv: Record<string, string | undefined> = {}, rootEnvText = writeRootEnv()) {
  const childEnv = { ...process.env };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete childEnv[key];
    } else {
      childEnv[key] = value;
    }
  }

  const script = `
    import fs from "node:fs";
    import path from "node:path";
    const rootEnvPath = ${JSON.stringify(rootEnvPath)};
    const apiEnvPath = ${JSON.stringify(apiEnvPath)};
    const rootEnvText = ${JSON.stringify(rootEnvText)};
    const originalExistsSync = fs.existsSync.bind(fs);
    const originalReadFileSync = fs.readFileSync.bind(fs);
    fs.existsSync = (filePath) => {
      const resolved = path.resolve(String(filePath));
      if (resolved === rootEnvPath) return true;
      if (resolved === apiEnvPath) return false;
      return originalExistsSync(filePath);
    };
    fs.readFileSync = (filePath, options) => {
      const resolved = path.resolve(String(filePath));
      if (resolved === rootEnvPath) return rootEnvText;
      return originalReadFileSync(filePath, options);
    };
    const { env } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/env.ts")).href)});
    const { getGoogleAuthUrl, getGoogleOAuthDiagnostics, isGoogleOAuthConfigured } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/services/googleOAuth.ts")).href)});
    const authUrl = isGoogleOAuthConfigured() ? getGoogleAuthUrl("test-state") : null;
    console.log(JSON.stringify({
      projectRoot: env.projectRoot,
      apiRoot: env.apiRoot,
      googleProjectId: env.GOOGLE_PROJECT_ID,
      googleClientId: env.GOOGLE_CLIENT_ID,
      googleClientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: env.GOOGLE_REDIRECT_URI,
      nodeEnv: env.NODE_ENV,
      host: env.HOST,
      publicBaseUrl: env.PUBLIC_BASE_URL,
      dataDir: env.MWI_DATA_DIR,
      sessionSecret: env.SESSION_SECRET,
      viteClientId: env.VITE_GOOGLE_CLIENT_ID,
      authUrlClientId: authUrl ? new URL(authUrl).searchParams.get("client_id") : null,
      diagnostics: getGoogleOAuthDiagnostics()
    }));
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd,
    env: childEnv,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim()) as {
    projectRoot: string;
    apiRoot: string;
    googleProjectId: string;
    googleClientId: string;
    googleClientSecret: string;
    redirectUri: string;
    nodeEnv: string;
    host: string;
    publicBaseUrl: string;
    dataDir: string;
    sessionSecret: string;
    viteClientId: string;
    authUrlClientId: string | null;
    diagnostics: {
      missingVariables: string[];
      invalidVariables: string[];
      variableSources: Array<{ name: string; configured: boolean; source: string; status: string; length: number }>;
      parsedValueDiagnostics: Array<{ name: string; length: number; blank: boolean; placeholder: boolean; validFormat: boolean }>;
      environment: {
        rootEnvPath: string;
        loadedEnvFiles: string[];
        variables: Array<{ name: string; configured: boolean; source: string; status: string; length: number }>;
      };
    };
  };
}

function runMissingEnvDiagnosticsProbe() {
  const script = `
    import fs from "node:fs";
    import path from "node:path";
    const rootEnvPath = ${JSON.stringify(rootEnvPath)};
    const apiEnvPath = ${JSON.stringify(apiEnvPath)};
    const originalExistsSync = fs.existsSync.bind(fs);
    fs.existsSync = (filePath) => {
      const resolved = path.resolve(String(filePath));
      if (resolved === rootEnvPath || resolved === apiEnvPath) return false;
      return originalExistsSync(filePath);
    };
    const { getEnvironmentLoadDiagnostics, loadEnvironment } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/envLoader.ts")).href)});
    loadEnvironment();
    console.log(JSON.stringify(getEnvironmentLoadDiagnostics()));
  `;
  return spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: { ...process.env },
    encoding: "utf8"
  });
}

test("diagnostics tolerate an absent repository-root .env", () => {
  const result = runMissingEnvDiagnosticsProbe();
  assert.equal(result.status, 0, result.stderr);
  const diagnostics = JSON.parse(result.stdout.trim()) as { loadedEnvFiles: string[]; envFiles: unknown[] };
  assert.deepEqual(diagnostics.loadedEnvFiles, []);
  assert.deepEqual(diagnostics.envFiles, []);
});

test("loads root .env while current working directory is repository root", () => {
  const result = runEnvProbe(repoRoot, {
    GOOGLE_PROJECT_ID: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined
  });
  assert.equal(result.projectRoot, repoRoot);
  assert.equal(result.googleProjectId, "root-project");
  assert.equal(result.googleClientId, realisticClientId);
  assert.equal(result.redirectUri, "http://localhost:4000/api/auth/google/callback");
  assert.equal(result.diagnostics.environment.rootEnvPath, rootEnvPath);
  assert.deepEqual(result.diagnostics.environment.loadedEnvFiles, [rootEnvPath]);
  assert.equal(result.diagnostics.invalidVariables.includes("GOOGLE_CLIENT_ID"), false);
});

test("MWI_ENV_FILE explicitly selects the persistent production env", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-explicit-env-"));
  const persistentEnv = path.join(directory, ".env");
  fs.writeFileSync(persistentEnv, [
    "OWNER_EMAIL=explicit-owner@example.com",
    "MWI_ADMIN_EMAILS=additional-admin@example.com",
    "CLOUDFLARE_ACCESS_ENABLED=true",
    "CLOUDFLARE_ACCESS_TEAM_DOMAIN=https://explicit.cloudflareaccess.com",
    "CLOUDFLARE_ACCESS_AUD=explicit-audience",
    "PORT=4321"
  ].join("\n"));
  const script = `
    const { env } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/env.ts")).href)});
    const { getEnvironmentLoadDiagnostics } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/envLoader.ts")).href)});
    console.log(JSON.stringify({
      ownerEmail: env.OWNER_EMAIL,
      adminEmails: env.MWI_ADMIN_EMAILS,
      cloudflareEnabled: process.env.CLOUDFLARE_ACCESS_ENABLED,
      teamDomain: env.CLOUDFLARE_ACCESS_TEAM_DOMAIN,
      audience: env.CLOUDFLARE_ACCESS_AUD,
      port: env.PORT,
      diagnostics: getEnvironmentLoadDiagnostics()
    }));
  `;
  const childEnv = { ...process.env, MWI_ENV_FILE: persistentEnv };
  delete childEnv.OWNER_EMAIL;
  delete childEnv.PORT;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: childEnv,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.ownerEmail, "explicit-owner@example.com");
  assert.equal(output.adminEmails, "additional-admin@example.com");
  assert.equal(output.cloudflareEnabled, "true");
  assert.equal(output.teamDomain, "https://explicit.cloudflareaccess.com");
  assert.equal(output.audience, "explicit-audience");
  assert.equal(output.port, 4321);
  assert.equal(output.diagnostics.rootEnvPath, persistentEnv);
  assert.deepEqual(output.diagnostics.loadedEnvFiles, [persistentEnv]);
});

test("persistent production env takes precedence and remains usable after release-root env removal", () => {
  const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-persistent-env-"));
  const persistentEnv = path.join(installRoot, ".env");
  fs.writeFileSync(persistentEnv, [
    "OWNER_EMAIL=persistent-owner@example.com",
    "MWI_DATA_DIR=/tmp/mwi-persistent-data",
    "PORT=4789"
  ].join("\n"));
  const script = `
    const { env } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/env.ts")).href)});
    const { getEnvironmentLoadDiagnostics } = await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/envLoader.ts")).href)});
    console.log(JSON.stringify({ ownerEmail: env.OWNER_EMAIL, port: env.PORT, diagnostics: getEnvironmentLoadDiagnostics() }));
  `;
  const childEnv = { ...process.env, MWI_INSTALL_ROOT: installRoot };
  delete childEnv.MWI_ENV_FILE;
  delete childEnv.OWNER_EMAIL;
  delete childEnv.PORT;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: childEnv,
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.ownerEmail, "persistent-owner@example.com");
  assert.equal(output.port, 4789);
  assert.equal(output.diagnostics.rootEnvPath, persistentEnv);
  assert.deepEqual(output.diagnostics.loadedEnvFiles, [persistentEnv]);
});

test("a missing explicit MWI_ENV_FILE fails instead of falling back", () => {
  const missingEnv = path.join(os.tmpdir(), "definitely-missing-mwi-production.env");
  const script = `await import(${JSON.stringify(pathToFileURL(path.join(process.cwd(), "src/config/env.ts")).href)});`;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: { ...process.env, MWI_ENV_FILE: missingEnv },
    encoding: "utf8"
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MWI_ENV_FILE does not exist/);
});

test("root .env NODE_ENV does not override runtime script mode", () => {
  const result = runEnvProbe(process.cwd(), { NODE_ENV: "development" }, writeRootEnv({ NODE_ENV: "production" }));
  assert.equal(result.nodeEnv, "development");
  assert.equal(result.authUrlClientId, realisticClientId);
});

test("generic operating-system HOST does not override the application bind host", () => {
  const result = runEnvProbe(process.cwd(), { HOST: "0.0.0.0", MWI_HOST: undefined });
  assert.equal(result.host, "127.0.0.1");
});

test("loads root .env while current working directory is apps/api", () => {
  const result = runEnvProbe(process.cwd(), {
    GOOGLE_PROJECT_ID: undefined,
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined
  });
  assert.equal(result.projectRoot, repoRoot);
  assert.equal(result.apiRoot, process.cwd());
  assert.equal(result.googleProjectId, "root-project");
});

test("populated .env replaces inherited empty environment variable", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_CLIENT_SECRET: "   " });
  assert.equal(result.googleClientSecret, realisticSecret);
  assert.equal(result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_SECRET")?.source, "root-env");
});

test("valid nonempty operating-system variable takes precedence over .env", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_PROJECT_ID: "os-project" });
  assert.equal(result.googleProjectId, "os-project");
  assert.equal(result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_PROJECT_ID")?.source, "os");
});

test("placeholder inherited variable does not override real root .env value", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_CLIENT_ID: placeholderClientId });
  const clientId = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_ID");
  assert.equal(result.googleClientId, realisticClientId);
  assert.equal(result.authUrlClientId, realisticClientId);
  assert.equal(clientId?.source, "root-env");
  assert.equal(clientId?.status, "populated");
});

test("realistic Google OAuth credential formats are classified as populated", () => {
  const result = runEnvProbe(process.cwd(), {
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined
  });
  const clientId = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_ID");
  const clientSecret = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_SECRET");
  const parsedClientId = result.diagnostics.parsedValueDiagnostics.find((item) => item.name === "GOOGLE_CLIENT_ID");
  const parsedClientSecret = result.diagnostics.parsedValueDiagnostics.find((item) => item.name === "GOOGLE_CLIENT_SECRET");
  assert.equal(clientId?.configured, true);
  assert.equal(clientId?.status, "populated");
  assert.equal(clientId?.length, realisticClientId.length);
  assert.equal(clientSecret?.configured, true);
  assert.equal(clientSecret?.status, "populated");
  assert.equal(clientSecret?.length, realisticSecret.length);
  assert.equal(parsedClientId?.blank, false);
  assert.equal(parsedClientId?.placeholder, false);
  assert.equal(parsedClientId?.validFormat, true);
  assert.equal(parsedClientSecret?.blank, false);
  assert.equal(parsedClientSecret?.placeholder, false);
  assert.equal(parsedClientSecret?.validFormat, true);
  assert.deepEqual(result.diagnostics.invalidVariables, []);
});

test("placeholder root .env value is invalid when no real value exists", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_CLIENT_ID: undefined }, writeRootEnv({ GOOGLE_CLIENT_ID: placeholderClientId }));
  const clientId = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_ID");
  assert.equal(result.authUrlClientId, null);
  assert.equal(result.diagnostics.invalidVariables.includes("GOOGLE_CLIENT_ID"), true);
  assert.equal(clientId?.source, "root-env");
  assert.equal(clientId?.status, "placeholder");
});

test("explicit placeholder forms are rejected case-insensitively", () => {
  const result = runEnvProbe(process.cwd(), {
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined
  }, writeRootEnv({ GOOGLE_CLIENT_ID: "<client-id>", GOOGLE_CLIENT_SECRET: "ChangeMe" }));
  const clientId = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_ID");
  const clientSecret = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_SECRET");
  assert.equal(result.authUrlClientId, null);
  assert.equal(result.diagnostics.invalidVariables.includes("GOOGLE_CLIENT_ID"), true);
  assert.equal(result.diagnostics.invalidVariables.includes("GOOGLE_CLIENT_SECRET"), true);
  assert.equal(clientId?.status, "placeholder");
  assert.equal(clientSecret?.status, "placeholder");
  assert.equal(clientId?.length, "<client-id>".length);
  assert.equal(clientSecret?.length, "ChangeMe".length);
});

test("whitespace-only root .env value is rejected", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_CLIENT_SECRET: undefined }, writeRootEnv({ GOOGLE_CLIENT_SECRET: "\"   \"" }));
  const clientSecret = result.diagnostics.variableSources.find((item) => item.name === "GOOGLE_CLIENT_SECRET");
  assert.equal(result.authUrlClientId, null);
  assert.equal(result.diagnostics.invalidVariables.includes("GOOGLE_CLIENT_SECRET"), true);
  assert.equal(clientSecret?.source, "root-env");
  assert.equal(clientSecret?.status, "placeholder");
  assert.equal(clientSecret?.length, 3);
});

test("diagnostics identify variables without exposing secret values", () => {
  const result = runEnvProbe(process.cwd(), { GOOGLE_CLIENT_SECRET: "   " });
  const serialized = JSON.stringify(result.diagnostics);
  assert.equal(serialized.includes(realisticSecret), false);
  assert.equal(serialized.includes("root-session-secret-never-output"), false);
  assert.deepEqual(result.diagnostics.missingVariables, []);
});
