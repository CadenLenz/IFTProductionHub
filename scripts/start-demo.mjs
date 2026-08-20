import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const demoDir = path.join(root, ".demo-data");
const npmCommand = process.platform === "win32" ? "cmd.exe" : "npm";
const demoPort = process.env.PORT ?? "4000";
const demoBaseUrl = `http://localhost:${demoPort}`;
const baseEnv = {
  ...process.env,
  APP_ENV: "demo",
  ALLOW_DEMO_SEED: "true",
  MWI_DATA_DIR: demoDir,
  DATABASE_URL: path.join(demoDir, "demo.sqlite"),
  PUBLIC_BASE_URL: demoBaseUrl,
  PORT: demoPort,
  VITE_APP_ENV: "demo",
  VITE_API_BASE_URL: `${demoBaseUrl}/api`
};

const children = [
  spawn(npmCommand, process.platform === "win32" ? ["/d", "/s", "/c", "npm", "run", "start:demo:internal", "--workspace", "apps/api"] : ["run", "start:demo:internal", "--workspace", "apps/api"], { cwd: root, env: baseEnv, stdio: "inherit" }),
  spawn(npmCommand, process.platform === "win32" ? ["/d", "/s", "/c", "npm", "run", "dev:demo:internal", "--workspace", "apps/web"] : ["run", "dev:demo:internal", "--workspace", "apps/web"], { cwd: root, env: baseEnv, stdio: "inherit" })
];

function stopAll() {
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
}

for (const child of children) {
  child.on("exit", (code) => {
    if (code && code !== 0) {
      stopAll();
      process.exit(code);
    }
  });
}

process.on("SIGINT", () => {
  stopAll();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopAll();
  process.exit(0);
});
