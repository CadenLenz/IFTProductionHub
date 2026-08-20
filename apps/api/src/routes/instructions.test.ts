import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-google-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "test.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_PROJECT_ID = "project";
process.env.GOOGLE_CLIENT_ID = `${"123456789012"}-${"instructionsabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
process.env.GOOGLE_CLIENT_SECRET = ["GOC", "SPX-", "instructionsSecret_123-ABCdef"].join("");
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { setDocumentProviderOverrideForTests } = await import("../services/documentProvider.js");
const { createApp } = await import("../app.js");
const { InstructionRepository, ProductionWorkflowRepository, TimeRepository, UserRepository } = await import("../db/repository.js");
const { getDb } = await import("../db/database.js");
const { migrate, recoverDeletionOperations } = await import("../db/schema.js");
const { env } = await import("../config/env.js");
const { hashPin } = await import("../services/authService.js");
const { PDFDocument, StandardFonts } = await import("pdf-lib");

const failingExports = new Set<string>();
setDocumentProviderOverrideForTests(() => ({
  name: "google",
  async validateDocument(documentId: string) {
    if (documentId === "missing") throw Object.assign(new Error("The Google Doc could not be found."), { status: 404 });
  },
  getEditUrl(documentId: string) {
    return `https://docs.google.com/document/d/${documentId}/edit`;
  },
  async exportAsPdf(documentId: string) {
    if (failingExports.has(documentId)) throw Object.assign(new Error("The PDF export failed. The currently published version was not changed."), { status: 502 });
    return Buffer.from("%PDF-google\n");
  }
}));

const app = createApp();
const engineerHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "engineer" };
const adminHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "administrator" };
const technicianHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "technician" };
const coreTechnicianHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "core_technician" };
const qcHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "qc" };
const productionManagerHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "production_manager" };

async function json(pathname: string, init?: RequestInit) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      ...init
    });
    const text = await response.text();
    return { response, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

async function sampleAcknowledgementPdf(text = "Acknowledgement document") {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([612, 792]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(text, { x: 72, y: 720, size: 16, font });
  return Buffer.from(await pdf.save());
}

async function sampleMultiPageAcknowledgementPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const first = pdf.addPage([612, 792]);
  first.drawText("Acknowledgement page one", { x: 72, y: 720, size: 16, font });
  const second = pdf.addPage([612, 792]);
  second.drawText("Acknowledgement page two", { x: 72, y: 720, size: 16, font });
  return Buffer.from(await pdf.save());
}

function decodedPdfStreams(buffer: Buffer) {
  const source = buffer.toString("latin1");
  const streams: string[] = [];
  const pattern = /<<(?:.|\n|\r)*?\/Filter\s*\/FlateDecode(?:.|\n|\r)*?>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    try {
      streams.push(zlib.inflateSync(Buffer.from(match[1], "latin1")).toString("latin1"));
    } catch {
      // Ignore unrelated streams in test inspection.
    }
  }
  return streams;
}

function pdfContainsText(buffer: Buffer, text: string) {
  const hex = Buffer.from(text, "latin1").toString("hex").toUpperCase();
  return decodedPdfStreams(buffer).some((stream) => stream.includes(hex));
}

test("stores the selected manufacturing job type with the instruction", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Pump Test",
      assemblyNumber: "  001-ABC  ",
      jobType: "Electrical",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-1/view?usp=sharing#heading=h.1"
    })
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.assemblyNumber, "001-ABC");
  assert.equal(result.body.data.title, "Pump Test");
  assert.equal(result.body.data.jobType, "Electrical");
  assert.equal(result.body.data.sourceDocumentUrl, "https://docs.google.com/document/d/google-doc-1/edit");
});

test("PDF uploads validate renamed and deleted job types against active database teams", async () => {
  const users = new UserRepository();
  const originalName = `Upload Team ${Date.now()}`;
  const renamedName = `${originalName} Renamed`;
  const team = users.createTeam(originalName);
  users.updateTeam(team.id, { name: renamedName });

  const oldName = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Stale Team Upload",
      assemblyNumber: `STALE-TEAM-${Date.now()}`,
      jobType: originalName,
      googleDocUrl: "https://docs.google.com/document/d/stale-team-upload/edit"
    })
  });
  assert.equal(oldName.response.status, 400);
  assert.equal(oldName.body.code, "JOB_TYPE_NOT_AVAILABLE");

  const assemblyNumber = `RENAMED-TEAM-${Date.now()}`;
  const query = new URLSearchParams({ assemblyNumber, name: "Renamed Team PDF", jobType: renamedName, revision: "A", originalFilename: "renamed-team.pdf" });
  const upload = await json(`/api/instructions/upload-pdf?${query}`, {
    method: "POST",
    headers: { ...engineerHeaders, "Content-Type": "application/pdf" },
    body: "%PDF-1.4\nrenamed team"
  });
  assert.equal(upload.response.status, 201);
  assert.equal(upload.body.data.instruction.jobType, renamedName);

  users.deleteTeam(team.id);
  const deletedQuery = new URLSearchParams({ assemblyNumber: `DELETED-TEAM-${Date.now()}`, name: "Deleted Team PDF", jobType: renamedName, revision: "A", originalFilename: "deleted-team.pdf" });
  const deleted = await json(`/api/instructions/upload-pdf?${deletedQuery}`, {
    method: "POST",
    headers: { ...engineerHeaders, "Content-Type": "application/pdf" },
    body: "%PDF-1.4\ndeleted team"
  });
  assert.equal(deleted.response.status, 400);
  assert.equal(deleted.body.code, "JOB_TYPE_NOT_AVAILABLE");
});

