import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { isPlaceholderEnvValue } from "../config/envLoader.js";
import { GOOGLE_OAUTH_CALLBACK_PATH, GOOGLE_SCOPES, isGoogleOAuthConfigured } from "./googleOAuth.js";
import { cloudflareAccessConfig } from "./cloudflareAccess.js";

type Check = { name: string; ok: boolean; detail: string };

export function requiredCloudflareAccessCheck(enabled: boolean): Pick<Check, "ok" | "detail"> {
  return {
    ok: enabled,
    detail: enabled ? "enabled and configured" : "disabled; production requires Cloudflare Access"
  };
}

function present(value: string | undefined | null) {
  return Boolean(value && value.trim());
}

function pathContains(parent: string, child: string) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export function productionDataDirSafety(configured: string | undefined, dataDir: string, applicationRoot: string) {
  if (!present(configured)) return { ok: false, detail: "missing" };
  if (!path.isAbsolute(configured!)) return { ok: false, detail: "must be an absolute path" };
  const resolvedData = path.resolve(dataDir);
  const resolvedApplication = path.resolve(applicationRoot);
  if (pathContains(resolvedApplication, resolvedData) || pathContains(resolvedData, resolvedApplication)) {
    return { ok: false, detail: "must not overlap the application/release directory" };
  }
  const segments = resolvedData.split(path.sep).map((segment) => segment.toLowerCase());
  if (segments.includes("releases") || segments.includes("current")) {
    return { ok: false, detail: "must not be inside a current/ or releases/ code path" };
  }
  return { ok: true, detail: resolvedData };
}

export function assertProductionDataDirSafe() {
  if (env.NODE_ENV !== "production") return;
  const safety = productionDataDirSafety(env.MWI_DATA_DIR, env.dataDir, env.projectRoot);
  if (!safety.ok) throw new Error(`Production MWI_DATA_DIR ${safety.detail}.`);
}

export function productionConfigChecks(): Check[] {
  const callback = `${env.PUBLIC_BASE_URL.replace(/\/$/, "")}${GOOGLE_OAUTH_CALLBACK_PATH}`;
  const frontendDirectoryExists = fs.existsSync(env.webDistDir) && fs.statSync(env.webDistDir).isDirectory();
  let cloudflareConfiguration: { ok: boolean; detail: string } = { ok: false, detail: "disabled" };
  let cloudflareAdministrators: { ok: boolean; detail: string } = { ok: false, detail: "configuration invalid" };
  try {
    const cloudflare = cloudflareAccessConfig();
    cloudflareConfiguration = requiredCloudflareAccessCheck(cloudflare.enabled);
    cloudflareAdministrators = {
      ok: cloudflare.adminEmails.size > 0,
      detail: cloudflare.adminEmails.size > 0 ? `${cloudflare.adminEmails.size} configured` : "none configured"
    };
  } catch (error) {
    cloudflareConfiguration = { ok: false, detail: error instanceof Error ? error.message : "invalid configuration" };
  }
  const dataDirSafety = productionDataDirSafety(env.MWI_DATA_DIR, env.dataDir, env.projectRoot);
  let dataDirWritable = false;
  try {
    fs.accessSync(env.dataDir, fs.constants.R_OK | fs.constants.W_OK);
    dataDirWritable = true;
  } catch {
    dataDirWritable = false;
  }
  return [
    { name: "NODE_ENV", ok: env.NODE_ENV === "production", detail: env.NODE_ENV },
    { name: "HOST", ok: env.HOST === "127.0.0.1", detail: env.HOST },
    { name: "PORT", ok: Number.isInteger(env.PORT) && env.PORT > 0, detail: String(env.PORT) },
    { name: "PUBLIC_BASE_URL", ok: env.PUBLIC_BASE_URL.startsWith("https://"), detail: env.PUBLIC_BASE_URL },
    { name: "MWI_DATA_DIR", ...dataDirSafety },
    { name: "MWI_DATA_DIR writable", ok: dataDirWritable, detail: env.dataDir },
    { name: "SESSION_SECRET", ok: present(env.SESSION_SECRET) && (env.SESSION_SECRET?.length ?? 0) >= 32, detail: present(env.SESSION_SECRET) ? "set" : "missing" },
    { name: "OWNER_EMAIL", ok: present(env.OWNER_EMAIL) && !isPlaceholderEnvValue(env.OWNER_EMAIL) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.OWNER_EMAIL ?? ""), detail: present(env.OWNER_EMAIL) ? "set" : "missing" },
    { name: "GOOGLE_PROJECT_ID", ok: present(env.GOOGLE_PROJECT_ID), detail: present(env.GOOGLE_PROJECT_ID) ? "set" : "missing" },
    { name: "GOOGLE_CLIENT_ID", ok: present(env.GOOGLE_CLIENT_ID), detail: present(env.GOOGLE_CLIENT_ID) ? "set" : "missing" },
    { name: "GOOGLE_CLIENT_SECRET", ok: present(env.GOOGLE_CLIENT_SECRET), detail: present(env.GOOGLE_CLIENT_SECRET) ? "set" : "missing" },
    { name: "GOOGLE_REDIRECT_URI", ok: env.GOOGLE_REDIRECT_URI === callback, detail: env.GOOGLE_REDIRECT_URI },
    { name: "Google OAuth configured", ok: isGoogleOAuthConfigured(), detail: isGoogleOAuthConfigured() ? "configured" : "missing variables" },
    { name: "Google scopes", ok: !GOOGLE_SCOPES.some((scope) => scope.includes("spreadsheets")), detail: GOOGLE_SCOPES.join(", ") },
    { name: "Cloudflare Access", ...cloudflareConfiguration },
    { name: "Cloudflare administrator override", ...cloudflareAdministrators },
    { name: "Built frontend directory", ok: frontendDirectoryExists, detail: env.webDistDir },
    { name: "Built frontend index", ok: fs.existsSync(path.join(env.webDistDir, "index.html")), detail: path.join(env.webDistDir, "index.html") }
  ];
}

export function validateProductionConfig() {
  if (env.NODE_ENV !== "production") return;
  const checks = productionConfigChecks();
  const failed = checks.filter((check) => !check.ok);
  if (failed.length > 0) {
    const summary = failed.map((check) => `${check.name}: ${check.detail}`).join("; ");
    throw new Error(`Production configuration is not ready: ${summary}`);
  }
}

export function assertFrontendBuildReady() {
  if (env.NODE_ENV !== "production") return;
  if (!fs.existsSync(env.webDistDir) || !fs.statSync(env.webDistDir).isDirectory()) {
    const message = `Frontend production build directory is missing. Run npm run build before starting production. Expected ${env.webDistDir}`;
    console.error(message);
    throw new Error(message);
  }
  const indexPath = path.join(env.webDistDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    const message = `Frontend production build is missing index.html. Run npm run build before starting production. Expected ${indexPath}`;
    console.error(message);
    throw new Error(message);
  }
}
