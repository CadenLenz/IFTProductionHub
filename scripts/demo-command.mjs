import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const command = process.argv[2];
const passThroughArgs = process.argv.slice(3);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const demoDir = path.join(root, ".demo-data");
const npmCommand = process.platform === "win32" ? "cmd.exe" : "npm";

const scriptByCommand = {
  seed: "demo:seed:internal",
  reset: "demo:reset:internal",
  verify: "demo:verify:internal"
};

if (!scriptByCommand[command]) {
  console.error("Usage: node scripts/demo-command.mjs <seed|reset|verify> [args...]");
  process.exit(1);
}

const npmArgs = ["run", scriptByCommand[command], "--workspace", "apps/api", "--", ...passThroughArgs];
const child = spawn(npmCommand, process.platform === "win32" ? ["/d", "/s", "/c", "npm", ...npmArgs] : npmArgs, {
  cwd: root,
  env: {
    ...process.env,
    APP_ENV: "demo",
    ALLOW_DEMO_SEED: "true",
    MWI_DATA_DIR: demoDir,
    DATABASE_URL: path.join(demoDir, "demo.sqlite"),
    PUBLIC_BASE_URL: "http://localhost:4000",
    PORT: process.env.PORT ?? "4000"
  },
  stdio: "inherit"
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`Demo command stopped by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
