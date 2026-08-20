import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-bootstrap-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "bootstrap.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";

const { getDb } = await import("./database.js");
const { migrate } = await import("./schema.js");
const { UserRepository } = await import("./repository.js");

test("startup migration is recorded, idempotent, and preserves existing data", () => {
  const db = getDb();
  db.prepare("INSERT INTO instructions (id, part_number, title, source_doc_id, source_doc_url) VALUES (?, ?, ?, ?, ?)")
    .run("existing-instruction", "ASM-KEEP", "Keep Me", "doc", "https://docs.google.com/document/d/doc/edit");
  migrate(db);
  const migration = db.prepare("SELECT name FROM schema_migrations WHERE name = ?").get("auth_accounts_sessions_v1") as { name: string } | undefined;
  assert.equal(migration?.name, "auth_accounts_sessions_v1");
  const kept = db.prepare("SELECT title FROM instructions WHERE id = ?").get("existing-instruction") as { title: string } | undefined;
  assert.equal(kept?.title, "Keep Me");
});

test("startup never promotes an existing Google engineer", () => {
  const users = new UserRepository();
  const engineer = users.createGoogleAccount({ displayName: "Engineer One", email: "engineer@example.com", role: "engineer" });
  const promoted = users.initializeAdminBootstrapFromExistingGoogleAccount();
  assert.equal(promoted, null);
  assert.equal(users.getUser(engineer.id)?.role, "engineer");
  assert.equal(users.bootstrapCompleted(), false);
});