test("active and archived assembly numbers remain reserved but archived permanent deletion releases eligible numbers", async () => {
  const active = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Active Unique",
      assemblyNumber: "REUSE-ACTIVE",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-active/edit"
    })
  });
  assert.equal(active.response.status, 201);
  const duplicateActive = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Duplicate Active",
      assemblyNumber: "REUSE-ACTIVE",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-active-dupe/edit"
    })
  });
  assert.equal(duplicateActive.response.status, 409);
  assert.equal(duplicateActive.body.code, "ASSEMBLY_NUMBER_RESERVED");

  const archived = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Archived Unique",
      assemblyNumber: "REUSE-ARCHIVED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-archived/edit"
    })
  });
  assert.equal(archived.response.status, 201);
  const archiveResult = await json(`/api/instructions/${archived.body.data.id}`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(archiveResult.response.status, 204);
  const duplicateArchived = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Duplicate Archived",
      assemblyNumber: "REUSE-ARCHIVED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-archived-dupe/edit"
    })
  });
  assert.equal(duplicateArchived.response.status, 409);
  assert.equal(duplicateArchived.body.code, "ASSEMBLY_NUMBER_ARCHIVED");

  const disposable = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Disposable Unique",
      assemblyNumber: "REUSE-DELETED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-deleted/edit"
    })
  });
  assert.equal(disposable.response.status, 201);
  const activeDeleteResult = await json(`/api/instructions/${disposable.body.data.id}/permanent`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(activeDeleteResult.response.status, 409);
  assert.equal(activeDeleteResult.body.code, "INSTRUCTION_NOT_ARCHIVED");
  const archiveDisposable = await json(`/api/instructions/${disposable.body.data.id}`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(archiveDisposable.response.status, 204);
  const deleteResult = await json(`/api/instructions/archived/${disposable.body.data.id}/permanent`, { method: "DELETE", headers: adminHeaders });
  assert.equal(deleteResult.response.status, 204);
  const recreated = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Recreated Unique",
      assemblyNumber: "REUSE-DELETED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-deleted-new/edit"
    })
  });
  assert.equal(recreated.response.status, 201);
  const published = await json(`/api/instructions/${recreated.body.data.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);
});

test("archived permanent deletion of one MWI does not release other assembly numbers and deletes historical records", async () => {
  const kept = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Kept Assembly",
      assemblyNumber: "REUSE-KEPT",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-kept/edit"
    })
  });
  const removed = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Removed Assembly",
      assemblyNumber: "REUSE-REMOVED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-removed/edit"
    })
  });
  assert.equal(kept.response.status, 201);
  assert.equal(removed.response.status, 201);
  assert.equal((await json(`/api/instructions/${removed.body.data.id}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  assert.equal((await json(`/api/instructions/archived/${removed.body.data.id}/permanent`, { method: "DELETE", headers: adminHeaders })).response.status, 204);
  const duplicateKept = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Duplicate Kept",
      assemblyNumber: "REUSE-KEPT",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-kept-dupe/edit"
    })
  });
  assert.equal(duplicateKept.response.status, 409);

  const constrained = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Constrained Assembly",
      assemblyNumber: "REUSE-CONSTRAINED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-constrained/edit"
    })
  });
  assert.equal(constrained.response.status, 201);
  getDb()
    .prepare("INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run("reuse-constrained-work-order", "WO-REUSE-CONSTRAINED", "REUSE-CONSTRAINED", 1, "2026-07-27", constrained.body.data.id);
  assert.equal((await json(`/api/instructions/${constrained.body.data.id}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  const historicalDelete = await json(`/api/instructions/archived/${constrained.body.data.id}/permanent`, { method: "DELETE", headers: adminHeaders });
  assert.equal(historicalDelete.response.status, 204);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM work_orders WHERE instruction_id = ?").get(constrained.body.data.id) as { count: number }).count, 0);
  const duplicateConstrained = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Replacement Constrained",
      assemblyNumber: "REUSE-CONSTRAINED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-constrained-dupe/edit"
    })
  });
  assert.equal(duplicateConstrained.response.status, 201);
});

test("published MWIs must be archived before engineering permanent deletion removes controlled artifacts", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Published Archive Only",
      assemblyNumber: "REUSE-PUBLISHED",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-reuse-published/edit"
    })
  });
  assert.equal(created.response.status, 201);
  const published = await json(`/api/instructions/${created.body.data.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);
  const artifactPath = published.body.data.publication.snapshotPath;
  assert.equal(fs.existsSync(artifactPath), true);
  const deletePublished = await json(`/api/instructions/${created.body.data.id}/permanent`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(deletePublished.response.status, 409);
  assert.equal(deletePublished.body.code, "INSTRUCTION_NOT_ARCHIVED");
  assert.equal(fs.existsSync(artifactPath), true);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM document_versions WHERE instruction_id = ?").get(created.body.data.id) as { count: number }).count, 1);
  assert.equal((await json(`/api/instructions/${created.body.data.id}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  const archived = await json("/api/instructions/archived", { headers: engineerHeaders });
  const archivedInstruction = archived.body.data.find((instruction: { id: string }) => instruction.id === created.body.data.id);
  assert.equal(archivedInstruction.versionCount, 1);
  assert.equal(archivedInstruction.hasHistoricalRecords, false);
  assert.equal((await json(`/api/instructions/archived/${created.body.data.id}/permanent`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  assert.equal(fs.existsSync(artifactPath), false);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM document_versions WHERE instruction_id = ?").get(created.body.data.id) as { count: number }).count, 0);
});

test("interrupted archived MWI deletion hides the full graph, journals snapshots, and recovers with FK-safe cleanup", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Deletion Recovery Graph",
      assemblyNumber: "DELETE-RECOVERY-GRAPH",
      googleDocUrl: "https://docs.google.com/document/d/delete-recovery-graph/edit"
    })
  });
  const instructionId = created.body.data.id as string;
  const published = await json(`/api/instructions/${instructionId}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "recovery test", revision: "A" })
  });
  const mwiArtifact = published.body.data.publication.snapshotPath as string;
  const db = getDb();
  const version = db.prepare("SELECT id, document_id as documentId FROM document_versions WHERE instruction_id = ?").get(instructionId) as { id: string; documentId: string };
  const technician = new UserRepository().createTechnician({ displayName: "Deletion Audit Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  db.prepare(
    `INSERT INTO technician_acknowledgements
      (id, technician_user_id, technician_display_name_snapshot, document_id, document_version_id,
       assembly_number_snapshot, acknowledged_at, acknowledgement_statement)
     VALUES ('delete-recovery-ack', ?, ?, ?, ?, 'DELETE-RECOVERY-GRAPH', CURRENT_TIMESTAMP, 'Acknowledged')`
  ).run(technician.id, technician.displayName, version.documentId, version.id);

  const production = new ProductionWorkflowRepository();
  const job = production.createJob({
    instructionId,
    workOrderNumber: "WO-DELETE-RECOVERY",
    assignedGroup: "floor",
    priority: "normal"
  });
  production.startJob(job.id, technician);
  const viewingJob = new TimeRepository().startOrResumeJob({
    userId: technician.id,
    instructionId,
    assemblyNumber: "DELETE-RECOVERY-GRAPH",
    publication: published.body.data.publication
  }).job;
  const message = production.createMessage({ targetGroup: "floor", title: "Must remain", body: "Unrelated production message" });

  const qcDir = path.join(env.publishedDir, "qc", "delete-recovery");
  fs.mkdirSync(qcDir, { recursive: true });
  const qcArtifact = path.join(qcDir, "ipqc-a.pdf");
  fs.writeFileSync(qcArtifact, Buffer.from("%PDF-delete-recovery-qc\n"));
  const qcDocument = production.createQcDocument({ instructionId, reviewType: "IPQC", title: "Delete Recovery IPQC", sourceProvider: "pdf" });
  production.createQcDocumentVersion({
    qcDocumentId: qcDocument.id,
    versionNumber: "A",
    sourceType: "uploaded_pdf",
    artifactPath: qcArtifact,
    artifactFilename: "ipqc-a.pdf",
    artifactChecksum: "test-qc-checksum",
    sizeBytes: fs.statSync(qcArtifact).size,
    publishedBySnapshot: "Recovery test",
    publishedAt: new Date().toISOString()
  });

  assert.equal((await json(`/api/instructions/${instructionId}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  process.env.MWI_TEST_DELETE_FAULT = "after_quarantine";
  try {
    assert.throws(() => new InstructionRepository().permanentlyDeleteArchivedInstruction(instructionId), /Injected instruction deletion fault/);
  } finally {
    delete process.env.MWI_TEST_DELETE_FAULT;
  }

  const operation = db.prepare("SELECT id, state, entity_snapshot_json as snapshotJson, artifacts_json as artifactsJson, quarantine_dir as quarantineDir FROM deletion_operations WHERE entity_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(instructionId) as { id: string; state: string; snapshotJson: string; artifactsJson: string; quarantineDir: string };
  assert.equal(operation.state, "QUARANTINED");
  assert.equal((JSON.parse(operation.snapshotJson) as { acknowledgements: unknown[] }).acknowledgements.length, 1);
  const artifactPlan = JSON.parse(operation.artifactsJson) as Array<{ originalPath: string; quarantinePath: string; checksum: string }>;
  assert.equal(artifactPlan.some((artifact) => path.resolve(artifact.originalPath) === path.resolve(mwiArtifact)), true);
  assert.equal(artifactPlan.some((artifact) => path.resolve(artifact.originalPath) === path.resolve(qcArtifact)), true);
  assert.equal(artifactPlan.every((artifact) => fs.existsSync(artifact.originalPath) && fs.existsSync(artifact.quarantinePath)), true);

  const activeList = await json("/api/instructions", { headers: engineerHeaders });
  assert.equal(activeList.body.data.some((instruction: { id: string }) => instruction.id === instructionId), false);
  assert.equal((await json(`/api/instructions/${instructionId}`, { headers: engineerHeaders })).response.status, 404);
  assert.equal((await json(`/api/instructions/${instructionId}/pdf`, { headers: technicianHeaders })).response.status, 404);
  assert.equal((await json(`/api/publications/${published.body.data.publication.id}/pdf`, { headers: engineerHeaders })).response.status, 404);
  const library = await json("/api/technician/instructions/search?search=DELETE-RECOVERY", { headers: technicianHeaders });
  assert.deepEqual(library.body.data, []);
  const activeJobs = await json("/api/production/jobs", { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(activeJobs.body.data.some((row: { id: string }) => row.id === job.id), false);

  recoverDeletionOperations(db, operation.id);
  assert.equal((db.prepare("SELECT state FROM deletion_operations WHERE id = ?").get(operation.id) as { state: string }).state, "CLEANUP_COMPLETE");
  assert.equal(fs.existsSync(mwiArtifact), false);
  assert.equal(fs.existsSync(qcArtifact), false);
  assert.equal(fs.existsSync(operation.quarantineDir), false);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM instructions WHERE id = ?").get(instructionId) as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM technician_acknowledgements WHERE id = 'delete-recovery-ack'").get() as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM qc_documents WHERE instruction_id = ?").get(instructionId) as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM production_jobs WHERE id = ?").get(job.id) as { count: number }).count, 0);
  const reconciledInterval = db.prepare("SELECT active_job_ids_json as activeIds, interval_ended_at as endedAt FROM job_timing_intervals WHERE user_id = ? ORDER BY interval_started_at DESC LIMIT 1").get(technician.id) as { activeIds: string; endedAt: string | null };
  assert.deepEqual(JSON.parse(reconciledInterval.activeIds), []);
  assert.ok(reconciledInterval.endedAt);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM job_sessions WHERE id = ?").get(viewingJob.id) as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM production_messages WHERE id = ?").get(message.id) as { count: number }).count, 1);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
});

test("startup migration finishes cleanup after a post-commit deletion interruption", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Post Commit Recovery",
      assemblyNumber: "DELETE-POST-COMMIT",
      googleDocUrl: "https://docs.google.com/document/d/delete-post-commit/edit"
    })
  });
  const instructionId = created.body.data.id as string;
  const published = await json(`/api/instructions/${instructionId}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "recovery test", revision: "A" })
  });
  const artifactPath = published.body.data.publication.snapshotPath as string;
  await json(`/api/instructions/${instructionId}`, { method: "DELETE", headers: engineerHeaders });
  process.env.MWI_TEST_DELETE_FAULT = "after_db_commit";
  try {
    assert.throws(() => new InstructionRepository().permanentlyDeleteArchivedInstruction(instructionId), /Injected instruction deletion fault/);
  } finally {
    delete process.env.MWI_TEST_DELETE_FAULT;
  }
  const db = getDb();
  const operation = db.prepare("SELECT id, state, quarantine_dir as quarantineDir FROM deletion_operations WHERE entity_id = ? ORDER BY created_at DESC LIMIT 1").get(instructionId) as { id: string; state: string; quarantineDir: string };
  assert.equal(operation.state, "DB_DELETED");
  assert.equal(fs.existsSync(artifactPath), true);
  migrate(db);
  assert.equal((db.prepare("SELECT state FROM deletion_operations WHERE id = ?").get(operation.id) as { state: string }).state, "CLEANUP_COMPLETE");
  assert.equal(fs.existsSync(artifactPath), false);
  assert.equal(fs.existsSync(operation.quarantineDir), false);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
  assert.deepEqual(db.pragma("integrity_check"), [{ integrity_check: "ok" }]);
});

test("accepts previous title and part number payload aliases", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      title: "Legacy Payload",
      partNumber: "003-GHI",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-legacy/edit"
    })
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.assemblyNumber, "003-GHI");
  assert.equal(result.body.data.title, "Legacy Payload");
});

