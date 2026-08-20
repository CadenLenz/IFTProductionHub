import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(webRoot, "../..");
const viteEnvSourceDir = process.env.MWI_VITE_ENV_DIR ? path.resolve(process.env.MWI_VITE_ENV_DIR) : projectRoot;

function parseEnvLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  const separator = trimmed.indexOf("=");
  if (separator === -1) return null;
  const key = trimmed.slice(0, separator).trim();
  let value = trimmed.slice(separator + 1).trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1);
  }
  return { key, value };
}

function loadRootBuildEnv() {
  const result: Record<string, string> = {};
  const envPath = path.join(viteEnvSourceDir, ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const parsed = parseEnvLine(line);
      if (parsed && (parsed.key.startsWith("VITE_") || parsed.key === "MWI_HOST" || parsed.key === "HOST" || parsed.key === "PORT")) {
        result[parsed.key] = parsed.value;
      }
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if ((key.startsWith("VITE_") || key === "MWI_HOST" || key === "PORT") && value?.trim()) result[key] = value;
  }
  return result;
}

const rootBuildEnv = loadRootBuildEnv();
const rootViteEnv = Object.fromEntries(Object.entries(rootBuildEnv).filter(([key]) => key.startsWith("VITE_")));
const apiProxyTarget = (() => {
  try {
    if (rootViteEnv.VITE_API_BASE_URL && !rootViteEnv.VITE_API_BASE_URL.startsWith("/")) {
      return new URL(rootViteEnv.VITE_API_BASE_URL).origin;
    }
  } catch {
    // Fall through to the local API listener configured below.
  }
  const configuredHost = rootBuildEnv.MWI_HOST || rootBuildEnv.HOST;
  const host = ["0.0.0.0", "::"].includes(configuredHost) ? "127.0.0.1" : configuredHost || "127.0.0.1";
  const port = /^\d+$/.test(rootBuildEnv.PORT ?? "") ? rootBuildEnv.PORT : "3000";
  return new URL(`http://${host.includes(":") ? `[${host}]` : host}:${port}`).origin;
})();

export default defineConfig({
  envDir: webRoot,
  define: Object.fromEntries(
    Object.entries(rootViteEnv).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])
  ),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(webRoot, "./src")
    }
  },
  server: {
    port: 5173,
    proxy: {
      "/api": apiProxyTarget
    }
  }
});
