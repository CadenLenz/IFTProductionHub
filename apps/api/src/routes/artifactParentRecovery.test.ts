import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-artifact-parent-recovery-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "test.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { env } = await import("../config/env.js");
env.dataDir = root;
env.publishedDir = path.join(root, "published");
const { closeDb, getDb } = await import("../db/database.js");
const { setDocumentProviderOverrideForTests } = await import("../services/documentProvider.js");
setDocumentProviderOverrideForTests(() => ({
  name: "google",
  async validateDocument() { return undefined; },
  getEditUrl(documentId: string) { return `https://docs.google.com/document/d/${documentId}/edit`; },
  async exportAsPdf() { return Buffer.from("%PDF-test\n"); }
}));
const { createApp } = await import("../app.js");

after(() => {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

async function request(origin: string, pathname: string, init: RequestInit) {
  return fetch(`${origin}${pathname}`, { ...init, headers: { "x-mwi-test-role": "engineer", ...(init.headers ?? {}) } });
}

test("failed new instruction and QC artifact persistence removes empty parents so the same upload can retry", async () => {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const origin = `http://127.0.0.1:${(address as { port: number }).port}`;
  const pdf = Buffer.from("%PDF-upload\n");
  try {
    getDb().exec(
      `CREATE TRIGGER fail_uploaded_publication
       BEFORE INSERT ON publications
       WHEN NEW.source_type = 'uploaded_pdf'
       BEGIN SELECT RAISE(ABORT, 'injected publication persistence failure'); END;`
    );
    const instructionPath = `/api/instructions/upload-pdf?${new URLSearchParams({
      assemblyNumber: "ATOMIC-RETRY-100",
      name: "Atomic Retry Instruction",
      revision: "A",
      originalFilename: "retry.pdf"
    })}`;
    const failedInstruction = await request(origin, instructionPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
    assert.equal(failedInstruction.status, 500);
    assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM instructions WHERE part_number = ?").get("ATOMIC-RETRY-100") as { count: number }).count, 0);
    getDb().exec("DROP TRIGGER fail_uploaded_publication");

    const retriedInstruction = await request(origin, instructionPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
    assert.equal(retriedInstruction.status, 201);
    const instructionPayload = await retriedInstruction.json() as { data: { instruction: { id: string } } };

    getDb().exec(
      `CREATE TRIGGER fail_qc_version
       BEFORE INSERT ON qc_document_versions
       BEGIN SELECT RAISE(ABORT, 'injected QC persistence failure'); END;`
    );
    const qcPath = `/api/qc/documents/upload-pdf?${new URLSearchParams({
      title: "Atomic Retry QC",
      instructionId: instructionPayload.data.instruction.id,
      reviewType: "QC",
      revision: "A",
      originalFilename: "qc.pdf"
    })}`;
    const failedQc = await request(origin, qcPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
    assert.equal(failedQc.status, 500);
    assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM qc_documents WHERE title = ?").get("Atomic Retry QC") as { count: number }).count, 0);
    getDb().exec("DROP TRIGGER fail_qc_version");

    const retriedQc = await request(origin, qcPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
    assert.equal(retriedQc.status, 201);
    const qcPayload = await retriedQc.json() as { data: { document: { id: string } } };
    assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM qc_documents WHERE title = ? AND current_version_id IS NOT NULL").get("Atomic Retry QC") as { count: number }).count, 1);

    const beforeExistingUpload = getDb().prepare("SELECT source_doc_id as sourceDocumentId, current_version_id as currentVersionId FROM qc_documents WHERE id = ?")
      .get(qcPayload.data.document.id) as { sourceDocumentId: string; currentVersionId: string };
    getDb().exec(
      `CREATE TRIGGER fail_qc_version
       BEFORE INSERT ON qc_document_versions
       BEGIN SELECT RAISE(ABORT, 'injected existing QC persistence failure'); END;`
    );
    const existingQcPath = `/api/qc/documents/${qcPayload.data.document.id}/upload-pdf?${new URLSearchParams({ revision: "B", originalFilename: "qc-b.pdf" })}`;
    const failedExistingQc = await request(origin, existingQcPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf });
    assert.equal(failedExistingQc.status, 500);
    assert.deepEqual(
      getDb().prepare("SELECT source_doc_id as sourceDocumentId, current_version_id as currentVersionId FROM qc_documents WHERE id = ?").get(qcPayload.data.document.id),
      beforeExistingUpload
    );
    getDb().exec("DROP TRIGGER fail_qc_version");
    assert.equal((await request(origin, existingQcPath, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: pdf })).status, 201);
  } finally {
    getDb().exec("DROP TRIGGER IF EXISTS fail_uploaded_publication; DROP TRIGGER IF EXISTS fail_qc_version;");
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
