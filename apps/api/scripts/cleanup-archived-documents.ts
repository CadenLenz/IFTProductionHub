import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type Database from "better-sqlite3";
import { env } from "../src/config/env.js";
import { getDb } from "../src/db/database.js";

type FileRow = { filePath: string | null };
type CountRow = { count: number };
type ChangeSummary = Record<string, number>;

const execute = process.argv.includes("--execute");
const db = getDb();
db.pragma("foreign_keys = ON");

const skippedInvalidPaths: string[] = [];

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function tableExists(name: string) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function count(sql: string, ...params: unknown[]) {
  return (db.prepare(sql).get(...params) as CountRow).count;
}

function ids(sql: string, ...params: unknown[]) {
  return (db.prepare(sql).all(...params) as Array<{ id: string }>).map((row) => row.id);
}

function placeholders(values: unknown[]) {
  return values.map(() => "?").join(",");
}

function isInsideDataDir(filePath: string) {
  const relative = path.relative(path.resolve(env.dataDir), path.resolve(filePath));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function safeFiles(rows: FileRow[]) {
  return [...new Set(rows.flatMap((row) => {
    const rawPath = typeof row.filePath === "string" ? row.filePath.trim() : "";
    if (!rawPath) {
      skippedInvalidPaths.push("<blank>");
      return [];
    }
    const file = path.resolve(rawPath);
    if (!isInsideDataDir(file)) {
      skippedInvalidPaths.push(file);
      return [];
    }
    return [file];
  }))];
}

function collectRows(sql: string, params: unknown[]) {
  return params.length ? db.prepare(sql).all(...params) as FileRow[] : [];
}

function deleteRun(summary: ChangeSummary, category: string, sql: string, ...params: unknown[]) {
  if (!params.length && sql.includes(" IN ()")) return;
  const result = db.prepare(sql).run(...params);
  summary[category] = (summary[category] ?? 0) + result.changes;
}

function deleteMany(summary: ChangeSummary, category: string, table: string, column: string, values: string[]) {
  if (!values.length || !tableExists(table)) return;
  deleteRun(summary, category, `DELETE FROM ${table} WHERE ${column} IN (${placeholders(values)})`, ...values);
}

function foreignKeyCheck() {
  return db.prepare("PRAGMA foreign_key_check").all() as unknown[];
}

function collectInstructionFiles(instructionIds: string[]) {
  if (!instructionIds.length) return [];
  const marker = placeholders(instructionIds);
  const rows: FileRow[] = [];
  rows.push(...collectRows(`SELECT published_pdf_path as filePath FROM instructions WHERE id IN (${marker})`, instructionIds));
  if (tableExists("publish_history")) rows.push(...collectRows(`SELECT pdf_path as filePath FROM publish_history WHERE instruction_id IN (${marker})`, instructionIds));
  if (tableExists("publications")) rows.push(...collectRows(`SELECT snapshot_path as filePath FROM publications WHERE instruction_id IN (${marker})`, instructionIds));
  if (tableExists("document_versions")) rows.push(...collectRows(`SELECT artifact_path as filePath FROM document_versions WHERE instruction_id IN (${marker})`, instructionIds));
  if (tableExists("published_artifacts")) {
    rows.push(...collectRows(
      `SELECT pa.artifact_path as filePath
       FROM published_artifacts pa
       JOIN document_versions dv ON dv.id = pa.document_version_id
       WHERE dv.instruction_id IN (${marker})`,
      instructionIds
    ));
  }
  return safeFiles(rows);
}

function collectAcknowledgementV2Files(documentIds: string[]) {
  if (!documentIds.length || !tableExists("acknowledgement_artifacts_v2")) return [];
  const marker = placeholders(documentIds);
  return safeFiles(collectRows(
    `SELECT file_path as filePath
     FROM acknowledgement_artifacts_v2
     WHERE id IN (
       SELECT original_artifact_id FROM acknowledgement_documents_v2 WHERE id IN (${marker})
       UNION
       SELECT s.signed_artifact_id
       FROM acknowledgement_signatures_v2 s
       JOIN acknowledgement_assignments_v2 a ON a.id = s.assignment_id
       WHERE a.document_id IN (${marker})
     )`,
    [...documentIds, ...documentIds]
  ));
}

function collectLegacyAcknowledgementFiles(documentIds: string[]) {
  if (!documentIds.length) return [];
  const marker = placeholders(documentIds);
  const rows: FileRow[] = [];
  if (tableExists("acknowledgement_document_versions")) {
    rows.push(...collectRows(`SELECT artifact_path as filePath FROM acknowledgement_document_versions WHERE acknowledgement_document_id IN (${marker})`, documentIds));
  }
  if (tableExists("acknowledgement_signatures")) {
    rows.push(...collectRows(`SELECT signed_artifact_path as filePath FROM acknowledgement_signatures WHERE acknowledgement_document_id IN (${marker})`, documentIds));
  }
  return safeFiles(rows);
}

function collectInstructionDeleteCounts(instructionIds: string[]) {
  if (!instructionIds.length) return {};
  const marker = placeholders(instructionIds);
  const result: Record<string, number> = { instructions: instructionIds.length };
  const add = (key: string, table: string, sql: string) => {
    if (tableExists(table)) result[key] = count(sql, ...instructionIds);
  };
  add("workOrders", "work_orders", `SELECT COUNT(*) as count FROM work_orders WHERE instruction_id IN (${marker})`);
  add("publications", "publications", `SELECT COUNT(*) as count FROM publications WHERE instruction_id IN (${marker})`);
  add("publishHistory", "publish_history", `SELECT COUNT(*) as count FROM publish_history WHERE instruction_id IN (${marker})`);
  add("documentVersions", "document_versions", `SELECT COUNT(*) as count FROM document_versions WHERE instruction_id IN (${marker})`);
  add("publishedArtifacts", "published_artifacts", `SELECT COUNT(*) as count FROM published_artifacts WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id IN (${marker}))`);
  add("documentSources", "document_sources", `SELECT COUNT(*) as count FROM document_sources WHERE document_id IN (${marker})`);
  add("documents", "documents", `SELECT COUNT(*) as count FROM documents WHERE id IN (${marker})`);
  add("technicianViewSessions", "technician_view_sessions", `SELECT COUNT(*) as count FROM technician_view_sessions WHERE instruction_id IN (${marker})`);
  add("technicianPageTimings", "technician_page_timings", `SELECT COUNT(*) as count FROM technician_page_timings WHERE instruction_id IN (${marker})`);
  add("jobSessions", "job_sessions", `SELECT COUNT(*) as count FROM job_sessions WHERE instruction_id IN (${marker})`);
  add("jobPageTimings", "job_page_timings", `SELECT COUNT(*) as count FROM job_page_timings WHERE instruction_id IN (${marker})`);
  return result;
}

function collectAcknowledgementDeleteCounts(documentIds: string[], legacyDocumentIds: string[]) {
  const result: Record<string, number> = {};
  if (documentIds.length) {
    const marker = placeholders(documentIds);
    result.acknowledgementDocumentsV2 = documentIds.length;
    result.acknowledgementAssignmentsV2 = tableExists("acknowledgement_assignments_v2") ? count(`SELECT COUNT(*) as count FROM acknowledgement_assignments_v2 WHERE document_id IN (${marker})`, ...documentIds) : 0;
    result.acknowledgementSignaturesV2 = tableExists("acknowledgement_signatures_v2") ? count(`SELECT COUNT(*) as count FROM acknowledgement_signatures_v2 WHERE assignment_id IN (SELECT id FROM acknowledgement_assignments_v2 WHERE document_id IN (${marker}))`, ...documentIds) : 0;
    result.acknowledgementArtifactsV2 = tableExists("acknowledgement_artifacts_v2") ? count(
      `SELECT COUNT(*) as count
       FROM acknowledgement_artifacts_v2
       WHERE id IN (
         SELECT original_artifact_id FROM acknowledgement_documents_v2 WHERE id IN (${marker})
         UNION
         SELECT s.signed_artifact_id
         FROM acknowledgement_signatures_v2 s
         JOIN acknowledgement_assignments_v2 a ON a.id = s.assignment_id
         WHERE a.document_id IN (${marker})
       )`,
      ...documentIds,
      ...documentIds
    ) : 0;
  }
  if (legacyDocumentIds.length) {
    const marker = placeholders(legacyDocumentIds);
    result.legacyAcknowledgementDocuments = legacyDocumentIds.length;
    result.legacyAcknowledgementVersions = tableExists("acknowledgement_document_versions") ? count(`SELECT COUNT(*) as count FROM acknowledgement_document_versions WHERE acknowledgement_document_id IN (${marker})`, ...legacyDocumentIds) : 0;
    result.legacyAcknowledgementAssignments = tableExists("acknowledgement_assignments") ? count(`SELECT COUNT(*) as count FROM acknowledgement_assignments WHERE acknowledgement_document_id IN (${marker})`, ...legacyDocumentIds) : 0;
    result.legacyAcknowledgementSignatures = tableExists("acknowledgement_signatures") ? count(`SELECT COUNT(*) as count FROM acknowledgement_signatures WHERE acknowledgement_document_id IN (${marker})`, ...legacyDocumentIds) : 0;
  }
  return result;
}

function collectOrphanDeleteCounts() {
  const result: Record<string, number> = {};
  if (tableExists("published_artifacts") && tableExists("document_versions")) {
    result.orphanedPublishedArtifacts = count(
      `SELECT COUNT(*) as count
       FROM published_artifacts pa
       LEFT JOIN document_versions dv ON dv.id = pa.document_version_id
       WHERE dv.id IS NULL`
    );
  }
  return result;
}

function deleteArchivedInstructions(summary: ChangeSummary, instructionIds: string[]) {
  if (!instructionIds.length) return;
  const marker = placeholders(instructionIds);
  if (tableExists("job_timing_updates")) {
    deleteRun(summary, "jobTimingUpdates", `DELETE FROM job_timing_updates WHERE job_session_id IN (SELECT id FROM job_sessions WHERE instruction_id IN (${marker}))`, ...instructionIds);
  }
  deleteMany(summary, "jobPageTimings", "job_page_timings", "instruction_id", instructionIds);
  deleteMany(summary, "jobSessions", "job_sessions", "instruction_id", instructionIds);
  deleteMany(summary, "technicianPageTimings", "technician_page_timings", "instruction_id", instructionIds);
  deleteMany(summary, "technicianViewSessions", "technician_view_sessions", "instruction_id", instructionIds);
  deleteMany(summary, "workOrders", "work_orders", "instruction_id", instructionIds);
  if (tableExists("technician_acknowledgements")) {
    deleteRun(summary, "technicianAcknowledgements", `DELETE FROM technician_acknowledgements WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id IN (${marker}))`, ...instructionIds);
  }
  if (tableExists("published_artifacts")) {
    deleteRun(summary, "publishedArtifacts", `DELETE FROM published_artifacts WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id IN (${marker}))`, ...instructionIds);
  }
  deleteMany(summary, "documentVersions", "document_versions", "instruction_id", instructionIds);
  deleteMany(summary, "documentSources", "document_sources", "document_id", instructionIds);
  deleteMany(summary, "documents", "documents", "id", instructionIds);
  deleteMany(summary, "publishHistory", "publish_history", "instruction_id", instructionIds);
  deleteMany(summary, "publications", "publications", "instruction_id", instructionIds);
  deleteRun(summary, "instructions", `DELETE FROM instructions WHERE id IN (${marker}) AND archived_at IS NOT NULL`, ...instructionIds);
}

function deleteArchivedAcknowledgementsV2(summary: ChangeSummary, documentIds: string[]) {
  if (!documentIds.length || !tableExists("acknowledgement_documents_v2")) return;
  const marker = placeholders(documentIds);
  const artifactIds = tableExists("acknowledgement_artifacts_v2")
    ? ids(
        `SELECT id FROM acknowledgement_artifacts_v2
         WHERE id IN (
           SELECT original_artifact_id FROM acknowledgement_documents_v2 WHERE id IN (${marker})
           UNION
           SELECT s.signed_artifact_id
           FROM acknowledgement_signatures_v2 s
           JOIN acknowledgement_assignments_v2 a ON a.id = s.assignment_id
           WHERE a.document_id IN (${marker})
         )`,
        ...documentIds,
        ...documentIds
      )
    : [];
  deleteRun(summary, "acknowledgementSignaturesV2", `DELETE FROM acknowledgement_signatures_v2 WHERE assignment_id IN (SELECT id FROM acknowledgement_assignments_v2 WHERE document_id IN (${marker}))`, ...documentIds);
  deleteRun(summary, "acknowledgementAssignmentsV2", `DELETE FROM acknowledgement_assignments_v2 WHERE document_id IN (${marker})`, ...documentIds);
  deleteRun(summary, "acknowledgementDocumentsV2", `DELETE FROM acknowledgement_documents_v2 WHERE id IN (${marker}) AND archived_at IS NOT NULL`, ...documentIds);
  deleteMany(summary, "acknowledgementArtifactsV2", "acknowledgement_artifacts_v2", "id", artifactIds);
}

function deleteLegacyAcknowledgements(summary: ChangeSummary, documentIds: string[]) {
  if (!documentIds.length || !tableExists("acknowledgement_documents")) return;
  const marker = placeholders(documentIds);
  if (tableExists("acknowledgement_signatures")) {
    deleteRun(summary, "legacyAcknowledgementSignatures", `DELETE FROM acknowledgement_signatures WHERE acknowledgement_document_id IN (${marker})`, ...documentIds);
  }
  if (tableExists("acknowledgement_assignments")) {
    deleteRun(summary, "legacyAcknowledgementAssignments", `DELETE FROM acknowledgement_assignments WHERE acknowledgement_document_id IN (${marker})`, ...documentIds);
  }
  if (tableExists("acknowledgement_document_versions")) {
    deleteRun(summary, "legacyAcknowledgementVersions", `DELETE FROM acknowledgement_document_versions WHERE acknowledgement_document_id IN (${marker})`, ...documentIds);
  }
  deleteRun(summary, "legacyAcknowledgementDocuments", `DELETE FROM acknowledgement_documents WHERE id IN (${marker}) AND archived_at IS NOT NULL`, ...documentIds);
}

function deleteOrphans(summary: ChangeSummary) {
  if (tableExists("published_artifacts") && tableExists("document_versions")) {
    deleteRun(
      summary,
      "orphanedPublishedArtifacts",
      `DELETE FROM published_artifacts
       WHERE document_version_id NOT IN (SELECT id FROM document_versions)`
    );
  }
}

const archivedInstructionIds = tableExists("instructions")
  ? ids("SELECT id FROM instructions WHERE archived_at IS NOT NULL")
  : [];
const archivedAcknowledgementV2Ids = tableExists("acknowledgement_documents_v2")
  ? ids("SELECT id FROM acknowledgement_documents_v2 WHERE archived_at IS NOT NULL")
  : [];
const archivedLegacyAcknowledgementIds = tableExists("acknowledgement_documents")
  ? ids("SELECT id FROM acknowledgement_documents WHERE archived_at IS NOT NULL")
  : [];

const instructionFiles = collectInstructionFiles(archivedInstructionIds);
const acknowledgementV2Files = collectAcknowledgementV2Files(archivedAcknowledgementV2Ids);
const legacyAcknowledgementFiles = collectLegacyAcknowledgementFiles(archivedLegacyAcknowledgementIds);
const files = [...new Set([...instructionFiles, ...acknowledgementV2Files, ...legacyAcknowledgementFiles])];

const dryRunSummary = {
  mode: execute ? "execute" : "dry-run",
  databasePath: env.databasePath,
  dataDir: env.dataDir,
  archivedInstructions: collectInstructionDeleteCounts(archivedInstructionIds),
  archivedAcknowledgements: collectAcknowledgementDeleteCounts(archivedAcknowledgementV2Ids, archivedLegacyAcknowledgementIds),
  orphanedRecords: collectOrphanDeleteCounts(),
  filesOwnedByArchivedRecords: files.length,
  existingFiles: files.filter((file) => fs.existsSync(file)).length,
  missingFiles: files.filter((file) => !fs.existsSync(file)).length,
  skippedInvalidPaths
};

console.log("Archived cleanup dry-run summary", dryRunSummary);
if (!execute) {
  console.log("Dry run only. Re-run with --execute to delete archived records and owned files.");
  process.exit(0);
}

fs.mkdirSync(path.join(env.dataDir, "backups"), { recursive: true });
const backupPath = path.join(env.dataDir, "backups", `pre-archived-cleanup-${timestamp()}.sqlite`);
await db.backup(backupPath);
console.log("Database backup created", { path: backupPath });

const trashDir = path.join(env.dataDir, "pending-deletes", crypto.randomUUID());
const moved: Array<{ from: string; to: string }> = [];
const missingFiles: string[] = [];
const changes: ChangeSummary = {};

try {
  fs.mkdirSync(trashDir, { recursive: true });
  for (const file of files) {
    if (!fs.existsSync(file)) {
      missingFiles.push(file);
      continue;
    }
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Refusing invalid file path: ${file}`);
    const to = path.join(trashDir, `${crypto.randomUUID()}-${path.basename(file)}`);
    fs.renameSync(file, to);
    moved.push({ from: file, to });
  }

  db.transaction(() => {
    deleteArchivedInstructions(changes, archivedInstructionIds);
    deleteArchivedAcknowledgementsV2(changes, archivedAcknowledgementV2Ids);
    deleteLegacyAcknowledgements(changes, archivedLegacyAcknowledgementIds);
    deleteOrphans(changes);
  })();

  const foreignKeyViolations = foreignKeyCheck();
  if (foreignKeyViolations.length > 0) {
    throw Object.assign(new Error("Foreign-key check failed after archived cleanup."), { foreignKeyViolations });
  }

  fs.rmSync(trashDir, { recursive: true, force: true });
  console.log("Archived cleanup complete", {
    databasePath: env.databasePath,
    backupPath,
    rowsDeleted: changes,
    filesDeleted: moved.length,
    filesMissing: missingFiles.length,
    skippedInvalidPaths,
    foreignKeyCheck: foreignKeyViolations
  });
} catch (error) {
  for (const file of moved.reverse()) {
    if (!fs.existsSync(file.to)) continue;
    fs.mkdirSync(path.dirname(file.from), { recursive: true });
    fs.renameSync(file.to, file.from);
  }
  fs.rmSync(trashDir, { recursive: true, force: true });
  console.error("Archived cleanup failed", error instanceof Error ? { message: error.message } : error);
  process.exit(1);
}