test("accepts alternate cached frontend field aliases", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      instructionName: "Alternate Payload",
      assembly: "003-ALT",
      googleDocumentUrl: "https://docs.google.com/document/d/google-doc-alt/edit"
    })
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.assemblyNumber, "003-ALT");
  assert.equal(result.body.data.title, "Alternate Payload");
});

test("accepts Google Drive file links for Google Docs documents", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Drive Link",
      assemblyNumber: "004-JKL",
      googleDocUrl: "https://drive.google.com/file/d/google-doc-drive/view?usp=sharing"
    })
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.sourceDocumentId, "google-doc-drive");
  assert.equal(result.body.data.sourceDocumentUrl, "https://docs.google.com/document/d/google-doc-drive/edit");
});

test("rejects engineering changes without authorization", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    body: JSON.stringify({
      name: "Unauthorized",
      assemblyNumber: "UNAUTH",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-unauth/edit"
    })
  });
  assert.equal(result.response.status, 401);
});

test("engineers can toggle the assembly IPQC requirement without changing its document association", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ name: "IPQC Toggle Assembly", assemblyNumber: `IPQC-TOGGLE-${Date.now()}`, jobType: "General", googleDocUrl: "https://docs.google.com/document/d/ipqc-toggle-source/edit" })
  });
  assert.equal(created.response.status, 201);
  const before = created.body.data;
  const qcDocument = new ProductionWorkflowRepository().createQcDocument({ instructionId: before.id, reviewType: "QC", title: "Shared QC Document", sourceProvider: "pdf" });
  const toggled = await json(`/api/instructions/${before.id}/ipqc`, {
    method: "PATCH",
    headers: engineerHeaders,
    body: JSON.stringify({ requiresIpqc: true })
  });
  assert.equal(toggled.response.status, 200);
  assert.equal(toggled.body.data.requiresIpqc, true);
  assert.equal(toggled.body.data.sourceDocumentId, before.sourceDocumentId);
  assert.equal(toggled.body.data.currentPublicationId, before.currentPublicationId);
  assert.deepEqual(new ProductionWorkflowRepository().listQcDocuments().filter((document) => document.instructionId === before.id).map((document) => document.id), [qcDocument.id]);
});

test("rejects inaccessible source documents without creating an instruction", async () => {
  const result = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Bad Source",
      assemblyNumber: "BAD-SOURCE",
      googleDocUrl: "https://docs.google.com/document/d/missing/edit"
    })
  });
  assert.equal(result.response.status, 404);
  assert.equal(new InstructionRepository().getInstructionByAssemblyNumber("BAD-SOURCE"), undefined);
});

test("publishes Google Doc PDF and creates the stable publication endpoint", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const result = await json(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "B", notes: "release" })
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.publication.formalRevision, "B");
  assert.equal(result.body.data.publication.snapshotUrl, `/api/instructions/${instruction.id}/pdf`);
});

test("engineers can correct the current MWI revision without changing the PDF artifact", async () => {
  const assemblyNumber = `REV-CORRECTION-${Date.now()}`;
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ name: "Revision Correction", assemblyNumber, jobType: "Mechanical", googleDocUrl: "https://docs.google.com/document/d/revision-correction-doc/edit" })
  });
  assert.equal(created.response.status, 201);
  const instructionId = created.body.data.id as string;
  const published = await json(`/api/instructions/${instructionId}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);
  const artifactPath = published.body.data.publication.snapshotPath;
  const corrected = await json(`/api/instructions/${instructionId}/revision`, {
    method: "PATCH",
    headers: engineerHeaders,
    body: JSON.stringify({ revision: "Rev C" })
  });
  assert.equal(corrected.response.status, 200);
  assert.equal(corrected.body.data.formalRevision, "REV C");
  const repository = new InstructionRepository();
  assert.equal(repository.getCurrentPublication(instructionId)?.formalRevision, "REV C");
  assert.equal(repository.getCurrentPublication(instructionId)?.snapshotPath, artifactPath);
  assert.equal(repository.listDocumentVersions(instructionId).find((version) => version.status === "published")?.versionNumber, "REV C");
});

test("published PDF endpoint returns valid PDF bytes", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${publication.snapshotUrl}`, { headers: technicianHeaders });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /application\/pdf/);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString("utf8"), "%PDF-");
  } finally {
    server.close();
  }
});

test("republishing keeps immutable current and historical PDF versions", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const before = repo.getCurrentPublication(instruction.id)!;
  const beforePath = before.snapshotPath;
  const result = await json(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "C", notes: "replace current" })
  });
  assert.equal(result.response.status, 201);
  const after = repo.getCurrentPublication(instruction.id)!;
  assert.notEqual(after.id, before.id);
  assert.match(after.snapshotFilename, /\.pdf$/);
  assert.notEqual(after.snapshotPath, beforePath);
  assert.equal(fs.existsSync(after.snapshotPath), true);
  assert.equal(fs.existsSync(beforePath), true);
  assert.equal(repo.listDocumentVersions(instruction.id).length >= 2, true);
  const thirdPublish = await json(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "D", notes: "third current snapshot" })
  });
  assert.equal(thirdPublish.response.status, 201);
  const finalCurrent = repo.getCurrentPublication(instruction.id)!;
  assert.equal(finalCurrent.formalRevision, "D");
  assert.equal(fs.existsSync(finalCurrent.snapshotPath), true);
  const versionsAfterThirdPublish = repo.listDocumentVersions(instruction.id);
  assert.equal(versionsAfterThirdPublish.length >= 3, true);
  assert.equal(versionsAfterThirdPublish.filter((version) => version.status === "published").length, 1);
  const historyCount = getDb().prepare("SELECT COUNT(*) as count FROM publish_history").get() as { count: number };
  assert.equal(historyCount.count, 0);

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const oldTechnicianResponse = await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: technicianHeaders });
    assert.equal(oldTechnicianResponse.status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: coreTechnicianHeaders })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: qcHeaders })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: productionManagerHeaders })).status, 403);
    const oldEngineerResponse = await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: engineerHeaders });
    assert.equal(oldEngineerResponse.status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/publications/${before.id}/pdf`, { headers: adminHeaders })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/current-publication`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/current-publication`, { headers: technicianHeaders })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}${finalCurrent.snapshotUrl}`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/versions/${versionsAfterThirdPublish[0].id}/pdf`)).status, 401);
    const currentResponse = await fetch(`http://127.0.0.1:${port}${finalCurrent.snapshotUrl}`, { headers: technicianHeaders });
    assert.equal(currentResponse.status, 200);
    assert.match(currentResponse.headers.get("content-type") ?? "", /application\/pdf/);
    assert.equal(currentResponse.headers.get("cache-control"), "no-store, private");
    assert.equal((await fetch(`http://127.0.0.1:${port}${finalCurrent.snapshotUrl}`, { headers: coreTechnicianHeaders })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}${finalCurrent.snapshotUrl}`, { headers: qcHeaders })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}${finalCurrent.snapshotUrl}`, { headers: productionManagerHeaders })).status, 200);
  } finally {
    server.close();
  }
});

test("archived instructions do not expose current publication metadata by direct ID", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Archived Publication Metadata Guard",
      assemblyNumber: `ARCHIVE-METADATA-${Date.now()}`,
      googleDocUrl: "https://docs.google.com/document/d/archive-metadata-guard/edit"
    })
  });
  assert.equal(created.response.status, 201);
  const published = await json(`/api/instructions/${created.body.data.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);
  assert.equal((await json(`/api/instructions/${created.body.data.id}/current-publication`, { headers: technicianHeaders })).response.status, 200);
  assert.equal((await json(`/api/instructions/${created.body.data.id}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  const hidden = await json(`/api/instructions/${created.body.data.id}/current-publication`, { headers: technicianHeaders });
  assert.equal(hidden.response.status, 404);
  assert.equal(hidden.body.code, "INSTRUCTION_NOT_FOUND");
});

test("version history PDF links return exact immutable artifacts and reject unrelated versions", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const versions = repo.listDocumentVersions(instruction.id);
  assert.equal(versions.length >= 2, true);
  const [latest, previous] = versions;

  const otherCreate = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Unrelated Version Guard",
      assemblyNumber: "UNRELATED-VERSION",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-unrelated-version/edit"
    })
  });
  assert.equal(otherCreate.response.status, 201);
  const otherInstruction = repo.getInstructionByAssemblyNumber("UNRELATED-VERSION")!;
  const otherPublish = await json(`/api/instructions/${otherInstruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(otherPublish.response.status, 201);
  const unrelatedVersion = repo.listDocumentVersions(otherInstruction.id)[0];

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const latestResponse = await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/versions/${latest.id}/pdf`, { headers: engineerHeaders });
    const previousResponse = await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/versions/${previous.id}/pdf`, { headers: engineerHeaders });
    assert.equal(latestResponse.status, 200);
    assert.equal(previousResponse.status, 200);
    assert.match(latestResponse.headers.get("content-type") ?? "", /application\/pdf/);
    const latestBytes = Buffer.from(await latestResponse.arrayBuffer());
    const previousBytes = Buffer.from(await previousResponse.arrayBuffer());
    assert.equal(latestBytes.subarray(0, 5).toString(), "%PDF-");
    assert.equal(previousBytes.subarray(0, 5).toString(), "%PDF-");
    assert.notEqual(latest.id, previous.id);
    assert.notEqual(latest.artifactPath, previous.artifactPath);

    const unrelated = await fetch(`http://127.0.0.1:${port}/api/instructions/${instruction.id}/versions/${unrelatedVersion.id}/pdf`, { headers: engineerHeaders });
    assert.equal(unrelated.status, 404);

    await json(`/api/instructions/${otherInstruction.id}`, { method: "DELETE", headers: engineerHeaders });
    const archived = await fetch(`http://127.0.0.1:${port}/api/instructions/${otherInstruction.id}/versions/${unrelatedVersion.id}/pdf`, { headers: engineerHeaders });
    assert.equal(archived.status, 200);
  } finally {
    server.close();
  }
});

