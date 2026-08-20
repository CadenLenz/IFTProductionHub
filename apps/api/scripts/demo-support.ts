import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type Database from "better-sqlite3";
import { env } from "../src/config/env.js";
import { getDb } from "../src/db/database.js";
import { verifyPin } from "../src/services/authService.js";

const fixedNow = "2026-08-03T12:00:00.000Z";
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const demoRoot = path.resolve(env.dataDir);
const demoDbPath = path.resolve(env.databasePath);
const productionPathHints = readProductionPathHints();
const ownerEmail = env.OWNER_EMAIL?.trim().toLowerCase() || null;

type DemoUser = {
  id: string;
  displayName: string;
  email: string | null;
  role: string;
  accountType: "google_oauth" | "technician_pin";
  pin?: string;
  disambiguationLabel?: string | null;
  googleSubjectId?: string | null;
  owner?: boolean;
};

const users: DemoUser[] = [
  { id: "demo-user-admin", displayName: ownerEmail ? "Caden Lenz" : "Demo Administrator", email: ownerEmail ?? "demo.admin@example.invalid", role: "administrator", accountType: "google_oauth", googleSubjectId: null, owner: Boolean(ownerEmail) },
  { id: "demo-user-eng-1", displayName: "Evan Engineer", email: "evan.engineer@example.invalid", role: "engineer", accountType: "google_oauth", googleSubjectId: "demo-google-engineer-1" },
  { id: "demo-user-eng-2", displayName: "Nora Engineer", email: "nora.engineer@example.invalid", role: "engineer", accountType: "google_oauth", googleSubjectId: "demo-google-engineer-2" },
  { id: "demo-user-prod", displayName: "Pat Production", email: "pat.production@example.invalid", role: "production_manager", accountType: "google_oauth", googleSubjectId: "demo-google-production" },
  { id: "demo-user-qc-1", displayName: "Quinn QC", email: null, role: "qc", accountType: "technician_pin", pin: "3101" },
  { id: "demo-user-qc-2", displayName: "Riley QC", email: null, role: "qc", accountType: "technician_pin", pin: "3102" },
  { id: "demo-user-qc-3", displayName: "Sam IPQC", email: null, role: "qc", accountType: "technician_pin", pin: "3103" },
  { id: "demo-user-tech-1", displayName: "Avery Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1101", disambiguationLabel: "AT" },
  { id: "demo-user-tech-2", displayName: "Blake Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1102", disambiguationLabel: "BT" },
  { id: "demo-user-tech-3", displayName: "Casey Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1103", disambiguationLabel: "CT" },
  { id: "demo-user-tech-4", displayName: "Devon Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1104", disambiguationLabel: "DT" },
  { id: "demo-user-tech-5", displayName: "Emery Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1105", disambiguationLabel: "ET" },
  { id: "demo-user-tech-6", displayName: "Finley Tech", email: null, role: "technician", accountType: "technician_pin", pin: "1106", disambiguationLabel: "FT" },
  { id: "demo-user-tech-7", displayName: "Gray Core", email: null, role: "core_technician", accountType: "technician_pin", pin: "1107", disambiguationLabel: "GC" },
  { id: "demo-user-tech-8", displayName: "Harper Core", email: null, role: "core_technician", accountType: "technician_pin", pin: "1108", disambiguationLabel: "HC" }
];

