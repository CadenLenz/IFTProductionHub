import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type Database from "better-sqlite3";
import { env } from "../config/env.js";

type CleanupReport = {
  retained: number;
  removed: number;
  reclaimedBytes: number;
  unresolved: string[];
  untouched: number;
};

export type DeletionArtifactPlan = {
  originalPath: string;
  quarantinePath: string;
  checksum: string;
};

type DeletionOperationRow = {
  id: string;
  entityId: string;
  state: "PENDING" | "QUARANTINED" | "DB_DELETED" | "CLEANUP_COMPLETE" | "FAILED";
  artifactsJson: string;
  quarantineDir: string;
};

function checksumFile(filePath: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function pathInside(baseDir: string, candidate: string) {
  const relative = path.relative(path.resolve(baseDir), path.resolve(candidate));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function deleteInstructionGraph(db: Database.Database, instructionId: string) {
  const jobs = db.prepare(
    `SELECT p.id, p.instruction_id as instructionId, i.title as instructionName,
            p.assembly_number as assemblyNumber, p.work_order_id as workOrderId,
            wo.work_order_number as workOrderNumber, p.started_by_technician_id as ownerId,
            owner.display_name as ownerName, p.status
     FROM production_jobs p
     JOIN instructions i ON i.id = p.instruction_id
     LEFT JOIN work_orders wo ON wo.id = p.work_order_id
     LEFT JOIN users owner ON owner.id = p.started_by_technician_id
     WHERE p.instruction_id = ?`
  ).all(instructionId) as Array<Record<string, string | null>>;
  const audit = db.prepare(
    `INSERT INTO production_job_deletion_audits
      (id, production_job_id, instruction_id_snapshot, instruction_name_snapshot, assembly_number_snapshot,
       work_order_id_snapshot, work_order_number_snapshot, execution_owner_id_snapshot, execution_owner_name_snapshot,
       status_snapshot, reason, snapshot_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'instruction_permanent_delete', ?)`
  );
  for (const job of jobs) {
    audit.run(
      crypto.randomUUID(), job.id, job.instructionId, job.instructionName, job.assemblyNumber,
      job.workOrderId, job.workOrderNumber, job.ownerId, job.ownerName, job.status, JSON.stringify(job)
    );
  }

  const viewingSessionIds = new Set(
    (db.prepare("SELECT id FROM job_sessions WHERE instruction_id = ?").all(instructionId) as Array<{ id: string }>).map((session) => session.id)
  );
  const legacyIntervals = db.prepare("SELECT id, active_job_ids_json as activeJobIdsJson FROM job_timing_intervals WHERE interval_ended_at IS NULL").all() as Array<{ id: string; activeJobIdsJson: string }>;
  for (const interval of legacyIntervals) {
    let activeIds: string[];
    try {
      const parsed = JSON.parse(interval.activeJobIdsJson);
      activeIds = Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
    } catch {
      activeIds = [];
    }
    const remaining = activeIds.filter((jobId) => !viewingSessionIds.has(jobId));
    if (remaining.length === activeIds.length) continue;
    if (remaining.length === 0) {
      db.prepare("UPDATE job_timing_intervals SET active_job_ids_json = '[]', interval_ended_at = coalesce(interval_ended_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(interval.id);
    } else {
      db.prepare("UPDATE job_timing_intervals SET active_job_ids_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(JSON.stringify(remaining), interval.id);
    }
  }

  db.prepare("DELETE FROM production_job_teams WHERE production_job_id IN (SELECT id FROM production_jobs WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM qc_timing_intervals WHERE production_job_id IN (SELECT id FROM production_jobs WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM production_job_timing_intervals WHERE production_job_id IN (SELECT id FROM production_jobs WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM production_jobs WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM qc_document_versions WHERE qc_document_id IN (SELECT id FROM qc_documents WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM qc_documents WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM job_timing_updates WHERE job_session_id IN (SELECT id FROM job_sessions WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM job_page_timings WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM job_sessions WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM technician_page_timings WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM technician_view_sessions WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM technician_acknowledgements WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM published_artifacts WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id = ?)").run(instructionId);
  db.prepare("DELETE FROM document_versions WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM document_sources WHERE document_id = ?").run(instructionId);
  db.prepare("DELETE FROM documents WHERE id = ?").run(instructionId);
  db.prepare("DELETE FROM publish_history WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM publications WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM work_orders WHERE instruction_id = ?").run(instructionId);
  db.prepare("DELETE FROM instructions WHERE id = ? AND archived_at IS NOT NULL").run(instructionId);
}

function injectDeletionFault(phase: string) {
  if (env.NODE_ENV === "test" && process.env.MWI_TEST_DELETE_FAULT === phase) {
    throw Object.assign(new Error(`Injected instruction deletion fault at ${phase}.`), { code: "INSTRUCTION_DELETE_FAULT" });
  }
}

export function recoverDeletionOperations(db: Database.Database, operationId?: string) {
  const operations = db.prepare(
    `SELECT id, entity_id as entityId, state, artifacts_json as artifactsJson, quarantine_dir as quarantineDir
     FROM deletion_operations
     WHERE entity_type = 'instruction'
       AND state IN ('PENDING', 'QUARANTINED', 'DB_DELETED')
       AND (? IS NULL OR id = ?)
     ORDER BY created_at`
  ).all(operationId ?? null, operationId ?? null) as DeletionOperationRow[];

  for (const operation of operations) {
    try {
      const artifacts = JSON.parse(operation.artifactsJson) as DeletionArtifactPlan[];
      if (!pathInside(env.dataDir, operation.quarantineDir)) throw new Error("Deletion quarantine is outside the application data directory.");
      if (operation.state === "PENDING") {
        fs.mkdirSync(operation.quarantineDir, { recursive: true });
        for (const artifact of artifacts) {
          if (!pathInside(env.publishedDir, artifact.originalPath) || !pathInside(operation.quarantineDir, artifact.quarantinePath)) {
            throw new Error("Deletion artifact path is outside controlled storage.");
          }
          if (!fs.existsSync(artifact.originalPath)) {
            if (fs.existsSync(artifact.quarantinePath) && checksumFile(artifact.quarantinePath) === artifact.checksum) {
              fs.mkdirSync(path.dirname(artifact.originalPath), { recursive: true });
              fs.copyFileSync(artifact.quarantinePath, artifact.originalPath);
            } else {
              throw new Error("A controlled artifact is missing before database deletion.");
            }
          }
          if (checksumFile(artifact.originalPath) !== artifact.checksum) throw new Error("A controlled artifact checksum changed before deletion.");
          if (!fs.existsSync(artifact.quarantinePath)) fs.copyFileSync(artifact.originalPath, artifact.quarantinePath);
          if (checksumFile(artifact.quarantinePath) !== artifact.checksum) throw new Error("Deletion quarantine checksum verification failed.");
        }
        db.prepare("UPDATE deletion_operations SET state = 'QUARANTINED', last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(operation.id);
        operation.state = "QUARANTINED";
        injectDeletionFault("after_quarantine");
      }

      if (operation.state === "QUARANTINED") {
        const tx = db.transaction(() => {
          deleteInstructionGraph(db, operation.entityId);
          db.prepare("UPDATE deletion_operations SET state = 'DB_DELETED', last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(operation.id);
        });
        tx.immediate();
        operation.state = "DB_DELETED";
        injectDeletionFault("after_db_commit");
      }

      if (operation.state === "DB_DELETED") {
        for (const artifact of artifacts) {
          if (fs.existsSync(artifact.originalPath)) fs.rmSync(artifact.originalPath, { force: true });
          if (fs.existsSync(artifact.quarantinePath)) fs.rmSync(artifact.quarantinePath, { force: true });
        }
        if (fs.existsSync(operation.quarantineDir)) fs.rmSync(operation.quarantineDir, { recursive: true, force: true });
        db.prepare("UPDATE deletion_operations SET state = 'CLEANUP_COMPLETE', last_error = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(operation.id);
      }
    } catch (error) {
      db.prepare("UPDATE deletion_operations SET last_error = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
        .run(error instanceof Error ? error.message : String(error), operation.id);
      throw error;
    }
  }
}

function isInsideDirectory(baseDir: string, filePath: string) {
  const relative = path.relative(baseDir, filePath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function validPdf(filePath: string) {
  if (!fs.existsSync(filePath)) return false;
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) return false;
  const fd = fs.openSync(filePath, "r");
  const header = Buffer.alloc(5);
  fs.readSync(fd, header, 0, 5, 0);
  fs.closeSync(fd);
  return header.toString("utf8") === "%PDF-";
}

function cleanupHistoricalPdfs(db: Database.Database): CleanupReport {
  fs.mkdirSync(path.resolve(env.publishedDir), { recursive: true });
  db.prepare("INSERT OR IGNORE INTO schema_migrations (name) VALUES ('single_current_pdf_cleanup_disabled_v2')").run();
  return { retained: 0, removed: 0, reclaimedBytes: 0, unresolved: [], untouched: 0 };
}

function migrateQcReviewTypes(db: Database.Database) {
  const migrationName = "qc_review_types_qc_ipqc_v1";
  const existing = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName);
  const qcDocumentSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'qc_documents'").get() as { sql?: string } | undefined)?.sql ?? "";
  const qcVersionSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'qc_document_versions'").get() as { sql?: string } | undefined)?.sql ?? "";
  const hasLegacyConstraint = qcDocumentSql.includes("FINAL_QC") || qcDocumentSql.includes("GENERAL_QC") || qcVersionSql.includes("FINAL_QC") || qcVersionSql.includes("GENERAL_QC");
  if (existing && !hasLegacyConstraint) return;

  db.exec(`
    DROP INDEX IF EXISTS idx_qc_documents_instruction;
    DROP INDEX IF EXISTS idx_qc_documents_title_unique;
    DROP INDEX IF EXISTS idx_qc_document_versions_document;
    DROP TABLE IF EXISTS qc_document_versions_next;
    DROP TABLE IF EXISTS qc_documents_next;

    CREATE TABLE qc_documents_next (
      id TEXT PRIMARY KEY,
      instruction_id TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      title TEXT NOT NULL,
      source_provider TEXT NOT NULL CHECK (source_provider IN ('google', 'pdf')),
      source_doc_id TEXT,
      source_doc_url TEXT,
      current_version TEXT NOT NULL,
      current_version_id TEXT,
      published_pdf_path TEXT,
      published_pdf_url TEXT,
      created_by_user_id TEXT,
      updated_by_user_id TEXT,
      archived_by_user_id TEXT,
      archived_by_snapshot TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id)
    );

    INSERT INTO qc_documents_next
      (id, instruction_id, review_type, title, source_provider, source_doc_id, source_doc_url, current_version,
       current_version_id, published_pdf_path, published_pdf_url, created_by_user_id, updated_by_user_id,
       archived_by_user_id, archived_by_snapshot, archived_at, created_at, updated_at)
    SELECT id,
           instruction_id,
           CASE WHEN review_type = 'IPQC' THEN 'IPQC' ELSE 'QC' END,
           title,
           source_provider,
           source_doc_id,
           source_doc_url,
           current_version,
           current_version_id,
           published_pdf_path,
           published_pdf_url,
           created_by_user_id,
           updated_by_user_id,
           archived_by_user_id,
           archived_by_snapshot,
           archived_at,
           created_at,
           updated_at
    FROM qc_documents;

    CREATE TABLE qc_document_versions_next (
      id TEXT PRIMARY KEY,
      qc_document_id TEXT NOT NULL,
      version_number TEXT NOT NULL,
      title_snapshot TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      assembly_name_snapshot TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_document_id TEXT,
      source_document_url TEXT,
      artifact_path TEXT NOT NULL,
      artifact_filename TEXT NOT NULL,
      artifact_checksum TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      publish_notes TEXT,
      published_by_user_id TEXT,
      published_by_snapshot TEXT NOT NULL,
      published_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('published', 'superseded', 'archived')),
      is_current INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (qc_document_id) REFERENCES qc_documents_next(id),
      UNIQUE(qc_document_id, version_number)
    );

    INSERT INTO qc_document_versions_next
      (id, qc_document_id, version_number, title_snapshot, assembly_number_snapshot, assembly_name_snapshot,
       review_type, source_type, source_document_id, source_document_url, artifact_path, artifact_filename,
       artifact_checksum, size_bytes, publish_notes, published_by_user_id, published_by_snapshot, published_at,
       status, is_current, created_at)
    SELECT id,
           qc_document_id,
           version_number,
           title_snapshot,
           assembly_number_snapshot,
           assembly_name_snapshot,
           CASE WHEN review_type = 'IPQC' THEN 'IPQC' ELSE 'QC' END,
           source_type,
           source_document_id,
           source_document_url,
           artifact_path,
           artifact_filename,
           artifact_checksum,
           size_bytes,
           publish_notes,
           published_by_user_id,
           published_by_snapshot,
           published_at,
           status,
           is_current,
           created_at
    FROM qc_document_versions;

    DROP TABLE qc_document_versions;
    DROP TABLE qc_documents;
    ALTER TABLE qc_documents_next RENAME TO qc_documents;
    ALTER TABLE qc_document_versions_next RENAME TO qc_document_versions;

    CREATE INDEX IF NOT EXISTS idx_qc_documents_instruction
      ON qc_documents(instruction_id, review_type, archived_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_qc_documents_title_unique
      ON qc_documents(title);
    CREATE INDEX IF NOT EXISTS idx_qc_document_versions_document
      ON qc_document_versions(qc_document_id, is_current, published_at);
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('qc_review_types_qc_ipqc_v1');
  `);
}

function migrateTechnicianTeams(db: Database.Database) {
  const migrationName = "technician_teams_v1";
  db.exec(`
    CREATE TABLE IF NOT EXISTS teams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL UNIQUE,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_teams (
      user_id TEXT NOT NULL,
      team_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, team_id),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (team_id) REFERENCES teams(id)
    );
    CREATE TABLE IF NOT EXISTS production_job_teams (
      production_job_id TEXT NOT NULL,
      team_id TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (production_job_id, team_id),
      FOREIGN KEY (production_job_id) REFERENCES production_jobs(id),
      FOREIGN KEY (team_id) REFERENCES teams(id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_teams_team_user ON user_teams(team_id, user_id);
    CREATE INDEX IF NOT EXISTS idx_production_job_teams_team_job ON production_job_teams(team_id, production_job_id);
  `);
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName)) return;
  const seedTeam = db.prepare(
    `INSERT OR IGNORE INTO teams (id, name, normalized_name)
     VALUES (?, ?, ?)`
  );
  seedTeam.run("00000000-0000-4000-8000-000000000101", "Mechanical", "mechanical");
  seedTeam.run("00000000-0000-4000-8000-000000000102", "Electrical", "electrical");
  seedTeam.run("00000000-0000-4000-8000-000000000103", "Adhesives", "adhesives");
  seedTeam.run("00000000-0000-4000-8000-000000000104", "Batteries", "batteries");
  db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationName);
}

function retireTeamJobTypeColumn(db: Database.Database) {
  const migrationName = "team_job_type_column_retired_v1";
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName)) return;
  db.exec("DROP INDEX IF EXISTS idx_teams_job_type_active");
  const columns = db.prepare("PRAGMA table_info(teams)").all() as Array<{ name: string }>;
  if (columns.some((column) => column.name === "job_type")) db.exec("ALTER TABLE teams DROP COLUMN job_type");
  db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationName);
}

function migrateQcTimingIntervals(db: Database.Database) {
  const migrationName = "qc_timing_intervals_v1";
  db.exec(`
    CREATE TABLE IF NOT EXISTS qc_timing_intervals (
      id TEXT PRIMARY KEY,
      production_job_id TEXT NOT NULL,
      qc_user_id TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT,
      end_reason TEXT CHECK (end_reason IN ('pass', 'fail', 'archive', 'delete') OR end_reason IS NULL),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (production_job_id) REFERENCES production_jobs(id),
      FOREIGN KEY (qc_user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_qc_timing_one_open
      ON qc_timing_intervals(production_job_id)
      WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_qc_timing_job_review
      ON qc_timing_intervals(production_job_id, review_type, ended_at);
    CREATE INDEX IF NOT EXISTS idx_qc_timing_user_review
      ON qc_timing_intervals(qc_user_id, review_type, started_at);
  `);
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName)) return;
  const activeReviews = db.prepare(
    `SELECT id, qc_reviewer_id as qcReviewerId,
            coalesce(submitted_review_type, CASE WHEN rework_count > 0 THEN 'IPQC' ELSE 'QC' END) as reviewType,
            coalesce(qc_started_at, CURRENT_TIMESTAMP) as startedAt
     FROM production_jobs
     WHERE status = 'AWAITING_QC' AND qc_reviewer_id IS NOT NULL`
  ).all() as Array<{ id: string; qcReviewerId: string; reviewType: "IPQC" | "QC"; startedAt: string }>;
  const backfill = db.prepare(
    `INSERT OR IGNORE INTO qc_timing_intervals
      (id, production_job_id, qc_user_id, review_type, started_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const review of activeReviews) {
    backfill.run(crypto.randomUUID(), review.id, review.qcReviewerId, review.reviewType, review.startedAt);
  }
  db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(migrationName);
}

function migrateSharedQcDocuments(db: Database.Database) {
  const migrationName = "shared_qc_document_per_instruction_v1";
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName)) return;
  db.exec(`
    UPDATE instructions
    SET requires_ipqc = 1
    WHERE EXISTS (
      SELECT 1 FROM qc_documents document
      WHERE document.instruction_id = instructions.id
        AND document.review_type = 'IPQC'
        AND document.archived_at IS NULL
    ) OR EXISTS (
      SELECT 1 FROM production_jobs job
      WHERE job.instruction_id = instructions.id
        AND job.submitted_review_type = 'IPQC'
    ) OR EXISTS (
      SELECT 1 FROM production_jobs job
      JOIN qc_timing_intervals timing ON timing.production_job_id = job.id
      WHERE job.instruction_id = instructions.id
        AND timing.review_type = 'IPQC'
    );

    UPDATE qc_documents
    SET archived_at = coalesce(archived_at, CURRENT_TIMESTAMP),
        archived_by_snapshot = coalesce(archived_by_snapshot, 'Shared QC document migration'),
        updated_at = CURRENT_TIMESTAMP
    WHERE archived_at IS NULL
      AND id <> (
        SELECT candidate.id
        FROM qc_documents candidate
        WHERE candidate.instruction_id = qc_documents.instruction_id
          AND candidate.archived_at IS NULL
        ORDER BY CASE candidate.review_type WHEN 'QC' THEN 0 ELSE 1 END,
                 CASE WHEN candidate.current_version_id IS NOT NULL THEN 0 ELSE 1 END,
                 candidate.updated_at DESC,
                 candidate.id
        LIMIT 1
      );

    UPDATE qc_documents
    SET review_type = 'QC', updated_at = CURRENT_TIMESTAMP
    WHERE archived_at IS NULL AND review_type <> 'QC';

    DROP INDEX IF EXISTS idx_qc_documents_instruction;
    CREATE INDEX idx_qc_documents_instruction ON qc_documents(instruction_id, archived_at);
    CREATE UNIQUE INDEX idx_qc_documents_one_active_instruction
      ON qc_documents(instruction_id) WHERE archived_at IS NULL;
    INSERT INTO schema_migrations (name) VALUES ('shared_qc_document_per_instruction_v1');
  `);
}

function migrateQcDecisionNotes(db: Database.Database) {
  const migrationName = "qc_decision_notes_v1";
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(migrationName)) return;
  const columns = new Set(db.prepare("PRAGMA table_info(qc_timing_intervals)").all().map((row) => (row as { name: string }).name));
  if (!columns.has("decision_notes")) db.exec("ALTER TABLE qc_timing_intervals ADD COLUMN decision_notes TEXT");
  db.exec(`
    UPDATE qc_timing_intervals
    SET decision_notes = (
      SELECT job.failure_reason FROM production_jobs job
      WHERE job.id = qc_timing_intervals.production_job_id
    )
    WHERE end_reason = 'fail'
      AND decision_notes IS NULL
      AND id = (
        SELECT latest.id FROM qc_timing_intervals latest
        WHERE latest.production_job_id = qc_timing_intervals.production_job_id
          AND latest.end_reason = 'fail'
        ORDER BY datetime(latest.ended_at) DESC, latest.rowid DESC
        LIMIT 1
      )
      AND EXISTS (
        SELECT 1 FROM production_jobs job
        WHERE job.id = qc_timing_intervals.production_job_id
          AND job.failure_reason IS NOT NULL
      );
    INSERT INTO schema_migrations (name) VALUES ('qc_decision_notes_v1');
  `);
}

function retireFinalProducts(db: Database.Database) {
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE name = 'final_products_retired_v1'").get()) return;
  db.exec(`
    DROP INDEX IF EXISTS idx_production_jobs_product_completed;
    DROP INDEX IF EXISTS idx_production_jobs_product_build;
  `);
  const columns = new Set(db.prepare("PRAGMA table_info(production_jobs)").all().map((row) => (row as { name: string }).name));
  if (columns.has("product_build_id")) db.exec("ALTER TABLE production_jobs DROP COLUMN product_build_id");
  if (columns.has("product_id")) db.exec("ALTER TABLE production_jobs DROP COLUMN product_id");
  db.exec(`
    DROP TABLE IF EXISTS product_assemblies;
    DROP TABLE IF EXISTS product_builds;
    DROP TABLE IF EXISTS products;
    INSERT INTO schema_migrations (name) VALUES ('final_products_retired_v1');
  `);
}

function ensureTimeAnalyticsIndexes(db: Database.Database) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_production_jobs_completed_instruction
      ON production_jobs(completed_at, instruction_id, status);
    CREATE INDEX IF NOT EXISTS idx_production_job_timing_user_started
      ON production_job_timing_intervals(technician_user_id, started_at, ended_at);
    CREATE INDEX IF NOT EXISTS idx_qc_timing_user_started
      ON qc_timing_intervals(qc_user_id, started_at, ended_at);
  `);
}

