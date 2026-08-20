import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { degrees, PDFDocument } from "pdf-lib";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-signature-route-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "test.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { env } = await import("../config/env.js");
env.dataDir = root;
const { createApp } = await import("../app.js");
const { closeDb, getDb } = await import("../db/database.js");
const { hashPin } = await import("../services/authService.js");

after(() => {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});

const technicianId = "00000000-0000-4000-8000-000000000999";

async function ensureTechnician() {
  getDb().prepare(
    `INSERT OR IGNORE INTO users
      (id, display_name, role, account_type, active, must_change_pin, pin_hash)
     VALUES (?, 'Test Technician', 'technician', 'technician_pin', 1, 0, ?)`
  ).run(technicianId, await hashPin("1234"));
}

async function listen() {
  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  return { server, origin: `http://127.0.0.1:${(address as { port: number }).port}` };
}

async function uploadAssignment(origin: string, name: string) {
  const upload = await fetch(`${origin}/api/acknowledgement-documents/upload-pdf?name=${encodeURIComponent(name)}&assignmentMode=all&originalFilename=test.pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
    body: await routeFixture()
  });
  assert.equal(upload.status, 201);
  const uploaded = await upload.json() as { data: { id: string } };
  const assignmentsResponse = await fetch(`${origin}/api/acknowledgement-documents/technician`, { headers: { "x-mwi-test-role": "technician" } });
  const assignments = await assignmentsResponse.json() as { data: Array<{ id: string; documentId: string }> };
  const assignment = assignments.data.find((item) => item.documentId === uploaded.data.id);
  assert.ok(assignment);
  return { documentId: uploaded.data.id, assignmentId: assignment.id };
}

const signatureBody = {
  contractVersion: 2,
  typedName: "Concurrent Route V2",
  pageIndex: 0,
  xRatio: 0.2,
  yRatio: 0.15,
  fontSize: 18
};

async function routeFixture() {
  const pdf = await PDFDocument.create();
  for (const fixture of [
    { crop: { x: 17, y: 23, width: 612, height: 792 }, rotation: 0 },
    { crop: { x: 31, y: 47, width: 500, height: 700 }, rotation: 90 },
    { crop: { x: 73, y: 41, width: 760, height: 510 }, rotation: 270 }
  ]) {
    const page = pdf.addPage([900, 900]);
    page.setCropBox(fixture.crop.x, fixture.crop.y, fixture.crop.width, fixture.crop.height);
    page.setRotation(degrees(fixture.rotation));
  }
  return Buffer.from(await pdf.save());
}

test("v2 signing requires zero-based pageIndex and stores server-authoritative dimensions", async () => {
  await ensureTechnician();

  const server = createApp().listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const origin = `http://127.0.0.1:${(address as { port: number }).port}`;
  try {
    const upload = await fetch(`${origin}/api/acknowledgement-documents/upload-pdf?name=V2%20Geometry&assignmentMode=all&originalFilename=v2.pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf", "x-mwi-test-role": "engineer" },
      body: await routeFixture()
    });
    assert.equal(upload.status, 201);
    const uploaded = await upload.json() as { data: { id: string } };
    const assignmentsResponse = await fetch(`${origin}/api/acknowledgement-documents/technician`, { headers: { "x-mwi-test-role": "technician" } });
    const assignments = await assignmentsResponse.json() as { data: Array<{ id: string; documentId: string }> };
    const assignment = assignments.data.find((item) => item.documentId === uploaded.data.id);
    assert.ok(assignment);

    const missingPageIndex = await fetch(`${origin}/api/acknowledgement-documents/technician/assignments/${assignment.id}/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-mwi-test-role": "technician" },
      body: JSON.stringify({ contractVersion: 2, typedName: "Route V2", pageNumber: 3, xRatio: 0.2, yRatio: 0.15, fontSize: 18 })
    });
    assert.equal(missingPageIndex.status, 400);

    const signed = await fetch(`${origin}/api/acknowledgement-documents/technician/assignments/${assignment.id}/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-mwi-test-role": "technician" },
      body: JSON.stringify({
        contractVersion: 2,
        typedName: "Route V2",
        pageIndex: 2,
        xRatio: 0.2,
        yRatio: 0.15,
        widthRatio: 0.9,
        heightRatio: 0.9,
        fontSize: 18
      })
    });
    assert.equal(signed.status, 201);
    const payload = await signed.json() as { data: { id: string; pageIndex: number; pageNumber: number; widthRatio: number; heightRatio: number } };
    assert.equal(payload.data.pageIndex, 2);
    assert.equal(payload.data.pageNumber, 3);
    assert.ok(payload.data.widthRatio < 0.5);
    assert.ok(payload.data.heightRatio < 0.1);

    const row = getDb().prepare(
      `SELECT width_ratio as widthRatio, height_ratio as heightRatio, page_index as pageIndex
         FROM acknowledgement_signatures_v2 WHERE id = ?`
    ).get(payload.data.id) as { widthRatio: number; heightRatio: number; pageIndex: number };
    assert.equal(row.pageIndex, 2);
    assert.equal(row.widthRatio, payload.data.widthRatio);
    assert.equal(row.heightRatio, payload.data.heightRatio);
    assert.notEqual(row.widthRatio, 0.9);
    assert.notEqual(row.heightRatio, 0.9);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("concurrent signing of one assignment produces one artifact and a stable duplicate response", async () => {
  await ensureTechnician();
  const { server, origin } = await listen();
  try {
    const fixture = await uploadAssignment(origin, "Concurrent Signing");
    const url = `${origin}/api/acknowledgement-documents/technician/assignments/${fixture.assignmentId}/sign`;
    const request = () => fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-mwi-test-role": "technician" },
      body: JSON.stringify(signatureBody)
    });
    const responses = await Promise.all([request(), request()]);
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
    const duplicate = responses.find((response) => response.status === 409)!;
    assert.equal(((await duplicate.json()) as { code?: string }).code, "ACKNOWLEDGEMENT_ALREADY_SIGNED");

    const counts = getDb().prepare(
      `SELECT
         (SELECT COUNT(*) FROM acknowledgement_signatures_v2 WHERE assignment_id = ?) as signatures,
         (SELECT COUNT(*) FROM acknowledgement_artifacts_v2 a
            JOIN acknowledgement_signatures_v2 s ON s.signed_artifact_id = a.id
           WHERE s.assignment_id = ?) as signedArtifacts`
    ).get(fixture.assignmentId, fixture.assignmentId) as { signatures: number; signedArtifacts: number };
    assert.deepEqual(counts, { signatures: 1, signedArtifacts: 1 });
    const signedDir = path.join(root, "acknowledgement-documents", "signed", fixture.documentId);
    assert.equal(fs.readdirSync(signedDir).filter((name) => name.endsWith(".pdf")).length, 1);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("read confirmation completes an acknowledgement without creating a signed PDF", async () => {
  await ensureTechnician();
  const { server, origin } = await listen();
  try {
    const fixture = await uploadAssignment(origin, "Read Confirmation");
    const response = await fetch(`${origin}/api/acknowledgement-documents/technician/assignments/${fixture.assignmentId}/acknowledged`, {
      method: "POST",
      headers: { "x-mwi-test-role": "technician" }
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { data: { status: string; firstViewedAt: string | null; signedAt: string | null } };
    assert.equal(payload.data.status, "signed");
    assert.ok(payload.data.firstViewedAt);
    assert.ok(payload.data.signedAt);

    const signatureCount = getDb().prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures_v2 WHERE assignment_id = ?").get(fixture.assignmentId) as { count: number };
    assert.equal(signatureCount.count, 0);
    assert.equal(fs.existsSync(path.join(root, "acknowledgement-documents", "signed", fixture.documentId)), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("same-size original PDF tampering is rejected before signing", async () => {
  await ensureTechnician();
  const { server, origin } = await listen();
  try {
    const fixture = await uploadAssignment(origin, "Tamper Guard");
    const artifact = getDb().prepare(
      `SELECT a.file_path as filePath
         FROM acknowledgement_documents_v2 d
         JOIN acknowledgement_artifacts_v2 a ON a.id = d.original_artifact_id
        WHERE d.id = ?`
    ).get(fixture.documentId) as { filePath: string };
    const tampered = fs.readFileSync(artifact.filePath);
    tampered[tampered.length - 2] ^= 1;
    fs.writeFileSync(artifact.filePath, tampered);

    const response = await fetch(`${origin}/api/acknowledgement-documents/technician/assignments/${fixture.assignmentId}/sign`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-mwi-test-role": "technician" },
      body: JSON.stringify(signatureBody)
    });
    assert.equal(response.status, 409);
    assert.equal(((await response.json()) as { code?: string }).code, "ARTIFACT_CHECKSUM_MISMATCH");
    assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures_v2 WHERE assignment_id = ?").get(fixture.assignmentId) as { count: number }).count, 0);
    assert.equal(fs.existsSync(path.join(root, "acknowledgement-documents", "signed", fixture.documentId)), false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
