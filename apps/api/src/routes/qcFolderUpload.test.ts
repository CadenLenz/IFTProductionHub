import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-qc-folder-upload-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "qc-folder.sqlite");
process.env.PUBLISHED_DIR = path.join(root, "published");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_PROJECT_ID = "project";
process.env.GOOGLE_CLIENT_ID = `${"123456789012"}-${"productionabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
process.env.GOOGLE_CLIENT_SECRET = ["GOC", "SPX-", "productionSecret_123-ABCdef"].join("");
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { createApp } = await import("../app.js");
const { env } = await import("../config/env.js");
const { InstructionRepository } = await import("../db/repository.js");
const { parseQcFolderFilename } = await import("../services/qcFolderUploadService.js");
const { setDocumentProviderOverrideForTests } = await import("../services/documentProvider.js");

const app = createApp();
const instructions = new InstructionRepository();

async function request(pathname: string, init: RequestInit = {}) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  try {
    const response = await fetch(`http://127.0.0.1:${(address as { port: number }).port}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers ?? {}) }
    });
    const text = await response.text();
    return { response, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

function createInstruction(assemblyNumber: string) {
  return instructions.createInstruction({
    title: `Assembly ${assemblyNumber}`,
    partNumber: assemblyNumber,
    jobType: "Mechanical",
    workOrderPattern: "",
    formalRevision: "A",
    sourceProvider: "google",
    sourceDocumentId: `doc-${assemblyNumber}`,
    sourceDocumentUrl: `https://docs.google.com/document/d/doc-${assemblyNumber}/edit`
  });
}

async function validPdf() {
  const document = await PDFDocument.create();
  document.addPage([300, 200]);
  return Buffer.from(await document.save());
}

function hash(bytes: Buffer) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

test("QC folder filenames use the first spaced separator and accept uppercase PDF extensions", () => {
  assert.deepEqual(parseQcFolderFilename("IF-1000-204 - Motor - Final Inspection.pdf"), {
    fileName: "IF-1000-204 - Motor - Final Inspection.pdf",
    assemblyNumber: "IF-1000-204",
    documentName: "Motor - Final Inspection"
  });
  assert.deepEqual(parseQcFolderFilename("folder\\nested\\123-456 - Wiring Check.PDF"), {
    fileName: "123-456 - Wiring Check.PDF",
    assemblyNumber: "123-456",
    documentName: "Wiring Check"
  });
  assert.equal(parseQcFolderFilename("Motor Inspection.pdf"), null);
  assert.equal(parseQcFolderFilename("IF-100 - .pdf"), null);
  assert.deepEqual(parseQcFolderFilename("123-456_Wiring Check.PDF", "number-underscore-name"), {
    fileName: "123-456_Wiring Check.PDF",
    assemblyNumber: "123-456",
    documentName: "Wiring Check"
  });
  assert.deepEqual(parseQcFolderFilename("Wiring Check - 123-456.pdf", "name-dash-number"), {
    fileName: "Wiring Check - 123-456.pdf",
    assemblyNumber: "123-456",
    documentName: "Wiring Check"
  });
  assert.deepEqual(parseQcFolderFilename("123-456__Wiring Check.pdf", "custom", "{assemblyNumber}__{name}"), {
    fileName: "123-456__Wiring Check.pdf",
    assemblyNumber: "123-456",
    documentName: "Wiring Check"
  });
  assert.deepEqual(parseQcFolderFilename("123-456_customer_red_Wiring Check.pdf", "custom", "{assemblyNumber}_{ignore}_{ignore}_{name}"), {
    fileName: "123-456_customer_red_Wiring Check.pdf",
    assemblyNumber: "123-456",
    documentName: "Wiring Check"
  });
});

test("bulk preview applies the selected convention only to match an existing assembly", async () => {
  const instruction = createInstruction("BULK-QC-150");
  const pdf = await validPdf();
  const preview = await request("/api/qc/documents/bulk-preview", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({
      reviewType: "QC",
      convention: "name-dash-number",
      files: [{ fileName: "Receiving Inspection - BULK-QC-150.pdf", sizeBytes: pdf.length, checksum: hash(pdf) }]
    })
  });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.body.data.items[0].status, "Ready");
  assert.equal(preview.body.data.items[0].instructionId, instruction.id);
  assert.equal(preview.body.data.items[0].assemblyNumber, "BULK-QC-150");
  assert.equal(preview.body.data.items[0].documentName, "Receiving Inspection");
});

