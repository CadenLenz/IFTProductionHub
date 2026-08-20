import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const currentFile = fileURLToPath(import.meta.url);
const configDir = path.dirname(currentFile);

function readPackageJson(directory: string): { name?: string; workspaces?: unknown } | null {
  const packagePath = path.join(directory, "package.json");
  if (!fs.existsSync(packagePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(packagePath, "utf8")) as { name?: string; workspaces?: unknown };
  } catch {
    return null;
  }
}

function findAncestor(startDirectory: string, matches: (directory: string) => boolean) {
  let current = startDirectory;
  while (true) {
    if (matches(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function requireAncestor(label: string, startDirectory: string, matches: (directory: string) => boolean) {
  const directory = findAncestor(startDirectory, matches);
  if (!directory) throw new Error(`Unable to locate ${label} from ${startDirectory}`);
  return directory;
}

export const apiRoot = requireAncestor("API workspace root", configDir, (directory) => readPackageJson(directory)?.name === "@mwi/api");
export const projectRoot = requireAncestor(apiRoot, path.dirname(apiRoot), (directory) =>
  Array.isArray(readPackageJson(directory)?.workspaces)
);
const explicitEnvPath = process.env.MWI_ENV_FILE?.trim();
const configuredInstallRoot = process.env.MWI_INSTALL_ROOT?.trim();
const defaultMacInstallRoot = process.env.HOME
  ? path.join(process.env.HOME, "Applications", "Manufacturing Work Instructions")
  : null;
export const persistentEnvPath = path.join(
  configuredInstallRoot ? path.resolve(configuredInstallRoot) : defaultMacInstallRoot ?? projectRoot,
  ".env"
);
export const releaseRootEnvPath = path.join(projectRoot, ".env");
export const rootEnvPath = explicitEnvPath
  ? path.resolve(explicitEnvPath)
  : fs.existsSync(persistentEnvPath)
    ? persistentEnvPath
    : releaseRootEnvPath;
export const apiEnvPath = path.join(apiRoot, ".env");

export type EnvLoadSource = "os" | "root-env" | "api-env" | "unset";
export type EnvValueStatus = "missing" | "placeholder" | "populated";
type EnvObservation = { source: EnvLoadSource; status: EnvValueStatus; length: number; blank: boolean; placeholder: boolean };

const loadReport = new Map<string, EnvLoadSource>();
const observationReport = new Map<string, EnvObservation>();
const loadedEnvFiles: string[] = [];
let loaded = false;

function isBlank(value: string | undefined) {
  return value === undefined || value.trim() === "";
}

export function isPlaceholderEnvValue(value: string | undefined) {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return true;
  if (/^<[^<>]+>$/.test(normalized)) return true;
  return new Set([
    "your-client-id",
    "your-client-secret",
    "your-google-cloud-project-id",
    "your-oauth-client-id.apps.googleusercontent.com",
    "your-oauth-client-secret",
    "replace-me",
    "changeme",
    "example",
    "placeholder",
    "replace-with-random-session-secret",
    "replace-with-project-id",
    "replace-with-oauth-client-id",
    "replace-with-oauth-client-secret",
    "replace-with-generated-secret",
    "owner-admin@company-domain.com"
  ]).has(normalized);
}

function isUnsetOrPlaceholder(value: string | undefined) {
  return isBlank(value) || isPlaceholderEnvValue(value);
}

function observeEnvValue(name: string, source: EnvLoadSource, value: string | undefined) {
  if (value === undefined) return;
  const status = isPlaceholderEnvValue(value) ? "placeholder" : "populated";
  observationReport.set(name, {
    source,
    status,
    length: value.length,
    blank: isBlank(value),
    placeholder: isPlaceholderEnvValue(value)
  });
}

function loadEnvFile(filePath: string, source: EnvLoadSource) {
  if (!fs.existsSync(filePath)) return;
  loadedEnvFiles.push(filePath);
  const parsed = dotenv.parse(fs.readFileSync(filePath));
  const entries = Object.entries(parsed).filter(([key]) => key !== "HOST" || parsed.MWI_HOST === undefined);
  for (const [fileKey, value] of entries) {
    const key = fileKey === "HOST" ? "MWI_HOST" : fileKey;
    if (key === "NODE_ENV") continue;
    if (!loadReport.has(key) || isUnsetOrPlaceholder(process.env[key])) {
      observeEnvValue(key, source, value);
    }
    if (isPlaceholderEnvValue(value)) {
      continue;
    }
    if (isUnsetOrPlaceholder(process.env[key])) {
      process.env[key] = value;
      loadReport.set(key, source);
      observeEnvValue(key, source, value);
    } else if (!loadReport.has(key)) {
      loadReport.set(key, "os");
      observeEnvValue(key, "os", process.env[key]);
    }
  }
}

export function loadEnvironment() {
  if (loaded) return;
  loaded = true;
  if (explicitEnvPath && !fs.existsSync(rootEnvPath)) {
    throw new Error(`MWI_ENV_FILE does not exist: ${rootEnvPath}`);
  }
  loadEnvFile(rootEnvPath, "root-env");
}

export function envSource(name: string): EnvLoadSource {
  if (isPlaceholderEnvValue(process.env[name])) return loadReport.get(name) ?? observationReport.get(name)?.source ?? "os";
  if (!isBlank(process.env[name])) return loadReport.get(name) ?? "os";
  if (observationReport.has(name)) return observationReport.get(name)?.source ?? "unset";
  return "unset";
}

export function envValueStatus(name: string): EnvValueStatus {
  if (isBlank(process.env[name])) return observationReport.get(name)?.status ?? "missing";
  if (isPlaceholderEnvValue(process.env[name])) return "placeholder";
  return "populated";
}

export function envPresence(name: string) {
  const status = envValueStatus(name);
  const observed = observationReport.get(name);
  return {
    name,
    configured: status === "populated",
    source: envSource(name),
    status,
    length: process.env[name]?.length ?? observed?.length ?? 0,
    blank: isBlank(process.env[name]) && (observed?.blank ?? true),
    placeholder: isPlaceholderEnvValue(process.env[name]) || observed?.placeholder === true
  };
}

export function getEnvironmentLoadDiagnostics(names: readonly string[] = []) {
  const envFiles = loadedEnvFiles.flatMap((filePath) => {
    try {
      const stats = fs.statSync(filePath);
      return [{
        path: filePath,
        sizeBytes: stats.size,
        modifiedAt: stats.mtime.toISOString(),
        createdAt: stats.birthtime.toISOString()
      }];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
  const rootEnvMatchesExample = fs.existsSync(rootEnvPath) &&
    fs.existsSync(path.join(projectRoot, ".env.example")) &&
    Buffer.from(fs.readFileSync(rootEnvPath)).equals(Buffer.from(fs.readFileSync(path.join(projectRoot, ".env.example"))));
  return {
    projectRoot,
    apiRoot,
    rootEnvPath,
    persistentEnvPath,
    releaseRootEnvPath,
    apiEnvPath,
    loadedEnvFiles: [...loadedEnvFiles],
    envFiles,
    rootEnvMatchesExample,
    variables: names.map((name) => envPresence(name))
  };
}
