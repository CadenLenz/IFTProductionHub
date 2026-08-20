import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-folder-import-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "import.sqlite");
process.env.DATA_DIR = path.join(root, "data");
process.env.PUBLISHED_DIR = path.join(root, "published");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";

const { InstructionRepository, UserRepository } = await import("../db/repository.js");
const { getDb, closeDb } = await import("../db/database.js");
const { PublishService } = await import("./publishService.js");
const { parseGoogleDriveFolderUrl, GOOGLE_DOC_MIME_TYPE, GOOGLE_FOLDER_MIME_TYPE } = await import("./documentProvider.js");
const { clearGoogleFolderImportPlansForTests, GoogleFolderImportService, parseImportFileName, resolveNamingTemplate } = await import("./googleFolderImportService.js");

type Metadata = { id: string; name: string; mimeType: string; modifiedTime: string | null };

class FakeFolderProvider {
  name = "google" as const;
  files: Metadata[] = [];
  failExports = new Set<string>();
  async validateDocument() {}
  async validateFolder() {}
  getEditUrl(id: string) { return `https://docs.google.com/document/d/${id}/edit`; }
  async listFolderFiles() { return this.files; }
  async getFileMetadata(id: string) {
    const file = this.files.find((item) => item.id === id);
    if (!file) throw new Error("File unavailable.");
    return file;
  }
  async exportAsPdf(id: string) {
    if (this.failExports.has(id)) throw new Error("Google export failed.");
    return Buffer.from("%PDF-1.4\nimport-test\n");
  }
  async downloadFile(id: string) { return this.exportAsPdf(id); }
}

function document(id: string, name: string): Metadata {
  return { id, name, mimeType: GOOGLE_DOC_MIME_TYPE, modifiedTime: "2026-08-11T00:00:00.000Z" };
}

function service(provider: FakeFolderProvider) {
  return new GoogleFolderImportService(new InstructionRepository(), new PublishService(), () => provider);
}

function count(table: "instructions" | "publications") {
  return (getDb().prepare(`SELECT count(*) AS count FROM ${table}`).get() as { count: number }).count;
}

test("valid Drive folder URLs parse and unsupported URLs are rejected", () => {
  assert.equal(parseGoogleDriveFolderUrl("https://drive.google.com/drive/folders/folder_ABC-123"), "folder_ABC-123");
  assert.equal(parseGoogleDriveFolderUrl("https://drive.google.com/drive/u/1/folders/folder123"), "folder123");
  assert.throws(() => parseGoogleDriveFolderUrl("https://docs.google.com/document/d/not-a-folder/edit"), /folder URL/i);
  assert.throws(() => parseGoogleDriveFolderUrl("https://drive.google.com/file/d/file123/view"), /folder link/i);
});

test("supported deterministic naming conventions parse and malformed filenames return item errors", () => {
  assert.deepEqual(parseImportFileName("100-204 - Motor Mount Assembly", resolveNamingTemplate("number-dash-name")), { assemblyNumber: "100-204", name: "Motor Mount Assembly" });
  assert.deepEqual(parseImportFileName("100-204_Motor Mount", resolveNamingTemplate("number-underscore-name")), { assemblyNumber: "100-204", name: "Motor Mount" });
  assert.deepEqual(parseImportFileName("Motor Mount - 100-204", resolveNamingTemplate("name-dash-number")), { assemblyNumber: "100-204", name: "Motor Mount" });
  assert.deepEqual(parseImportFileName("100-204__Motor Mount", resolveNamingTemplate("custom", "{assemblyNumber}__{name}")), { assemblyNumber: "100-204", name: "Motor Mount" });
  assert.deepEqual(parseImportFileName("100-204_customer_red_Motor Mount", resolveNamingTemplate("custom", "{assemblyNumber}_{ignore}_{ignore}_{name}")), { assemblyNumber: "100-204", name: "Motor Mount" });
  assert.match((parseImportFileName("Random Notes", resolveNamingTemplate("number-dash-name")) as { error: string }).error, /did not match/i);
  assert.throws(() => resolveNamingTemplate("custom", "{assemblyNumber} only"), /must contain/i);
});

test("scan recognizes existing MWIs, detects folder duplicates, ignores unsupported types, and performs no mutations", async () => {
  clearGoogleFolderImportPlansForTests();
  const repository = new InstructionRepository();
  repository.createInstruction({ title: "Existing", partNumber: "100-310", jobType: "Mechanical", workOrderPattern: "100-310", formalRevision: "A", sourceProvider: "google", sourceDocumentId: "old-doc", sourceDocumentUrl: "https://docs.google.com/document/d/old-doc/edit" });
  const beforeInstructions = count("instructions");
  const beforePublications = count("publications");
  const provider = new FakeFolderProvider();
  provider.files = [
    document("new-one", "100-204 - Motor Mount"),
    document("existing-one", "100-310 - Landing Gear"),
    document("duplicate-a", "100-500 - First"),
    document("duplicate-b", "100-500 - Second"),
    document("bad-name", "Random Notes"),
    { id: "subfolder", name: "Subfolder", mimeType: GOOGLE_FOLDER_MIME_TYPE, modifiedTime: null },
    { id: "pdf", name: "100-600 - PDF", mimeType: "application/pdf", modifiedTime: null }
  ];
  const plan = await service(provider).scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: "Mechanical" });
  assert.equal(plan.items.length, 5);
  assert.equal(plan.items.find((item) => item.fileId === "existing-one")?.plannedAction, "publish_new_version");
  assert.equal(plan.items.find((item) => item.fileId === "existing-one")?.existingMwi, true);
  assert.equal(plan.items.find((item) => item.fileId === "duplicate-a")?.status, "error");
  assert.match(plan.items.find((item) => item.fileId === "duplicate-a")?.reason ?? "", /duplicate assembly/i);
  assert.equal(plan.items.find((item) => item.fileId === "bad-name")?.plannedAction, "skip");
  assert.equal(count("instructions"), beforeInstructions);
  assert.equal(count("publications"), beforePublications);
});

