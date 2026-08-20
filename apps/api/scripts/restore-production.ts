process.env.NODE_ENV = "production";

const crypto = await import("node:crypto");
const fs = await import("node:fs");
const path = await import("node:path");
const { default: Database } = await import("better-sqlite3");
const { env } = await import("../src/config/env.js");
const { restoreProductionBackupToEmptyDirectory } = await import("../src/services/productionBackup.js");

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function argumentValue(name: string) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const backupArgument = process.argv.slice(2).find((argument) => !argument.startsWith("--"));
const confirmation = argumentValue("--confirm");

if (!backupArgument) {
  throw new Error("Usage: npm run db:restore -- /absolute/path/to/backup --confirm RESTORE");
}
if (confirmation !== "RESTORE") {
  throw new Error("Restore refused. Pass --confirm RESTORE after stopping the application and verifying the selected backup.");
}
if (!env.MWI_DATA_DIR) {
  throw new Error("MWI_DATA_DIR is required for a production restore.");
}

const backupDir = path.resolve(backupArgument);
const dataDir = path.resolve(env.dataDir);
const parentDir = path.dirname(dataDir);
const stagingDir = path.join(parentDir, `.${path.basename(dataDir)}.restore-staging-${crypto.randomUUID()}`);
const safetyDir = path.join(parentDir, `${path.basename(dataDir)}.restore-safety-${timestamp()}`);

if (!fs.existsSync(path.join(backupDir, "manifest.json"))) {
  throw new Error(`Selected backup does not contain manifest.json: ${backupDir}`);
}

restoreProductionBackupToEmptyDirectory(backupDir, stagingDir);

const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, "manifest.json"), "utf8")) as {
  database?: { sourceName?: string };
};
const databaseName = manifest.database?.sourceName;
if (!databaseName || path.basename(databaseName) !== databaseName) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
  throw new Error("Backup manifest has an invalid database filename.");
}

const restoredDatabasePath = path.join(stagingDir, databaseName);
const restoredDb = new Database(restoredDatabasePath, { readonly: true, fileMustExist: true });
try {
  const integrity = restoredDb.pragma("integrity_check") as Array<{ integrity_check: string }>;
  const foreignKeys = restoredDb.pragma("foreign_key_check") as unknown[];
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok" || foreignKeys.length > 0) {
    throw new Error("Restored SQLite database failed integrity or foreign-key validation.");
  }
} catch (error) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
  throw error;
} finally {
  restoredDb.close();
}

let movedCurrentData = false;
try {
  if (fs.existsSync(dataDir)) {
    fs.renameSync(dataDir, safetyDir);
    movedCurrentData = true;
  }
  fs.renameSync(stagingDir, dataDir);

  const previousBackups = path.join(safetyDir, "backups");
  const restoredBackups = path.join(dataDir, "backups");
  if (movedCurrentData && fs.existsSync(previousBackups) && !fs.existsSync(restoredBackups)) {
    fs.renameSync(previousBackups, restoredBackups);
  }
} catch (error) {
  if (!fs.existsSync(dataDir) && movedCurrentData && fs.existsSync(safetyDir)) {
    fs.renameSync(safetyDir, dataDir);
  }
  if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true });
  throw error;
}

console.log(`Production data restored from ${backupDir}`);
if (movedCurrentData) console.log(`Previous data retained for recovery at ${safetyDir}`);
