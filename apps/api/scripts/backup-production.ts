process.env.NODE_ENV = "production";

const path = await import("node:path");
const { default: Database } = await import("better-sqlite3");
const { env } = await import("../src/config/env.js");
const { createProductionBackup } = await import("../src/services/productionBackup.js");

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

if (env.NODE_ENV !== "production") {
  throw new Error("backup:production must be run in production mode.");
}
if (!env.MWI_DATA_DIR) {
  throw new Error("MWI_DATA_DIR is required for production backups.");
}

const backupDir = path.join(env.dataDir, "backups", `backup-${timestamp()}`);
await createProductionBackup({
  dataDir: env.dataDir,
  databasePath: env.databasePath,
  backupDir,
  backupDatabase: async (destination: string) => {
    const db = new Database(env.databasePath, { readonly: true, fileMustExist: true });
    try {
      await db.backup(destination);
    } finally {
      db.close();
    }
  }
});

console.log(`Production backup created at ${backupDir}`);
