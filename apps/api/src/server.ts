import fs from "node:fs";
import { env } from "./config/env.js";
import { createApp } from "./app.js";
import { UserRepository } from "./db/repository.js";
import { runTimeRetentionCleanup, scheduleTimeRetentionCleanup } from "./services/timeRetention.js";
import { assertProductionDataDirSafe, validateProductionConfig } from "./services/productionConfig.js";
import { getGoogleOAuthDiagnostics } from "./services/googleOAuth.js";
import { closeDb } from "./db/database.js";

assertProductionDataDirSafe();
fs.mkdirSync(env.dataDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(env.publishedDir, { recursive: true, mode: 0o700 });
fs.accessSync(env.dataDir, fs.constants.R_OK | fs.constants.W_OK);
fs.accessSync(env.publishedDir, fs.constants.R_OK | fs.constants.W_OK);
validateProductionConfig();
if (env.NODE_ENV === "development") {
  const diagnostics = getGoogleOAuthDiagnostics();
  console.info("Google OAuth runtime configuration", {
    loadedEnvFiles: diagnostics.environment.loadedEnvFiles,
    envFiles: diagnostics.environment.envFiles,
    rootEnvPath: diagnostics.environment.rootEnvPath,
    rootEnvMatchesExample: diagnostics.environment.rootEnvMatchesExample,
    variables: diagnostics.environment.variables.filter((item) =>
      ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI", "OWNER_EMAIL"].includes(item.name)
    )
  });
}
const users = new UserRepository();
users.repairOwnerAdministrator();
runTimeRetentionCleanup();
const retentionTimer = scheduleTimeRetentionCleanup();

const server = createApp().listen(env.PORT, env.HOST, () => {
  console.log(`Manufacturing Work Instructions API listening on http://${env.HOST}:${env.PORT}`);
});

let shuttingDown = false;
function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received. Shutting down Manufacturing Work Instructions.`);
  clearInterval(retentionTimer);
  const forceExit = setTimeout(() => {
    closeDb();
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(() => {
    clearTimeout(forceExit);
    closeDb();
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