test("bulk preview exactly matches active assemblies and reports invalid, missing, and unsupported files without mutations", async () => {
  const instruction = createInstruction("BULK-QC-100");
  const pdf = await validPdf();
  const before = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "engineer" } });
  const preview = await request("/api/qc/documents/bulk-preview", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({
      reviewType: "IPQC",
      files: [
        { fileName: "BULK-QC-100 - Incoming Inspection.PDF", relativePath: "folder/nested/BULK-QC-100 - Incoming Inspection.PDF", sizeBytes: pdf.length, checksum: hash(pdf) },
        { fileName: "BULK-QC-999 - Missing.pdf", sizeBytes: pdf.length, checksum: hash(pdf) },
        { fileName: "Random Notes.pdf", sizeBytes: pdf.length, checksum: hash(pdf) },
        { fileName: "notes.txt", sizeBytes: 4, checksum: "0".repeat(64) }
      ]
    })
  });
  assert.equal(preview.response.status, 200);
  assert.deepEqual(preview.body.data.items.map((item: { status: string }) => item.status), ["Ready", "Assembly Not Found", "Invalid Filename", "Invalid PDF"]);
  assert.equal(preview.body.data.items[0].instructionId, instruction.id);
  assert.equal(preview.body.data.items[0].documentName, "Incoming Inspection");
  assert.equal(preview.body.data.items[0].reviewType, "QC");
  const after = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(after.body.data.length, before.body.data.length);

  const denied = await request("/api/qc/documents/bulk-preview", {
    method: "POST",
    headers: { "x-mwi-test-role": "technician" },
    body: JSON.stringify({ reviewType: "QC", files: [{ fileName: "BULK-QC-100 - Denied.pdf", sizeBytes: pdf.length, checksum: hash(pdf) }] })
  });
  assert.equal(denied.response.status, 403);
  const driveDenied = await request("/api/qc/documents/drive-folder/scan", {
    method: "POST",
    headers: { "x-mwi-test-role": "technician" },
    body: JSON.stringify({ folderUrl: "https://drive.google.com/drive/folders/qcFolder123", reviewType: "QC", includeSubfolders: false })
  });
  assert.equal(driveDenied.response.status, 403);
});

test("bulk PDF upload creates one shared QC document per assembly and skips exact duplicates", async () => {
  createInstruction("BULK-QC-200");
  createInstruction("BULK-QC-201");
  const pdf = await validPdf();
  const upload = async (filename: string, reviewType: "QC" | "IPQC") => request(`/api/qc/documents/bulk-upload-pdf?${new URLSearchParams({ reviewType, revision: "A", originalFilename: filename })}`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: pdf
  });

  const qc = await upload("BULK-QC-200 - Final Inspection.pdf", "QC");
  assert.equal(qc.response.status, 201);
  assert.equal(qc.body.data.document.reviewType, "QC");
  assert.equal(qc.body.data.document.title, "Final Inspection");

  const ipqc = await upload("BULK-QC-201 - In Process Inspection.pdf", "IPQC");
  assert.equal(ipqc.response.status, 201);
  assert.equal(ipqc.body.data.document.reviewType, "QC");

  const duplicatePreview = await request("/api/qc/documents/bulk-preview", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({ reviewType: "QC", files: [{ fileName: "BULK-QC-200 - Final Inspection.pdf", sizeBytes: pdf.length, checksum: hash(pdf) }] })
  });
  assert.equal(duplicatePreview.body.data.items[0].status, "Duplicate");
  const duplicateUpload = await upload("BULK-QC-200 - Final Inspection.pdf", "QC");
  assert.equal(duplicateUpload.response.status, 409);
  assert.equal(duplicateUpload.body.code, "QC_DOCUMENT_DUPLICATE");

  const documents = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(documents.body.data.some((item: { assemblyNumber: string; title: string; reviewType: string }) => item.assemblyNumber === "BULK-QC-200" && item.title === "Final Inspection" && item.reviewType === "QC"), true);
  assert.equal(documents.body.data.some((item: { assemblyNumber: string; title: string; reviewType: string }) => item.assemblyNumber === "BULK-QC-201" && item.title === "In Process Inspection" && item.reviewType === "QC"), true);
});

