import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createProductionBackup, restoreProductionBackupToEmptyDirectory } from "./productionBackup.js";

test("backup and isolated restore cover every artifact tree while excluding live backup state", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-backup-test-"));
  const dataDir = path.join(root, "data");
  const databasePath = path.join(dataDir, "work_instructions.sqlite");
  const fixtures = new Map([
    ["published/current.pdf", Buffer.from("%PDF-current")],
    ["published/history/old.pdf", Buffer.from("%PDF-history")],
    ["published/qc/qc.pdf", Buffer.from("%PDF-qc")],
    ["acknowledgement-documents/original/doc.pdf", Buffer.from("%PDF-original")],
    ["acknowledgement-documents/signed/signed.pdf", Buffer.from("%PDF-signed")],
    ["signed-acknowledgements/legacy.pdf", Buffer.from("%PDF-legacy")],
    ["signed-artifacts/demo.pdf", Buffer.from("%PDF-demo")]
  ]);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(databasePath, Buffer.from("sqlite-fixture"));
  for (const [relative, bytes] of fixtures) {
    const target = path.join(dataDir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const ignoredBackupFile = path.join(dataDir, "backups", "older", "must-not-recurse.pdf");
  fs.mkdirSync(path.dirname(ignoredBackupFile), { recursive: true });
  fs.writeFileSync(ignoredBackupFile, "%PDF-ignore");

  const backupDir = path.join(dataDir, "backups", "backup-test");
  const manifest = await createProductionBackup({
    dataDir,
    databasePath,
    backupDir,
    backupDatabase: async (destination) => fs.copyFileSync(databasePath, destination),
    now: () => new Date("2026-08-04T12:00:00.000Z")
  });
  const restored = path.join(root, "restored");
  restoreProductionBackupToEmptyDirectory(backupDir, restored);

  assert.equal(manifest.artifacts.length, fixtures.size);
  for (const [relative, expected] of fixtures) {
    assert.deepEqual(fs.readFileSync(path.join(restored, relative)), expected);
  }
  assert.deepEqual(fs.readFileSync(path.join(restored, path.basename(databasePath))), Buffer.from("sqlite-fixture"));
  assert.equal(fs.existsSync(path.join(restored, "backups")), false);
  assert.equal(manifest.artifacts.every((item) => item.sha256 === crypto.createHash("sha256").update(fs.readFileSync(path.join(dataDir, item.path))).digest("hex")), true);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(backupDir, "database", path.basename(databasePath))).mode & 0o077, 0);
    assert.equal(fs.statSync(path.join(backupDir, "artifacts", "published", "current.pdf")).mode & 0o077, 0);
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test("restore rejects a database filename that escapes the isolated destination", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-backup-traversal-"));
  const dataDir = path.join(root, "data");
  const databasePath = path.join(dataDir, "work_instructions.sqlite");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(databasePath, "sqlite-fixture");
  const backupDir = path.join(dataDir, "backups", "backup-test");
  await createProductionBackup({
    dataDir,
    databasePath,
    backupDir,
    backupDatabase: async (destination) => fs.copyFileSync(databasePath, destination)
  });
  const manifestPath = path.join(backupDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { database: { sourceName: string } };
  manifest.database.sourceName = "../escaped.sqlite";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const destination = path.join(root, "isolated-restore");
  assert.throws(() => restoreProductionBackupToEmptyDirectory(backupDir, destination), /invalid path|single basename/i);
  assert.equal(fs.existsSync(path.join(root, "escaped.sqlite")), false);
  fs.rmSync(root, { recursive: true, force: true });
});
