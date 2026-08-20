import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-production-contract-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "module.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";

const { migrate } = await import("./schema.js");
const apiPackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { env } = await import("../config/env.js");

function checks(db: Database.Database) {
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
}

test("fresh and representative legacy databases migrate with production contract integrity", () => {
  const fresh = new Database(path.join(root, "fresh.sqlite"));
  migrate(fresh);
  const freshColumns = new Set((fresh.prepare("PRAGMA table_info(production_jobs)").all() as Array<{ name: string }>).map((row) => row.name));
  assert.equal(freshColumns.has("work_order_id"), true);
  assert.equal(freshColumns.has("product_id"), false);
  assert.equal(freshColumns.has("product_build_id"), false);
  for (const table of ["production_job_timing_intervals", "qc_timing_intervals", "production_job_deletion_audits", "deletion_operations", "teams", "user_teams", "production_job_teams"]) {
    assert.ok(fresh.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  }
  assert.deepEqual(
    (fresh.prepare("SELECT name FROM teams WHERE active = 1 ORDER BY name").all() as Array<{ name: string }>).map((team) => team.name),
    ["Adhesives", "Batteries", "Electrical", "Mechanical"]
  );
  assert.ok(fresh.prepare("SELECT name FROM schema_migrations WHERE name = 'technician_teams_v1'").get());
  assert.ok(fresh.prepare("SELECT name FROM schema_migrations WHERE name = 'team_job_type_column_retired_v1'").get());
  assert.equal((fresh.prepare("PRAGMA table_info(teams)").all() as Array<{ name: string }>).some((column) => column.name === "job_type"), false);
  assert.ok(fresh.prepare("SELECT name FROM schema_migrations WHERE name = 'qc_timing_intervals_v1'").get());
  assert.ok(fresh.prepare("SELECT name FROM schema_migrations WHERE name = 'final_products_retired_v1'").get());
  assert.ok(fresh.prepare("SELECT name FROM schema_migrations WHERE name = 'production_workflow_hardening_v2'").get());
  for (const table of ["users", "instructions", "document_versions", "production_jobs", "job_sessions", "technician_page_timings", "qc_timing_intervals"]) {
    assert.equal((fresh.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count, 0, `${table} must start empty`);
  }
  checks(fresh);
  fresh.close();

  const legacy = new Database(path.join(root, "legacy.sqlite"));
  migrate(legacy);
  legacy.pragma("foreign_keys = OFF");
  legacy.exec("DROP TABLE production_job_timing_intervals; DROP TABLE qc_timing_intervals; DROP TABLE production_job_deletion_audits; DROP TABLE deletion_operations; DROP TABLE production_job_teams; DROP TABLE user_teams; DROP TABLE teams; DELETE FROM schema_migrations WHERE name IN ('technician_teams_v1', 'qc_timing_intervals_v1');");
  const legacyColumns = (legacy.prepare("PRAGMA table_info(production_jobs)").all() as Array<{ name: string }>).map((row) => row.name).filter((name) => name !== "work_order_id");
  const selected = legacyColumns.map((name) => `"${name}"`).join(", ");
  legacy.exec(`CREATE TABLE production_jobs_legacy AS SELECT ${selected} FROM production_jobs; DROP TABLE production_jobs; ALTER TABLE production_jobs_legacy RENAME TO production_jobs; CREATE UNIQUE INDEX production_jobs_legacy_id ON production_jobs(id);`);
  legacy.pragma("foreign_keys = ON");
  migrate(legacy);
  const migratedColumns = new Set((legacy.prepare("PRAGMA table_info(production_jobs)").all() as Array<{ name: string }>).map((row) => row.name));
  assert.equal(migratedColumns.has("work_order_id"), true);
  assert.equal(migratedColumns.has("product_id"), false);
  assert.equal(migratedColumns.has("product_build_id"), false);
  checks(legacy);
  legacy.close();

  const retired = new Database(path.join(root, "retired-products.sqlite"));
  migrate(retired);
  retired.exec(`
    DELETE FROM schema_migrations WHERE name = 'final_products_retired_v1';
    CREATE TABLE products (id TEXT PRIMARY KEY);
    CREATE TABLE product_assemblies (product_id TEXT, instruction_id TEXT);
    CREATE TABLE product_builds (id TEXT PRIMARY KEY);
    ALTER TABLE production_jobs ADD COLUMN product_id TEXT;
    ALTER TABLE production_jobs ADD COLUMN product_build_id TEXT;
  `);
  migrate(retired);
  const retiredColumns = new Set((retired.prepare("PRAGMA table_info(production_jobs)").all() as Array<{ name: string }>).map((row) => row.name));
  assert.equal(retiredColumns.has("product_id"), false);
  assert.equal(retiredColumns.has("product_build_id"), false);
  for (const table of ["products", "product_assemblies", "product_builds"]) {
    assert.equal(retired.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), undefined);
  }
  checks(retired);
  retired.close();
});

function runContender(databasePath: string, readyPath: string, goPath: string, technicianId: string) {
  const script = String.raw`
const Database = require("better-sqlite3");
const fs = require("node:fs");
const crypto = require("node:crypto");
const [databasePath, readyPath, goPath, technicianId] = process.argv.slice(1);
const db = new Database(databasePath);
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");
fs.writeFileSync(readyPath, "ready");
const deadline = Date.now() + 10000;
while (!fs.existsSync(goPath) && Date.now() < deadline) {}
const start = db.transaction(() => {
  const result = db.prepare("UPDATE production_jobs SET status = 'IN_PROGRESS', started_by_technician_id = ?, started_at = coalesce(started_at, CURRENT_TIMESTAMP) WHERE id = 'race-job' AND status IN ('AVAILABLE', 'ASSIGNED') AND started_by_technician_id IS NULL").run(technicianId);
  if (result.changes === 1) db.prepare("INSERT INTO production_job_timing_intervals (id, production_job_id, technician_user_id) VALUES (?, 'race-job', ?)").run(crypto.randomUUID(), technicianId);
  return result.changes;
});
const changes = start.immediate();
process.stdout.write(String(changes));
db.close();
`;
  return new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", script, databasePath, readyPath, goPath, technicianId], { cwd: apiPackageRoot });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve(Number(stdout)) : reject(new Error(stderr || `contender exited ${code}`)));
  });
}

