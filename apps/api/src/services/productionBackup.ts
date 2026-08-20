import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeArtifactAtomically } from "./artifactStorage.js";

export type BackupFile = {
  path: string;
  sizeBytes: number;
  sha256: string;
};

export type ProductionBackupManifest = {
  version: 1;
  createdAt: string;
  database: BackupFile & { sourceName: string };
  artifacts: BackupFile[];
};

type BackupOptions = {
  dataDir: string;
  databasePath: string;
  backupDir: string;
  backupDatabase: (destination: string) => Promise<unknown>;
  now?: () => Date;
};

function isInside(root: string, candidate: string) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function portable(relative: string) {
  return relative.split(path.sep).join("/");
}

function native(relative: string) {
  return relative.split("/").join(path.sep);
}

function digest(filePath: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function describe(relative: string, filePath: string): BackupFile {
  return { path: portable(relative), sizeBytes: fs.statSync(filePath).size, sha256: digest(filePath) };
}

function validateRelativePath(relative: string) {
  const normalized = native(relative);
  if (!relative || path.isAbsolute(normalized) || normalized.split(path.sep).includes("..")) {
    throw new Error(`Backup manifest contains an invalid path: ${relative}`);
  }
  return normalized;
}

function copyArtifacts(dataDir: string, databasePath: string, backupRoot: string, artifactRoot: string) {
  const files: BackupFile[] = [];
  const resolvedDatabase = path.resolve(databasePath);
  const ignoredDatabaseFiles = new Set([resolvedDatabase, `${resolvedDatabase}-shm`, `${resolvedDatabase}-wal`]);

  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const source = path.join(directory, entry.name);
      const resolved = path.resolve(source);
      if (resolved === path.resolve(backupRoot) || ignoredDatabaseFiles.has(resolved)) continue;
      const stat = fs.lstatSync(source);
      if (stat.isSymbolicLink()) throw new Error(`Production backup refuses symbolic links: ${source}`);
      if (stat.isDirectory()) {
        visit(source);
        continue;
      }
      if (!stat.isFile()) throw new Error(`Production backup encountered an unsupported filesystem entry: ${source}`);
      const relative = path.relative(dataDir, source);
      const destination = path.join(artifactRoot, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(destination, 0o600);
      files.push(describe(relative, destination));
    }
  };

  visit(dataDir);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

export async function createProductionBackup(options: BackupOptions): Promise<ProductionBackupManifest> {
  const dataDir = path.resolve(options.dataDir);
  const databasePath = path.resolve(options.databasePath);
  const backupDir = path.resolve(options.backupDir);
  const backupRoot = path.join(dataDir, "backups");
  if (!isInside(backupRoot, backupDir)) throw new Error("Production backups must be created under the data backups directory.");
  if (!fs.existsSync(databasePath)) throw new Error(`Production database does not exist at ${databasePath}`);
  if (fs.existsSync(backupDir)) throw new Error(`Backup destination already exists at ${backupDir}`);

  try {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
    const databaseDir = path.join(backupDir, "database");
    const artifactRoot = path.join(backupDir, "artifacts");
    fs.mkdirSync(databaseDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });
    const databaseDestination = path.join(databaseDir, path.basename(databasePath));
    await options.backupDatabase(databaseDestination);
    if (!fs.existsSync(databaseDestination) || !fs.statSync(databaseDestination).isFile()) {
      throw new Error("Database backup did not create the expected file.");
    }
    fs.chmodSync(databaseDestination, 0o600);

    const databaseDescription = describe(path.join("database", path.basename(databasePath)), databaseDestination);
    const manifest: ProductionBackupManifest = {
      version: 1,
      createdAt: (options.now?.() ?? new Date()).toISOString(),
      database: { ...databaseDescription, sourceName: path.basename(databasePath) },
      artifacts: copyArtifacts(dataDir, databasePath, backupRoot, artifactRoot)
    };
    writeArtifactAtomically(path.join(backupDir, "manifest.json"), Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"));
    return manifest;
  } catch (error) {
    fs.rmSync(backupDir, { recursive: true, force: true });
    throw error;
  }
}

function copyVerified(source: string, destination: string, expected: BackupFile) {
  if (!fs.existsSync(source)) throw new Error(`Backup file is missing: ${expected.path}`);
  const sourceStat = fs.lstatSync(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error(`Backup file is invalid: ${expected.path}`);
  if (fs.statSync(source).size !== expected.sizeBytes || digest(source) !== expected.sha256) {
    throw new Error(`Backup checksum verification failed: ${expected.path}`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(destination, 0o600);
}

export function restoreProductionBackupToEmptyDirectory(backupDirInput: string, destinationDataDirInput: string) {
  const backupDir = path.resolve(backupDirInput);
  const destinationDataDir = path.resolve(destinationDataDirInput);
  const manifestPath = path.join(backupDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as ProductionBackupManifest;
  if (manifest.version !== 1 || !Array.isArray(manifest.artifacts)) throw new Error("Unsupported production backup manifest.");
  if (fs.existsSync(destinationDataDir)) {
    if (!fs.statSync(destinationDataDir).isDirectory() || fs.readdirSync(destinationDataDir).length > 0) {
      throw new Error("Production backup restore destination must be an empty directory.");
    }
  } else {
    fs.mkdirSync(destinationDataDir, { recursive: true, mode: 0o700 });
  }

  try {
    const databaseRelative = validateRelativePath(manifest.database.path);
    const databaseName = validateRelativePath(manifest.database.sourceName);
    if (path.basename(databaseName) !== databaseName) throw new Error("Database restore filename must be a single basename.");
    const databaseSource = path.resolve(backupDir, databaseRelative);
    if (!isInside(backupDir, databaseSource)) throw new Error("Database backup path escapes the backup directory.");
    copyVerified(databaseSource, path.join(destinationDataDir, databaseName), manifest.database);

    for (const artifact of manifest.artifacts) {
      const relative = validateRelativePath(artifact.path);
      const source = path.resolve(backupDir, "artifacts", relative);
      const artifactRoot = path.join(backupDir, "artifacts");
      if (!isInside(artifactRoot, source)) throw new Error("Artifact backup path escapes the backup directory.");
      copyVerified(source, path.join(destinationDataDir, relative), artifact);
    }
  } catch (error) {
    fs.rmSync(destinationDataDir, { recursive: true, force: true });
    throw error;
  }
}
