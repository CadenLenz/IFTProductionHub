const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const activeReleasePath = process.env.MWI_ACTIVE_RELEASE_PATH || __dirname;
const envFile = process.env.MWI_ENV_FILE || path.join(activeReleasePath, ".env");
const nodeRuntime = process.env.MWI_NODE_PATH || path.join(os.homedir(), ".local", "bin", "node");
const productionDefaultPort = "3000";
let persistentEnv = {};

try {
  persistentEnv = require("dotenv").parse(fs.readFileSync(envFile));
} catch {
  // The application performs its own required environment validation.
}

const defaultDataDir = path.join(os.homedir(), "Library", "Application Support", "Manufacturing Work Instructions");
const productionPort = persistentEnv.PORT?.trim() || productionDefaultPort;
const logDir = persistentEnv.MWI_LOG_DIR?.trim() || path.join(persistentEnv.MWI_DATA_DIR?.trim() || defaultDataDir, "logs");
fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
if (!path.isAbsolute(nodeRuntime)) throw new Error("MWI_NODE_PATH must be absolute.");
fs.accessSync(nodeRuntime, fs.constants.X_OK);

module.exports = {
  apps: [
    {
      name: "manufacturing-work-instructions",
      cwd: activeReleasePath,
      script: path.join(activeReleasePath, "apps", "api", "dist", "scripts", "start-production.js"),
      interpreter: nodeRuntime,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      restart_delay: 3000,
      max_memory_restart: "768M",
      kill_timeout: 12000,
      listen_timeout: 10000,
      time: true,
      merge_logs: true,
      out_file: path.join(logDir, "application.out.log"),
      error_file: path.join(logDir, "application.error.log"),
      env: {
        NODE_ENV: "production",
        MWI_HOST: "127.0.0.1",
        PORT: productionPort,
        MWI_NODE_PATH: nodeRuntime,
        MWI_ACTIVE_RELEASE_PATH: activeReleasePath,
        MWI_ENV_FILE: envFile
      }
    }
  ]
};