export function migrate(db: Database.Database) {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  const runMigrations = db.transaction(() => {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS instructions (
      id TEXT PRIMARY KEY,
      part_number TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      job_type TEXT NOT NULL DEFAULT 'General',
      work_order_pattern TEXT NOT NULL DEFAULT '',
      description TEXT,
      source_provider TEXT NOT NULL DEFAULT 'google',
      source_doc_id TEXT,
      source_doc_url TEXT,
      current_revision TEXT NOT NULL DEFAULT 'A',
      current_publication_id TEXT,
      last_published_at TEXT,
      published_pdf_path TEXT,
      published_pdf_url TEXT,
      status TEXT NOT NULL DEFAULT 'never_published',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT,
      archived_by_user_id TEXT,
      archived_by_snapshot TEXT,
      requires_ipqc INTEGER NOT NULL DEFAULT 0 CHECK (requires_ipqc IN (0, 1)),
      FOREIGN KEY (archived_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id TEXT PRIMARY KEY,
      work_order_number TEXT NOT NULL UNIQUE,
      part_number TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      due_date TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id)
    );

    CREATE TABLE IF NOT EXISTS publish_history (
      id TEXT PRIMARY KEY,
      instruction_id TEXT NOT NULL,
      revision TEXT NOT NULL,
      published_at TEXT NOT NULL,
      published_by TEXT NOT NULL,
      pdf_path TEXT NOT NULL,
      source_doc_id TEXT NOT NULL,
      notes TEXT,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id)
    );

    CREATE TABLE IF NOT EXISTS publications (
      id TEXT PRIMARY KEY,
      instruction_id TEXT NOT NULL,
      formal_revision TEXT NOT NULL,
      snapshot_path TEXT NOT NULL,
      snapshot_filename TEXT NOT NULL,
      publish_notes TEXT,
      published_by TEXT NOT NULL,
      published_at TEXT NOT NULL,
      source_document_id TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id)
    );

    CREATE TABLE IF NOT EXISTS google_oauth_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      tokens_json TEXT NOT NULL,
      connected_email TEXT,
      connected_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      disambiguation_label TEXT,
      email TEXT,
      normalized_email TEXT,
      google_subject_id TEXT,
      role TEXT NOT NULL CHECK (role IN ('technician', 'core_technician', 'qc', 'production_manager', 'engineer', 'administrator')),
      account_type TEXT NOT NULL CHECK (account_type IN ('technician_pin', 'google_oauth')),
      owner INTEGER NOT NULL DEFAULT 0,
      pin_hash TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      must_change_pin INTEGER NOT NULL DEFAULT 0,
      failed_login_count INTEGER NOT NULL DEFAULT 0,
      locked_until TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_login_at TEXT
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      actor_user_id TEXT,
      target_user_id TEXT,
      event_type TEXT NOT NULL,
      metadata_json TEXT,
      source_ip TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (actor_user_id) REFERENCES users(id),
      FOREIGN KEY (target_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS app_sessions (
      sid TEXT PRIMARY KEY,
      session_json TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS auth_bootstrap_state (
      id TEXT PRIMARY KEY CHECK (id = 'initial_admin'),
      completed_at TEXT,
      reason TEXT,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS technician_view_sessions (
      id TEXT PRIMARY KEY,
      technician_name TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      assembly_number TEXT NOT NULL,
      publication_id TEXT NOT NULL,
      started_at TEXT NOT NULL,
      last_activity_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id)
    );

    CREATE TABLE IF NOT EXISTS technician_page_timings (
      session_id TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      assembly_number TEXT NOT NULL,
      publication_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      active_seconds INTEGER NOT NULL DEFAULT 0,
      last_activity_at TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (session_id, page_number),
      FOREIGN KEY (session_id) REFERENCES technician_view_sessions(id),
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id)
    );

    CREATE TABLE IF NOT EXISTS job_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      assembly_number TEXT NOT NULL,
      publication_id TEXT NOT NULL,
      pdf_generation_id TEXT NOT NULL,
      pdf_published_at TEXT,
      pdf_checksum TEXT,
      started_at TEXT NOT NULL,
      completed_at TEXT,
      ended_at TEXT,
      active_started_at TEXT,
      accumulated_active_seconds INTEGER NOT NULL DEFAULT 0,
      paused_at TEXT,
      total_elapsed_seconds INTEGER NOT NULL DEFAULT 0,
      active_viewing_seconds INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'superseded')) DEFAULT 'active',
      viewing_status TEXT NOT NULL DEFAULT 'active',
      abandonment_reason TEXT,
      superseded_at TEXT,
      last_activity_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id)
    );

    CREATE TABLE IF NOT EXISTS job_page_timings (
      job_session_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      assembly_number TEXT NOT NULL,
      publication_id TEXT NOT NULL,
      pdf_generation_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      active_seconds INTEGER NOT NULL DEFAULT 0,
      first_viewed_at TEXT NOT NULL,
      last_viewed_at TEXT NOT NULL,
      last_client_timing_session_id TEXT,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (job_session_id, page_number),
      FOREIGN KEY (job_session_id) REFERENCES job_sessions(id),
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id)
    );

    CREATE TABLE IF NOT EXISTS job_timing_updates (
      job_session_id TEXT NOT NULL,
      client_timing_session_id TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      last_sequence INTEGER NOT NULL DEFAULT 0,
      cumulative_active_seconds INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (job_session_id, client_timing_session_id, page_number),
      FOREIGN KEY (job_session_id) REFERENCES job_sessions(id)
    );

    CREATE TABLE IF NOT EXISTS production_jobs (
      id TEXT PRIMARY KEY,
      instruction_id TEXT NOT NULL,
      work_order_id TEXT,
      publication_id TEXT,
      origin_team_id TEXT,
      job_type_snapshot TEXT,
      assembly_number TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'ASSIGNED', 'IN_PROGRESS', 'PAUSED', 'AWAITING_QC', 'QC_FAILED', 'COMPLETE', 'CANCELLED', 'ARCHIVED')) DEFAULT 'AVAILABLE',
      priority TEXT NOT NULL CHECK (priority IN ('normal', 'high')) DEFAULT 'normal',
      assigned_technician_id TEXT,
      assigned_group TEXT NOT NULL CHECK (assigned_group IN ('floor', 'core', 'both')) DEFAULT 'floor',
      started_by_technician_id TEXT,
      started_at TEXT,
      paused_at TEXT,
      submitted_to_qc_at TEXT,
      submitted_review_type TEXT CHECK (submitted_review_type IN ('QC', 'IPQC') OR submitted_review_type IS NULL),
      qc_started_at TEXT,
      qc_completed_at TEXT,
      qc_result TEXT CHECK (qc_result IN ('pass', 'fail') OR qc_result IS NULL),
      qc_reviewer_id TEXT,
      qc_document_version TEXT,
      qc_document_version_id TEXT,
      qc_document_url TEXT,
      completed_at TEXT,
      failure_reason TEXT,
      rework_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      created_by_user_id TEXT,
      assigned_by_user_id TEXT,
      assigned_at TEXT,
      due_date TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (work_order_id) REFERENCES work_orders(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id),
      FOREIGN KEY (origin_team_id) REFERENCES teams(id),
      FOREIGN KEY (assigned_technician_id) REFERENCES users(id),
      FOREIGN KEY (started_by_technician_id) REFERENCES users(id),
      FOREIGN KEY (qc_reviewer_id) REFERENCES users(id),
      FOREIGN KEY (created_by_user_id) REFERENCES users(id),
      FOREIGN KEY (assigned_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS production_job_timing_intervals (
      id TEXT PRIMARY KEY,
      production_job_id TEXT NOT NULL,
      technician_user_id TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT,
      end_reason TEXT CHECK (end_reason IN ('pause', 'submit_qc', 'archive', 'cancel', 'delete') OR end_reason IS NULL),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (production_job_id) REFERENCES production_jobs(id),
      FOREIGN KEY (technician_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS production_job_deletion_audits (
      id TEXT PRIMARY KEY,
      production_job_id TEXT NOT NULL,
      instruction_id_snapshot TEXT NOT NULL,
      instruction_name_snapshot TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      work_order_id_snapshot TEXT,
      work_order_number_snapshot TEXT,
      execution_owner_id_snapshot TEXT,
      execution_owner_name_snapshot TEXT,
      status_snapshot TEXT NOT NULL,
      deleted_by_user_id_snapshot TEXT,
      deleted_by_name_snapshot TEXT,
      reason TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS deletion_operations (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('instruction')),
      entity_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('PENDING', 'QUARANTINED', 'DB_DELETED', 'CLEANUP_COMPLETE', 'FAILED')),
      entity_snapshot_json TEXT NOT NULL,
      artifacts_json TEXT NOT NULL,
      quarantine_dir TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS qc_documents (
      id TEXT PRIMARY KEY,
      instruction_id TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      title TEXT NOT NULL,
      source_provider TEXT NOT NULL CHECK (source_provider IN ('google', 'pdf')),
      source_doc_id TEXT,
      source_doc_url TEXT,
      current_version TEXT NOT NULL,
      current_version_id TEXT,
      published_pdf_path TEXT,
      published_pdf_url TEXT,
      created_by_user_id TEXT,
      updated_by_user_id TEXT,
      archived_by_user_id TEXT,
      archived_by_snapshot TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (instruction_id) REFERENCES instructions(id)
    );

    CREATE TABLE IF NOT EXISTS qc_document_versions (
      id TEXT PRIMARY KEY,
      qc_document_id TEXT NOT NULL,
      version_number TEXT NOT NULL,
      title_snapshot TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      assembly_name_snapshot TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_document_id TEXT,
      source_document_url TEXT,
      artifact_path TEXT NOT NULL,
      artifact_filename TEXT NOT NULL,
      artifact_checksum TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      publish_notes TEXT,
      published_by_user_id TEXT,
      published_by_snapshot TEXT NOT NULL,
      published_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('published', 'superseded', 'archived')),
      is_current INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (qc_document_id) REFERENCES qc_documents(id),
      UNIQUE(qc_document_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS production_messages (
      id TEXT PRIMARY KEY,
      target_group TEXT NOT NULL CHECK (target_group IN ('floor', 'core', 'both')),
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      created_by_user_id TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (created_by_user_id) REFERENCES users(id)
    );

    DROP TABLE IF EXISTS job_status_config;

    CREATE INDEX IF NOT EXISTS idx_technician_page_timings_instruction
      ON technician_page_timings(instruction_id, publication_id, page_number);

    DROP INDEX IF EXISTS idx_job_sessions_one_active_user;

    CREATE INDEX IF NOT EXISTS idx_job_sessions_active_user
      ON job_sessions(user_id, status)
      WHERE status = 'active';

    CREATE INDEX IF NOT EXISTS idx_job_sessions_user
      ON job_sessions(user_id);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_instruction
      ON job_sessions(instruction_id);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_status
      ON job_sessions(status);

    CREATE INDEX IF NOT EXISTS idx_qc_documents_instruction
      ON qc_documents(instruction_id, review_type, archived_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_qc_documents_title_unique
      ON qc_documents(title);
    CREATE INDEX IF NOT EXISTS idx_qc_document_versions_document
      ON qc_document_versions(qc_document_id, is_current, published_at);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_started
      ON job_sessions(started_at);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_completed
      ON job_sessions(completed_at);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_ended
      ON job_sessions(ended_at);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_viewing_ended
      ON job_sessions(viewing_status, ended_at);

    CREATE INDEX IF NOT EXISTS idx_job_sessions_generation
      ON job_sessions(pdf_generation_id);

    CREATE INDEX IF NOT EXISTS idx_job_page_timings_job_page
      ON job_page_timings(job_session_id, page_number);

    CREATE INDEX IF NOT EXISTS idx_job_timing_updates_session
      ON job_timing_updates(job_session_id);

    CREATE INDEX IF NOT EXISTS idx_production_jobs_status_priority
      ON production_jobs(status, priority, updated_at);

    CREATE INDEX IF NOT EXISTS idx_production_jobs_assigned
      ON production_jobs(assigned_technician_id, status);

    CREATE INDEX IF NOT EXISTS idx_production_jobs_started
      ON production_jobs(started_by_technician_id, status);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_production_job_timing_one_open
      ON production_job_timing_intervals(production_job_id)
      WHERE ended_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_deletion_operations_entity
      ON deletion_operations(entity_type, entity_id, state);

    CREATE INDEX IF NOT EXISTS idx_job_page_timings_instruction_generation
      ON job_page_timings(instruction_id, pdf_generation_id, page_number);

    CREATE INDEX IF NOT EXISTS idx_job_page_timings_user
      ON job_page_timings(user_id);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_subject_role
      ON users(google_subject_id, role)
      WHERE google_subject_id IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_normalized_email_role
      ON users(normalized_email, role)
      WHERE normalized_email IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_users_role_active
      ON users(role, active);

    CREATE INDEX IF NOT EXISTS idx_users_technician_lookup
      ON users(account_type, active, display_name);

    CREATE INDEX IF NOT EXISTS idx_app_sessions_expires
      ON app_sessions(expires_at);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      assembly_number TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS document_sources (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_identifier TEXT,
      source_url TEXT,
      metadata_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_id) REFERENCES documents(id)
    );

    CREATE TABLE IF NOT EXISTS document_versions (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      instruction_id TEXT NOT NULL,
      publication_id TEXT,
      assembly_number_snapshot TEXT NOT NULL,
      title_snapshot TEXT NOT NULL,
      version_number TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_metadata_json TEXT,
      artifact_path TEXT NOT NULL,
      artifact_checksum TEXT,
      published_at TEXT NOT NULL,
      published_by_user_id TEXT,
      published_by_snapshot TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'published',
      acknowledgement_required INTEGER NOT NULL DEFAULT 0,
      acknowledgement_statement TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_id) REFERENCES documents(id),
      FOREIGN KEY (instruction_id) REFERENCES instructions(id),
      FOREIGN KEY (publication_id) REFERENCES publications(id),
      FOREIGN KEY (published_by_user_id) REFERENCES users(id),
      UNIQUE(document_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS published_artifacts (
      id TEXT PRIMARY KEY,
      document_version_id TEXT NOT NULL,
      artifact_path TEXT NOT NULL,
      checksum TEXT,
      size_bytes INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_version_id) REFERENCES document_versions(id)
    );

    CREATE TABLE IF NOT EXISTS job_timing_intervals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      active_job_ids_json TEXT NOT NULL,
      interval_started_at TEXT NOT NULL,
      interval_ended_at TEXT,
      allocated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS technician_acknowledgements (
      id TEXT PRIMARY KEY,
      technician_user_id TEXT NOT NULL,
      technician_display_name_snapshot TEXT NOT NULL,
      document_id TEXT NOT NULL,
      document_version_id TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      acknowledged_at TEXT NOT NULL,
      acknowledgement_statement TEXT NOT NULL,
      confirmation TEXT,
      audit_metadata_json TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (technician_user_id) REFERENCES users(id),
      FOREIGN KEY (document_id) REFERENCES documents(id),
      FOREIGN KEY (document_version_id) REFERENCES document_versions(id),
      UNIQUE(technician_user_id, document_version_id)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_document_types (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_documents (
      id TEXT PRIMARY KEY,
      type_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      source_provider TEXT NOT NULL CHECK (source_provider IN ('google', 'pdf')),
      source_document_id TEXT,
      source_document_url TEXT,
      current_version_id TEXT,
      archived_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (type_id) REFERENCES acknowledgement_document_types(id)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_document_versions (
      id TEXT PRIMARY KEY,
      acknowledgement_document_id TEXT NOT NULL,
      version_number TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_metadata_json TEXT,
      artifact_path TEXT NOT NULL,
      artifact_checksum TEXT,
      published_at TEXT NOT NULL,
      published_by_user_id TEXT,
      published_by_snapshot TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      signature_statement TEXT NOT NULL,
      applicable_population TEXT NOT NULL DEFAULT 'all_active_technicians',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (acknowledgement_document_id) REFERENCES acknowledgement_documents(id),
      FOREIGN KEY (published_by_user_id) REFERENCES users(id),
      UNIQUE(acknowledgement_document_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_signatures (
      id TEXT PRIMARY KEY,
      assignment_id TEXT,
      technician_user_id TEXT NOT NULL,
      technician_name_snapshot TEXT NOT NULL,
      acknowledgement_document_id TEXT NOT NULL,
      acknowledgement_version_id TEXT NOT NULL,
      original_pdf_checksum TEXT NOT NULL,
      signed_at TEXT NOT NULL,
      signature_statement TEXT NOT NULL,
      typed_signature TEXT NOT NULL,
      signature_page_number INTEGER,
      signature_x REAL,
      signature_y REAL,
      signature_width REAL,
      signature_height REAL,
      pin_verified INTEGER NOT NULL DEFAULT 0,
      signed_artifact_path TEXT NOT NULL,
      signed_artifact_checksum TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (assignment_id) REFERENCES acknowledgement_assignments(id),
      FOREIGN KEY (technician_user_id) REFERENCES users(id),
      FOREIGN KEY (acknowledgement_document_id) REFERENCES acknowledgement_documents(id),
      FOREIGN KEY (acknowledgement_version_id) REFERENCES acknowledgement_document_versions(id),
      UNIQUE(technician_user_id, acknowledgement_version_id)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_assignments (
      id TEXT PRIMARY KEY,
      acknowledgement_document_id TEXT NOT NULL,
      acknowledgement_version_id TEXT NOT NULL,
      technician_user_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('not_viewed', 'viewed', 'signed')) DEFAULT 'not_viewed',
      assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      first_viewed_at TEXT,
      signed_at TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (acknowledgement_document_id) REFERENCES acknowledgement_documents(id),
      FOREIGN KEY (acknowledgement_version_id) REFERENCES acknowledgement_document_versions(id),
      FOREIGN KEY (technician_user_id) REFERENCES users(id),
      UNIQUE(acknowledgement_version_id, technician_user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_documents_archive ON documents(archived_at);
    CREATE INDEX IF NOT EXISTS idx_documents_current ON documents(id, archived_at);
    CREATE INDEX IF NOT EXISTS idx_document_versions_document ON document_versions(document_id, published_at);
    CREATE INDEX IF NOT EXISTS idx_document_versions_publication ON document_versions(publication_id);
    CREATE INDEX IF NOT EXISTS idx_job_intervals_user_open ON job_timing_intervals(user_id, interval_ended_at);
    CREATE INDEX IF NOT EXISTS idx_ack_user_version ON technician_acknowledgements(technician_user_id, document_version_id);
    CREATE INDEX IF NOT EXISTS idx_ack_version ON technician_acknowledgements(document_version_id);
    CREATE INDEX IF NOT EXISTS idx_ack_docs_type ON acknowledgement_documents(type_id, archived_at);
    CREATE INDEX IF NOT EXISTS idx_ack_versions_document ON acknowledgement_document_versions(acknowledgement_document_id, published_at);
    CREATE INDEX IF NOT EXISTS idx_ack_versions_current ON acknowledgement_document_versions(acknowledgement_document_id, is_current);
    CREATE INDEX IF NOT EXISTS idx_ack_signatures_version ON acknowledgement_signatures(acknowledgement_version_id);
    CREATE INDEX IF NOT EXISTS idx_ack_signatures_user ON acknowledgement_signatures(technician_user_id);
    CREATE INDEX IF NOT EXISTS idx_ack_assignments_version_status ON acknowledgement_assignments(acknowledgement_version_id, status);
    CREATE INDEX IF NOT EXISTS idx_ack_assignments_user_status ON acknowledgement_assignments(technician_user_id, status);

    CREATE TABLE IF NOT EXISTS acknowledgement_artifacts_v2 (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      checksum TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      original_filename TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_documents_v2 (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      original_artifact_id TEXT NOT NULL,
      uploaded_by_user_id TEXT,
      uploaded_by_snapshot TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      archived_at TEXT,
      FOREIGN KEY (original_artifact_id) REFERENCES acknowledgement_artifacts_v2(id),
      FOREIGN KEY (uploaded_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_assignments_v2 (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      technician_user_id TEXT NOT NULL,
      assigned_by_user_id TEXT,
      technician_name_snapshot TEXT NOT NULL,
      assigned_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      first_viewed_at TEXT,
      signed_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('not_viewed', 'viewed', 'signed')) DEFAULT 'not_viewed',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (document_id) REFERENCES acknowledgement_documents_v2(id),
      FOREIGN KEY (technician_user_id) REFERENCES users(id),
      FOREIGN KEY (assigned_by_user_id) REFERENCES users(id),
      UNIQUE(document_id, technician_user_id)
    );

    CREATE TABLE IF NOT EXISTS acknowledgement_signatures_v2 (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL UNIQUE,
      typed_name TEXT NOT NULL,
      page_number INTEGER NOT NULL,
      page_index INTEGER,
      x REAL NOT NULL,
      y REAL NOT NULL,
      width REAL NOT NULL,
      height REAL NOT NULL,
      x_ratio REAL,
      y_ratio REAL,
      width_ratio REAL,
      height_ratio REAL,
      font_size REAL NOT NULL DEFAULT 16,
      signed_artifact_id TEXT NOT NULL,
      original_checksum TEXT NOT NULL,
      signed_checksum TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (assignment_id) REFERENCES acknowledgement_assignments_v2(id),
      FOREIGN KEY (signed_artifact_id) REFERENCES acknowledgement_artifacts_v2(id)
    );

    CREATE INDEX IF NOT EXISTS idx_ack_documents_v2_archived ON acknowledgement_documents_v2(archived_at, created_at);
    CREATE INDEX IF NOT EXISTS idx_ack_assignments_v2_user_status ON acknowledgement_assignments_v2(technician_user_id, status);
    CREATE INDEX IF NOT EXISTS idx_ack_assignments_v2_document_status ON acknowledgement_assignments_v2(document_id, status);
  `);

  const columns = new Set(
    db.prepare("PRAGMA table_info(instructions)").all().map((row) => (row as { name: string }).name)
  );
  const addColumn = (name: string, sql: string) => {
    if (!columns.has(name)) db.exec(`ALTER TABLE instructions ADD COLUMN ${sql}`);
  };
  addColumn("job_type", "job_type TEXT NOT NULL DEFAULT 'General'");
  addColumn("work_order_pattern", "work_order_pattern TEXT NOT NULL DEFAULT ''");
  addColumn("description", "description TEXT");
  addColumn("source_provider", "source_provider TEXT NOT NULL DEFAULT 'google'");
  addColumn("current_publication_id", "current_publication_id TEXT");
  addColumn("archived_at", "archived_at TEXT");
  addColumn("archived_by_user_id", "archived_by_user_id TEXT REFERENCES users(id)");
  addColumn("archived_by_snapshot", "archived_by_snapshot TEXT");
  addColumn("published_pdf_checksum", "published_pdf_checksum TEXT");
  addColumn("published_pdf_page_count", "published_pdf_page_count INTEGER");
  addColumn("requires_ipqc", "requires_ipqc INTEGER NOT NULL DEFAULT 0 CHECK (requires_ipqc IN (0, 1))");

  const userTableColumns = new Set(
    db.prepare("PRAGMA table_info(users)").all().map((row) => (row as { name: string }).name)
  );
  if (!userTableColumns.has("owner")) db.exec("ALTER TABLE users ADD COLUMN owner INTEGER NOT NULL DEFAULT 0");

  const sessionColumns = new Set(
    db.prepare("PRAGMA table_info(technician_view_sessions)").all().map((row) => (row as { name: string }).name)
  );
  const addSessionColumn = (name: string, sql: string) => {
    if (!sessionColumns.has(name)) db.exec(`ALTER TABLE technician_view_sessions ADD COLUMN ${sql}`);
  };
  addSessionColumn("user_id", "user_id TEXT REFERENCES users(id)");

  const timingColumns = new Set(
    db.prepare("PRAGMA table_info(technician_page_timings)").all().map((row) => (row as { name: string }).name)
  );
  const addTimingColumn = (name: string, sql: string) => {
    if (!timingColumns.has(name)) db.exec(`ALTER TABLE technician_page_timings ADD COLUMN ${sql}`);
  };
  addTimingColumn("user_id", "user_id TEXT REFERENCES users(id)");

  const jobSessionColumns = new Set(
    db.prepare("PRAGMA table_info(job_sessions)").all().map((row) => (row as { name: string }).name)
  );
  const addJobSessionColumn = (name: string, sql: string) => {
    if (!jobSessionColumns.has(name)) db.exec(`ALTER TABLE job_sessions ADD COLUMN ${sql}`);
  };
  addJobSessionColumn("ended_at", "ended_at TEXT");
  addJobSessionColumn("viewing_status", "viewing_status TEXT NOT NULL DEFAULT 'active'");
  addJobSessionColumn("superseded_at", "superseded_at TEXT");
  addJobSessionColumn("active_started_at", "active_started_at TEXT");
  addJobSessionColumn("accumulated_active_seconds", "accumulated_active_seconds INTEGER NOT NULL DEFAULT 0");
  addJobSessionColumn("paused_at", "paused_at TEXT");

  const productionJobColumns = new Set(
    db.prepare("PRAGMA table_info(production_jobs)").all().map((row) => (row as { name: string }).name)
  );
  const addProductionJobColumn = (name: string, sql: string) => {
    if (!productionJobColumns.has(name)) db.exec(`ALTER TABLE production_jobs ADD COLUMN ${sql}`);
  };
  addProductionJobColumn("qc_reviewer_id", "qc_reviewer_id TEXT REFERENCES users(id)");
  addProductionJobColumn("qc_document_version", "qc_document_version TEXT");
  addProductionJobColumn("qc_document_version_id", "qc_document_version_id TEXT");
  addProductionJobColumn("qc_document_url", "qc_document_url TEXT");
  addProductionJobColumn("submitted_review_type", "submitted_review_type TEXT CHECK (submitted_review_type IN ('QC', 'IPQC') OR submitted_review_type IS NULL)");
  addProductionJobColumn("publication_id", "publication_id TEXT REFERENCES publications(id)");
  addProductionJobColumn("assigned_by_user_id", "assigned_by_user_id TEXT REFERENCES users(id)");
  addProductionJobColumn("assigned_at", "assigned_at TEXT");
  addProductionJobColumn("due_date", "due_date TEXT");
  addProductionJobColumn("work_order_id", "work_order_id TEXT REFERENCES work_orders(id)");
  addProductionJobColumn("origin_team_id", "origin_team_id TEXT REFERENCES teams(id)");
  addProductionJobColumn("job_type_snapshot", "job_type_snapshot TEXT");


  db.exec(`
    CREATE TABLE IF NOT EXISTS production_job_timing_intervals (
      id TEXT PRIMARY KEY,
      production_job_id TEXT NOT NULL,
      technician_user_id TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ended_at TEXT,
      end_reason TEXT CHECK (end_reason IN ('pause', 'submit_qc', 'archive', 'cancel', 'delete') OR end_reason IS NULL),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (production_job_id) REFERENCES production_jobs(id),
      FOREIGN KEY (technician_user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_production_job_timing_one_open
      ON production_job_timing_intervals(production_job_id)
      WHERE ended_at IS NULL;
    CREATE TABLE IF NOT EXISTS production_job_deletion_audits (
      id TEXT PRIMARY KEY,
      production_job_id TEXT NOT NULL,
      instruction_id_snapshot TEXT NOT NULL,
      instruction_name_snapshot TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      work_order_id_snapshot TEXT,
      work_order_number_snapshot TEXT,
      execution_owner_id_snapshot TEXT,
      execution_owner_name_snapshot TEXT,
      status_snapshot TEXT NOT NULL,
      deleted_by_user_id_snapshot TEXT,
      deleted_by_name_snapshot TEXT,
      reason TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS deletion_operations (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL CHECK (entity_type IN ('instruction')),
      entity_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('PENDING', 'QUARANTINED', 'DB_DELETED', 'CLEANUP_COMPLETE', 'FAILED')),
      entity_snapshot_json TEXT NOT NULL,
      artifacts_json TEXT NOT NULL,
      quarantine_dir TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_deletion_operations_entity
      ON deletion_operations(entity_type, entity_id, state);
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('production_workflow_hardening_v2');
  `);

  const qcDocumentColumns = new Set(
    db.prepare("PRAGMA table_info(qc_documents)").all().map((row) => (row as { name: string }).name)
  );
  const addQcDocumentColumn = (name: string, sql: string) => {
    if (!qcDocumentColumns.has(name)) db.exec(`ALTER TABLE qc_documents ADD COLUMN ${sql}`);
  };
  addQcDocumentColumn("current_version_id", "current_version_id TEXT");
  addQcDocumentColumn("created_by_user_id", "created_by_user_id TEXT REFERENCES users(id)");
  addQcDocumentColumn("updated_by_user_id", "updated_by_user_id TEXT REFERENCES users(id)");
  addQcDocumentColumn("archived_by_user_id", "archived_by_user_id TEXT REFERENCES users(id)");
  addQcDocumentColumn("archived_by_snapshot", "archived_by_snapshot TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS qc_document_versions (
      id TEXT PRIMARY KEY,
      qc_document_id TEXT NOT NULL,
      version_number TEXT NOT NULL,
      title_snapshot TEXT NOT NULL,
      assembly_number_snapshot TEXT NOT NULL,
      assembly_name_snapshot TEXT NOT NULL,
      review_type TEXT NOT NULL CHECK (review_type IN ('IPQC', 'QC')),
      source_type TEXT NOT NULL CHECK (source_type IN ('google_doc', 'uploaded_pdf')),
      source_document_id TEXT,
      source_document_url TEXT,
      artifact_path TEXT NOT NULL,
      artifact_filename TEXT NOT NULL,
      artifact_checksum TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      publish_notes TEXT,
      published_by_user_id TEXT,
      published_by_snapshot TEXT NOT NULL,
      published_at TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('published', 'superseded', 'archived')),
      is_current INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (qc_document_id) REFERENCES qc_documents(id),
      UNIQUE(qc_document_id, version_number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_qc_documents_title_unique
      ON qc_documents(title);
    CREATE INDEX IF NOT EXISTS idx_qc_document_versions_document
      ON qc_document_versions(qc_document_id, is_current, published_at);
  `);
  migrateQcReviewTypes(db);
  migrateTechnicianTeams(db);
  db.exec(`
    UPDATE production_jobs
    SET job_type_snapshot = (SELECT instruction.job_type FROM instructions instruction WHERE instruction.id = production_jobs.instruction_id)
    WHERE job_type_snapshot IS NULL;
    UPDATE production_jobs
    SET origin_team_id = (
      SELECT team.id FROM instructions instruction
      JOIN teams team ON team.normalized_name = lower(trim(instruction.job_type))
      WHERE instruction.id = production_jobs.instruction_id
      ORDER BY team.active DESC, team.created_at, team.id LIMIT 1
    )
    WHERE origin_team_id IS NULL;
    CREATE INDEX IF NOT EXISTS idx_production_jobs_origin_team ON production_jobs(origin_team_id, status);
  `);
  retireTeamJobTypeColumn(db);
  migrateQcTimingIntervals(db);
  migrateSharedQcDocuments(db);
  migrateQcDecisionNotes(db);
  retireFinalProducts(db);
  ensureTimeAnalyticsIndexes(db);

  const googleTokenColumns = new Set(
    db.prepare("PRAGMA table_info(google_oauth_tokens)").all().map((row) => (row as { name: string }).name)
  );
  if (!googleTokenColumns.has("user_id")) {
    db.exec("ALTER TABLE google_oauth_tokens ADD COLUMN user_id TEXT REFERENCES users(id)");
  }

  const acknowledgementSignatureColumns = new Set(
    db.prepare("PRAGMA table_info(acknowledgement_signatures)").all().map((row) => (row as { name: string }).name)
  );
  const addAcknowledgementSignatureColumn = (name: string, sql: string) => {
    if (!acknowledgementSignatureColumns.has(name)) db.exec(`ALTER TABLE acknowledgement_signatures ADD COLUMN ${sql}`);
  };
  addAcknowledgementSignatureColumn("assignment_id", "assignment_id TEXT REFERENCES acknowledgement_assignments(id)");
  addAcknowledgementSignatureColumn("signature_page_number", "signature_page_number INTEGER");
  addAcknowledgementSignatureColumn("signature_x", "signature_x REAL");
  addAcknowledgementSignatureColumn("signature_y", "signature_y REAL");
  addAcknowledgementSignatureColumn("signature_width", "signature_width REAL");
  addAcknowledgementSignatureColumn("signature_height", "signature_height REAL");

  const acknowledgementSignatureV2Columns = new Set(
    db.prepare("PRAGMA table_info(acknowledgement_signatures_v2)").all().map((row) => (row as { name: string }).name)
  );
  if (!acknowledgementSignatureV2Columns.has("font_size")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN font_size REAL NOT NULL DEFAULT 16");
  if (!acknowledgementSignatureV2Columns.has("page_index")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN page_index INTEGER");
  if (!acknowledgementSignatureV2Columns.has("x_ratio")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN x_ratio REAL");
  if (!acknowledgementSignatureV2Columns.has("y_ratio")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN y_ratio REAL");
  if (!acknowledgementSignatureV2Columns.has("width_ratio")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN width_ratio REAL");
  if (!acknowledgementSignatureV2Columns.has("height_ratio")) db.exec("ALTER TABLE acknowledgement_signatures_v2 ADD COLUMN height_ratio REAL");

  const acknowledgementAssignmentV2Columns = new Set(
    db.prepare("PRAGMA table_info(acknowledgement_assignments_v2)").all().map((row) => (row as { name: string }).name)
  );
  if (!acknowledgementAssignmentV2Columns.has("assigned_by_user_id")) db.exec("ALTER TABLE acknowledgement_assignments_v2 ADD COLUMN assigned_by_user_id TEXT REFERENCES users(id)");

  const acknowledgementAssignmentBackfill = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("acknowledgement_assignments_v1");
  if (!acknowledgementAssignmentBackfill) {
    db.exec(`
      INSERT OR IGNORE INTO acknowledgement_assignments
        (id, acknowledgement_document_id, acknowledgement_version_id, technician_user_id, status, assigned_at, first_viewed_at, signed_at)
      SELECT
        lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
        v.acknowledgement_document_id,
        v.id,
        u.id,
        CASE WHEN s.id IS NOT NULL THEN 'signed' ELSE 'not_viewed' END,
        v.published_at,
        NULL,
        s.signed_at
      FROM acknowledgement_document_versions v
      JOIN acknowledgement_documents d ON d.id = v.acknowledgement_document_id
      JOIN users u ON u.role = 'technician' AND u.active = 1
      LEFT JOIN acknowledgement_signatures s ON s.acknowledgement_version_id = v.id AND s.technician_user_id = u.id
      WHERE d.archived_at IS NULL AND v.is_current = 1;

      UPDATE acknowledgement_signatures
         SET assignment_id = (
           SELECT a.id
           FROM acknowledgement_assignments a
           WHERE a.acknowledgement_version_id = acknowledgement_signatures.acknowledgement_version_id
             AND a.technician_user_id = acknowledgement_signatures.technician_user_id
         )
       WHERE assignment_id IS NULL;

      INSERT INTO schema_migrations (name) VALUES ('acknowledgement_assignments_v1');
    `);
  }

  const jobStateMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("job_state_model_v2");
  if (!jobStateMigration) {
    db.exec(`
      DROP INDEX IF EXISTS idx_job_sessions_one_active_user_assembly;
      DROP INDEX IF EXISTS idx_job_sessions_one_active_user;

      CREATE TABLE job_sessions_next (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        instruction_id TEXT NOT NULL,
        assembly_number TEXT NOT NULL,
        publication_id TEXT NOT NULL,
        pdf_generation_id TEXT NOT NULL,
        pdf_published_at TEXT,
        pdf_checksum TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT,
        ended_at TEXT,
        active_started_at TEXT,
        accumulated_active_seconds INTEGER NOT NULL DEFAULT 0,
        paused_at TEXT,
        total_elapsed_seconds INTEGER NOT NULL DEFAULT 0,
        active_viewing_seconds INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'completed', 'superseded')) DEFAULT 'active',
        viewing_status TEXT NOT NULL DEFAULT 'active',
        abandonment_reason TEXT,
        superseded_at TEXT,
        last_activity_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (instruction_id) REFERENCES instructions(id),
        FOREIGN KEY (publication_id) REFERENCES publications(id)
      );

      INSERT INTO job_sessions_next
        (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id,
         pdf_published_at, pdf_checksum, started_at, completed_at, ended_at,
         active_started_at, accumulated_active_seconds, paused_at,
         total_elapsed_seconds, active_viewing_seconds, status, viewing_status,
         abandonment_reason, superseded_at, last_activity_at, created_at, updated_at)
      SELECT id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id,
             pdf_published_at, pdf_checksum, started_at, completed_at, ended_at,
             NULL, active_viewing_seconds, NULL,
             total_elapsed_seconds, active_viewing_seconds,
             CASE
               WHEN viewing_status = 'active' AND status = 'active' THEN 'active'
               WHEN status = 'completed' THEN 'completed'
               WHEN status IN ('abandoned', 'cancelled') THEN 'paused'
               WHEN viewing_status IN ('ended', 'expired') THEN 'completed'
               ELSE 'paused'
             END,
             CASE
               WHEN viewing_status = 'active' AND status = 'active' THEN 'active'
               WHEN status = 'completed' OR viewing_status IN ('ended', 'expired') THEN 'completed'
               WHEN status IN ('abandoned', 'cancelled') THEN 'paused'
               ELSE 'paused'
             END,
             abandonment_reason,
             NULL,
             last_activity_at, created_at, updated_at
      FROM job_sessions;

      DROP TABLE job_sessions;
      ALTER TABLE job_sessions_next RENAME TO job_sessions;

      CREATE INDEX IF NOT EXISTS idx_job_sessions_active_user
        ON job_sessions(user_id, status)
        WHERE status = 'active';

      INSERT INTO schema_migrations (name) VALUES ('job_state_model_v2');
    `);
  }

  const jobAccumulatorMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("job_active_accumulator_v3");
  if (!jobAccumulatorMigration) {
    db.exec(`
      UPDATE job_sessions
      SET accumulated_active_seconds = CASE
            WHEN active_viewing_seconds > 0 THEN active_viewing_seconds
            WHEN total_elapsed_seconds > 0 AND status = 'completed' THEN total_elapsed_seconds
            ELSE coalesce((SELECT SUM(active_seconds) FROM job_page_timings WHERE job_session_id = job_sessions.id), 0)
          END
      WHERE accumulated_active_seconds IS NULL OR accumulated_active_seconds = 0;

      UPDATE job_sessions
      SET status = 'paused',
          viewing_status = 'paused',
          paused_at = coalesce(paused_at, ended_at, last_activity_at, updated_at, started_at),
          active_started_at = NULL,
          updated_at = CURRENT_TIMESTAMP
      WHERE status = 'active';

      UPDATE job_sessions
      SET paused_at = coalesce(paused_at, ended_at, last_activity_at, updated_at, started_at),
          active_started_at = NULL
      WHERE status = 'paused';

      UPDATE job_sessions
      SET active_started_at = NULL,
          total_elapsed_seconds = accumulated_active_seconds,
          active_viewing_seconds = accumulated_active_seconds
      WHERE status IN ('completed', 'paused', 'superseded');

      INSERT INTO schema_migrations (name) VALUES ('job_active_accumulator_v3');
    `);
  }

  const versionOneMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("version_one_domain_v1");
  if (!versionOneMigration) {
    db.exec(`
      INSERT OR IGNORE INTO documents (id, assembly_number, title, archived_at, created_at, updated_at)
      SELECT id, part_number, title, archived_at, created_at, updated_at
      FROM instructions;

      INSERT OR IGNORE INTO document_sources (id, document_id, source_type, source_identifier, source_url, metadata_json, created_at, updated_at)
      SELECT id || '-source', id,
             CASE WHEN source_provider = 'pdf' THEN 'uploaded_pdf' ELSE 'google_doc' END,
             source_doc_id,
             source_doc_url,
             json_object('sourceProvider', source_provider),
             created_at,
             updated_at
      FROM instructions;

      INSERT OR IGNORE INTO document_versions
        (id, document_id, instruction_id, publication_id, assembly_number_snapshot, title_snapshot,
         version_number, source_type, source_metadata_json, artifact_path, artifact_checksum,
         published_at, published_by_user_id, published_by_snapshot, status, acknowledgement_required)
      SELECT p.id,
             p.instruction_id,
             p.instruction_id,
             p.id,
             i.part_number,
             i.title,
             p.formal_revision,
             CASE WHEN i.source_provider = 'pdf' THEN 'uploaded_pdf' ELSE 'google_doc' END,
             json_object('sourceDocumentId', p.source_document_id, 'publishNotes', p.publish_notes),
             p.snapshot_path,
             i.published_pdf_checksum,
             p.published_at,
             NULL,
             p.published_by,
             CASE WHEN i.archived_at IS NOT NULL THEN 'archived' ELSE 'published' END,
             0
      FROM publications p
      JOIN instructions i ON i.id = p.instruction_id;

      INSERT OR IGNORE INTO published_artifacts (id, document_version_id, artifact_path, checksum, size_bytes)
      SELECT p.id || '-artifact', p.id, p.snapshot_path, i.published_pdf_checksum, NULL
      FROM publications p
      JOIN instructions i ON i.id = p.instruction_id
      WHERE p.snapshot_path <> '';

      INSERT INTO schema_migrations (name) VALUES ('version_one_domain_v1');
    `);
  }

  const acknowledgementSplitMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("acknowledgement_documents_split_v1");
  if (!acknowledgementSplitMigration) {
    const typeId = "ack-type-general";
    db.prepare(
      `INSERT OR IGNORE INTO acknowledgement_document_types (id, name, description)
       VALUES (?, 'General company documents', 'Migrated and newly managed acknowledgement documents.')`
    ).run(typeId);
    const legacy = db
      .prepare(
        `SELECT dv.id,
                dv.instruction_id as instructionId,
                dv.version_number as versionNumber,
                dv.source_type as sourceType,
                dv.source_metadata_json as sourceMetadataJson,
                dv.artifact_path as artifactPath,
                dv.artifact_checksum as artifactChecksum,
                dv.published_at as publishedAt,
                dv.published_by_user_id as publishedByUserId,
                dv.published_by_snapshot as publishedBySnapshot,
                dv.acknowledgement_statement as acknowledgementStatement,
                i.title,
                i.description,
                i.source_provider as sourceProvider,
                i.source_doc_id as sourceDocumentId,
                i.source_doc_url as sourceDocumentUrl
         FROM document_versions dv
         JOIN instructions i ON i.id = dv.instruction_id
         WHERE dv.acknowledgement_required = 1`
      )
      .all() as Array<{
        id: string;
        instructionId: string;
        versionNumber: string;
        sourceType: string;
        sourceMetadataJson: string | null;
        artifactPath: string;
        artifactChecksum: string | null;
        publishedAt: string;
        publishedByUserId: string | null;
        publishedBySnapshot: string;
        acknowledgementStatement: string | null;
        title: string;
        description: string | null;
        sourceProvider: string;
        sourceDocumentId: string | null;
        sourceDocumentUrl: string | null;
      }>;
    for (const row of legacy) {
      const documentId = `ack-${row.instructionId}`;
      db.prepare(
        `INSERT OR IGNORE INTO acknowledgement_documents
          (id, type_id, title, description, source_provider, source_document_id, source_document_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
      ).run(documentId, typeId, row.title, row.description, row.sourceProvider === "pdf" ? "pdf" : "google", row.sourceDocumentId, row.sourceDocumentUrl);
      db.prepare(
        `INSERT OR IGNORE INTO acknowledgement_document_versions
          (id, acknowledgement_document_id, version_number, source_type, source_metadata_json, artifact_path,
           artifact_checksum, published_at, published_by_user_id, published_by_snapshot, is_current, signature_statement)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
      ).run(
        `ackv-${row.id}`,
        documentId,
        row.versionNumber,
        row.sourceType,
        row.sourceMetadataJson,
        row.artifactPath,
        row.artifactChecksum,
        row.publishedAt,
        row.publishedByUserId,
        row.publishedBySnapshot,
        row.acknowledgementStatement ?? "I acknowledge that I have reviewed this document."
      );
      db.prepare("UPDATE acknowledgement_documents SET current_version_id = ? WHERE id = ?").run(`ackv-${row.id}`, documentId);
      db.prepare("UPDATE acknowledgement_document_versions SET is_current = 0 WHERE acknowledgement_document_id = ?").run(documentId);
      db.prepare("UPDATE acknowledgement_document_versions SET is_current = 1 WHERE id = ?").run(`ackv-${row.id}`);
    }
    db.prepare(
      `INSERT OR IGNORE INTO acknowledgement_signatures
        (id, technician_user_id, technician_name_snapshot, acknowledgement_document_id, acknowledgement_version_id,
         original_pdf_checksum, signed_at, signature_statement, typed_signature, pin_verified, signed_artifact_path, signed_artifact_checksum)
       SELECT 'migrated-' || ta.id,
              ta.technician_user_id,
              ta.technician_display_name_snapshot,
              'ack-' || dv.instruction_id,
              'ackv-' || ta.document_version_id,
              coalesce(dv.artifact_checksum, ''),
              ta.acknowledged_at,
              ta.acknowledgement_statement,
              ta.technician_display_name_snapshot,
              1,
              '',
              NULL
       FROM technician_acknowledgements ta
       JOIN document_versions dv ON dv.id = ta.document_version_id
       WHERE dv.acknowledgement_required = 1`
    ).run();
    db.prepare("UPDATE document_versions SET acknowledgement_required = 0 WHERE acknowledgement_required = 1").run();
    db.prepare(
      `UPDATE instructions
       SET archived_at = coalesce(archived_at, CURRENT_TIMESTAMP),
           status = 'archived',
           updated_at = CURRENT_TIMESTAMP
       WHERE id IN (
         SELECT replace(acknowledgement_document_id, 'ack-', '')
         FROM acknowledgement_document_versions
       )`
    ).run();
    db.prepare("INSERT INTO schema_migrations (name) VALUES ('acknowledgement_documents_split_v1')").run();
  }

  db.exec(`
    DROP INDEX IF EXISTS idx_job_sessions_one_active_user;
    CREATE INDEX IF NOT EXISTS idx_job_sessions_active_user
      ON job_sessions(user_id, status)
      WHERE status = 'active';
  `);

  const googleTokenMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("google_oauth_tokens_per_user_v2");
  if (!googleTokenMigration) {
    db.exec(`
      DROP INDEX IF EXISTS idx_google_oauth_tokens_user;

      CREATE TABLE google_oauth_tokens_next (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        tokens_json TEXT NOT NULL,
        connected_email TEXT,
        connected_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );

      INSERT INTO google_oauth_tokens_next (id, user_id, tokens_json, connected_email, connected_at, updated_at)
      SELECT id, user_id, tokens_json, connected_email, connected_at, updated_at
      FROM google_oauth_tokens
      WHERE user_id IS NOT NULL
        AND id <> 'default';

      DROP TABLE google_oauth_tokens;
      ALTER TABLE google_oauth_tokens_next RENAME TO google_oauth_tokens;

      CREATE UNIQUE INDEX idx_google_oauth_tokens_user
        ON google_oauth_tokens(user_id)
        WHERE user_id IS NOT NULL;

      INSERT INTO schema_migrations (name) VALUES ('google_oauth_tokens_per_user_v2');
    `);
  }

  const googleTokenLegacyRemoval = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("google_oauth_tokens_remove_legacy_global_v3");
  if (!googleTokenLegacyRemoval) {
    db.exec(`
      DELETE FROM google_oauth_tokens
      WHERE user_id IS NULL
         OR id = 'default';

      INSERT INTO schema_migrations (name) VALUES ('google_oauth_tokens_remove_legacy_global_v3');
    `);
  }

  const productionWorkflowMigration = db.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get("production_workflow_v1");
  if (!productionWorkflowMigration) {
    db.exec(`
      CREATE TABLE users_next (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        disambiguation_label TEXT,
        email TEXT,
        normalized_email TEXT,
        google_subject_id TEXT,
        role TEXT NOT NULL CHECK (role IN ('technician', 'core_technician', 'qc', 'production_manager', 'engineer', 'administrator')),
        account_type TEXT NOT NULL CHECK (account_type IN ('technician_pin', 'google_oauth')),
        owner INTEGER NOT NULL DEFAULT 0,
        pin_hash TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        must_change_pin INTEGER NOT NULL DEFAULT 0,
        failed_login_count INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_login_at TEXT
      );

      INSERT INTO users_next
        (id, display_name, disambiguation_label, email, normalized_email, google_subject_id, role, account_type, owner,
         pin_hash, active, must_change_pin, failed_login_count, locked_until, created_at, updated_at, last_login_at)
      SELECT id, display_name, disambiguation_label, email, normalized_email, google_subject_id, role, account_type, owner,
             pin_hash, active, must_change_pin, failed_login_count, locked_until, created_at, updated_at, last_login_at
      FROM users;

      DROP TABLE users;
      ALTER TABLE users_next RENAME TO users;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_subject
        ON users(google_subject_id)
        WHERE google_subject_id IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_users_normalized_email
        ON users(normalized_email)
        WHERE normalized_email IS NOT NULL;

      CREATE INDEX IF NOT EXISTS idx_users_role_active
        ON users(role, active);

      CREATE INDEX IF NOT EXISTS idx_users_technician_lookup
        ON users(account_type, active, display_name);

      CREATE TABLE IF NOT EXISTS production_jobs (
        id TEXT PRIMARY KEY,
        instruction_id TEXT NOT NULL,
        work_order_id TEXT,
        publication_id TEXT,
        origin_team_id TEXT,
        job_type_snapshot TEXT,
        assembly_number TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'ASSIGNED', 'IN_PROGRESS', 'PAUSED', 'AWAITING_QC', 'QC_FAILED', 'COMPLETE', 'CANCELLED', 'ARCHIVED')) DEFAULT 'AVAILABLE',
        priority TEXT NOT NULL CHECK (priority IN ('normal', 'high')) DEFAULT 'normal',
        assigned_technician_id TEXT,
        assigned_group TEXT NOT NULL CHECK (assigned_group IN ('floor', 'core', 'both')) DEFAULT 'floor',
        started_by_technician_id TEXT,
        started_at TEXT,
        paused_at TEXT,
        submitted_to_qc_at TEXT,
        submitted_review_type TEXT CHECK (submitted_review_type IN ('QC', 'IPQC') OR submitted_review_type IS NULL),
        qc_started_at TEXT,
        qc_completed_at TEXT,
        qc_result TEXT CHECK (qc_result IN ('pass', 'fail') OR qc_result IS NULL),
        qc_reviewer_id TEXT,
        qc_document_version TEXT,
        qc_document_version_id TEXT,
        qc_document_url TEXT,
        completed_at TEXT,
        failure_reason TEXT,
        rework_count INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        created_by_user_id TEXT,
        assigned_by_user_id TEXT,
        assigned_at TEXT,
        due_date TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (instruction_id) REFERENCES instructions(id),
        FOREIGN KEY (work_order_id) REFERENCES work_orders(id),
        FOREIGN KEY (publication_id) REFERENCES publications(id),
        FOREIGN KEY (origin_team_id) REFERENCES teams(id),
        FOREIGN KEY (assigned_technician_id) REFERENCES users(id),
        FOREIGN KEY (started_by_technician_id) REFERENCES users(id),
        FOREIGN KEY (qc_reviewer_id) REFERENCES users(id),
        FOREIGN KEY (created_by_user_id) REFERENCES users(id),
        FOREIGN KEY (assigned_by_user_id) REFERENCES users(id)
      );

      CREATE TABLE IF NOT EXISTS production_messages (
        id TEXT PRIMARY KEY,
        target_group TEXT NOT NULL CHECK (target_group IN ('floor', 'core', 'both')),
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        created_by_user_id TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (created_by_user_id) REFERENCES users(id)
      );

      CREATE INDEX IF NOT EXISTS idx_production_jobs_status_priority
        ON production_jobs(status, priority, updated_at);

      CREATE INDEX IF NOT EXISTS idx_production_jobs_assigned
        ON production_jobs(assigned_technician_id, status);

      CREATE INDEX IF NOT EXISTS idx_production_jobs_started
        ON production_jobs(started_by_technician_id, status);

      INSERT INTO schema_migrations (name) VALUES ('production_workflow_v1');
    `);
  }

  db.exec(`
    DROP INDEX IF EXISTS idx_users_normalized_email;
    DROP INDEX IF EXISTS idx_users_google_subject;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_normalized_email_role
      ON users(normalized_email, role)
      WHERE normalized_email IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_subject_role
      ON users(google_subject_id, role)
      WHERE google_subject_id IS NOT NULL;
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('identity_multi_role_accounts_v1');

    CREATE INDEX IF NOT EXISTS idx_technician_sessions_user
      ON technician_view_sessions(user_id);

    CREATE INDEX IF NOT EXISTS idx_technician_timings_user
      ON technician_page_timings(user_id);

    CREATE INDEX IF NOT EXISTS idx_instructions_search
      ON instructions(part_number, title);

    DROP INDEX IF EXISTS idx_job_sessions_one_active_user;

    CREATE INDEX IF NOT EXISTS idx_job_sessions_active_user
      ON job_sessions(user_id, status)
      WHERE status = 'active';

    CREATE UNIQUE INDEX IF NOT EXISTS idx_google_oauth_tokens_user
      ON google_oauth_tokens(user_id)
      WHERE user_id IS NOT NULL;
  `);

  db.exec(`
    UPDATE instructions SET source_provider = 'google' WHERE source_provider IS NULL;

    UPDATE users
    SET role = 'administrator'
    WHERE lower(role) IN ('admin', 'administrator', 'engineering_admin');

    UPDATE users
    SET role = 'engineer'
    WHERE lower(role) IN ('engineering', 'google_engineer');

    UPDATE users
    SET normalized_email = lower(trim(email))
    WHERE normalized_email IS NULL AND email IS NOT NULL;

    UPDATE instructions
    SET published_pdf_url = '/api/instructions/' || id || '/pdf'
    WHERE current_publication_id IS NOT NULL;

    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('auth_accounts_sessions_v1');
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('auth_bootstrap_repair_v2');
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('job_time_tracking_v1');
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('owner_administrator_repair_v1');
    INSERT OR IGNORE INTO schema_migrations (name) VALUES ('viewing_sessions_neutral_v1');
  `);

  if (env.OWNER_EMAIL) {
    const ownerEmail = env.OWNER_EMAIL.trim().toLowerCase();
    db.prepare(
      `UPDATE users
       SET role = 'administrator',
           account_type = 'google_oauth',
           active = 1,
           owner = 1,
           must_change_pin = 0,
           pin_hash = NULL,
           normalized_email = ?,
           email = coalesce(email, ?),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = (
         SELECT id FROM users
         WHERE normalized_email = ?
         ORDER BY owner DESC, CASE WHEN role = 'administrator' THEN 1 ELSE 0 END DESC, created_at ASC
         LIMIT 1
       )`
    ).run(ownerEmail, ownerEmail, ownerEmail);
  }
  });

  db.pragma("foreign_keys = OFF");
  try {
    runMigrations();
  } finally {
    db.pragma("foreign_keys = ON");
  }
  cleanupHistoricalPdfs(db);
  recoverDeletionOperations(db);
  const foreignKeysEnabled = db.pragma("foreign_keys", { simple: true });
  if (Number(foreignKeysEnabled) !== 1) throw new Error("Database migration did not re-enable foreign key enforcement.");
  const foreignKeyViolations = db.pragma("foreign_key_check") as unknown[];
  if (foreignKeyViolations.length > 0) {
    throw Object.assign(new Error("Database migration failed foreign key validation."), {
      code: "DATABASE_FOREIGN_KEY_CHECK_FAILED",
      violations: foreignKeyViolations
    });
  }
  const integrity = db.pragma("integrity_check") as Array<{ integrity_check?: string }>;
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== "ok") {
    throw Object.assign(new Error("Database migration failed integrity validation."), {
      code: "DATABASE_INTEGRITY_CHECK_FAILED",
      details: integrity
    });
  }
  console.info("Authentication database migration complete.");
}
