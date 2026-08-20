import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import { assertPlaceholderEnvironment } from "./release-env-template.mjs";

const applicationEnvironmentNames = new Set([
  "HOST",
  "OWNER_EMAIL",
  "PORT",
  "PUBLIC_BASE_URL",
  "SESSION_SECRET",
  "TECHNICIAN_INACTIVITY_MINUTES",
  "TIME_DATA_RETENTION_DAYS"
]);

export function isolatedValidationEnvironment(inheritedEnvironment, home) {
  const environment = { ...inheritedEnvironment, CI: "true", HOME: home };
  for (const name of Object.keys(environment)) {
    if (
      applicationEnvironmentNames.has(name)
      || name.startsWith("MWI_")
      || name.startsWith("GOOGLE_")
      || name.startsWith("CLOUDFLARE_")
      || name.startsWith("VITE_")
    ) delete environment[name];
  }
  return environment;
}

async function extractZip(archivePath, destination) {
  await new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (openError, archive) => {
      if (openError || !archive) return reject(openError ?? new Error("Unable to open release ZIP."));
      archive.on("error", reject);
      archive.on("end", resolve);
      archive.on("entry", (entry) => {
        const normalized = entry.fileName.replaceAll("\\", "/");
        const target = path.resolve(destination, normalized);
        const relative = path.relative(destination, target);
        if (!normalized || path.isAbsolute(normalized) || relative.startsWith("..") || path.isAbsolute(relative)) {
          archive.close();
          return reject(new Error(`Release ZIP contains an unsafe extraction path: ${entry.fileName}`));
        }
        if (normalized.endsWith("/")) {
          fs.mkdirSync(target, { recursive: true });
          archive.readEntry();
          return;
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        archive.openReadStream(entry, async (streamError, stream) => {
          if (streamError || !stream) return reject(streamError ?? new Error(`Unable to read ${entry.fileName}`));
          try {
            await pipeline(stream, fs.createWriteStream(target, { mode: 0o600 }));
            const unixMode = (entry.externalFileAttributes >>> 16) & 0o777;
            if (unixMode) fs.chmodSync(target, unixMode);
            archive.readEntry();
          } catch (error) {
            archive.close();
            reject(error);
          }
        });
      });
      archive.readEntry();
    });
  });
}

export async function validateReleaseArchive(archivePath, { keepExtracted = false } = {}) {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-release-build-"));
  try {
    await extractZip(archivePath, temporaryRoot);
    const roots = fs.readdirSync(temporaryRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    if (roots.length !== 1) throw new Error("Release ZIP must contain exactly one top-level application directory.");
    const releaseRoot = path.join(temporaryRoot, roots[0].name);
    const packagedEnvPath = path.join(releaseRoot, ".env");
    if (!fs.existsSync(packagedEnvPath) || fs.existsSync(path.join(releaseRoot, ".env.example"))) throw new Error("Release ZIP must contain placeholder .env and must not contain .env.example.");
    assertPlaceholderEnvironment(fs.readFileSync(packagedEnvPath, "utf8"));
    const requiredProbe = path.join(releaseRoot, "apps", "web", "src", "load", "browserLifecycleProbe.ts");
    if (!fs.existsSync(requiredProbe)) throw new Error("Release ZIP is missing apps/web/src/load/browserLifecycleProbe.ts.");
    const npmCli = process.env.npm_execpath && fs.existsSync(process.env.npm_execpath) ? process.env.npm_execpath : null;
    const runNpm = (args, options) => npmCli
      ? execFileSync(process.execPath, [npmCli, ...args], options)
      : execFileSync("npm", args, options);
    const isolatedHome = path.join(temporaryRoot, "operator-home");
    const externalDataDir = path.join(temporaryRoot, "persistent-data");
    fs.mkdirSync(isolatedHome, { recursive: true });
    fs.mkdirSync(externalDataDir, { recursive: true });
    const environment = isolatedValidationEnvironment(process.env, isolatedHome);
    runNpm(["ci"], { cwd: releaseRoot, env: environment, stdio: "inherit" });
    runNpm(["run", "build"], { cwd: releaseRoot, env: environment, stdio: "inherit" });
    const envPath = packagedEnvPath;
    const dotenvPath = (value) => value.replaceAll("\\", "/");
    const fakeGoogleClientId = `${"123456789012"}-${"abcdefghijklmnopqrstuvwxyz123456"}.${"apps"}.${"googleusercontent"}.${"com"}`;
    const fakeGoogleClientSecret = ["GOC", "SPX-", "a1B2c3D4e5F6g7H8i9J0kLmNoPq"].join("");
    fs.writeFileSync(envPath, [
      "MWI_HOST=127.0.0.1",
      "PORT=4876",
      `MWI_DATA_DIR=${dotenvPath(externalDataDir)}`,
      "PUBLIC_BASE_URL=https://mwi-release-validation.example.com",
      "SESSION_SECRET=release-validation-session-secret-0123456789abcdef0123456789abcdef",
      "OWNER_EMAIL=release-validator@example.com",
      "GOOGLE_PROJECT_ID=mwi-archive-validation-42719",
      `GOOGLE_CLIENT_ID=${fakeGoogleClientId}`,
      `GOOGLE_CLIENT_SECRET=${fakeGoogleClientSecret}`,
      "GOOGLE_REDIRECT_URI=https://mwi-release-validation.example.com/api/auth/google/callback",
      "CLOUDFLARE_ACCESS_ENABLED=true",
      "CLOUDFLARE_ACCESS_TEAM_DOMAIN=https://release-validation.cloudflareaccess.com",
      "CLOUDFLARE_ACCESS_AUD=release-validation-audience"
    ].join("\n") + "\n", { mode: 0o600 });
    runNpm(["run", "db:migrate"], { cwd: releaseRoot, env: { ...environment, NODE_ENV: "production" }, stdio: "inherit" });
    runNpm(["run", "check:production"], { cwd: releaseRoot, env: { ...environment, NODE_ENV: "production" }, stdio: "inherit" });
    if (!fs.existsSync(path.join(externalDataDir, "work_instructions.sqlite"))) throw new Error("Extracted-release migration did not create the external production database.");
    if (fs.existsSync(path.join(releaseRoot, "apps", "api", "storage"))) throw new Error("Extracted-release validation created runtime storage inside the release.");
    fs.rmSync(envPath, { force: true });
    console.log(`Verified extracted release npm ci, build, root .env preflight, and external migration: ${roots[0].name}`);
    return { temporaryRoot, releaseRoot };
  } finally {
    if (!keepExtracted) fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}