test("technician resolves only by Assembly Number and direct assembly route", async () => {
  const beforeActiveCount = (getDb().prepare("SELECT COUNT(*) as count FROM job_sessions").get() as { count: number }).count;
  const byAssembly = await json("/api/technician/resolve?assemblyNumber=001-ABC", { headers: technicianHeaders });
  assert.equal(byAssembly.response.status, 200);
  assert.equal(byAssembly.body.data.assemblyNumber, "001-ABC");
  assert.equal(byAssembly.body.data.instruction.sourceDocumentUrl, null);
  assert.equal(byAssembly.body.data.publication.snapshotPath, "");
  assert.equal(byAssembly.body.data.publication.sourceDocumentId, "");
  assert.equal(byAssembly.body.data.publication.snapshotUrl, `/api/instructions/${byAssembly.body.data.instruction.id}/pdf`);

  const byPart = await json("/api/technician/resolve?partNumber=001-ABC", { headers: technicianHeaders });
  assert.equal(byPart.response.status, 400);

  const direct = await json("/api/technician/instructions/001-ABC", { headers: technicianHeaders });
  assert.equal(direct.response.status, 200);
  assert.equal(direct.body.data.publication.id, byAssembly.body.data.publication.id);
  const afterActiveCount = (getDb().prepare("SELECT COUNT(*) as count FROM job_sessions").get() as { count: number }).count;
  assert.equal(afterActiveCount, beforeActiveCount);
});

test("PDF upload creates an immutable MWI document version without acknowledgement workflow", async () => {
  const result = await json("/api/instructions/upload-pdf?assemblyNumber=PDF-UPLOAD-1&name=Uploaded%20Instruction&revision=V1&originalFilename=uploaded.pdf", {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: Buffer.from("%PDF-uploaded\n")
  });
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.instruction.sourceProvider, "pdf");
  assert.equal(result.body.data.publication.formalRevision, "V1");
  assert.equal(fs.existsSync(result.body.data.publication.snapshotPath), true);
  assert.notEqual(path.basename(result.body.data.publication.snapshotPath), "current.pdf");

  const versions = await json(`/api/instructions/${result.body.data.instruction.id}/versions`, { headers: engineerHeaders });
  assert.equal(versions.response.status, 200);
  assert.equal(versions.body.data.length, 1);
  assert.equal(versions.body.data[0].sourceType, "uploaded_pdf");
  assert.equal(versions.body.data[0].acknowledgementRequired, false);
  assert.match(versions.body.data[0].artifactUrl, /\/api\/instructions\/.+\/versions\/.+\/pdf/);

  const currentVersion = await json("/api/technician/instructions/PDF-UPLOAD-1/current-version", { headers: technicianHeaders });
  assert.equal(currentVersion.response.status, 200);
  assert.equal(currentVersion.body.data.id, versions.body.data[0].id);
  assert.equal(currentVersion.body.data.acknowledgementRequired, false);
});