function demoUuid(label: string) {
  const bytes = crypto.createHash("sha256").update(`manufacturing-work-instructions-demo:${label}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function demoUserId(id: string): string;
function demoUserId(id: string | null | undefined): string | null;
function demoUserId(id: string | null | undefined) {
  if (!id) return null;
  return id.startsWith("demo-user-") ? demoUuid(id) : id;
}

const mwiRows = [
  { id: "demo-mwi-001", assembly: "DEMO-1001", title: "Wing Bracket Assembly", source: "google", archived: false },
  { id: "demo-mwi-002", assembly: "DEMO-1002", title: "Battery Tray Installation", source: "pdf", archived: false },
  { id: "demo-mwi-003", assembly: "DEMO-1003", title: "Motor Controller Wiring", source: "google", archived: false },
  { id: "demo-mwi-004", assembly: "DEMO-1004", title: "Landing Gear Inspection", source: "pdf", archived: false },
  { id: "demo-mwi-005", assembly: "DEMO-1005", title: "Avionics Harness Routing", source: "google", archived: false },
  { id: "demo-mwi-006", assembly: "DEMO-0999", title: "Archived Prototype Fixture", source: "pdf", archived: true }
] as const;

const jobRows = [
  { id: "demo-job-assigned", instructionId: "demo-mwi-001", status: "ASSIGNED", assignedTechnicianId: "demo-user-tech-1", group: "floor", priority: "normal", dueDate: "2026-08-07", notes: "Ready at station 2." },
  { id: "demo-job-not-started", instructionId: "demo-mwi-002", status: "AVAILABLE", assignedTechnicianId: null, group: "both", priority: "high", dueDate: "2026-08-08", notes: "Unassigned high priority work." },
  { id: "demo-job-active-a", instructionId: "demo-mwi-003", status: "IN_PROGRESS", assignedTechnicianId: "demo-user-tech-2", startedByTechnicianId: "demo-user-tech-2", group: "floor", priority: "high", dueDate: "2026-08-05", notes: "One of two simultaneous active jobs." },
  { id: "demo-job-active-b", instructionId: "demo-mwi-004", status: "IN_PROGRESS", assignedTechnicianId: "demo-user-tech-2", startedByTechnicianId: "demo-user-tech-2", group: "floor", priority: "normal", dueDate: "2026-08-06", notes: "Second simultaneous active job." },
  { id: "demo-job-paused", instructionId: "demo-mwi-005", status: "PAUSED", assignedTechnicianId: "demo-user-tech-3", startedByTechnicianId: "demo-user-tech-3", group: "core", priority: "normal", dueDate: "2026-08-10", notes: "Paused for parts." },
  { id: "demo-job-ipqc-waiting", instructionId: "demo-mwi-001", status: "AWAITING_QC", assignedTechnicianId: "demo-user-tech-4", startedByTechnicianId: "demo-user-tech-4", group: "floor", priority: "high", submittedReviewType: "IPQC", dueDate: "2026-08-04", notes: "Submitted to IPQC." },
  { id: "demo-job-ipqc-progress", instructionId: "demo-mwi-002", status: "AWAITING_QC", assignedTechnicianId: "demo-user-tech-5", startedByTechnicianId: "demo-user-tech-5", qcReviewerId: "demo-user-qc-1", group: "both", priority: "normal", submittedReviewType: "IPQC", qcStartedAt: "2026-08-03T11:10:00.000Z", dueDate: "2026-08-04", notes: "IPQC review in progress." },
  { id: "demo-job-ipqc-returned", instructionId: "demo-mwi-003", status: "QC_FAILED", assignedTechnicianId: "demo-user-tech-6", startedByTechnicianId: "demo-user-tech-6", qcReviewerId: "demo-user-qc-2", group: "floor", priority: "high", submittedReviewType: "IPQC", qcResult: "fail", failureReason: "Torque witness marks missing.", dueDate: "2026-08-09", notes: "Returned from IPQC." },
  { id: "demo-job-qc-waiting", instructionId: "demo-mwi-004", status: "AWAITING_QC", assignedTechnicianId: "demo-user-tech-1", startedByTechnicianId: "demo-user-tech-1", group: "floor", priority: "normal", submittedReviewType: "QC", dueDate: "2026-08-07", notes: "Submitted to final QC." },
  { id: "demo-job-qc-progress", instructionId: "demo-mwi-005", status: "AWAITING_QC", assignedTechnicianId: "demo-user-tech-7", startedByTechnicianId: "demo-user-tech-7", qcReviewerId: "demo-user-qc-3", group: "core", priority: "normal", submittedReviewType: "QC", qcStartedAt: "2026-08-03T11:15:00.000Z", dueDate: "2026-08-06", notes: "QC review in progress." },
  { id: "demo-job-qc-returned", instructionId: "demo-mwi-001", status: "QC_FAILED", assignedTechnicianId: "demo-user-tech-8", startedByTechnicianId: "demo-user-tech-8", qcReviewerId: "demo-user-qc-1", group: "core", priority: "high", submittedReviewType: "QC", qcResult: "fail", failureReason: "Label orientation incorrect.", dueDate: "2026-08-08", notes: "Returned from QC." },
  { id: "demo-job-complete", instructionId: "demo-mwi-002", status: "COMPLETE", assignedTechnicianId: "demo-user-tech-3", startedByTechnicianId: "demo-user-tech-3", qcReviewerId: "demo-user-qc-2", group: "both", priority: "normal", submittedReviewType: "QC", qcResult: "pass", dueDate: "2026-08-01", notes: "Completed demo job." }
] as const;

function readProductionPathHints() {
  const hints = new Set<string>();
  for (const envPath of [path.join(projectRoot, ".env"), path.join(projectRoot, "apps/api/.env")]) {
    if (!fs.existsSync(envPath)) continue;
    const text = fs.readFileSync(envPath, "utf8");
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*(MWI_DATA_DIR|DATABASE_URL)\s*=\s*(.+?)\s*$/);
      if (!match) continue;
      const value = match[2].replace(/^["']|["']$/g, "");
      if (!value || value.includes(".demo-data")) continue;
      hints.add(path.isAbsolute(value) ? path.resolve(value) : path.resolve(projectRoot, value));
    }
  }
  return [...hints];
}

function assertDemoSafety() {
  const allowedEnv = env.APP_ENV === "demo" || env.APP_ENV === "test";
  if (!allowedEnv) throw new Error(`Refusing demo operation: APP_ENV must be demo or test, got ${env.APP_ENV}.`);
  if (env.ALLOW_DEMO_SEED !== "true") throw new Error("Refusing demo operation: ALLOW_DEMO_SEED must be true.");
  if (!demoRoot.endsWith(`${path.sep}.demo-data`) && path.basename(demoRoot) !== ".demo-data") {
    throw new Error(`Refusing demo operation: data directory is not an explicit .demo-data path: ${demoRoot}`);
  }
  if (!demoDbPath.startsWith(demoRoot + path.sep) || path.basename(demoDbPath) !== "demo.sqlite") {
    throw new Error(`Refusing demo operation: database is not inside the demo directory as demo.sqlite: ${demoDbPath}`);
  }
  for (const hint of productionPathHints) {
    if (path.resolve(hint) === demoRoot || path.resolve(hint) === demoDbPath) {
      throw new Error(`Refusing demo operation: demo path matches configured production path ${hint}`);
    }
  }
}

export function printDemoTargets() {
  console.log("Demo target paths:");
  console.log(`  data: ${demoRoot}`);
  console.log(`  database: ${demoDbPath}`);
  console.log(`  mwis: ${path.join(demoRoot, "mwis")}`);
  console.log(`  qc-documents: ${path.join(demoRoot, "qc-documents")}`);
  console.log(`  acknowledgements: ${path.join(demoRoot, "acknowledgements")}`);
  console.log(`  signed-artifacts: ${path.join(demoRoot, "signed-artifacts")}`);
  console.log(`  backups: ${path.join(demoRoot, "backups")}`);
}

export async function resetDemo(confirm: boolean) {
  assertDemoSafety();
  printDemoTargets();
  if (!confirm) throw new Error("Refusing reset: pass --confirm-demo-reset to delete and recreate demo data.");
  if (fs.existsSync(demoRoot)) fs.rmSync(demoRoot, { recursive: true, force: true });
  await seedDemo();
}

export async function seedDemo() {
  assertDemoSafety();
  printDemoTargets();
  fs.mkdirSync(demoRoot, { recursive: true });
  for (const directory of ["mwis", "qc-documents", "acknowledgements", "signed-artifacts", "backups", "upload-fixtures", "published"]) {
    fs.mkdirSync(path.join(demoRoot, directory), { recursive: true });
  }
  const db = getDb();
  db.pragma("foreign_keys = ON");
  const existingUsers = (db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number }).count;
  if (existingUsers > 0) throw new Error("Demo database already contains users. Run npm run demo:reset -- --confirm-demo-reset.");

  const artifacts = await createArtifacts();
  const tx = db.transaction(() => {
    seedUsers(db);
    seedMwis(db, artifacts);
    seedQcDocuments(db, artifacts);
    seedProductionJobs(db);
    seedTiming(db);
    seedAcknowledgements(db, artifacts);
    seedAudit(db);
  });
  tx();
  createInvalidFixtures();
  const summary = summarize(db);
  console.log("Demo seed complete.");
  console.log(JSON.stringify(summary, null, 2));
}

function demoPinHash(pin: string, saltLabel: string) {
  const salt = crypto.createHash("sha256").update(`demo-pin:${saltLabel}`).digest().subarray(0, 16);
  const params = { N: 32768, r: 8, p: 1, keylen: 32 };
  const derived = crypto.scryptSync(pin, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$v=1$N=${params.N},r=${params.r},p=${params.p},keylen=${params.keylen}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

function seedUsers(db: Database.Database) {
  const insert = db.prepare(
    `INSERT INTO users
      (id, display_name, disambiguation_label, email, normalized_email, google_subject_id, role, account_type,
       owner, active, must_change_pin, pin_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
  );
  for (const user of users) {
    insert.run(
      demoUserId(user.id),
      user.displayName,
      user.disambiguationLabel ?? null,
      user.email,
      user.email?.toLowerCase() ?? null,
      user.googleSubjectId ?? null,
      user.role,
      user.accountType,
      user.owner ? 1 : 0,
      user.pin ? demoPinHash(user.pin, user.id) : null,
      fixedNow,
      fixedNow
    );
  }
}

async function writePdf(relativePath: string, title: string, pages = 2) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  for (let index = 0; index < pages; index++) {
    const page = pdf.addPage([612, 792]);
    page.drawText("DEMO DATA - NOT FOR PRODUCTION", { x: 54, y: 740, size: 14, font: bold, color: rgb(0.85, 0.35, 0.12) });
    page.drawText(title, { x: 54, y: 690, size: 22, font: bold });
    page.drawText(`Deterministic demo fixture generated for local workflow testing.`, { x: 54, y: 650, size: 12, font: regular });
    page.drawText(`Page ${index + 1} of ${pages}`, { x: 54, y: 72, size: 12, font: regular });
  }
  const bytes = await pdf.save({ useObjectStreams: false });
  const filePath = path.join(demoRoot, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, bytes);
  return {
    path: filePath,
    filename: path.basename(filePath),
    checksum: crypto.createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length
  };
}

