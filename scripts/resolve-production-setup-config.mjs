import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

const [mode, envPath] = process.argv.slice(2);

if (!new Set(["bootstrap", "application"]).has(mode) || !envPath) {
  console.error("Usage: node scripts/resolve-production-setup-config.mjs <bootstrap|application> /absolute/path/to/.env");
  process.exit(2);
}

function fail(message) {
  console.error(`[config] ${message}`);
  process.exit(1);
}

let parsed;
try {
  const contents = fs.readFileSync(envPath, "utf8");
  if (mode === "application") {
    const dotenv = await import("dotenv");
    parsed = dotenv.parse(contents);
  } else {
    parsed = parseEnv(contents);
  }
} catch {
  fail("Unable to parse .env. Correct its dotenv syntax and rerun setup.");
}

function optionalValue(name) {
  const value = parsed[name];
  if (value === undefined || value.trim() === "") return null;
  const trimmed = value.trim();
  if (trimmed.includes("\0") || /[\r\n]/.test(trimmed)) fail(`${name} contains an unsupported line break or null byte.`);
  return trimmed;
}

const configuredInstallRoot = process.env.MWI_INSTALL_ROOT?.trim() || optionalValue("MWI_INSTALL_ROOT");
const productionDefaultPort = 3000;
const portText = optionalValue("PORT") ?? String(productionDefaultPort);
if (!/^\d+$/.test(portText)) fail("PORT must be a whole number.");
const port = Number(portText);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) fail("PORT must be between 1 and 65535.");

process.stdout.write(JSON.stringify({
  installRoot: configuredInstallRoot ? path.resolve(configuredInstallRoot) : null,
  installRootWasRelative: Boolean(configuredInstallRoot && !path.isAbsolute(configuredInstallRoot)),
  dataDir: optionalValue("MWI_DATA_DIR"),
  logDir: optionalValue("MWI_LOG_DIR"),
  publicBaseUrl: optionalValue("PUBLIC_BASE_URL"),
  sessionSecretConfigured: (optionalValue("SESSION_SECRET")?.length ?? 0) >= 32,
  port
}));