test("acknowledgement documents are separate from MWIs and create signed artifacts", async () => {
  const technicianId = "00000000-0000-4000-8000-000000000999";
  getDb()
    .prepare(
      `INSERT INTO users
        (id, display_name, disambiguation_label, role, account_type, active, must_change_pin, pin_hash)
       VALUES (?, 'Test Technician', 'First Shift', 'technician', 'technician_pin', 1, 0, ?)
       ON CONFLICT(id) DO UPDATE SET pin_hash = excluded.pin_hash, active = 1, role = 'technician', account_type = 'technician_pin'`
    )
    .run(technicianId, await hashPin("1234"));
  const users = new UserRepository();
  const selectedOnly = users.createTechnician({ displayName: "Selected Ack Tech", disambiguationLabel: "Second Shift", pinHash: await hashPin("5678"), mustChangePin: false });
  const acknowledgementTeam = users.createTeam(`Acknowledgement Mechanical ${Date.now()}`);
  users.setUserTeams(selectedOnly.id, [acknowledgementTeam.id]);
  const coreTechnician = users.createGoogleAccount({ displayName: "Core Ack Tech", email: `core-ack-${Date.now()}@example.com`, role: "core_technician" });
  const inactive = users.createTechnician({ displayName: "Inactive Ack Tech", pinHash: await hashPin("9876"), mustChangePin: false });
  users.updateUser(inactive.id, { active: false });

  const selectableTechnicians = await json("/api/acknowledgement-documents/technicians", { headers: engineerHeaders });
  assert.equal(selectableTechnicians.response.status, 200);
  assert.equal(selectableTechnicians.body.data.some((item: { id: string }) => item.id === selectedOnly.id), true);
  assert.equal(selectableTechnicians.body.data.some((item: { id: string; teams: Array<{ id: string }> }) => item.id === selectedOnly.id && item.teams.some((team) => team.id === acknowledgementTeam.id)), true);
  assert.equal(selectableTechnicians.body.data.some((item: { id: string; role: string }) => item.id === coreTechnician.id && item.role === "core_technician"), true);
  assert.equal(selectableTechnicians.body.data.some((item: { id: string }) => item.id === inactive.id), false);

  const pdfBytes = await sampleAcknowledgementPdf("Safety Rules");
  const upload = await json("/api/acknowledgement-documents/upload-pdf?name=Safety%20Rules&assignmentMode=all&originalFilename=safety.pdf", {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: pdfBytes
  });
  assert.equal(upload.response.status, 201);
  assert.equal(upload.body.data.name, "Safety Rules");
  assert.equal(upload.body.data.assignedCount >= 2, true);
  assert.equal(upload.body.data.viewedCount, 0);
  assert.equal(upload.body.data.signedCount, 0);

  const mwiSearch = await json("/api/technician/resolve?assemblyNumber=Safety%20Rules", { headers: technicianHeaders });
  assert.equal(mwiSearch.response.status, 404);
  const beforeTiming = (getDb().prepare("SELECT COUNT(*) as count FROM job_sessions").get() as { count: number }).count;
  const assigned = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(assigned.response.status, 200);
  const technicianAssignment = assigned.body.data.find((item: { documentId: string }) => item.documentId === upload.body.data.id);
  assert.ok(technicianAssignment);
  assert.equal(technicianAssignment.status, "not_viewed");
  const afterTiming = (getDb().prepare("SELECT COUNT(*) as count FROM job_sessions").get() as { count: number }).count;
  assert.equal(afterTiming, beforeTiming);

  const viewed = await json(`/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/viewed`, {
    method: "POST",
    headers: technicianHeaders
  });
  assert.equal(viewed.response.status, 200);
  assert.equal(viewed.body.data.status, "viewed");
  assert.ok(viewed.body.data.firstViewedAt);

  const stillAssigned = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(stillAssigned.response.status, 200);
  assert.equal(stillAssigned.body.data.some((item: { id: string; status: string }) => item.id === technicianAssignment.id && item.status === "viewed"), true);

  const detail = await json(`/api/acknowledgement-documents/${upload.body.data.id}`, { headers: engineerHeaders });
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.data.assignments.some((item: { technicianDisplayName: string }) => item.technicianDisplayName === "Inactive Ack Tech"), false);
  assert.equal(detail.body.data.assignments.some((item: { technicianUserId: string }) => item.technicianUserId === technicianId), true);

  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  let originalBytesBefore: Buffer;
  try {
    const original = await fetch(`http://127.0.0.1:${port}/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/pdf`, { headers: technicianHeaders });
    assert.equal(original.status, 200);
    assert.match(original.headers.get("content-type") ?? "", /application\/pdf/);
    originalBytesBefore = Buffer.from(await original.arrayBuffer());
  } finally {
    server.close();
  }

  const outOfBoundsSign = await json(`/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Test Technician", pageNumber: 1, normalizedX: 1.1, normalizedY: 0.05, fontSize: 24 })
  });
  assert.equal(outOfBoundsSign.response.status, 400);
  const afterRejectedSign = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(afterRejectedSign.body.data.some((item: { id: string; status: string }) => item.id === technicianAssignment.id && item.status === "viewed"), true);

  const missingFieldsSign = await json(`/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Test Technician", fontSize: 24 })
  });
  assert.equal(missingFieldsSign.response.status, 400);

  const sign = await json(`/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Test Technician", pageNumber: 1, normalizedX: 40 / 612, normalizedY: 40 / 792, fontSize: 24 })
  });
  assert.equal(sign.response.status, 201);
  assert.equal(sign.body.data.typedName, "Test Technician");
  assert.equal(sign.body.data.pageNumber, 1);
  assert.equal(sign.body.data.fontSize, 24);

  const duplicate = await json(`/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Test Technician", pageNumber: 1, normalizedX: 40 / 612, normalizedY: 40 / 792, fontSize: 24 })
  });
  assert.equal(duplicate.response.status, 409);

  const afterSign = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(afterSign.response.status, 200);
  assert.equal(afterSign.body.data.some((item: { id: string; status: string; signedPdfUrl?: string }) => item.id === technicianAssignment.id && item.status === "signed" && Boolean(item.signedPdfUrl)), true);

  const fetchServer = app.listen(0);
  await new Promise<void>((resolve) => fetchServer.once("listening", resolve));
  const fetchAddress = fetchServer.address();
  assert.equal(typeof fetchAddress, "object");
  const fetchPort = (fetchAddress as { port: number }).port;
  try {
    assert.equal((await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/pdf`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/signed-pdf`)).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/${upload.body.data.id}/assignments/${technicianAssignment.id}/signed-pdf`)).status, 401);
    const originalAfter = await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/pdf`, { headers: technicianHeaders });
    assert.equal(Buffer.compare(originalBytesBefore!, Buffer.from(await originalAfter.arrayBuffer())), 0);
    const signedForTechnician = await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/technician/assignments/${technicianAssignment.id}/signed-pdf`, { headers: technicianHeaders });
    assert.equal(signedForTechnician.status, 200);
    assert.match(signedForTechnician.headers.get("content-type") ?? "", /application\/pdf/);
    const signedTechnicianBytes = Buffer.from(await signedForTechnician.arrayBuffer());
    assert.equal(pdfContainsText(signedTechnicianBytes, "Test Technician"), true);
    const signedForEngineer = await fetch(`http://127.0.0.1:${fetchPort}/api/acknowledgement-documents/${upload.body.data.id}/assignments/${technicianAssignment.id}/signed-pdf`, { headers: engineerHeaders });
    assert.equal(signedForEngineer.status, 200);
    assert.match(signedForEngineer.headers.get("content-type") ?? "", /application\/pdf/);
    assert.equal(pdfContainsText(Buffer.from(await signedForEngineer.arrayBuffer()), "Test Technician"), true);
  } finally {
    fetchServer.close();
  }

  const selectedUpload = await json(`/api/acknowledgement-documents/upload-pdf?name=Selected%20Only&assignmentMode=selected&technicianUserIds=${coreTechnician.id}&originalFilename=selected.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: await sampleAcknowledgementPdf("Selected Only")
  });
  assert.equal(selectedUpload.response.status, 201);
  assert.equal(selectedUpload.body.data.assignedCount, 1);
  const selectedList = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(selectedList.body.data.some((item: { documentId: string }) => item.documentId === selectedUpload.body.data.id), false);
  const selectedDetail = await json(`/api/acknowledgement-documents/${selectedUpload.body.data.id}`, { headers: engineerHeaders });
  assert.equal(selectedDetail.body.data.assignments.length, 1);
  assert.equal(selectedDetail.body.data.assignments[0].technicianUserId, coreTechnician.id);
  const selectedAssignment = selectedDetail.body.data.assignments[0];
  const denied = await json(`/api/acknowledgement-documents/technician/assignments/${selectedAssignment.id}/pdf`, { headers: technicianHeaders });
  assert.equal(denied.response.status, 404);

  const multiPageUpload = await json("/api/acknowledgement-documents/upload-pdf?name=Multi%20Page%20Placement&assignmentMode=all&originalFilename=multi-page.pdf", {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: await sampleMultiPageAcknowledgementPdf()
  });
  assert.equal(multiPageUpload.response.status, 201);
  const multiPageAssignments = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  const multiPageAssignment = multiPageAssignments.body.data.find((item: { documentId: string }) => item.documentId === multiPageUpload.body.data.id);
  assert.ok(multiPageAssignment);
  const invalidPage = await json(`/api/acknowledgement-documents/technician/assignments/${multiPageAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Page Two Technician", pageIndex: 4, xRatio: 0.25, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.05, fontSize: 18 })
  });
  assert.equal(invalidPage.response.status, 400);
  const multiPageSign = await json(`/api/acknowledgement-documents/technician/assignments/${multiPageAssignment.id}/sign`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ typedName: "Page Two Technician", pageIndex: 1, xRatio: 0.25, yRatio: 0.1, widthRatio: 0.2, heightRatio: 0.05, fontSize: 18 })
  });
  assert.equal(multiPageSign.response.status, 201);
  assert.equal(multiPageSign.body.data.pageNumber, 2);
  assert.equal(multiPageSign.body.data.pageIndex, 1);
  const placementRow = getDb().prepare(
    `SELECT page_number as pageNumber, page_index as pageIndex, x_ratio as xRatio, y_ratio as yRatio,
            width_ratio as widthRatio, height_ratio as heightRatio, x, y, width, height, font_size as fontSize
       FROM acknowledgement_signatures_v2
      WHERE id = ?`
  ).get(multiPageSign.body.data.id) as {
    pageNumber: number;
    pageIndex: number;
    xRatio: number;
    yRatio: number;
    widthRatio: number;
    heightRatio: number;
    x: number;
    y: number;
    width: number;
    height: number;
    fontSize: number;
  };
  assert.equal(placementRow.pageNumber, 2);
  assert.equal(placementRow.pageIndex, 1);
  assert.equal(placementRow.xRatio, 0.25);
  assert.equal(placementRow.yRatio, 0.1);
  assert.equal(placementRow.widthRatio, 0.2);
  assert.equal(placementRow.heightRatio, 0.05);
  assert.equal(placementRow.fontSize, 18);
  assert.equal(Math.abs(placementRow.x - 153) < 0.01, true);
  assert.equal(Math.abs(placementRow.y - 673.2) < 0.01, true);
  assert.equal(Math.abs(placementRow.width - 122.4) < 0.01, true);
  assert.equal(Math.abs(placementRow.height - 39.6) < 0.01, true);

  const duplicateSelectedUpload = await json(`/api/acknowledgement-documents/upload-pdf?name=Duplicate%20Selected&assignmentMode=selected&technicianIds=${selectedOnly.id},${selectedOnly.id}&originalFilename=duplicate-selected.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: await sampleAcknowledgementPdf("Duplicate Selected")
  });
  assert.equal(duplicateSelectedUpload.response.status, 201);
  assert.equal(duplicateSelectedUpload.body.data.assignedCount, 1);
  const duplicateSelectedDetail = await json(`/api/acknowledgement-documents/${duplicateSelectedUpload.body.data.id}`, { headers: engineerHeaders });
  assert.equal(duplicateSelectedDetail.body.data.assignments.length, 1);

  const invalidSelectedUpload = await json(`/api/acknowledgement-documents/upload-pdf?name=Invalid%20Selected&assignmentMode=selected&technicianIds=${inactive.id}&originalFilename=invalid-selected.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: await sampleAcknowledgementPdf("Invalid Selected")
  });
  assert.equal(invalidSelectedUpload.response.status, 400);
  assert.equal(invalidSelectedUpload.body.code, "INVALID_TECHNICIAN_SELECTION");

  const ownedFiles = (getDb()
    .prepare(
      `SELECT file_path as filePath
       FROM acknowledgement_artifacts_v2
       WHERE id IN (
         SELECT original_artifact_id FROM acknowledgement_documents_v2 WHERE id = ?
         UNION
         SELECT s.signed_artifact_id
         FROM acknowledgement_signatures_v2 s
         JOIN acknowledgement_assignments_v2 a ON a.id = s.assignment_id
         WHERE a.document_id = ?
       )`
    )
    .all(upload.body.data.id, upload.body.data.id) as Array<{ filePath: string }>).map((row) => row.filePath);
  assert.equal(ownedFiles.length >= 2, true);
  assert.equal(ownedFiles.every((filePath) => fs.existsSync(filePath)), true);

  const archiveAck = await json(`/api/acknowledgement-documents/${upload.body.data.id}`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(archiveAck.response.status, 204);
  const activeAckList = await json("/api/acknowledgement-documents", { headers: engineerHeaders });
  assert.equal(activeAckList.body.data.some((item: { id: string }) => item.id === upload.body.data.id), false);
  const hiddenFromTechnician = await json("/api/acknowledgement-documents/technician", { headers: technicianHeaders });
  assert.equal(hiddenFromTechnician.body.data.some((item: { documentId: string }) => item.documentId === upload.body.data.id), false);
  const archivedAckList = await json("/api/acknowledgement-documents/archived", { headers: engineerHeaders });
  assert.equal(archivedAckList.body.data.some((item: { id: string }) => item.id === upload.body.data.id), true);

  const restoredAck = await json(`/api/acknowledgement-documents/archived/${upload.body.data.id}/restore`, { method: "POST", headers: engineerHeaders });
  assert.equal(restoredAck.response.status, 200);
  const restoredActiveAckList = await json("/api/acknowledgement-documents", { headers: engineerHeaders });
  assert.equal(restoredActiveAckList.body.data.some((item: { id: string }) => item.id === upload.body.data.id), true);

  assert.equal((await json(`/api/acknowledgement-documents/${upload.body.data.id}`, { method: "DELETE", headers: engineerHeaders })).response.status, 204);
  const deletedAck = await json(`/api/acknowledgement-documents/archived/${upload.body.data.id}/permanent`, { method: "DELETE", headers: engineerHeaders });
  assert.equal(deletedAck.response.status, 204);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM acknowledgement_documents_v2 WHERE id = ?").get(upload.body.data.id) as { count: number }).count, 0);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM acknowledgement_assignments_v2 WHERE document_id = ?").get(upload.body.data.id) as { count: number }).count, 0);
  assert.equal(ownedFiles.some((filePath) => fs.existsSync(filePath)), false);
});