test("confirm requires the original short-lived server plan and binds it to the scanning user", async () => {
  clearGoogleFolderImportPlansForTests();
  const provider = new FakeFolderProvider();
  provider.files = [document("bound-doc", "100-700 - Bound Plan")];
  const importer = service(provider);
  const plan = await importer.scan({ userId: "engineer-a", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: "Mechanical" });
  await assert.rejects(() => importer.confirm(plan.id, { id: "engineer-b", displayName: "Other Engineer" }), /invalid or expired/i);
  await assert.rejects(() => importer.confirm("00000000-0000-4000-8000-000000000000", { id: "engineer-a", displayName: "Engineer" }), /invalid or expired/i);
});

test("Drive metadata changes after review are rejected instead of trusting altered frontend mappings", async () => {
  clearGoogleFolderImportPlansForTests();
  const provider = new FakeFolderProvider();
  provider.files = [document("changed-doc", "100-750 - Reviewed Name")];
  const importer = service(provider);
  const plan = await importer.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: "Mechanical" });
  provider.files = [document("changed-doc", "999-999 - Changed After Review")];
  const result = await importer.confirm(plan.id, { id: "engineer", displayName: "Engineer" });
  assert.equal(result.summary.failed, 1);
  assert.match(result.items[0].message, /changed after the scan/i);
  assert.equal(new InstructionRepository().getReservedInstructionByAssemblyNumber("100-750"), undefined);
});

test("confirm rejects a team deleted after the folder scan", async () => {
  clearGoogleFolderImportPlansForTests();
  const users = new UserRepository();
  const team = users.createTeam(`Import Delete ${Date.now()}`);
  const provider = new FakeFolderProvider();
  provider.files = [document("deleted-team-doc", "100-760 - Deleted Team")];
  const importer = service(provider);
  const plan = await importer.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: team.name });
  users.deleteTeam(team.id);
  await assert.rejects(() => importer.confirm(plan.id, { id: "engineer", displayName: "Engineer" }), /no longer available/i);
  assert.equal(new InstructionRepository().getReservedInstructionByAssemblyNumber("100-760"), undefined);
});

test("confirm creates new MWIs, publishes existing MWIs through publication service, and isolates file failures", async () => {
  clearGoogleFolderImportPlansForTests();
  const repository = new InstructionRepository();
  const existing = repository.createInstruction({ title: "Existing Update", partNumber: "100-810", jobType: "Mechanical", workOrderPattern: "100-810", formalRevision: "A", sourceProvider: "google", sourceDocumentId: "existing-original", sourceDocumentUrl: "https://docs.google.com/document/d/existing-original/edit" });
  const provider = new FakeFolderProvider();
  provider.files = [document("create-success", "100-800 - Created MWI"), document("update-success", "100-810 - Updated MWI"), document("create-failure", "100-820 - Failed MWI")];
  provider.failExports.add("create-failure");
  const importer = service(provider);
  const plan = await importer.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: "Electrical" });
  const result = await importer.confirm(plan.id, { id: "engineer", displayName: "Engineer Test" });
  assert.deepEqual(result.summary, { created: 1, updated: 1, skipped: 0, failed: 1, processed: 3, total: 3 });
  const created = repository.getReservedInstructionByAssemblyNumber("100-800")!;
  assert.equal(created.jobType, "Electrical");
  assert.equal(repository.getCurrentPublication(created.id)?.sourceDocumentId, "create-success");
  assert.equal(repository.getCurrentPublication(existing.id)?.sourceDocumentId, "update-success");
  assert.equal(repository.getReservedInstructionByAssemblyNumber("100-820"), undefined);
});

test("missing Google OAuth connection is returned as a useful scan error", async () => {
  clearGoogleFolderImportPlansForTests();
  const disconnectedProviderFactory = () => { throw Object.assign(new Error("No Google account is connected. Connect Google before adding or publishing work instructions."), { status: 401 }); };
  const importer = new GoogleFolderImportService(new InstructionRepository(), new PublishService(), disconnectedProviderFactory as never);
  await assert.rejects(
    () => importer.scan({ userId: "engineer", folderUrl: "https://drive.google.com/drive/folders/folder123", convention: "number-dash-name", includeSubfolders: false, jobType: "Mechanical" }),
    /No Google account is connected/i
  );
});

test.after(() => {
  clearGoogleFolderImportPlansForTests();
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});
