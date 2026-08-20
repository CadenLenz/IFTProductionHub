import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-qc-drive-folder-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "qc-drive.sqlite");

const { InstructionRepository } = await import("../db/repository.js");
const { closeDb } = await import("../db/database.js");
const { GOOGLE_DOC_MIME_TYPE, GOOGLE_PDF_MIME_TYPE } = await import("./documentProvider.js");
const { clearQcDriveFolderPlansForTests, QcDriveFolderImportService } = await import("./qcDriveFolderImportService.js");

type Metadata = { id: string; name: string; mimeType: string; modifiedTime: string | null };

class FakeDriveProvider {
  name = "google" as const;
  files: Metadata[] = [];
  downloads = new Map<string, Buffer>();
  async validateDocument() {}
  async validateFolder() {}
  getEditUrl(id: string) { return `https://docs.google.com/document/d/${id}/edit`; }
  async exportAsPdf(id: string) { return this.downloadFile(id); }
  async listFolderFiles() { return this.files; }
  async getFileMetadata(id: string) {
    const file = this.files.find((item) => item.id === id);
    if (!file) throw new Error("Drive file unavailable.");
    return file;
  }
  async downloadFile(id: string) {
    const pdf = this.downloads.get(id);
    if (!pdf) throw new Error("Drive download failed.");
    return pdf;
  }
}

function createInstruction(assemblyNumber: string) {
  return new InstructionRepository().createInstruction({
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

async function pdfBytes() {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  return Buffer.from(await pdf.save());
}

function drivePdf(id: string, name: string): Metadata {
  return { id, name, mimeType: GOOGLE_PDF_MIME_TYPE, modifiedTime: "2026-08-12T12:00:00.000Z" };
}

function driveDoc(id: string, name: string): Metadata {
  return { id, name, mimeType: GOOGLE_DOC_MIME_TYPE, modifiedTime: "2026-08-12T12:00:00.000Z" };
}

test("QC Drive scan previews matched PDFs and reports missing, malformed, and unsupported files without writing", async () => {
  clearQcDriveFolderPlansForTests();
  createInstruction("DRIVE-QC-100");
  const provider = new FakeDriveProvider();
  provider.files = [
    drivePdf("ready", "DRIVE-QC-100 - Final Inspection.pdf"),
    drivePdf("missing", "DRIVE-QC-999 - Missing Inspection.pdf"),
    drivePdf("invalid", "Random Notes.pdf"),
    { id: "docx", name: "DRIVE-QC-100 - Notes.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", modifiedTime: null }
  ];
  const service = new QcDriveFolderImportService(() => provider);
  const plan = await service.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/qcFolder123", reviewType: "IPQC", includeSubfolders: false });
  assert.deepEqual(plan.items.map((item) => item.status), ["Ready", "Assembly Not Found", "Invalid Filename", "Invalid PDF"]);
  assert.equal(plan.items[0].reviewType, "IPQC");
  assert.equal(plan.items[0].documentName, "Final Inspection");
  assert.deepEqual(plan.summary, { selected: 4, ready: 1, unmatched: 1, invalid: 2, duplicates: 0 });
});

test("QC Drive plans preserve the selected filename convention", async () => {
  clearQcDriveFolderPlansForTests();
  createInstruction("DRIVE-QC-150");
  const provider = new FakeDriveProvider();
  provider.files = [drivePdf("custom-ready", "DRIVE-QC-150__Incoming Inspection.pdf")];
  const service = new QcDriveFolderImportService(() => provider);
  const plan = await service.scan({
    userId: "engineer",
    folderUrl: "https://drive.google.com/drive/folders/qcFolder123",
    reviewType: "QC",
    convention: "custom",
    customTemplate: "{assemblyNumber}__{name}",
    includeSubfolders: false
  });
  assert.equal(plan.convention, "custom");
  assert.equal(plan.template, "{assemblyNumber}__{name}");
  assert.equal(plan.items[0].status, "Ready");
  assert.equal(plan.items[0].assemblyNumber, "DRIVE-QC-150");
  assert.equal(plan.items[0].documentName, "Incoming Inspection");
});

test("QC Drive imports Google Docs by exporting them to PDF", async () => {
  clearQcDriveFolderPlansForTests();
  createInstruction("DRIVE-QC-175");
  const provider = new FakeDriveProvider();
  provider.files = [driveDoc("google-doc-ready", "DRIVE-QC-175 - Functional Check")];
  provider.downloads.set("google-doc-ready", await pdfBytes());
  const service = new QcDriveFolderImportService(() => provider);
  const plan = await service.scan({
    userId: "engineer",
    folderUrl: "https://drive.google.com/drive/folders/qcFolder123",
    reviewType: "QC",
    convention: "number-dash-name",
    includeSubfolders: false
  });
  assert.equal(plan.items[0].status, "Ready");
  assert.equal(plan.items[0].assemblyNumber, "DRIVE-QC-175");
  assert.equal(plan.items[0].documentName, "Functional Check");
  const imported: string[] = [];
  const result = await service.confirm(plan.id, "engineer", (item, pdf) => {
    imported.push(item.fileId);
    assert.ok(pdf.length > 0);
  });
  assert.deepEqual(imported, ["google-doc-ready"]);
  assert.equal(result.summary.imported, 1);
});

test("QC Drive confirmation revalidates metadata, isolates failures, and binds the plan to the scanning user", async () => {
  clearQcDriveFolderPlansForTests();
  createInstruction("DRIVE-QC-200");
  createInstruction("DRIVE-QC-201");
  const provider = new FakeDriveProvider();
  provider.files = [drivePdf("success", "DRIVE-QC-200 - Success.pdf"), drivePdf("failure", "DRIVE-QC-201 - Failure.pdf")];
  provider.downloads.set("success", await pdfBytes());
  const service = new QcDriveFolderImportService(() => provider);
  const plan = await service.scan({ userId: "engineer-a", folderUrl: "https://drive.google.com/drive/folders/qcFolder123", reviewType: "QC", includeSubfolders: true });
  await assert.rejects(() => service.confirm(plan.id, "engineer-b", () => undefined), /invalid or expired/i);

  const imported: string[] = [];
  const result = await service.confirm(plan.id, "engineer-a", (item) => { imported.push(item.fileId); });
  assert.deepEqual(imported, ["success"]);
  assert.deepEqual(result.summary, { selected: 2, imported: 1, skipped: 0, failed: 1 });
  assert.match(result.items.find((item) => item.fileId === "failure")?.message ?? "", /download failed/i);
});

test("QC Drive confirmation rejects files changed after preview", async () => {
  clearQcDriveFolderPlansForTests();
  createInstruction("DRIVE-QC-300");
  const provider = new FakeDriveProvider();
  provider.files = [drivePdf("changed", "DRIVE-QC-300 - Reviewed.pdf")];
  provider.downloads.set("changed", await pdfBytes());
  const service = new QcDriveFolderImportService(() => provider);
  const plan = await service.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/qcFolder123", reviewType: "QC", includeSubfolders: false });
  provider.files = [{ ...provider.files[0], modifiedTime: "2026-08-12T13:00:00.000Z" }];
  const result = await service.confirm(plan.id, "engineer", () => assert.fail("Changed file must not persist."));
  assert.equal(result.summary.failed, 1);
  assert.match(result.items[0].message ?? "", /changed after preview/i);
});

test.after(() => {
  clearQcDriveFolderPlansForTests();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});