test("timing submissions are idempotent per session and page", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;
  const body = {
    sessionId: "00000000-0000-4000-8000-000000000001",
    technicianName: "Tech 1",
    instructionId: instruction.id,
    assemblyNumber: instruction.assemblyNumber,
    publicationId: publication.id,
    pageNumber: 1,
    activeSeconds: 10,
    sessionStartedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString()
  };
  const first = await json("/api/technician/timing", { method: "POST", headers: technicianHeaders, body: JSON.stringify(body) });
  const retry = await json("/api/technician/timing", { method: "POST", headers: technicianHeaders, body: JSON.stringify(body) });
  assert.equal(first.response.status, 204);
  assert.equal(retry.response.status, 204);
  const report = await json(`/api/instructions/${instruction.id}/time-report`, { headers: engineerHeaders });
  assert.equal(report.response.status, 200);
  assert.equal(report.body.data[0].activeSeconds, 10);
});

test("legacy timing session IDs cannot be reused across users or publications", async () => {
  const repository = new InstructionRepository();
  const instruction = repository.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repository.getCurrentPublication(instruction.id)!;
  const users = new UserRepository();
  const first = users.createTechnician({ displayName: `Timing Owner ${Date.now()}`, pinHash: await hashPin("1200"), mustChangePin: false });
  const second = users.createTechnician({ displayName: `Timing Intruder ${Date.now()}`, pinHash: await hashPin("1201"), mustChangePin: false });
  const base = {
    sessionId: `legacy-owned-${Date.now()}`,
    technicianName: first.displayName,
    userId: first.id,
    instructionId: instruction.id,
    assemblyNumber: instruction.assemblyNumber,
    publicationId: publication.id,
    pageNumber: 1,
    activeSeconds: 10,
    sessionStartedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString()
  };
  repository.recordPageTiming(base);
  assert.throws(
    () => repository.recordPageTiming({ ...base, userId: second.id, technicianName: second.displayName, activeSeconds: 99 }),
    (error: unknown) => (error as { code?: string }).code === "VIEWING_SESSION_NOT_FOUND"
  );
  assert.throws(
    () => repository.recordPageTiming({ ...base, publicationId: "00000000-0000-4000-8000-000000000123", activeSeconds: 99 }),
    (error: unknown) => (error as { code?: string }).code === "TIMING_PUBLICATION_MISMATCH"
  );
  const stored = getDb().prepare("SELECT active_seconds as activeSeconds, user_id as userId FROM technician_page_timings WHERE session_id = ? AND page_number = 1").get(base.sessionId) as { activeSeconds: number; userId: string };
  assert.deepEqual(stored, { activeSeconds: 10, userId: first.id });
});

test("a null-owned pre-auth timing session can be claimed once by the matching authenticated user", async () => {
  const repository = new InstructionRepository();
  const instruction = repository.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repository.getCurrentPublication(instruction.id)!;
  const users = new UserRepository();
  const owner = users.createTechnician({ displayName: `Legacy Timing Owner ${Date.now()}`, pinHash: await hashPin("2200"), mustChangePin: false });
  const intruder = users.createTechnician({ displayName: `Legacy Timing Intruder ${Date.now()}`, pinHash: await hashPin("2201"), mustChangePin: false });
  const base = {
    sessionId: `legacy-null-owner-${Date.now()}`,
    technicianName: owner.displayName,
    userId: null,
    instructionId: instruction.id,
    assemblyNumber: instruction.assemblyNumber,
    publicationId: publication.id,
    pageNumber: 1,
    activeSeconds: 4,
    sessionStartedAt: new Date().toISOString(),
    lastActivityAt: new Date().toISOString()
  };
  repository.recordPageTiming(base);
  repository.recordPageTiming({ ...base, userId: owner.id, activeSeconds: 8 });
  const claimed = getDb().prepare("SELECT user_id as userId FROM technician_view_sessions WHERE id = ?").get(base.sessionId) as { userId: string };
  assert.equal(claimed.userId, owner.id);
  assert.throws(
    () => repository.recordPageTiming({ ...base, userId: intruder.id, technicianName: intruder.displayName, activeSeconds: 12 }),
    (error: unknown) => (error as { code?: string }).code === "VIEWING_SESSION_NOT_FOUND"
  );
});

test("timing accepts compatible non-UUID session identifiers", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;
  const result = await json("/api/technician/timing", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({
      sessionId: "session-1234567890-abc-def",
      technicianName: "Tech 2",
      instructionId: instruction.id,
      assemblyNumber: instruction.assemblyNumber,
      publicationId: publication.id,
      pageNumber: 2,
      activeSeconds: 5,
      sessionStartedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString()
    })
  });
  assert.equal(result.response.status, 204);
});

test("authenticated job workflow prevents duplicates and records idempotent active page timing", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;
  const start = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: instruction.id, assemblyNumber: instruction.assemblyNumber, publicationId: publication.id })
  });
  assert.equal([200, 201].includes(start.response.status), true);
  const jobId = start.body.data.job.id;

  const resume = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: instruction.id, assemblyNumber: instruction.assemblyNumber, publicationId: publication.id })
  });
  assert.equal(resume.response.status, 200);
  assert.equal(resume.body.data.job.id, jobId);
  assert.equal(resume.body.data.resumed, true);

  const timing = {
    instructionId: instruction.id,
    publicationId: publication.id,
    pageNumber: 1,
    clientTimingSessionId: "client-session-1",
    sequence: 1,
    cumulativeActiveSeconds: 12,
    viewedAt: new Date().toISOString()
  };
  const first = await json(`/api/technician/jobs/${jobId}/timing`, { method: "POST", headers: technicianHeaders, body: JSON.stringify(timing) });
  const retry = await json(`/api/technician/jobs/${jobId}/timing`, { method: "POST", headers: technicianHeaders, body: JSON.stringify(timing) });
  assert.equal(first.response.status, 204);
  assert.equal(retry.response.status, 204);

  const invalid = await json(`/api/technician/jobs/${jobId}/timing`, {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ ...timing, sequence: 2, cumulativeActiveSeconds: 13 * 60 * 60 })
  });
  assert.equal(invalid.response.status, 400);

  const ninetySecondsAgo = new Date(Date.now() - 90_000).toISOString();
  getDb().prepare("UPDATE job_sessions SET started_at = ?, active_started_at = ? WHERE id = ?").run(ninetySecondsAgo, ninetySecondsAgo, jobId);
  getDb().prepare("UPDATE job_timing_intervals SET interval_started_at = ? WHERE user_id = ? AND interval_ended_at IS NULL").run(ninetySecondsAgo, "00000000-0000-4000-8000-000000000999");
  const complete = await json(`/api/technician/jobs/${jobId}/complete`, { method: "POST", headers: technicianHeaders });
  assert.equal(complete.response.status, 200);
  assert.equal(complete.body.data.status, "completed");
  assert.equal(complete.body.data.viewingStatus, "completed");
  assert.ok(complete.body.data.accumulatedActiveSeconds >= 80);
  assert.ok(complete.body.data.activeViewingSeconds >= 80);
  assert.ok(complete.body.data.totalElapsedSeconds >= 80);
});