async function createArtifacts() {
  const artifacts = new Map<string, Awaited<ReturnType<typeof writePdf>>>();
  for (const mwi of mwiRows) {
    artifacts.set(`${mwi.id}-A`, await writePdf(`published/mwis/${mwi.assembly}-rev-A.pdf`, `${mwi.assembly} ${mwi.title} revision A`, 3));
    artifacts.set(`${mwi.id}-B`, await writePdf(`published/mwis/${mwi.assembly}-rev-B.pdf`, `${mwi.assembly} ${mwi.title} revision B`, 4));
  }
  for (const mwi of mwiRows.slice(0, 5)) {
    artifacts.set(`${mwi.id}-QC-A`, await writePdf(`published/qc-documents/${mwi.assembly}-QC-rev-A.pdf`, `${mwi.assembly} QC checklist revision A`, 2));
    artifacts.set(`${mwi.id}-QC-B`, await writePdf(`published/qc-documents/${mwi.assembly}-QC-rev-B.pdf`, `${mwi.assembly} QC checklist revision B`, 2));
  }
  artifacts.set("ack-safety-A", await writePdf("acknowledgements/safety-orientation-rev-A.pdf", "Safety Orientation revision A", 2));
  artifacts.set("ack-safety-B", await writePdf("acknowledgements/safety-orientation-rev-B.pdf", "Safety Orientation revision B", 3));
  artifacts.set("ack-archive-A", await writePdf("acknowledgements/archived-legacy-policy-rev-A.pdf", "Archived Legacy Policy revision A", 1));
  artifacts.set("ack-signed-1", await writePdf("signed-artifacts/safety-demo-user-tech-1.pdf", "Signed acknowledgement - Avery Tech", 2));
  artifacts.set("ack-signed-2", await writePdf("signed-artifacts/safety-demo-user-tech-2.pdf", "Signed acknowledgement - Blake Tech", 2));
  return artifacts;
}

function requireArtifact(artifacts: Map<string, Awaited<ReturnType<typeof writePdf>>>, key: string) {
  const artifact = artifacts.get(key);
  if (!artifact) throw new Error(`Missing generated artifact ${key}`);
  return artifact;
}