test("two independent SQLite connections produce exactly one durable Start owner and open timing interval", async () => {
  const databasePath = path.join(root, "race.sqlite");
  const db = new Database(databasePath);
  migrate(db);
  const users: string[] = [crypto.randomUUID(), crypto.randomUUID()];
  for (const [index, userId] of users.entries()) {
    db.prepare("INSERT INTO users (id, display_name, role, account_type) VALUES (?, ?, 'technician', 'technician_pin')").run(userId, `Race ${index}`);
  }
  db.prepare("INSERT INTO instructions (id, part_number, title) VALUES ('race-instruction', 'RACE-ASM', 'Race Instruction')").run();
  db.prepare("INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id) VALUES ('race-order', 'WO-RACE', 'RACE-ASM', 0, '', 'race-instruction')").run();
  db.prepare("INSERT INTO production_jobs (id, instruction_id, work_order_id, assembly_number, assigned_group) VALUES ('race-job', 'race-instruction', 'race-order', 'RACE-ASM', 'floor')").run();
  db.close();

  const goPath = path.join(root, "race-go");
  const readyPaths = users.map((_, index) => path.join(root, `race-ready-${index}`));
  const contenders = users.map((userId, index) => runContender(databasePath, readyPaths[index], goPath, userId));
  const contenderResults = Promise.all(contenders);
  const deadline = Date.now() + 10_000;
  while (readyPaths.some((ready) => !fs.existsSync(ready)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(readyPaths.every((ready) => fs.existsSync(ready)), true);
  fs.writeFileSync(goPath, "go");
  assert.deepEqual((await contenderResults).sort(), [0, 1]);

  const verify = new Database(databasePath);
  const owner = verify.prepare("SELECT started_by_technician_id as ownerId, status FROM production_jobs WHERE id = 'race-job'").get() as { ownerId: string; status: string };
  assert.equal(users.includes(owner.ownerId), true);
  assert.equal(owner.status, "IN_PROGRESS");
  assert.equal((verify.prepare("SELECT COUNT(*) as count FROM production_job_timing_intervals WHERE production_job_id = 'race-job' AND ended_at IS NULL").get() as { count: number }).count, 1);
  checks(verify);
  verify.close();
});

test("QC timing migration backfills an already-claimed review without counting queue time", () => {
  const databasePath = path.join(root, "qc-backfill.sqlite");
  const db = new Database(databasePath);
  migrate(db);
  db.prepare("INSERT INTO users (id, display_name, role, account_type) VALUES ('qc-backfill-user', 'QC Backfill', 'qc', 'google_oauth')").run();
  db.prepare("INSERT INTO instructions (id, part_number, title) VALUES ('qc-backfill-instruction', 'QC-BACKFILL', 'QC Backfill')").run();
  db.prepare("INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id) VALUES ('qc-backfill-order', 'WO-QC-BACKFILL', 'QC-BACKFILL', 0, '', 'qc-backfill-instruction')").run();
  db.prepare(
    `INSERT INTO production_jobs
      (id, instruction_id, work_order_id, assembly_number, assigned_group, status, submitted_review_type, qc_reviewer_id, qc_started_at)
     VALUES ('qc-backfill-job', 'qc-backfill-instruction', 'qc-backfill-order', 'QC-BACKFILL', 'floor', 'AWAITING_QC', 'IPQC', 'qc-backfill-user', '2026-08-10 12:00:00')`
  ).run();
  db.pragma("foreign_keys = OFF");
  db.exec("DROP TABLE qc_timing_intervals; DELETE FROM schema_migrations WHERE name = 'qc_timing_intervals_v1';");
  db.pragma("foreign_keys = ON");

  migrate(db);
  const interval = db.prepare(
    "SELECT qc_user_id as qcUserId, review_type as reviewType, started_at as startedAt, ended_at as endedAt FROM qc_timing_intervals WHERE production_job_id = 'qc-backfill-job'"
  ).get() as { qcUserId: string; reviewType: string; startedAt: string; endedAt: string | null };
  assert.deepEqual(interval, { qcUserId: "qc-backfill-user", reviewType: "IPQC", startedAt: "2026-08-10 12:00:00", endedAt: null });
  checks(db);
  db.close();
});

test("shared QC migration keeps one active document and preserves legacy IPQC history", () => {
  const db = new Database(path.join(root, "shared-qc-migration.sqlite"));
  migrate(db);
  db.exec("DROP INDEX idx_qc_documents_one_active_instruction; DELETE FROM schema_migrations WHERE name = 'shared_qc_document_per_instruction_v1';");
  db.prepare("INSERT INTO instructions (id, part_number, title) VALUES ('shared-qc-instruction', 'SHARED-QC', 'Shared QC')").run();
  db.prepare("INSERT INTO qc_documents (id, instruction_id, review_type, title, source_provider, current_version) VALUES (?, 'shared-qc-instruction', ?, ?, 'pdf', '')").run("shared-qc-final", "QC", "Shared Final QC");
  db.prepare("INSERT INTO qc_documents (id, instruction_id, review_type, title, source_provider, current_version) VALUES (?, 'shared-qc-instruction', ?, ?, 'pdf', '')").run("shared-qc-ipqc", "IPQC", "Legacy IPQC");

  migrate(db);

  assert.equal((db.prepare("SELECT requires_ipqc AS requiresIpqc FROM instructions WHERE id = 'shared-qc-instruction'").get() as { requiresIpqc: number }).requiresIpqc, 1);
  assert.deepEqual(db.prepare("SELECT id, review_type AS reviewType FROM qc_documents WHERE instruction_id = 'shared-qc-instruction' AND archived_at IS NULL").all(), [{ id: "shared-qc-final", reviewType: "QC" }]);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM qc_documents WHERE instruction_id = 'shared-qc-instruction'").get() as { count: number }).count, 2);
  assert.throws(() => db.prepare("INSERT INTO qc_documents (id, instruction_id, review_type, title, source_provider, current_version) VALUES ('shared-qc-extra', 'shared-qc-instruction', 'QC', 'Extra QC', 'pdf', '')").run());
  checks(db);
  db.close();
});

test("a new database connection completes a durable post-commit deletion journal entry at startup", () => {
  const databasePath = path.join(root, "restart-recovery.sqlite");
  const operationId = crypto.randomUUID();
  const quarantineDir = path.join(env.dataDir, "pending-deletes", operationId);
  const beforeRestart = new Database(databasePath);
  migrate(beforeRestart);
  beforeRestart.prepare(
    `INSERT INTO deletion_operations
      (id, entity_type, entity_id, state, entity_snapshot_json, artifacts_json, quarantine_dir)
     VALUES (?, 'instruction', 'already-db-deleted', 'DB_DELETED', '{}', '[]', ?)`
  ).run(operationId, quarantineDir);
  beforeRestart.close();

  const afterRestart = new Database(databasePath);
  migrate(afterRestart);
  assert.equal((afterRestart.prepare("SELECT state FROM deletion_operations WHERE id = ?").get(operationId) as { state: string }).state, "CLEANUP_COMPLETE");
  checks(afterRestart);
  afterRestart.close();
});