test("starting a second assembly keeps both jobs active under the two-job limit", async () => {
  getDb().prepare("UPDATE job_sessions SET status = 'paused', viewing_status = 'paused', active_started_at = NULL WHERE user_id = ? AND status = 'active'").run("00000000-0000-4000-8000-000000000999");
  const repo = new InstructionRepository();
  const firstInstruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const firstPublication = repo.getCurrentPublication(firstInstruction.id)!;
  const createSecond = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Timing Conflict Assembly",
      assemblyNumber: "TIME-CONFLICT",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-time-conflict/edit"
    })
  });
  assert.equal(createSecond.response.status, 201);
  const secondInstruction = repo.getInstructionByAssemblyNumber("TIME-CONFLICT")!;
  const publishSecond = await json(`/api/instructions/${secondInstruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(publishSecond.response.status, 201);
  const secondPublication = repo.getCurrentPublication(secondInstruction.id)!;

  const start = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: firstInstruction.id, assemblyNumber: firstInstruction.assemblyNumber, publicationId: firstPublication.id })
  });
  assert.equal([200, 201].includes(start.response.status), true);
  const next = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: secondInstruction.id, assemblyNumber: secondInstruction.assemblyNumber, publicationId: secondPublication.id })
  });
  assert.equal(next.response.status, 201);
  assert.equal(next.body.data.job.instructionId, secondInstruction.id);
  const previous = getDb().prepare("SELECT status, viewing_status as viewingStatus FROM job_sessions WHERE id = ?").get(start.body.data.job.id) as { status: string; viewingStatus: string };
  assert.equal(previous.status, "active");
  assert.equal(previous.viewingStatus, "active");

  const active = await json("/api/time/active-sessions", { headers: engineerHeaders });
  assert.equal(active.response.status, 200);
  assert.equal(active.body.data.some((item: { assemblyNumber: string; connectionStatus: string }) => item.assemblyNumber === "TIME-CONFLICT" && item.connectionStatus === "current"), true);
  getDb().prepare("UPDATE job_sessions SET status = 'paused', viewing_status = 'paused', active_started_at = NULL WHERE user_id = ? AND status = 'active'").run("00000000-0000-4000-8000-000000000999");
});

test("starting a third active job is blocked until one job is paused or completed", async () => {
  const db = getDb();
  db.prepare("UPDATE job_sessions SET status = 'paused', viewing_status = 'paused', active_started_at = NULL WHERE user_id = ? AND status = 'active'").run("00000000-0000-4000-8000-000000000999");
  const repo = new InstructionRepository();
  const firstInstruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const firstPublication = repo.getCurrentPublication(firstInstruction.id)!;
  for (const assemblyNumber of ["LIMIT-TWO", "LIMIT-THREE"]) {
    const create = await json("/api/instructions", {
      method: "POST",
      headers: engineerHeaders,
      body: JSON.stringify({
        name: `Limit ${assemblyNumber}`,
        assemblyNumber,
        googleDocUrl: `https://docs.google.com/document/d/google-doc-${assemblyNumber.toLowerCase()}/edit`
      })
    });
    assert.equal(create.response.status, 201);
    const instruction = repo.getInstructionByAssemblyNumber(assemblyNumber)!;
    const publish = await json(`/api/instructions/${instruction.id}/publish`, {
      method: "POST",
      headers: engineerHeaders,
      body: JSON.stringify({ publishedBy: "test", revision: "A" })
    });
    assert.equal(publish.response.status, 201);
  }
  const secondInstruction = repo.getInstructionByAssemblyNumber("LIMIT-TWO")!;
  const secondPublication = repo.getCurrentPublication(secondInstruction.id)!;
  const thirdInstruction = repo.getInstructionByAssemblyNumber("LIMIT-THREE")!;
  const thirdPublication = repo.getCurrentPublication(thirdInstruction.id)!;

  const first = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: firstInstruction.id, assemblyNumber: firstInstruction.assemblyNumber, publicationId: firstPublication.id })
  });
  assert.equal([200, 201].includes(first.response.status), true);
  const second = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: secondInstruction.id, assemblyNumber: secondInstruction.assemblyNumber, publicationId: secondPublication.id })
  });
  assert.equal(second.response.status, 201);

  const third = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: thirdInstruction.id, assemblyNumber: thirdInstruction.assemblyNumber, publicationId: thirdPublication.id })
  });
  assert.equal(third.response.status, 409);
  assert.equal(third.body.code, "TWO_ACTIVE_JOB_LIMIT");
  db.prepare("UPDATE job_sessions SET status = 'paused', viewing_status = 'paused', active_started_at = NULL WHERE user_id = ? AND status = 'active'").run("00000000-0000-4000-8000-000000000999");
});

test("paused jobs resume, start-new supersedes, and heartbeat keeps active jobs current", async () => {
  getDb().prepare("UPDATE job_sessions SET status = 'paused', viewing_status = 'paused', active_started_at = NULL WHERE user_id = ? AND status = 'active'").run("00000000-0000-4000-8000-000000000999");
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;

  const start = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: instruction.id, assemblyNumber: instruction.assemblyNumber, publicationId: publication.id })
  });
  assert.equal([200, 201].includes(start.response.status), true);
  const jobId = start.body.data.job.id;

  const pause = await json(`/api/technician/jobs/${jobId}/pause`, { method: "POST", headers: technicianHeaders });
  assert.equal(pause.response.status, 200);
  assert.equal(pause.body.data.status, "paused");
  const pauseAgain = await json(`/api/technician/jobs/${jobId}/pause`, { method: "POST", headers: technicianHeaders });
  assert.equal(pauseAgain.response.status, 200);
  assert.equal(pauseAgain.body.data.status, "paused");

  const resumable = await json(`/api/technician/jobs/resumable?instructionId=${instruction.id}&assemblyNumber=${encodeURIComponent(instruction.assemblyNumber)}`, { headers: technicianHeaders });
  assert.equal(resumable.response.status, 200);
  assert.equal(resumable.body.data.id, jobId);
  assert.equal(resumable.body.data.status, "paused");

  const resume = await json(`/api/technician/jobs/${jobId}/resume`, { method: "POST", headers: technicianHeaders });
  assert.equal(resume.response.status, 200);
  assert.equal(resume.body.data.id, jobId);
  assert.equal(resume.body.data.status, "active");

  const heartbeat = await json(`/api/technician/jobs/${jobId}/heartbeat`, { method: "POST", headers: technicianHeaders });
  assert.equal(heartbeat.response.status, 200);
  assert.equal(heartbeat.body.data.status, "active");

  const otherTechnician = new UserRepository().createTechnician({
    displayName: `Heartbeat Intruder ${Date.now()}`,
    pinHash: await hashPin("4321"),
    mustChangePin: false
  });
  const deniedHeartbeat = await json(`/api/technician/jobs/${jobId}/heartbeat`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": otherTechnician.id }
  });
  assert.equal(deniedHeartbeat.response.status, 404);

  await json(`/api/technician/jobs/${jobId}/pause`, { method: "POST", headers: technicianHeaders });
  const fresh = await json("/api/technician/jobs/start", {
    method: "POST",
    headers: technicianHeaders,
    body: JSON.stringify({ instructionId: instruction.id, assemblyNumber: instruction.assemblyNumber, publicationId: publication.id, startNew: true })
  });
  assert.equal(fresh.response.status, 201);
  assert.notEqual(fresh.body.data.job.id, jobId);
  const superseded = getDb().prepare("SELECT status FROM job_sessions WHERE id = ?").get(jobId) as { status: string };
  assert.equal(superseded.status, "superseded");
});

test("time dashboard is engineer-only and summarizes viewing sessions", async () => {
  const denied = await json("/api/time/dashboard?days=30", { headers: technicianHeaders });
  assert.equal(denied.response.status, 403);
  const allowed = await json("/api/time/dashboard?days=30&sort=average", { headers: engineerHeaders });
  assert.equal(allowed.response.status, 200);
  const row = allowed.body.data.find((item: { assemblyNumber: string }) => item.assemblyNumber === "001-ABC");
  assert.ok(row);
  assert.equal(row.completedJobCount >= 1, true);
  assert.equal(row.averageCompletedJobSeconds >= 80, true);
});