function seedMwis(db: Database.Database, artifacts: Map<string, Awaited<ReturnType<typeof writePdf>>>) {
  for (const [index, mwi] of mwiRows.entries()) {
    const currentRevision = mwi.archived ? "A" : "B";
    const archivedAt = mwi.archived ? "2026-07-01T12:00:00.000Z" : null;
    db.prepare(
      `INSERT INTO instructions
        (id, part_number, title, job_type, work_order_pattern, source_provider, source_doc_id, source_doc_url,
         current_revision, current_publication_id, last_published_at, published_pdf_path, published_pdf_url, requires_ipqc,
         status, archived_at, archived_by_user_id, archived_by_snapshot, created_at, updated_at)
       VALUES (?, ?, ?, 'General', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      mwi.id,
      mwi.assembly,
      mwi.title,
      `${mwi.assembly}-WO`,
      mwi.source,
      mwi.source === "google" ? `demo-google-doc-${mwi.assembly}` : null,
      mwi.source === "google" ? `https://docs.google.com/document/d/demo-${mwi.assembly}/edit` : null,
      currentRevision,
      `demo-pub-${mwi.id}-${currentRevision}`,
      `2026-07-${String(index + 20).padStart(2, "0")}T15:00:00.000Z`,
      requireArtifact(artifacts, `${mwi.id}-${currentRevision}`).path,
      `/api/instructions/${mwi.id}/pdf`,
      index < 3 ? 1 : 0,
      mwi.archived ? "archived" : "published",
      archivedAt,
      archivedAt ? demoUserId("demo-user-admin") : null,
      archivedAt ? "Demo Administrator" : null,
      "2026-06-01T12:00:00.000Z",
      fixedNow
    );
    db.prepare("INSERT INTO documents (id, assembly_number, title, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      `demo-doc-${mwi.id}`,
      mwi.assembly,
      mwi.title,
      archivedAt,
      "2026-06-01T12:00:00.000Z",
      fixedNow
    );
    for (const revision of ["A", "B"] as const) {
      if (mwi.archived && revision === "B") continue;
      const artifact = requireArtifact(artifacts, `${mwi.id}-${revision}`);
      const versionId = `demo-dv-${mwi.id}-${revision}`;
      db.prepare(
        `INSERT INTO publications
          (id, instruction_id, formal_revision, snapshot_path, snapshot_filename, publish_notes, published_by,
           published_at, source_document_id, is_current)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `demo-pub-${mwi.id}-${revision}`,
        mwi.id,
        revision,
        artifact.path,
        artifact.filename,
        `Demo publication ${revision}`,
        "Demo Administrator",
        revision === "A" ? "2026-06-15T15:00:00.000Z" : "2026-07-20T15:00:00.000Z",
        mwi.source === "google" ? `demo-google-doc-${mwi.assembly}` : `uploaded-${mwi.assembly}.pdf`,
        revision === currentRevision ? 1 : 0
      );
      db.prepare(
        `INSERT INTO document_versions
          (id, document_id, instruction_id, publication_id, assembly_number_snapshot, title_snapshot,
           version_number, source_type, source_metadata_json, artifact_path, artifact_checksum, published_at,
           published_by_user_id, published_by_snapshot, status, acknowledgement_required, acknowledgement_statement, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        versionId,
        `demo-doc-${mwi.id}`,
        mwi.id,
        `demo-pub-${mwi.id}-${revision}`,
        mwi.assembly,
        mwi.title,
        revision,
        mwi.source === "google" ? "google_doc" : "uploaded_pdf",
        JSON.stringify({ demo: true, provider: mwi.source, revision }),
        artifact.path,
        artifact.checksum,
        revision === "A" ? "2026-06-15T15:00:00.000Z" : "2026-07-20T15:00:00.000Z",
        demoUserId("demo-user-admin"),
        "Demo Administrator",
        revision === currentRevision ? "published" : "superseded",
        index < 3 ? 1 : 0,
        index < 3 ? "I acknowledge this demo MWI." : null,
        revision === "A" ? "2026-06-15T15:00:00.000Z" : "2026-07-20T15:00:00.000Z"
      );
      db.prepare(
        `INSERT INTO published_artifacts (id, document_version_id, artifact_path, checksum, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        `${versionId}-artifact`,
        versionId,
        artifact.path,
        artifact.checksum,
        artifact.size,
        revision === "A" ? "2026-06-15T15:00:00.000Z" : "2026-07-20T15:00:00.000Z"
      );
    }
  }
}

function seedQcDocuments(db: Database.Database, artifacts: Map<string, Awaited<ReturnType<typeof writePdf>>>) {
  for (const [index, mwi] of mwiRows.slice(0, 5).entries()) {
      const reviewType = "QC" as const;
      const id = `demo-qc-doc-${mwi.id}-qc`;
      const archived = index === 4;
      db.prepare(
        `INSERT INTO qc_documents
          (id, instruction_id, review_type, title, source_provider, source_doc_id, source_doc_url,
           current_version, current_version_id, published_pdf_path, published_pdf_url,
           created_by_user_id, updated_by_user_id, archived_by_user_id, archived_by_snapshot, archived_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'B', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        mwi.id,
        reviewType,
        `${mwi.title} ${reviewType} Checklist`,
        index % 2 === 0 ? "google" : "pdf",
        index % 2 === 0 ? `demo-qc-google-${mwi.assembly}-${reviewType}` : null,
        index % 2 === 0 ? `https://docs.google.com/document/d/demo-qc-${mwi.assembly}-${reviewType}/edit` : null,
        `demo-qcv-${mwi.id}-${reviewType}-B`,
        requireArtifact(artifacts, `${mwi.id}-${reviewType}-B`).path,
        `/api/qc/documents/${id}/pdf`,
        demoUserId("demo-user-eng-1"),
        demoUserId("demo-user-eng-2"),
        archived ? demoUserId("demo-user-admin") : null,
        archived ? "Demo Administrator" : null,
        archived ? "2026-07-28T12:00:00.000Z" : null,
        "2026-07-01T12:00:00.000Z",
        fixedNow
      );
      for (const revision of ["A", "B"] as const) {
        const artifact = requireArtifact(artifacts, `${mwi.id}-${reviewType}-${revision}`);
        db.prepare(
          `INSERT INTO qc_document_versions
            (id, qc_document_id, version_number, title_snapshot, assembly_number_snapshot, assembly_name_snapshot,
             review_type, source_type, source_document_id, source_document_url, artifact_path, artifact_filename,
             artifact_checksum, size_bytes, publish_notes, published_by_user_id, published_by_snapshot, published_at,
             status, is_current, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `demo-qcv-${mwi.id}-${reviewType}-${revision}`,
          id,
          revision,
          `${mwi.title} ${reviewType} Checklist`,
          mwi.assembly,
          mwi.title,
          reviewType,
          index % 2 === 0 ? "google_doc" : "uploaded_pdf",
          index % 2 === 0 ? `demo-qc-google-${mwi.assembly}-${reviewType}` : null,
          index % 2 === 0 ? `https://docs.google.com/document/d/demo-qc-${mwi.assembly}-${reviewType}/edit` : null,
          artifact.path,
          artifact.filename,
          artifact.checksum,
          artifact.size,
          `Demo ${reviewType} revision ${revision}`,
          demoUserId("demo-user-eng-1"),
          "Evan Engineer",
          revision === "A" ? "2026-07-01T12:00:00.000Z" : "2026-07-25T12:00:00.000Z",
          revision === "B" ? "published" : "superseded",
          revision === "B" ? 1 : 0,
          revision === "A" ? "2026-07-01T12:00:00.000Z" : "2026-07-25T12:00:00.000Z"
        );
      }
  }
}

function seedProductionJobs(db: Database.Database) {
  for (const [index, job] of jobRows.entries()) {
    const mwi = mwiRows.find((row) => row.id === job.instructionId)!;
    const workOrderId = `demo-work-order-${job.id}`;
    const workOrderNumber = `WO-DEMO-${String(1000 + index)}`;
    db.prepare(
      `INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id)
       VALUES (?, ?, ?, 0, ?, ?)`
    ).run(workOrderId, workOrderNumber, mwi.assembly, job.dueDate, job.instructionId);
    const reviewType = "submittedReviewType" in job ? job.submittedReviewType ?? null : null;
    const qcDocVersionId = reviewType ? `demo-qcv-${job.instructionId}-QC-B` : null;
    db.prepare(
      `INSERT INTO production_jobs
        (id, instruction_id, work_order_id, publication_id, assembly_number, status, priority, assigned_technician_id,
         assigned_group, started_by_technician_id, started_at, paused_at, submitted_to_qc_at,
         submitted_review_type, qc_started_at, qc_completed_at, qc_result, qc_reviewer_id,
         qc_document_version, qc_document_version_id, qc_document_url, completed_at, failure_reason,
         rework_count, notes, created_by_user_id, assigned_by_user_id, assigned_at, due_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      job.id,
      job.instructionId,
      workOrderId,
      `demo-pub-${job.instructionId}-B`,
      mwi.assembly,
      job.status,
      job.priority,
      demoUserId(job.assignedTechnicianId),
      job.group,
      "startedByTechnicianId" in job ? demoUserId(job.startedByTechnicianId) : null,
      ["IN_PROGRESS", "PAUSED", "AWAITING_QC", "QC_FAILED", "COMPLETE"].includes(job.status) ? "2026-08-03T09:00:00.000Z" : null,
      ["PAUSED", "QC_FAILED"].includes(job.status) ? "2026-08-03T10:35:00.000Z" : null,
      reviewType ? "2026-08-03T10:45:00.000Z" : null,
      reviewType,
      "qcStartedAt" in job ? job.qcStartedAt ?? null : null,
      "qcResult" in job && job.qcResult ? "2026-08-03T11:40:00.000Z" : null,
      "qcResult" in job ? job.qcResult ?? null : null,
      "qcReviewerId" in job ? demoUserId(job.qcReviewerId) : null,
      reviewType ? "B" : null,
      qcDocVersionId,
      reviewType ? `/api/qc/documents/demo-qc-doc-${job.instructionId}-qc/versions/${qcDocVersionId}/pdf` : null,
      job.status === "COMPLETE" ? "2026-08-03T11:45:00.000Z" : null,
      "failureReason" in job ? job.failureReason ?? null : null,
      job.status === "QC_FAILED" ? 1 : 0,
      job.notes,
      demoUserId("demo-user-prod"),
      demoUserId("demo-user-prod"),
      `2026-08-02T${String(8 + index).padStart(2, "0")}:00:00.000Z`,
      job.dueDate,
      `2026-08-02T${String(8 + index).padStart(2, "0")}:00:00.000Z`,
      fixedNow
    );
    if (job.status === "IN_PROGRESS" && "startedByTechnicianId" in job && job.startedByTechnicianId) {
      db.prepare(
        `INSERT INTO production_job_timing_intervals
          (id, production_job_id, technician_user_id, started_at)
         VALUES (?, ?, ?, '2026-08-03T09:00:00.000Z')`
      ).run(`demo-production-interval-${job.id}`, job.id, demoUserId(job.startedByTechnicianId));
    }
  }
}

function seedTiming(db: Database.Database) {
  const sessions = [
    { id: "demo-session-active-full", userId: "demo-user-tech-1", instructionId: "demo-mwi-001", publicationId: "demo-pub-demo-mwi-001-B", status: "active", activeSeconds: 3600, started: "2026-08-03T08:00:00.000Z", activeStarted: "2026-08-03T08:00:00.000Z", ended: null },
    { id: "demo-session-half-a", userId: "demo-user-tech-2", instructionId: "demo-mwi-003", publicationId: "demo-pub-demo-mwi-003-B", status: "active", activeSeconds: 1800, started: "2026-08-03T09:00:00.000Z", activeStarted: "2026-08-03T09:00:00.000Z", ended: null },
    { id: "demo-session-half-b", userId: "demo-user-tech-2", instructionId: "demo-mwi-004", publicationId: "demo-pub-demo-mwi-004-B", status: "active", activeSeconds: 1800, started: "2026-08-03T09:00:00.000Z", activeStarted: "2026-08-03T09:00:00.000Z", ended: null },
    { id: "demo-session-paused", userId: "demo-user-tech-3", instructionId: "demo-mwi-005", publicationId: "demo-pub-demo-mwi-005-B", status: "paused", activeSeconds: 2400, started: "2026-08-03T07:30:00.000Z", activeStarted: null, ended: null },
    { id: "demo-session-complete", userId: "demo-user-tech-3", instructionId: "demo-mwi-002", publicationId: "demo-pub-demo-mwi-002-B", status: "completed", activeSeconds: 4200, started: "2026-07-29T09:00:00.000Z", activeStarted: null, ended: "2026-07-29T10:20:00.000Z" },
    { id: "demo-session-old", userId: "demo-user-tech-4", instructionId: "demo-mwi-001", publicationId: "demo-pub-demo-mwi-001-B", status: "completed", activeSeconds: 3600, started: "2026-03-01T09:00:00.000Z", activeStarted: null, ended: "2026-03-01T10:00:00.000Z" },
    { id: "demo-session-stale", userId: "demo-user-tech-5", instructionId: "demo-mwi-002", publicationId: "demo-pub-demo-mwi-002-B", status: "active", activeSeconds: 900, started: "2026-08-03T08:00:00.000Z", activeStarted: "2026-08-03T08:00:00.000Z", ended: null }
  ];
  for (const session of sessions) {
    const mwi = mwiRows.find((row) => row.id === session.instructionId)!;
    db.prepare(
      `INSERT INTO job_sessions
        (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id, pdf_published_at,
         pdf_checksum, started_at, completed_at, ended_at, active_started_at, accumulated_active_seconds,
         paused_at, total_elapsed_seconds, active_viewing_seconds, status, viewing_status, abandonment_reason,
         last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      session.id,
      demoUserId(session.userId),
      session.instructionId,
      mwi.assembly,
      session.publicationId,
      `${session.publicationId}-pdf`,
      "2026-07-20T15:00:00.000Z",
      crypto.createHash("sha256").update(session.id).digest("hex"),
      session.started,
      session.status === "completed" ? session.ended : null,
      session.ended,
      session.activeStarted,
      session.activeSeconds,
      session.status === "paused" ? "2026-08-03T10:00:00.000Z" : null,
      session.activeSeconds + 600,
      session.activeSeconds,
      session.status,
      session.status,
      session.id === "demo-session-stale" ? "stale_connection" : null,
      session.id === "demo-session-stale" ? "2026-08-03T06:45:00.000Z" : fixedNow,
      session.started,
      fixedNow
    );
    for (const page of [1, 2]) {
      db.prepare(
        `INSERT INTO job_page_timings
          (job_session_id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id,
           page_number, active_seconds, first_viewed_at, last_viewed_at, last_client_timing_session_id, last_sequence, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        session.id,
        demoUserId(session.userId),
        session.instructionId,
        mwi.assembly,
        session.publicationId,
        `${session.publicationId}-pdf`,
        page,
        Math.floor(session.activeSeconds / 2),
        session.started,
        session.ended ?? fixedNow,
        `demo-client-${session.id}`,
        page,
        fixedNow
      );
    }
  }
  const intervals = [
    { id: "demo-interval-full", userId: "demo-user-tech-1", jobs: ["demo-job-assigned"], start: "2026-08-03T08:00:00.000Z", end: "2026-08-03T09:00:00.000Z", allocated: 1 },
    { id: "demo-interval-half", userId: "demo-user-tech-2", jobs: ["demo-job-active-a", "demo-job-active-b"], start: "2026-08-03T09:00:00.000Z", end: "2026-08-03T10:00:00.000Z", allocated: 1 },
    { id: "demo-interval-paused", userId: "demo-user-tech-3", jobs: ["demo-job-paused"], start: "2026-08-03T07:30:00.000Z", end: "2026-08-03T08:10:00.000Z", allocated: 1 },
    { id: "demo-interval-after-qc-submit", userId: "demo-user-tech-4", jobs: ["demo-job-ipqc-waiting"], start: "2026-08-03T10:00:00.000Z", end: "2026-08-03T10:45:00.000Z", allocated: 1 },
    { id: "demo-interval-old", userId: "demo-user-tech-4", jobs: ["demo-job-complete"], start: "2026-03-01T09:00:00.000Z", end: "2026-03-01T10:00:00.000Z", allocated: 1 }
  ];
  for (const interval of intervals) {
    db.prepare(
      `INSERT INTO job_timing_intervals
        (id, user_id, active_job_ids_json, interval_started_at, interval_ended_at, allocated, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(interval.id, demoUserId(interval.userId), JSON.stringify(interval.jobs), interval.start, interval.end, interval.allocated, interval.start, interval.end);
  }
}

function seedAcknowledgements(db: Database.Database, artifacts: Map<string, Awaited<ReturnType<typeof writePdf>>>) {
  db.prepare("INSERT INTO acknowledgement_document_types (id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
    "demo-ack-type-safety",
    "Demo Safety",
    "Demo acknowledgement documents",
    "2026-07-01T12:00:00.000Z",
    fixedNow
  );
  const docs = [
    { id: "demo-ack-safety", title: "Safety Orientation", archived: false, versions: ["A", "B"] },
    { id: "demo-ack-archived", title: "Archived Legacy Policy", archived: true, versions: ["A"] }
  ];
  for (const doc of docs) {
    db.prepare(
      `INSERT INTO acknowledgement_documents
        (id, type_id, title, description, source_provider, source_document_id, source_document_url,
         current_version_id, archived_at, created_at, updated_at)
       VALUES (?, 'demo-ack-type-safety', ?, ?, 'pdf', ?, ?, ?, ?, ?, ?)`
    ).run(
      doc.id,
      doc.title,
      `${doc.title} for demo workflows.`,
      `demo-${doc.id}`,
      null,
      `demo-ackv-${doc.id}-${doc.versions.at(-1)}`,
      doc.archived ? "2026-07-20T12:00:00.000Z" : null,
      "2026-07-01T12:00:00.000Z",
      fixedNow
    );
    for (const revision of doc.versions) {
      const key = doc.id === "demo-ack-safety" ? `ack-safety-${revision}` : "ack-archive-A";
      const artifact = requireArtifact(artifacts, key);
      db.prepare(
        `INSERT INTO acknowledgement_document_versions
          (id, acknowledgement_document_id, version_number, source_type, source_metadata_json, artifact_path,
           artifact_checksum, published_at, published_by_user_id, published_by_snapshot, is_current,
           archived_at, signature_statement, applicable_population, created_at)
         VALUES (?, ?, ?, 'uploaded_pdf', ?, ?, ?, ?, ?, 'Demo Administrator', ?, ?, ?, 'all_active_technicians', ?)`
      ).run(
        `demo-ackv-${doc.id}-${revision}`,
        doc.id,
        revision,
        JSON.stringify({ demo: true, revision }),
        artifact.path,
        artifact.checksum,
        revision === "A" ? "2026-07-01T12:00:00.000Z" : "2026-08-01T12:00:00.000Z",
        demoUserId("demo-user-admin"),
        revision === doc.versions.at(-1) ? 1 : 0,
        doc.archived ? "2026-07-20T12:00:00.000Z" : null,
        "I acknowledge this demo policy.",
        revision === "A" ? "2026-07-01T12:00:00.000Z" : "2026-08-01T12:00:00.000Z"
      );
    }
  }
  const assignmentRows = [
    { id: "demo-ack-assign-signed-1", userId: "demo-user-tech-1", status: "signed", signed: true },
    { id: "demo-ack-assign-signed-2", userId: "demo-user-tech-2", status: "signed", signed: true },
    { id: "demo-ack-assign-viewed", userId: "demo-user-tech-3", status: "viewed", signed: false },
    { id: "demo-ack-assign-unsigned", userId: "demo-user-tech-4", status: "not_viewed", signed: false }
  ];
  for (const row of assignmentRows) {
    const tech = users.find((user) => user.id === row.userId)!;
    db.prepare(
      `INSERT INTO acknowledgement_assignments
        (id, acknowledgement_document_id, acknowledgement_version_id, technician_user_id, status,
         assigned_at, first_viewed_at, signed_at, created_at, updated_at)
       VALUES (?, 'demo-ack-safety', 'demo-ackv-demo-ack-safety-B', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      row.id,
      demoUserId(row.userId),
      row.status,
      "2026-08-01T12:00:00.000Z",
      row.status !== "not_viewed" ? "2026-08-02T12:00:00.000Z" : null,
      row.signed ? "2026-08-02T12:15:00.000Z" : null,
      "2026-08-01T12:00:00.000Z",
      fixedNow
    );
    if (row.signed) {
      const artifact = requireArtifact(artifacts, row.userId === "demo-user-tech-1" ? "ack-signed-1" : "ack-signed-2");
      db.prepare(
        `INSERT INTO acknowledgement_signatures
          (id, assignment_id, technician_user_id, technician_name_snapshot, acknowledgement_document_id,
           acknowledgement_version_id, original_pdf_checksum, signed_at, signature_statement, typed_signature,
           signature_page_number, signature_x, signature_y, signature_width, signature_height, pin_verified,
           signed_artifact_path, signed_artifact_checksum, created_at)
         VALUES (?, ?, ?, ?, 'demo-ack-safety', 'demo-ackv-demo-ack-safety-B', ?, ?, ?, ?, 1, 40, 40, 260, 24, 1, ?, ?, ?)`
      ).run(
        `demo-ack-signature-${row.userId}`,
        row.id,
        demoUserId(row.userId),
        tech.displayName,
        requireArtifact(artifacts, "ack-safety-B").checksum,
        "2026-08-02T12:15:00.000Z",
        "I acknowledge this demo policy.",
        tech.displayName,
        artifact.path,
        artifact.checksum,
        "2026-08-02T12:15:00.000Z"
      );
    }
  }
  db.prepare(
    `INSERT INTO acknowledgement_assignments
      (id, acknowledgement_document_id, acknowledgement_version_id, technician_user_id, status, assigned_at, created_at, updated_at)
     VALUES ('demo-ack-assign-new-version', 'demo-ack-safety', 'demo-ackv-demo-ack-safety-A', ?, 'signed',
             '2026-07-01T12:00:00.000Z', '2026-07-01T12:00:00.000Z', '2026-07-10T12:00:00.000Z')`
  ).run(demoUserId("demo-user-tech-5"));

  const originalV2 = requireArtifact(artifacts, "ack-safety-B");
  db.prepare(
    `INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes, original_filename, created_at)
     VALUES ('demo-ack-v2-original', ?, ?, ?, ?, ?)`
  ).run(originalV2.path, originalV2.checksum, originalV2.size, originalV2.filename, fixedNow);
  db.prepare(
    `INSERT INTO acknowledgement_documents_v2
      (id, name, description, original_artifact_id, uploaded_by_user_id, uploaded_by_snapshot, created_at)
     VALUES ('demo-ack-v2-safety', 'Safety Orientation', 'Three-page demo acknowledgement for signature placement checks.',
             'demo-ack-v2-original', ?, 'Demo Administrator', ?)`
  ).run(demoUserId("demo-user-admin"), fixedNow);

  for (const row of assignmentRows) {
    const tech = users.find((user) => user.id === row.userId)!;
    const assignmentId = `demo-ack-v2-assignment-${row.userId}`;
    db.prepare(
      `INSERT INTO acknowledgement_assignments_v2
        (id, document_id, technician_user_id, assigned_by_user_id, technician_name_snapshot,
         assigned_at, first_viewed_at, signed_at, status, created_at, updated_at)
       VALUES (?, 'demo-ack-v2-safety', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      assignmentId,
      demoUserId(row.userId),
      demoUserId("demo-user-admin"),
      tech.displayName,
      "2026-08-01T12:00:00.000Z",
      row.status !== "not_viewed" ? "2026-08-02T12:00:00.000Z" : null,
      row.signed ? "2026-08-02T12:15:00.000Z" : null,
      row.status,
      "2026-08-01T12:00:00.000Z",
      fixedNow
    );
    if (!row.signed) continue;
    const signedArtifact = requireArtifact(artifacts, row.userId === "demo-user-tech-1" ? "ack-signed-1" : "ack-signed-2");
    const signedArtifactId = `demo-ack-v2-signed-artifact-${row.userId}`;
    db.prepare(
      `INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes, original_filename, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(signedArtifactId, signedArtifact.path, signedArtifact.checksum, signedArtifact.size, signedArtifact.filename, fixedNow);
    db.prepare(
      `INSERT INTO acknowledgement_signatures_v2
        (id, assignment_id, typed_name, page_number, page_index, x, y, width, height,
         x_ratio, y_ratio, width_ratio, height_ratio, font_size, signed_artifact_id,
         original_checksum, signed_checksum, created_at)
       VALUES (?, ?, ?, 1, 0, 40, 40, 260, 24, ?, ?, ?, ?, 16, ?, ?, ?, ?)`
    ).run(
      `demo-ack-v2-signature-${row.userId}`,
      assignmentId,
      tech.displayName,
      40 / 612,
      40 / 792,
      260 / 612,
      24 / 792,
      signedArtifactId,
      originalV2.checksum,
      signedArtifact.checksum,
      "2026-08-02T12:15:00.000Z"
    );
  }
}

function seedAudit(db: Database.Database) {
  db.prepare("INSERT INTO audit_events (id, actor_user_id, target_user_id, event_type, metadata_json, source_ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    "demo-audit-seed",
    demoUserId("demo-user-admin"),
    null,
    "demo_seeded",
    JSON.stringify({ deterministic: true }),
    "127.0.0.1",
    fixedNow
  );
}

function createInvalidFixtures() {
  const fixtures = path.join(demoRoot, "upload-fixtures");
  fs.writeFileSync(path.join(fixtures, "not-a-pdf.pdf"), "DEMO DATA - NOT FOR PRODUCTION\nThis is not a PDF.\n");
  fs.writeFileSync(path.join(fixtures, "empty.pdf"), "");
  fs.writeFileSync(path.join(fixtures, "wrong-extension.txt"), "%PDF- wrong extension fixture");
  fs.writeFileSync(path.join(fixtures, "path-traversal-..__secret.pdf"), "%PDF- path traversal filename fixture");
  fs.writeFileSync(
    path.join(fixtures, "generate-oversized-upload.mjs"),
    "import fs from 'node:fs'; const target = process.argv[2] || 'oversized-demo-upload.pdf'; fs.writeFileSync(target, Buffer.alloc(26 * 1024 * 1024, 0x25));\n"
  );
}

export async function verifyDemo() {
  assertDemoSafety();
  printDemoTargets();
  const db = getDb();
  db.pragma("foreign_keys = ON");
  const failures: string[] = [];
  const expect = (condition: boolean, message: string) => {
    if (!condition) failures.push(message);
  };
  const roleCounts = Object.fromEntries((db.prepare("SELECT role, COUNT(*) as count FROM users GROUP BY role").all() as Array<{ role: string; count: number }>).map((row) => [row.role, row.count]));
  expect(roleCounts.administrator === 1, "expected one administrator");
  expect(roleCounts.engineer === 2, "expected two engineers");
  expect(roleCounts.qc === 3, "expected three QC users");
  expect((roleCounts.technician ?? 0) + (roleCounts.core_technician ?? 0) === 8, "expected eight technicians");
  expect(roleCounts.production_manager === 1, "expected one production manager");
  expect((db.prepare("PRAGMA foreign_key_check").all() as unknown[]).length === 0, "foreign key check failed");
  const seededUsers = db.prepare("SELECT id, normalized_email as normalizedEmail, owner, pin_hash as pinHash FROM users").all() as Array<{
    id: string;
    normalizedEmail: string | null;
    owner: number;
    pinHash: string | null;
  }>;
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  for (const user of seededUsers) {
    expect(uuidPattern.test(user.id), `seeded user id is not compatible with login schemas: ${user.id}`);
  }
  const admin = seededUsers.find((user) => user.normalizedEmail === ownerEmail);
  if (ownerEmail) {
    expect(Boolean(admin), `configured owner email was not seeded as an admin account: ${ownerEmail}`);
    expect(admin?.owner === 1, `configured owner email is not marked as owner: ${ownerEmail}`);
  }
  for (const user of users.filter((candidate) => candidate.pin)) {
    const stored = seededUsers.find((candidate) => candidate.id === demoUserId(user.id));
    expect(Boolean(stored?.pinHash), `missing PIN hash for ${user.displayName}`);
    if (stored?.pinHash && user.pin) {
      expect(await verifyPin(stored.pinHash, user.pin), `PIN does not verify for ${user.displayName}`);
    }
  }
  expect((db.prepare("SELECT COUNT(*) as count FROM instructions").get() as { count: number }).count >= 6, "expected at least six MWIs");
  expect((db.prepare("SELECT COUNT(*) as count FROM document_versions").get() as { count: number }).count >= 11, "expected current and historical MWI versions");
  expect(
    (db.prepare("SELECT COUNT(*) as count FROM published_artifacts").get() as { count: number }).count
      === (db.prepare("SELECT COUNT(*) as count FROM document_versions").get() as { count: number }).count,
    "expected one protected published artifact per MWI version"
  );
  expect((db.prepare("SELECT COUNT(*) as count FROM qc_documents").get() as { count: number }).count >= 5, "expected shared QC documents");
  expect((db.prepare("SELECT COUNT(*) as count FROM qc_document_versions").get() as { count: number }).count >= 10, "expected QC document versions");
  expect((db.prepare("SELECT COUNT(*) as count FROM production_jobs").get() as { count: number }).count >= 12, "expected production jobs");
  expect((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_documents").get() as { count: number }).count >= 2, "expected acknowledgement documents");
  expect((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures").get() as { count: number }).count >= 2, "expected acknowledgement signatures");
  expect((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_documents_v2").get() as { count: number }).count >= 1, "expected active acknowledgement workflow documents");
  expect((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_assignments_v2").get() as { count: number }).count >= 4, "expected active acknowledgement workflow assignments");
  expect((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures_v2").get() as { count: number }).count >= 2, "expected active acknowledgement workflow signatures");

  const artifacts = [
    ...db.prepare("SELECT artifact_path as path, artifact_checksum as checksum FROM document_versions").all() as Array<{ path: string; checksum: string | null }>,
    ...db.prepare("SELECT artifact_path as path, artifact_checksum as checksum FROM qc_document_versions").all() as Array<{ path: string; checksum: string | null }>,
    ...db.prepare("SELECT artifact_path as path, artifact_checksum as checksum FROM acknowledgement_document_versions").all() as Array<{ path: string; checksum: string | null }>,
    ...db.prepare("SELECT signed_artifact_path as path, signed_artifact_checksum as checksum FROM acknowledgement_signatures").all() as Array<{ path: string; checksum: string | null }>,
    ...db.prepare("SELECT file_path as path, checksum FROM acknowledgement_artifacts_v2").all() as Array<{ path: string; checksum: string | null }>
  ];
  for (const artifact of artifacts) {
    expect(Boolean(artifact.path?.startsWith(demoRoot)), `artifact path outside demo root: ${artifact.path}`);
    expect(fs.existsSync(artifact.path), `missing artifact: ${artifact.path}`);
    if (artifact.checksum && fs.existsSync(artifact.path)) {
      const checksum = crypto.createHash("sha256").update(fs.readFileSync(artifact.path)).digest("hex");
      expect(checksum === artifact.checksum, `checksum mismatch: ${artifact.path}`);
    }
  }
  const currentMwiMismatches = db.prepare(
    `SELECT COUNT(*) as count
     FROM instructions i
     JOIN publications p ON p.id = i.current_publication_id
     WHERE i.status = 'published' AND p.is_current <> 1`
  ).get() as { count: number };
  expect(currentMwiMismatches.count === 0, "current MWI publication references are invalid");
  const qcLinkMismatches = db.prepare(
    `SELECT COUNT(*) as count
     FROM production_jobs p
     WHERE p.qc_document_version_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM qc_document_versions v WHERE v.id = p.qc_document_version_id)`
  ).get() as { count: number };
  expect(qcLinkMismatches.count === 0, "QC jobs reference missing QC document versions");
  const productionWorkOrderMismatches = db.prepare(
    `SELECT COUNT(*) as count
     FROM production_jobs p
     LEFT JOIN work_orders wo ON wo.id = p.work_order_id
     WHERE p.work_order_id IS NULL OR wo.id IS NULL OR wo.instruction_id <> p.instruction_id`
  ).get() as { count: number };
  expect(productionWorkOrderMismatches.count === 0, "production jobs must reference a work order for the same instruction");
  const productionTimingMismatches = db.prepare(
    `SELECT COUNT(*) as count
     FROM production_jobs p
     WHERE (p.status = 'IN_PROGRESS') <>
       EXISTS (SELECT 1 FROM production_job_timing_intervals interval WHERE interval.production_job_id = p.id AND interval.ended_at IS NULL)`
  ).get() as { count: number };
  expect(productionTimingMismatches.count === 0, "only in-progress production jobs may have an open production timing interval");
  const duplicateSignatures = db.prepare(
    `SELECT COUNT(*) as count
     FROM (
       SELECT technician_user_id, acknowledgement_version_id, COUNT(*) as c
       FROM acknowledgement_signatures
       GROUP BY technician_user_id, acknowledgement_version_id
       HAVING c > 1
     )`
  ).get() as { count: number };
  expect(duplicateSignatures.count === 0, "acknowledgement signature uniqueness failed");
  const timingRows = db.prepare("SELECT id, active_job_ids_json as jobs, interval_started_at as started, interval_ended_at as ended FROM job_timing_intervals WHERE interval_ended_at IS NOT NULL").all() as Array<{ id: string; jobs: string; started: string; ended: string }>;
  for (const row of timingRows) {
    const elapsed = new Date(row.ended).getTime() - new Date(row.started).getTime();
    const jobs = JSON.parse(row.jobs) as string[];
    expect(elapsed >= 0 && jobs.length > 0, `invalid timing interval: ${row.id}`);
  }
  for (const hint of productionPathHints) {
    const references = artifacts.filter((artifact) => artifact.path.startsWith(hint));
    expect(references.length === 0, `production path referenced by demo artifacts: ${hint}`);
  }
  if (failures.length > 0) {
    console.error("Demo verification failed:");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log("Demo verification passed.");
  console.log(JSON.stringify(summarize(db), null, 2));
}

function summarize(db: Database.Database) {
  return {
    usersByRole: db.prepare("SELECT role, COUNT(*) as count FROM users GROUP BY role ORDER BY role").all(),
    mwiCount: (db.prepare("SELECT COUNT(*) as count FROM instructions").get() as { count: number }).count,
    mwiVersionCount: (db.prepare("SELECT COUNT(*) as count FROM document_versions").get() as { count: number }).count,
    qcDocumentCount: (db.prepare("SELECT COUNT(*) as count FROM qc_documents").get() as { count: number }).count,
    qcVersionCount: (db.prepare("SELECT COUNT(*) as count FROM qc_document_versions").get() as { count: number }).count,
    productionJobCount: (db.prepare("SELECT COUNT(*) as count FROM production_jobs").get() as { count: number }).count,
    acknowledgementDocumentCount: (db.prepare("SELECT COUNT(*) as count FROM acknowledgement_documents").get() as { count: number }).count,
    acknowledgementSignatureCount: (db.prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures").get() as { count: number }).count,
    activeAcknowledgementDocumentCount: (db.prepare("SELECT COUNT(*) as count FROM acknowledgement_documents_v2").get() as { count: number }).count,
    activeAcknowledgementAssignmentCount: (db.prepare("SELECT COUNT(*) as count FROM acknowledgement_assignments_v2").get() as { count: number }).count,
    activeAcknowledgementSignatureCount: (db.prepare("SELECT COUNT(*) as count FROM acknowledgement_signatures_v2").get() as { count: number }).count
  };
}

export function demoCredentials() {
  return users.map((user) => ({
    name: user.displayName,
    role: user.role,
    login: user.pin
      ? `${user.displayName}${user.disambiguationLabel ? ` (${user.disambiguationLabel})` : ""} / PIN ${user.pin}`
      : user.owner
        ? `${user.email} / Google OAuth administrator`
        : `${user.email} / Google OAuth approval record`
  }));
}