test("Drive folder link preview and confirmation persist through the existing QC upload model", async () => {
  createInstruction("DRIVE-ROUTE-100");
  const pdf = await validPdf();
  const metadata = { id: "drive-route-pdf", name: "DRIVE-ROUTE-100 - Drive Inspection.pdf", mimeType: "application/pdf", modifiedTime: "2026-08-12T12:00:00.000Z" };
  setDocumentProviderOverrideForTests(() => ({
    name: "google",
    async validateDocument() {},
    async validateFolder() {},
    getEditUrl(id: string) { return `https://docs.google.com/document/d/${id}/edit`; },
    async exportAsPdf() { return pdf; },
    async listFolderFiles() { return [metadata]; },
    async getFileMetadata() { return metadata; },
    async downloadFile() { return pdf; }
  } as never));
  try {
    const scan = await request("/api/qc/documents/drive-folder/scan", {
      method: "POST",
      headers: { "x-mwi-test-role": "engineer" },
      body: JSON.stringify({ folderUrl: "https://drive.google.com/drive/folders/qcFolder123", reviewType: "IPQC", includeSubfolders: false })
    });
    assert.equal(scan.response.status, 200);
    assert.equal(scan.body.data.items[0].status, "Ready");
    const confirm = await request(`/api/qc/documents/drive-folder/${scan.body.data.id}/confirm`, { method: "POST", headers: { "x-mwi-test-role": "engineer" } });
    assert.equal(confirm.response.status, 200);
    assert.deepEqual(confirm.body.data.summary, { selected: 1, imported: 1, skipped: 0, failed: 0 });
    const documents = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "engineer" } });
    assert.equal(documents.body.data.some((item: { title: string; reviewType: string; assemblyNumber: string }) => item.title === "Drive Inspection" && item.reviewType === "QC" && item.assemblyNumber === "DRIVE-ROUTE-100"), true);
  } finally {
    setDocumentProviderOverrideForTests(null);
  }
});

test("bulk upload rejects malformed PDFs, missing assemblies, and unauthorized users while basenames cannot escape storage", async () => {
  createInstruction("BULK-QC-300");
  const pdf = await validPdf();
  const uploadPath = (filename: string) => `/api/qc/documents/bulk-upload-pdf?${new URLSearchParams({ reviewType: "QC", revision: "A", originalFilename: filename })}`;

  const invalid = await request(uploadPath("BULK-QC-300 - Invalid Content.pdf"), {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: Buffer.from("%PDF-not-really-a-pdf")
  });
  assert.equal(invalid.response.status, 415);
  assert.equal(invalid.body.code, "INVALID_PDF");

  const missing = await request(uploadPath("BULK-QC-399 - Missing.pdf"), {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: pdf
  });
  assert.equal(missing.response.status, 404);

  const denied = await request(uploadPath("BULK-QC-300 - Denied.pdf"), {
    method: "POST",
    headers: { "x-mwi-test-role": "qc", "Content-Type": "application/pdf" },
    body: pdf
  });
  assert.equal(denied.response.status, 403);

  const safe = await request(uploadPath("../outside/BULK-QC-300 - Safe Basename.pdf"), {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: pdf
  });
  assert.equal(safe.response.status, 201);
  assert.equal(safe.body.data.document.title, "Safe Basename");
  const storedRelativePath = path.relative(env.publishedDir, safe.body.data.version.artifactPath);
  assert.equal(storedRelativePath.startsWith("..") || path.isAbsolute(storedRelativePath), false);

  const normalSingle = await request(`/api/qc/documents/upload-pdf?${new URLSearchParams({ title: "Normal Single Upload", instructionId: safe.body.data.document.instructionId, reviewType: "QC", revision: "A", originalFilename: "normal.pdf" })}`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: Buffer.from("%PDF-existing-single-upload-behavior")
  });
  assert.equal(normalSingle.response.status, 409);
  assert.equal(normalSingle.body.code, "QC_DOCUMENT_ALREADY_EXISTS");
});