test("time retention cleanup permanently removes only expired ended sessions and audit logs the purge", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const publication = repo.getCurrentPublication(instruction.id)!;
  const db = getDb();
  const now = Date.now();
  const oldEndedAt = new Date(now - 91 * 24 * 60 * 60 * 1000).toISOString();
  const oldStartedAt = new Date(new Date(oldEndedAt).getTime() - 60_000).toISOString();
  const recentEndedAt = new Date(now - 89 * 24 * 60 * 60 * 1000).toISOString();
  const recentStartedAt = new Date(new Date(recentEndedAt).getTime() - 60_000).toISOString();
  const activeStartedAt = new Date(now - 120 * 24 * 60 * 60 * 1000).toISOString();

  function insertJob(id: string, startedAt: string, endedAt: string | null, viewingStatus: "completed" | "active") {
    db.prepare(
      `INSERT INTO job_sessions
        (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, pdf_published_at, pdf_checksum,
         started_at, completed_at, ended_at, total_elapsed_seconds, active_viewing_seconds, status, viewing_status, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      `user-${id}`,
      instruction.id,
      instruction.assemblyNumber,
      publication.id,
      publication.id,
      publication.publishedAt,
      publication.id,
      startedAt,
      endedAt,
      endedAt,
      endedAt ? 60 : 0,
      endedAt ? 20 : 0,
      viewingStatus === "active" ? "active" : "completed",
      viewingStatus,
      endedAt ?? startedAt
    );
  }

  insertJob("expired-retention-session", oldStartedAt, oldEndedAt, "completed");
  insertJob("recent-retention-session", recentStartedAt, recentEndedAt, "completed");
  insertJob("active-retention-session", activeStartedAt, null, "active");
  db.prepare(
    `INSERT INTO job_page_timings
      (job_session_id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, page_number,
       active_seconds, first_viewed_at, last_viewed_at, last_client_timing_session_id, last_sequence)
     VALUES (?, ?, ?, ?, ?, ?, 1, 20, ?, ?, 'client', 1)`
  ).run("expired-retention-session", "user-expired-retention-session", instruction.id, instruction.assemblyNumber, publication.id, publication.id, oldStartedAt, oldEndedAt);
  db.prepare(
    `INSERT INTO job_timing_updates
      (job_session_id, client_timing_session_id, page_number, last_sequence, cumulative_active_seconds)
     VALUES (?, 'client', 1, 1, 20)`
  ).run("expired-retention-session");

  const result = new TimeRepository().cleanupExpiredTimeData(90);
  assert.equal(result.viewingSessionsRemoved, 1);
  assert.equal(result.pageTimeRecordsRemoved, 1);
  assert.equal(result.otherTimingRecordsRemoved, 1);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM job_sessions WHERE id = 'expired-retention-session'").get() as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM job_sessions WHERE id = 'recent-retention-session'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM job_sessions WHERE id = 'active-retention-session'").get() as { count: number }).count, 1);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM audit_events WHERE event_type = 'time_retention_cleanup'").get() as { count: number }).count >= 1, true);
});

test("assembly detail separates page analytics by current PDF generation and full log filters jobs", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const detail = await json(`/api/time/assemblies/${instruction.id}?days=30`, { headers: engineerHeaders });
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.data.pageSummary[0].pageNumber, 1);
  assert.equal(detail.body.data.pageSummary[0].averageActiveViewingSeconds, 12);
  assert.equal(detail.body.data.pageSummary[0].pdfGenerationId, repo.getCurrentPublication(instruction.id)!.id);
  assert.equal(typeof detail.body.data.quality.passes, "number");
  assert.equal(typeof detail.body.data.quality.fails, "number");

  const log = await json(`/api/time/log?days=30&instructionId=${instruction.id}`, { headers: engineerHeaders });
  assert.equal(log.response.status, 200);
  assert.equal(log.body.data.jobs.length >= 1, true);
  assert.equal(log.body.data.pageTimings.some((page: { pageNumber: number; activeSeconds: number }) => page.pageNumber === 1 && page.activeSeconds === 12), true);
});

test("assembly detail includes page timing from a production viewer session paused for review", async () => {
  const assemblyNumber = `PAGE-PAUSED-${Date.now()}`;
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Paused Page Timing",
      assemblyNumber,
      googleDocUrl: `https://docs.google.com/document/d/google-doc-${assemblyNumber.toLowerCase()}/edit`
    })
  });
  assert.equal(created.response.status, 201);

  const published = await json(`/api/instructions/${created.body.data.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);

  const instruction = new InstructionRepository().getInstruction(created.body.data.id)!;
  const publication = new InstructionRepository().getCurrentPublication(instruction.id)!;
  const now = new Date().toISOString();
  const startedAt = new Date(Date.now() - 45_000).toISOString();
  const sessionId = `paused-page-${Date.now()}`;
  const technicianId = "00000000-0000-4000-8000-000000000999";
  getDb().prepare(
    `INSERT INTO job_sessions
      (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, pdf_published_at, pdf_checksum,
       started_at, active_started_at, accumulated_active_seconds, paused_at, completed_at, ended_at,
       total_elapsed_seconds, active_viewing_seconds, status, viewing_status, last_activity_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 45, ?, NULL, NULL, 45, 30, 'paused', 'paused', ?)`
  ).run(
    sessionId,
    technicianId,
    instruction.id,
    instruction.assemblyNumber,
    publication.id,
    publication.id,
    publication.publishedAt,
    publication.id,
    startedAt,
    now,
    now
  );
  getDb().prepare(
    `INSERT INTO job_page_timings
      (job_session_id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, page_number,
       active_seconds, first_viewed_at, last_viewed_at, last_client_timing_session_id, last_sequence)
     VALUES (?, ?, ?, ?, ?, ?, 2, 30, ?, ?, 'paused-client', 1)`
  ).run(sessionId, technicianId, instruction.id, instruction.assemblyNumber, publication.id, publication.id, startedAt, now);

  const detail = await json(`/api/time/assemblies/${instruction.id}?days=30`, { headers: engineerHeaders });
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.data.summary.instructionId, instruction.id);
  assert.equal(detail.body.data.pageSummary.length, 1);
  assert.equal(detail.body.data.pageSummary[0].pageNumber, 2);
  assert.equal(detail.body.data.pageSummary[0].averageActiveViewingSeconds, 30);

  new InstructionRepository().archiveInstruction(instruction.id);
  const archivedDetail = await json(`/api/time/assemblies/${instruction.id}?days=30`, { headers: engineerHeaders });
  assert.equal(archivedDetail.response.status, 200);
  assert.equal(archivedDetail.body.data.pageSummary[0].averageActiveViewingSeconds, 30);
});

test("assembly page timing distinguishes an existing empty assembly from a missing assembly", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "No Page Timing Yet",
      assemblyNumber: `NO-PAGE-TIMING-${Date.now()}`,
      googleDocUrl: `https://docs.google.com/document/d/no-page-timing-${Date.now()}/edit`
    })
  });
  assert.equal(created.response.status, 201);

  const empty = await json(`/api/time/assemblies/${created.body.data.id}?days=30`, { headers: engineerHeaders });
  assert.equal(empty.response.status, 200);
  assert.deepEqual(empty.body.data.pageSummary, []);
  assert.equal(empty.body.data.summary.instructionId, created.body.data.id);
  assert.deepEqual(empty.body.data.quality, {
    passes: 0,
    fails: 0,
    totalReviews: 0,
    passRate: null,
    passFailRatio: { passes: 0, fails: 0 },
    ipqc: { passes: 0, fails: 0 },
    finalQc: { passes: 0, fails: 0 }
  });

  const missing = await json(`/api/time/assemblies/${crypto.randomUUID()}?days=30`, { headers: engineerHeaders });
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.error, "Assembly not found.");
});

test("deleting the only timing user leaves the assembly resolvable with empty page data", async () => {
  const created = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Deleted User Page Timing",
      assemblyNumber: `DELETED-USER-PAGE-${Date.now()}`,
      googleDocUrl: `https://docs.google.com/document/d/deleted-user-page-${Date.now()}/edit`
    })
  });
  const published = await json(`/api/instructions/${created.body.data.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "A" })
  });
  assert.equal(published.response.status, 201);
  const repository = new InstructionRepository();
  const instruction = repository.getInstruction(created.body.data.id)!;
  const publication = repository.getCurrentPublication(instruction.id)!;
  const userRepository = new UserRepository();
  const technician = userRepository.createTechnician({ displayName: `Disposable Timing User ${Date.now()}`, pinHash: await hashPin("1234"), mustChangePin: false });
  const sessionId = `deleted-user-page-session-${Date.now()}`;
  const now = new Date().toISOString();
  const startedAt = new Date(Date.now() - 30_000).toISOString();
  getDb().prepare(
    `INSERT INTO job_sessions
      (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, pdf_published_at, pdf_checksum,
       started_at, accumulated_active_seconds, paused_at, total_elapsed_seconds, active_viewing_seconds,
       status, viewing_status, last_activity_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 30, ?, 30, 20, 'paused', 'paused', ?)`
  ).run(sessionId, technician.id, instruction.id, instruction.assemblyNumber, publication.id, publication.id, publication.publishedAt, publication.id, startedAt, now, now);
  getDb().prepare(
    `INSERT INTO job_page_timings
      (job_session_id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, page_number,
       active_seconds, first_viewed_at, last_viewed_at, last_client_timing_session_id, last_sequence)
     VALUES (?, ?, ?, ?, ?, ?, 1, 20, ?, ?, 'deleted-user-client', 1)`
  ).run(sessionId, technician.id, instruction.id, instruction.assemblyNumber, publication.id, publication.id, startedAt, now);
  assert.equal((await json(`/api/time/assemblies/${instruction.id}?days=30`, { headers: engineerHeaders })).body.data.pageSummary.length, 1);

  userRepository.deleteUser(technician.id);
  const afterDelete = await json(`/api/time/assemblies/${instruction.id}?days=30`, { headers: engineerHeaders });
  assert.equal(afterDelete.response.status, 200);
  assert.deepEqual(afterDelete.body.data.pageSummary, []);
});

test("Publish All continues after partial failures", async () => {
  const createSecond = await json("/api/instructions", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({
      name: "Valve Test",
      assemblyNumber: "002-DEF",
      googleDocUrl: "https://docs.google.com/document/d/google-doc-fail/edit"
    })
  });
  assert.equal(createSecond.response.status, 201);
  const eligibleBefore = new InstructionRepository().listInstructions().filter((instruction) => instruction.status === "never_published" && instruction.sourceDocumentId);
  failingExports.add("google-doc-fail");
  const result = await json("/api/instructions/publish-all", { method: "POST", headers: engineerHeaders });
  failingExports.clear();
  assert.equal(result.response.status, 207);
  assert.equal(result.body.data.total, eligibleBefore.length);
  assert.equal(result.body.data.succeeded.length + result.body.data.failed.length, result.body.data.total);
  assert.equal(result.body.data.failed.some((failure: { assemblyNumber: string }) => failure.assemblyNumber === "002-DEF"), true);

  const denied = await json("/api/instructions/publish-all", { method: "POST", headers: technicianHeaders });
  assert.equal(denied.response.status, 403);

  const retry = await json("/api/instructions/publish-all", { method: "POST", headers: engineerHeaders });
  assert.equal(retry.response.status, 207);
  assert.equal(retry.body.data.total, 1);
  assert.equal(retry.body.data.succeeded.length, 1);
  assert.equal(retry.body.data.failed.length, 0);

  const noneRemaining = await json("/api/instructions/publish-all", { method: "POST", headers: engineerHeaders });
  assert.equal(noneRemaining.response.status, 207);
  assert.deepEqual(noneRemaining.body.data, { total: 0, succeeded: [], failed: [] });
});

test("failed export preserves the previous live publication", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const before = repo.getCurrentPublication(instruction.id)!;
  failingExports.add("google-doc-1");
  const result = await json(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "C" })
  });
  failingExports.clear();
  assert.equal(result.response.status, 502);
  assert.equal(repo.getCurrentPublication(instruction.id)!.id, before.id);
});

test("failed source validation does not create a publication record", async () => {
  const repo = new InstructionRepository();
  const instruction = repo.getInstructionByAssemblyNumber("001-ABC")!;
  const before = repo.getCurrentPublication(instruction.id)!;
  const beforeCount = repo.listPublications(instruction.id).length;
  repo.updateSource(instruction.id, {
    sourceProvider: "google",
    sourceDocumentId: "missing",
    sourceDocumentUrl: "https://docs.google.com/document/d/missing/edit"
  });

  const result = await json(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ publishedBy: "test", revision: "D" })
  });

  assert.equal(result.response.status, 404);
  assert.equal(repo.listPublications(instruction.id).length, beforeCount);
  assert.equal(repo.getCurrentPublication(instruction.id)!.id, before.id);
});
