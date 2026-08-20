import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AccountType,
  AcknowledgementDocument,
  AcknowledgementDocumentSummary,
  AcknowledgementDocumentType,
  AcknowledgementDocumentVersion,
  AcknowledgementSignature,
  ActiveViewingSession,
  ArchivedInstructionSummary,
  AssemblyTimeDetail,
  DocumentVersion,
  FullTimeLogResult,
  Instruction,
  JobSession,
  JobSessionPageTiming,
  JobSessionStatus,
  PageTimeSummaryRow,
  PageTimingReportRow,
  ProductionAssignedGroup,
  ProductionJob,
  ProductionJobStatus,
  ProductionMessage,
  ProductionPriority,
  QcDocumentLink,
  QcDocumentVersion,
  QcJob,
  QcReviewType,
  Publication,
  ResolvedInstruction,
  ResolvedWorkOrder,
  Role,
  SourceProvider,
  TechnicianTimeSummaryRow,
  TechnicianAcknowledgement,
  Team,
  TimeDashboardRow,
  UserAccount,
  WorkOrder
} from "../types/domain.js";
import { env } from "../config/env.js";
import { getDb } from "./database.js";
import { recoverDeletionOperations, type DeletionArtifactPlan } from "./schema.js";

export const OWNER_ADMIN_EMAIL = env.OWNER_EMAIL ? normalizeEmail(env.OWNER_EMAIL) : null;

const instructionColumns = `
  i.id,
  i.part_number as partNumber,
  i.part_number as assemblyNumber,
  i.title,
  i.job_type as jobType,
  i.work_order_pattern as workOrderPattern,
  i.description,
  i.source_provider as sourceProvider,
  i.source_doc_id as sourceDocumentId,
  i.source_doc_url as sourceDocumentUrl,
  i.current_revision as formalRevision,
  i.current_publication_id as currentPublicationId,
  i.last_published_at as lastPublishedAt,
  i.published_pdf_url as publishedPdfUrl,
  i.requires_ipqc as requiresIpqc,
  CASE WHEN i.archived_at IS NOT NULL THEN 'archived'
       WHEN i.current_publication_id IS NULL THEN 'never_published'
       ELSE 'published' END as status,
  i.created_at as createdAt,
  i.updated_at as updatedAt,
  i.archived_at as archivedAt,
  i.archived_by_user_id as archivedByUserId,
  i.archived_by_snapshot as archivedBy
`;

const publicationColumns = `
  id,
  instruction_id as instructionId,
  formal_revision as formalRevision,
  snapshot_path as snapshotPath,
  snapshot_filename as snapshotFilename,
  publish_notes as publishNotes,
  published_by as publishedBy,
  published_at as publishedAt,
  source_document_id as sourceDocumentId,
  is_current as isCurrent
`;

const workOrderColumns = `
  id,
  work_order_number as workOrderNumber,
  part_number as partNumber,
  quantity,
  due_date as dueDate,
  instruction_id as instructionId
`;

const userColumns = `
  id,
  display_name as displayName,
  disambiguation_label as disambiguationLabel,
  email,
  normalized_email as normalizedEmail,
  google_subject_id as googleSubjectId,
  role,
  account_type as accountType,
  owner,
  active,
  must_change_pin as mustChangePin,
  failed_login_count as failedLoginCount,
  locked_until as lockedUntil,
  created_at as createdAt,
  updated_at as updatedAt,
  last_login_at as lastLoginAt,
  (
    SELECT coalesce(json_group_array(json_object(
      'id', team_list.id,
      'name', team_list.name,
      'normalizedName', team_list.normalizedName,
      'jobType', team_list.jobType,
      'active', json(team_list.active),
      'createdAt', team_list.createdAt,
      'updatedAt', team_list.updatedAt
    )), '[]')
    FROM (
      SELECT t.id, t.name, t.normalized_name as normalizedName, t.name as jobType, t.active,
             t.created_at as createdAt, t.updated_at as updatedAt
      FROM user_teams ut
      JOIN teams t ON t.id = ut.team_id
      WHERE ut.user_id = users.id
      ORDER BY t.name
    ) team_list
  ) as teamsJson
`;

function withPublicationUrl(row: Publication & { isCurrent: number | boolean } | undefined): Publication | undefined {
  if (!row) return undefined;
  return {
    ...row,
    isCurrent: Boolean(row.isCurrent),
    snapshotUrl: `/api/instructions/${row.instructionId}/pdf`
  };
}

function withVersionUrls(version: DocumentVersion): DocumentVersion {
  return {
    ...version,
    artifactUrl: `/api/instructions/${version.instructionId}/versions/${version.id}/pdf`,
    downloadUrl: `/api/instructions/${version.instructionId}/versions/${version.id}/pdf?download=1`
  };
}

function isInsideDataDir(filePath: string) {
  const relative = path.relative(path.resolve(env.dataDir), path.resolve(filePath));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function quoteIdentifier(identifier: string) {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function tableHasColumn(db: ReturnType<typeof getDb>, table: string, column: string) {
  return db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().some((row) => (row as { name: string }).name === column);
}

function deleteFromTableIfColumnExists(db: ReturnType<typeof getDb>, table: string, column: string, value: string) {
  if (!tableHasColumn(db, table, column)) return;
  db.prepare(`DELETE FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(column)} = ?`).run(value);
}

function clearRemainingUserReferences(db: ReturnType<typeof getDb>, userId: string) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>;
  for (const { name } of tables) {
    const references = db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(name)})`).all() as Array<{ table: string; from: string }>;
    const userReferences = references.filter((reference) => reference.table === "users");
    if (userReferences.length === 0) continue;
    const columns = new Map(
      (db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all() as Array<{ name: string; notnull: number }>).map((column) => [
        column.name,
        Boolean(column.notnull)
      ])
    );
    for (const reference of userReferences) {
      if (!columns.has(reference.from)) continue;
      const tableName = quoteIdentifier(name);
      const columnName = quoteIdentifier(reference.from);
      if (columns.get(reference.from)) {
        db.prepare(`DELETE FROM ${tableName} WHERE ${columnName} = ?`).run(userId);
      } else {
        db.prepare(`UPDATE ${tableName} SET ${columnName} = NULL WHERE ${columnName} = ?`).run(userId);
      }
    }
  }
}

function isSafeStoredPdfPath(filePath: string) {
  const resolved = path.resolve(filePath);
  const dataRelative = path.relative(path.resolve(env.dataDir), resolved);
  const relative = path.relative(path.resolve(env.publishedDir), resolved);
  return Boolean(dataRelative) && !dataRelative.startsWith("..") && !path.isAbsolute(dataRelative)
    && Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function storedArtifactChecksum(filePath: string) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function assemblyNumberConflict(instruction: Instruction) {
  if (instruction.archivedAt) {
    return Object.assign(new Error("This Assembly Number Belongs To An Archived Work Instruction And Cannot Be Reused."), {
      status: 409,
      code: "ASSEMBLY_NUMBER_ARCHIVED",
      assemblyNumber: instruction.assemblyNumber,
      instructionId: instruction.id
    });
  }
  return Object.assign(new Error("A Work Instruction Already Exists For This Assembly Number."), {
    status: 409,
    code: "ASSEMBLY_NUMBER_RESERVED",
    assemblyNumber: instruction.assemblyNumber,
    instructionId: instruction.id
  });
}

export function normalizeAssemblyNumber(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

export function normalizeWorkOrderNumber(value: string) {
  return value.trim().replace(/\s+/g, " ").toUpperCase();
}

function containsLikePattern(value: string) {
  return `%${value.replace(/[\\%_]/g, "\\$&")}%`;
}

type UserRow = Omit<UserAccount, "active" | "mustChangePin" | "owner" | "teams"> & { active: number; mustChangePin: number; owner: number; teamsJson: string };
type InstructionRow = Omit<Instruction, "requiresIpqc"> & { requiresIpqc: number };
type ArchivedInstructionRow = Omit<ArchivedInstructionSummary, "hasHistoricalRecords" | "requiresIpqc"> & { hasHistoricalRecords: number; requiresIpqc: number };

function mapInstruction<T extends { requiresIpqc: number }>(row: T | undefined) {
  return row ? { ...row, requiresIpqc: Boolean(row.requiresIpqc) } : undefined;
}

function mapUser(row: UserRow | undefined): UserAccount | undefined {
  if (!row) return undefined;
  const { teamsJson, ...user } = row;
  return { ...user, active: Boolean(row.active), mustChangePin: Boolean(row.mustChangePin), owner: Boolean(row.owner), teams: parseTeams(teamsJson) };
}

type JobSessionRow = Omit<JobSession, "totalElapsedSeconds" | "activeViewingSeconds"> & {
  totalElapsedSeconds: number;
  activeViewingSeconds: number;
};

type ProductionJobRow = Omit<ProductionJob, "reworkCount" | "statusLabel" | "teams" | "qcTiming" | "requiresIpqc"> & {
  reworkCount: number;
  requiresIpqc: number;
  teamsJson?: string;
  ipqcCompletedSeconds?: number;
  finalQcCompletedSeconds?: number;
  activeQcReviewType?: "IPQC" | "QC" | null;
  activeQcStartedAt?: string | null;
  qcDocumentVersion?: string | null;
  qcDocumentVersionId?: string | null;
  qcDocumentUrl?: string | null;
};
type QcJobRow = ProductionJobRow & {
  qcDocumentId: string | null;
  qcDocumentTitle: string | null;
  qcDocumentReviewType: "IPQC" | "QC" | null;
  qcDocumentSourceType: SourceProvider | null;
  qcDocumentCurrentVersion: string | null;
  qcDocumentCurrentVersionId: string | null;
  qcDocumentUpdatedAt: string | null;
  qcDocumentPublishedPdfUrl: string | null;
  qcDocumentSourceDocumentUrl: string | null;
};

function mapJob(row: JobSessionRow): JobSession {
  return row;
}

function mapProductionJob(row: ProductionJobRow | undefined): ProductionJob | undefined {
  if (!row) return undefined;
  const { teamsJson, ipqcCompletedSeconds, finalQcCompletedSeconds, activeQcReviewType, activeQcStartedAt, requiresIpqc, ...job } = row;
  const accumulatedExecutionSeconds = Number(row.accumulatedExecutionSeconds);
  const normalizedQcSeconds = (value: unknown) => {
    const seconds = Number(value);
    return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  };
  return {
    ...job,
    requiresIpqc: Boolean(requiresIpqc),
    teams: parseTeams(teamsJson),
    accumulatedExecutionSeconds: Number.isFinite(accumulatedExecutionSeconds) && accumulatedExecutionSeconds > 0
      ? Math.floor(accumulatedExecutionSeconds)
      : 0,
    activeExecutionStartedAt: typeof row.activeExecutionStartedAt === "string" && row.activeExecutionStartedAt.trim()
      ? row.activeExecutionStartedAt
      : null,
    qcTiming: {
      ipqcCompletedSeconds: normalizedQcSeconds(ipqcCompletedSeconds),
      finalQcCompletedSeconds: normalizedQcSeconds(finalQcCompletedSeconds),
      activeReviewType: activeQcReviewType === "IPQC" || activeQcReviewType === "QC" ? activeQcReviewType : null,
      activeStartedAt: typeof activeQcStartedAt === "string" && activeQcStartedAt.trim() ? activeQcStartedAt : null
    },
    statusLabel: row.status === "AVAILABLE" || row.status === "ASSIGNED"
      ? "Picked"
      : row.status === "QC_FAILED"
        ? "Returned to Production"
        : row.status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase())
  };
}

function parseTeams(value: string | null | undefined): Team[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as Array<Omit<Team, "active"> & { active: boolean | number }>;
    return Array.isArray(parsed) ? parsed.map((team) => ({ ...team, active: Boolean(team.active) })) : [];
  } catch {
    return [];
  }
}

function normalizeTeamName(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function qcReviewTypeFor(row: Pick<ProductionJob, "submittedReviewType" | "requiresIpqc"> | ProductionJobRow): QcJob["reviewType"] {
  if (row.submittedReviewType === "QC" || row.submittedReviewType === "IPQC") return row.submittedReviewType;
  return row.requiresIpqc ? "IPQC" : "QC";
}

function qcStatusLabelFor(row: ProductionJobRow): string {
  if (row.status === "AWAITING_QC" && row.qcStartedAt) return qcReviewTypeFor(row) === "IPQC" ? "IPQC In Progress" : "QC In Progress";
  if (row.status === "AWAITING_QC") return qcReviewTypeFor(row) === "IPQC" ? "Submitted for IPQC" : "Submitted for QC";
  if (row.qcResult === "fail") return qcReviewTypeFor(row) === "IPQC" ? "IPQC Returned" : "QC Returned";
  if (row.qcResult === "pass") return qcReviewTypeFor(row) === "IPQC" ? "IPQC Passed" : "QC Passed";
  return row.status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function qcDocumentFor(row: QcJobRow): QcDocumentLink | null {
  const documentUrl = row.qcDocumentUrl ?? row.qcDocumentPublishedPdfUrl;
  if (!documentUrl) return null;
  return {
    id: row.qcDocumentId ?? `${row.instructionId}-${qcReviewTypeFor(row)}`,
    instructionId: row.instructionId,
    assemblyNumber: row.assemblyNumber,
    assemblyName: row.instructionName,
    requiresIpqc: Boolean(row.requiresIpqc),
    title: row.qcDocumentTitle ?? `${row.instructionName} QC Instructions`,
    reviewType: "QC",
    sourceType: row.qcDocumentSourceType ?? "pdf",
    currentVersion: row.qcDocumentVersion ?? row.qcDocumentCurrentVersion ?? "",
    currentVersionId: row.qcDocumentVersionId ?? row.qcDocumentCurrentVersionId ?? null,
    updatedAt: row.qcDocumentUpdatedAt,
    documentUrl,
    sourceDocumentUrl: row.qcDocumentSourceDocumentUrl
  };
}

function mapQcJob(row: QcJobRow): QcJob {
  const base = mapProductionJob(row)!;
  return {
    ...base,
    reviewType: qcReviewTypeFor(row),
    qcStatusLabel: qcStatusLabelFor(row),
    productionTechnicianName: row.startedByTechnicianName ?? row.assignedTechnicianName,
    qcReviewerId: row.qcReviewerId ?? null,
    qcReviewerName: row.qcReviewerName ?? null,
    qcDocument: qcDocumentFor(row)
  };
}

type QcDocumentVersionRow = Omit<QcDocumentVersion, "isCurrent" | "artifactUrl" | "downloadUrl"> & {
  qcDocumentId: string;
  sizeBytes: number;
  isCurrent: number;
};

function qcDocumentVersionUrl(documentId: string, versionId: string) {
  return `/api/qc/documents/${documentId}/versions/${versionId}/pdf`;
}

function mapQcDocumentVersion(row: QcDocumentVersionRow | undefined): QcDocumentVersion | undefined {
  if (!row) return undefined;
  const artifactUrl = qcDocumentVersionUrl(row.qcDocumentId, row.id);
  return {
    ...row,
    isCurrent: Boolean(row.isCurrent),
    artifactUrl,
    downloadUrl: `${artifactUrl}?download=1`
  };
}

function secondsBetween(start: string, end: string) {
  return Math.max(0, Math.floor((new Date(end).getTime() - new Date(start).getTime()) / 1000));
}

function average(values: number[]) {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

const minimumValidSessionSeconds = 5;
const maximumValidSessionSeconds = 8 * 60 * 60;

function dateRange(range: { from?: string; to?: string; days?: number }, retentionDays?: number) {
  const to = range.to ? new Date(range.to) : new Date();
  const requestedFrom = range.from ? new Date(range.from) : new Date(to.getTime() - (range.days ?? 30) * 24 * 60 * 60 * 1000);
  const cutoff = retentionDays ? new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000) : null;
  const from = cutoff && requestedFrom < cutoff ? cutoff : requestedFrom;
  return { from: from.toISOString(), to: to.toISOString() };
}

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

export function isOwnerEmail(value: string | null | undefined) {
  return Boolean(value && OWNER_ADMIN_EMAIL && normalizeEmail(value) === OWNER_ADMIN_EMAIL);
}

export class UserRepository {
  private db = getDb();

  listUsers(): UserAccount[] {
    return this.db.prepare(`SELECT ${userColumns} FROM users ORDER BY role, display_name`).all().map((row) => mapUser(row as UserRow)!) as UserAccount[];
  }

  listTeams(): Team[] {
    return this.db
      .prepare("SELECT id, name, normalized_name as normalizedName, name as jobType, active, created_at as createdAt, updated_at as updatedAt FROM teams WHERE active = 1 ORDER BY name")
      .all()
      .map((row) => ({ ...(row as Omit<Team, "active"> & { active: number }), active: Boolean((row as { active: number }).active) }));
  }

  createTeam(name: string): Team {
    const displayName = name.trim().replace(/\s+/g, " ");
    const normalizedName = normalizeTeamName(displayName);
    if (!displayName) throw Object.assign(new Error("Team name is required."), { status: 400, code: "TEAM_NAME_REQUIRED" });
    try {
      const id = crypto.randomUUID();
      this.db.prepare("INSERT INTO teams (id, name, normalized_name) VALUES (?, ?, ?)").run(id, displayName, normalizedName);
      return this.listTeams().find((team) => team.id === id)!;
    } catch (error) {
      if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
        throw Object.assign(new Error("A team with this name already exists."), { status: 409, code: "TEAM_NAME_CONFLICT" });
      }
      throw error;
    }
  }

  updateTeam(id: string, input: { name: string }): Team | undefined {
    const current = this.listTeams().find((team) => team.id === id);
    if (!current) return undefined;
    const name = input.name.trim().replace(/\s+/g, " ");
    if (!name) throw Object.assign(new Error("Team name is required."), { status: 400, code: "TEAM_NAME_REQUIRED" });
    try {
      const tx = this.db.transaction(() => {
        this.db.prepare(
          "UPDATE teams SET name = ?, normalized_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND active = 1"
        ).run(name, normalizeTeamName(name), id);
        this.db.prepare(
          "UPDATE instructions SET job_type = ?, updated_at = CURRENT_TIMESTAMP WHERE lower(trim(job_type)) = ?"
        ).run(name, current.normalizedName);
      });
      tx.immediate();
    } catch (error) {
      if ((error as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE") {
        throw Object.assign(new Error("A team with this name already exists."), { status: 409, code: "TEAM_NAME_CONFLICT" });
      }
      throw error;
    }
    return this.listTeams().find((team) => team.id === id);
  }

  deleteTeam(id: string): Team | undefined {
    const current = this.listTeams().find((team) => team.id === id);
    if (!current) return undefined;
    const tx = this.db.transaction(() => {
      const activeReference = this.db.prepare(
        `SELECT 1
         FROM production_job_teams link
         JOIN production_jobs job ON job.id = link.production_job_id
         WHERE link.team_id = ? AND job.status <> 'COMPLETE'
         LIMIT 1`
      ).get(id);
      if (activeReference) {
        throw Object.assign(new Error("This team is assigned to active production jobs and cannot be deleted until those assignments are changed."), {
          status: 409,
          code: "TEAM_HAS_ACTIVE_JOBS"
        });
      }
      this.db.prepare("DELETE FROM user_teams WHERE team_id = ?").run(id);
      this.db.prepare(
        "UPDATE instructions SET job_type = 'General', updated_at = CURRENT_TIMESTAMP WHERE lower(trim(job_type)) = ?"
      ).run(current.normalizedName);
      this.db.prepare(
        "UPDATE teams SET active = 0, normalized_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
      ).run(`deleted:${id}`, id);
    });
    tx.immediate();
    return { ...current, active: false };
  }

  setUserTeams(userId: string, teamIds: string[]): UserAccount | undefined {
    if (!this.getUser(userId)) return undefined;
    const uniqueIds = [...new Set(teamIds)];
    const tx = this.db.transaction(() => {
      if (uniqueIds.length > 0) {
        const placeholders = uniqueIds.map(() => "?").join(", ");
        const selectedTeams = this.db.prepare(`SELECT id FROM teams WHERE active = 1 AND id IN (${placeholders})`).all(...uniqueIds) as Array<{ id: string }>;
        if (selectedTeams.length !== uniqueIds.length) throw Object.assign(new Error("One or more selected teams are unavailable."), { status: 400, code: "TEAM_NOT_AVAILABLE" });
      }
      this.db.prepare("DELETE FROM user_teams WHERE user_id = ?").run(userId);
      const insert = this.db.prepare("INSERT INTO user_teams (user_id, team_id) VALUES (?, ?)");
      for (const teamId of uniqueIds) insert.run(userId, teamId);
      this.db.prepare("UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(userId);
    });
    tx.immediate();
    return this.getUser(userId);
  }

  listActivePinUsersForLogin(role: "technician" | "qc" = "technician"): Array<{ id: string; displayLabel: string; displayName: string; email: string; role: "technician" | "qc"; isActive: boolean; disambiguationLabel: string | null }> {
    return this.db
      .prepare(
        `SELECT id, display_name as displayName, email, disambiguation_label as disambiguationLabel
         FROM users
         WHERE account_type = 'technician_pin' AND role = ? AND active = 1
         ORDER BY display_name, disambiguation_label`
      )
      .all(role)
      .map((row) => {
        const item = row as { id: string; displayName: string; email: string | null; disambiguationLabel: string | null };
        return {
          id: item.id,
          displayLabel: item.disambiguationLabel ? `${item.displayName} (${item.disambiguationLabel})` : item.displayName,
          displayName: item.displayName,
          email: item.email ?? "",
          role,
          isActive: true,
          disambiguationLabel: item.disambiguationLabel
        };
      });
  }

  listActiveTechniciansForLogin() {
    return this.listActivePinUsersForLogin("technician");
  }

  listActiveAcknowledgementTechnicians(): Array<{ id: string; displayLabel: string; displayName: string; email: string; role: "technician" | "core_technician"; isActive: boolean; disambiguationLabel: string | null }> {
    return this.db
      .prepare(
        `SELECT id, display_name as displayName, email, role, disambiguation_label as disambiguationLabel
         FROM users
         WHERE role IN ('technician', 'core_technician') AND active = 1
         ORDER BY display_name, disambiguation_label`
      )
      .all()
      .map((row) => {
        const item = row as { id: string; displayName: string; email: string | null; role: "technician" | "core_technician"; disambiguationLabel: string | null };
        return {
          id: item.id,
          displayLabel: item.disambiguationLabel ? `${item.displayName} (${item.disambiguationLabel})` : item.displayName,
          displayName: item.displayName,
          email: item.email ?? "",
          role: item.role,
          isActive: true,
          disambiguationLabel: item.disambiguationLabel
        };
      });
  }

  getUser(id: string) {
    return mapUser(this.db.prepare(`SELECT ${userColumns} FROM users WHERE id = ?`).get(id) as UserRow | undefined);
  }

  findByNormalizedEmail(email: string) {
    return this.findAllByNormalizedEmail(email)[0];
  }

  findAllByNormalizedEmail(email: string) {
    return this.db.prepare(`SELECT ${userColumns} FROM users WHERE normalized_email = ? ORDER BY
      CASE role WHEN 'administrator' THEN 60 WHEN 'engineer' THEN 50 WHEN 'production_manager' THEN 40 WHEN 'qc' THEN 30 WHEN 'core_technician' THEN 20 ELSE 10 END DESC,
      display_name`).all(normalizeEmail(email)).map((row) => mapUser(row as UserRow)!) as UserAccount[];
  }

  findByNormalizedEmailAndRole(email: string, role: Role) {
    return mapUser(this.db.prepare(`SELECT ${userColumns} FROM users WHERE normalized_email = ? AND role = ?`).get(normalizeEmail(email), role) as UserRow | undefined);
  }

  selectVerifiedIdentityAccount(email: string, userId: string) {
    const selected = this.getUser(userId);
    if (!selected || !selected.active || selected.normalizedEmail !== normalizeEmail(email)) {
      throw Object.assign(new Error("That account is not associated with your verified email."), { status: 403, code: "ACCOUNT_IDENTITY_MISMATCH" });
    }
    return selected;
  }

  findByGoogleSubject(subject: string) {
    return mapUser(this.db.prepare(`SELECT ${userColumns} FROM users WHERE google_subject_id = ? ORDER BY
      CASE role WHEN 'administrator' THEN 60 WHEN 'engineer' THEN 50 WHEN 'production_manager' THEN 40 WHEN 'qc' THEN 30 WHEN 'core_technician' THEN 20 ELSE 10 END DESC LIMIT 1`).get(subject) as UserRow | undefined);
  }

  private userReferenceCount(userId: string) {
    const audit = this.db
      .prepare("SELECT COUNT(*) as count FROM audit_events WHERE actor_user_id = ? OR target_user_id = ?")
      .get(userId, userId) as { count: number };
    const sessions = this.db
      .prepare("SELECT COUNT(*) as count FROM technician_view_sessions WHERE user_id = ?")
      .get(userId) as { count: number };
    const timings = this.db
      .prepare("SELECT COUNT(*) as count FROM technician_page_timings WHERE user_id = ?")
      .get(userId) as { count: number };
    return audit.count + sessions.count + timings.count;
  }

  private mergeGoogleUsers(primary: UserAccount, duplicate: UserAccount, identity: { displayName: string; email: string; googleSubjectId?: string | null }) {
    if (primary.id === duplicate.id) return primary;
    this.db.prepare("UPDATE audit_events SET actor_user_id = ? WHERE actor_user_id = ?").run(primary.id, duplicate.id);
    this.db.prepare("UPDATE audit_events SET target_user_id = ? WHERE target_user_id = ?").run(primary.id, duplicate.id);
    this.db.prepare("UPDATE technician_view_sessions SET user_id = ? WHERE user_id = ?").run(primary.id, duplicate.id);
    this.db.prepare("UPDATE technician_page_timings SET user_id = ? WHERE user_id = ?").run(primary.id, duplicate.id);
    this.db
      .prepare(
        `UPDATE users
         SET active = 0, email = NULL, normalized_email = NULL, google_subject_id = NULL,
             display_name = display_name || ' (merged)', updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(duplicate.id);
    this.db
      .prepare(
        `UPDATE users
         SET display_name = ?, email = ?, normalized_email = ?, google_subject_id = coalesce(?, google_subject_id),
             role = CASE WHEN role = 'administrator' OR ? = 'administrator' OR ? = 1 THEN 'administrator' ELSE role END,
             account_type = CASE WHEN ? = 1 THEN 'google_oauth' ELSE account_type END,
             owner = CASE WHEN owner = 1 OR ? = 1 THEN 1 ELSE 0 END,
             active = CASE WHEN active = 1 OR ? = 1 THEN 1 ELSE 0 END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(
        identity.displayName,
        identity.email,
        normalizeEmail(identity.email),
        identity.googleSubjectId ?? null,
        duplicate.role,
        duplicate.owner || isOwnerEmail(identity.email) ? 1 : 0,
        isOwnerEmail(identity.email) ? 1 : 0,
        duplicate.owner || isOwnerEmail(identity.email) ? 1 : 0,
        duplicate.active ? 1 : 0,
        primary.id
      );
    this.audit({ actorUserId: primary.id, targetUserId: duplicate.id, eventType: "google_identity_merged" });
    return this.getUser(primary.id)!;
  }

  createTechnician(input: { displayName: string; email?: string; disambiguationLabel?: string | null; pinHash: string; mustChangePin: boolean; role?: "technician" | "core_technician" | "qc" }) {
    const id = crypto.randomUUID();
    const normalizedEmail = input.email ? normalizeEmail(input.email) : null;
    const role = input.role ?? "technician";
    if (normalizedEmail && this.findByNormalizedEmailAndRole(normalizedEmail, role)) {
      throw Object.assign(new Error("A user with this email and role already exists."), { status: 409, code: "USER_EMAIL_ROLE_CONFLICT" });
    }
    this.db
      .prepare(
        `INSERT INTO users
          (id, display_name, disambiguation_label, email, normalized_email, role, account_type, pin_hash, must_change_pin)
         VALUES (?, ?, ?, ?, ?, ?, 'technician_pin', ?, ?)`
      )
      .run(id, input.displayName.trim(), input.disambiguationLabel?.trim() || null, normalizedEmail, normalizedEmail, role, input.pinHash, input.mustChangePin ? 1 : 0);
    return this.getUser(id)!;
  }

  createGoogleAccount(input: { displayName: string; email: string; role: Role; googleSubjectId?: string | null; active?: boolean }) {
    const id = crypto.randomUUID();
    const normalizedEmail = normalizeEmail(input.email);
    const isProtectedOwnerAccount = isOwnerEmail(normalizedEmail) && input.role === "administrator";
    if (this.findByNormalizedEmailAndRole(normalizedEmail, input.role)) {
      throw Object.assign(new Error("A user with this email and role already exists."), { status: 409, code: "USER_EMAIL_ROLE_CONFLICT" });
    }
    this.db
      .prepare(
        `INSERT INTO users
          (id, display_name, email, normalized_email, google_subject_id, role, account_type, owner, active)
         VALUES (?, ?, ?, ?, ?, ?, 'google_oauth', ?, ?)`
      )
      .run(
        id,
        input.displayName.trim(),
        input.email.trim(),
        normalizedEmail,
        input.googleSubjectId ?? null,
        input.role,
        isProtectedOwnerAccount ? 1 : 0,
        input.active === false && !isProtectedOwnerAccount ? 0 : 1
      );
    return this.getUser(id)!;
  }

  upsertInitialAdmin(input: { displayName: string; email: string; googleSubjectId?: string | null }) {
    const existing = input.googleSubjectId ? this.findByGoogleSubject(input.googleSubjectId) : this.findByNormalizedEmail(input.email);
    if (existing) {
      this.db
        .prepare(
          `UPDATE users
           SET display_name = ?, email = ?, normalized_email = ?, google_subject_id = coalesce(?, google_subject_id),
               role = 'administrator', account_type = 'google_oauth', active = 1, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(input.displayName, input.email, normalizeEmail(input.email), input.googleSubjectId ?? null, existing.id);
      return this.getUser(existing.id)!;
    }
    return this.createGoogleAccount({ displayName: input.displayName, email: input.email, googleSubjectId: input.googleSubjectId, role: "administrator" });
  }

  approveEngineer(email: string) {
    const existing = this.findByNormalizedEmail(email);
    if (existing) {
      this.db.prepare("UPDATE users SET role = 'engineer', account_type = 'google_oauth', active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(existing.id);
      return this.getUser(existing.id)!;
    }
    return this.createGoogleAccount({ displayName: normalizeEmail(email), email, role: "engineer" });
  }

  approveGoogleAccount(email: string, role: Exclude<Role, "administrator">, displayName?: string) {
    const normalized = normalizeEmail(email);
    const assignedRole = role;
    const existing = this.findByNormalizedEmailAndRole(normalized, assignedRole);
    if (existing) {
      this.db
        .prepare(
          `UPDATE users
           SET role = ?, account_type = 'google_oauth', active = 1,
               must_change_pin = 0, pin_hash = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(assignedRole, existing.id);
      return this.getUser(existing.id)!;
    }
    return this.createGoogleAccount({ displayName: displayName?.trim() || normalized, email: normalized, role: assignedRole });
  }

  updateGoogleIdentity(id: string, input: { displayName: string; email: string; googleSubjectId?: string | null }) {
    this.db
      .prepare(
        `UPDATE users
         SET display_name = ?, email = ?, normalized_email = ?, google_subject_id = coalesce(?, google_subject_id),
             last_login_at = CURRENT_TIMESTAMP, failed_login_count = 0, locked_until = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(input.displayName, input.email, normalizeEmail(input.email), input.googleSubjectId ?? null, id);
    return this.getUser(id)!;
  }

  setTechnicianPin(id: string, pinHash: string, mustChangePin: boolean) {
    this.db
      .prepare(
        `UPDATE users
         SET pin_hash = ?, must_change_pin = ?, failed_login_count = 0, locked_until = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND account_type = 'technician_pin'`
      )
      .run(pinHash, mustChangePin ? 1 : 0, id);
    return this.getUser(id);
  }

  markTechnicianPinChangeRequired(id: string) {
    this.db
      .prepare(
        `UPDATE users
         SET must_change_pin = 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND account_type = 'technician_pin'`
      )
      .run(id);
    return this.getUser(id);
  }

  getPinHash(id: string): string | null {
    const row = this.db.prepare("SELECT pin_hash as pinHash FROM users WHERE id = ?").get(id) as { pinHash: string | null } | undefined;
    return row?.pinHash ?? null;
  }

  recordLoginSuccess(id: string) {
    this.db.prepare("UPDATE users SET last_login_at = CURRENT_TIMESTAMP, failed_login_count = 0, locked_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
    return this.getUser(id)!;
  }

  recordLoginFailure(id: string) {
    const user = this.getUser(id);
    if (!user) return;
    const failed = user.failedLoginCount + 1;
    const lockedUntil = failed >= 5 ? new Date(Date.now() + 5 * 60_000).toISOString() : null;
    this.db.prepare("UPDATE users SET failed_login_count = ?, locked_until = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(failed, lockedUntil, id);
  }

  updateUser(id: string, input: { displayName?: string; email?: string; disambiguationLabel?: string | null; active?: boolean; role?: Role }) {
    const existing = this.getUser(id);
    if (!existing) return undefined;
    const normalizedEmail = input.email !== undefined ? normalizeEmail(input.email) : existing.normalizedEmail;
    if (existing.owner && (input.active === false || (input.role !== undefined && input.role !== "administrator") || (normalizedEmail !== existing.normalizedEmail))) {
      throw Object.assign(new Error("OWNER_ACCOUNT_PROTECTED"), { status: 409, code: "OWNER_ACCOUNT_PROTECTED" });
    }
    const nextRole = input.role ?? existing.role;
    const duplicate = normalizedEmail ? this.findByNormalizedEmailAndRole(normalizedEmail, nextRole) : undefined;
    if (duplicate && duplicate.id !== existing.id) {
      throw Object.assign(new Error("A user with this email already exists."), { status: 409, code: "USER_EMAIL_CONFLICT" });
    }
    this.db
      .prepare(
        `UPDATE users
         SET display_name = ?, email = ?, normalized_email = ?, disambiguation_label = ?, active = ?, role = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(
        input.displayName?.trim() || existing.displayName,
        input.email !== undefined ? normalizedEmail : existing.email,
        normalizedEmail,
        input.disambiguationLabel !== undefined ? input.disambiguationLabel?.trim() || null : existing.disambiguationLabel,
        input.active !== undefined ? (input.active ? 1 : 0) : existing.active ? 1 : 0,
        input.role ?? existing.role,
        id
      );
    return this.getUser(id);
  }

  deleteUser(id: string, actorUserId?: string | null, sourceIp?: string | null) {
    const existing = this.getUser(id);
    if (!existing) return undefined;
    if (existing.owner) throw Object.assign(new Error("OWNER_ACCOUNT_PROTECTED"), { status: 409, code: "OWNER_ACCOUNT_PROTECTED" });
    if (actorUserId && actorUserId === existing.id) throw Object.assign(new Error("You cannot delete your own account from this screen."), { status: 409, code: "SELF_DELETE_NOT_SUPPORTED" });
    if (existing.role === "administrator" && existing.active && this.activeAdminCount(existing.id) === 0) {
      throw Object.assign(new Error("Cannot delete the final active administrator."), { status: 409, code: "FINAL_ADMIN_PROTECTED" });
    }

    const signedArtifacts = this.db
      .prepare("SELECT signed_artifact_path as signedArtifactPath FROM acknowledgement_signatures WHERE technician_user_id = ? AND signed_artifact_path <> ''")
      .all(existing.id) as Array<{ signedArtifactPath: string }>;
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM app_sessions WHERE session_json LIKE ?").run(`%${existing.id}%`);
      this.db.prepare("DELETE FROM google_oauth_tokens WHERE user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM acknowledgement_signatures WHERE technician_user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM technician_acknowledgements WHERE technician_user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM job_timing_intervals WHERE user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM job_timing_updates WHERE job_session_id IN (SELECT id FROM job_sessions WHERE user_id = ?)").run(existing.id);
      this.db.prepare("DELETE FROM job_page_timings WHERE job_session_id IN (SELECT id FROM job_sessions WHERE user_id = ?)").run(existing.id);
      deleteFromTableIfColumnExists(this.db, "job_page_timings", "user_id", existing.id);
      this.db.prepare("DELETE FROM job_sessions WHERE user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM technician_page_timings WHERE user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM technician_view_sessions WHERE user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM production_job_timing_intervals WHERE technician_user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM qc_timing_intervals WHERE qc_user_id = ?").run(existing.id);
      this.db.prepare("UPDATE instructions SET archived_by_user_id = NULL, archived_by_snapshot = 'Deleted user' WHERE archived_by_user_id = ?").run(existing.id);
      this.db.prepare("UPDATE document_versions SET published_by_user_id = NULL, published_by_snapshot = 'Deleted user' WHERE published_by_user_id = ? OR published_by_snapshot IN (?, ?)").run(existing.id, existing.displayName, existing.email ?? "");
      this.db.prepare("UPDATE acknowledgement_document_versions SET published_by_user_id = NULL, published_by_snapshot = 'Deleted user' WHERE published_by_user_id = ? OR published_by_snapshot IN (?, ?)").run(existing.id, existing.displayName, existing.email ?? "");
      this.db.prepare("DELETE FROM acknowledgement_signatures_v2 WHERE assignment_id IN (SELECT id FROM acknowledgement_assignments_v2 WHERE technician_user_id = ?)").run(existing.id);
      this.db.prepare("DELETE FROM acknowledgement_assignments_v2 WHERE technician_user_id = ?").run(existing.id);
      this.db.prepare("UPDATE acknowledgement_assignments_v2 SET assigned_by_user_id = NULL WHERE assigned_by_user_id = ?").run(existing.id);
      this.db.prepare("UPDATE acknowledgement_documents_v2 SET uploaded_by_user_id = NULL, uploaded_by_snapshot = 'Deleted user' WHERE uploaded_by_user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM acknowledgement_assignments WHERE technician_user_id = ?").run(existing.id);
      this.db.prepare("UPDATE publications SET published_by = 'Deleted user' WHERE published_by IN (?, ?)").run(existing.displayName, existing.email ?? "");
      this.db
        .prepare(
          `UPDATE production_jobs
           SET assigned_technician_id = CASE WHEN assigned_technician_id = ? THEN NULL ELSE assigned_technician_id END,
               started_by_technician_id = CASE WHEN started_by_technician_id = ? THEN NULL ELSE started_by_technician_id END,
               qc_reviewer_id = CASE WHEN qc_reviewer_id = ? THEN NULL ELSE qc_reviewer_id END,
               created_by_user_id = CASE WHEN created_by_user_id = ? THEN NULL ELSE created_by_user_id END,
               assigned_by_user_id = CASE WHEN assigned_by_user_id = ? THEN NULL ELSE assigned_by_user_id END
           WHERE assigned_technician_id = ?
              OR started_by_technician_id = ?
              OR qc_reviewer_id = ?
              OR created_by_user_id = ?
              OR assigned_by_user_id = ?`
        )
        .run(existing.id, existing.id, existing.id, existing.id, existing.id, existing.id, existing.id, existing.id, existing.id, existing.id);
      this.db.prepare("UPDATE production_messages SET created_by_user_id = NULL WHERE created_by_user_id = ?").run(existing.id);
      this.db
        .prepare(
          `UPDATE qc_documents
           SET created_by_user_id = CASE WHEN created_by_user_id = ? THEN NULL ELSE created_by_user_id END,
               updated_by_user_id = CASE WHEN updated_by_user_id = ? THEN NULL ELSE updated_by_user_id END,
               archived_by_user_id = CASE WHEN archived_by_user_id = ? THEN NULL ELSE archived_by_user_id END,
               archived_by_snapshot = CASE WHEN archived_by_user_id = ? THEN 'Deleted user' ELSE archived_by_snapshot END
           WHERE created_by_user_id = ?
              OR updated_by_user_id = ?
              OR archived_by_user_id = ?`
        )
        .run(existing.id, existing.id, existing.id, existing.id, existing.id, existing.id, existing.id);
      this.db.prepare("UPDATE qc_document_versions SET published_by_user_id = NULL, published_by_snapshot = 'Deleted user' WHERE published_by_user_id = ?").run(existing.id);
      this.db.prepare("DELETE FROM audit_events WHERE actor_user_id = ? OR target_user_id = ?").run(existing.id, existing.id);
      clearRemainingUserReferences(this.db, existing.id);
      this.audit({
        actorUserId: actorUserId === existing.id ? null : actorUserId ?? null,
        targetUserId: null,
        eventType: "account_deleted",
        metadata: {
          deletedRole: existing.role,
          deletedAccountType: existing.accountType
        },
        sourceIp
      });
      this.db.prepare("DELETE FROM users WHERE id = ?").run(existing.id);
    });
    try {
      tx();
    } catch (error) {
      if ((error as Error).message.includes("SQLITE_CONSTRAINT")) {
        throw Object.assign(new Error("Account deletion failed because related records could not be removed safely."), { status: 409, code: "ACCOUNT_DELETE_CONSTRAINT" });
      }
      throw error;
    }
    for (const artifact of signedArtifacts) {
      if (!artifact.signedArtifactPath || !isInsideDataDir(artifact.signedArtifactPath)) continue;
      try {
        fs.rmSync(artifact.signedArtifactPath, { force: true });
      } catch {
        // File cleanup is best-effort after the database transaction commits.
      }
    }
    return existing;
  }

  activeAdminCount(excludeUserId?: string) {
    const row = this.db
      .prepare("SELECT COUNT(*) as count FROM users WHERE role = 'administrator' AND active = 1 AND (? IS NULL OR id <> ?)")
      .get(excludeUserId ?? null, excludeUserId ?? null) as { count: number };
    return row.count;
  }

  bootstrapCompleted() {
    const row = this.db.prepare("SELECT completed_at as completedAt FROM auth_bootstrap_state WHERE id = 'initial_admin'").get() as { completedAt: string | null } | undefined;
    return Boolean(row?.completedAt);
  }

  closeBootstrap(reason: string) {
    this.db
      .prepare(
        `INSERT INTO auth_bootstrap_state (id, completed_at, reason, updated_at)
         VALUES ('initial_admin', CURRENT_TIMESTAMP, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(id) DO UPDATE SET
           completed_at = coalesce(auth_bootstrap_state.completed_at, excluded.completed_at),
           reason = coalesce(auth_bootstrap_state.reason, excluded.reason),
           updated_at = CURRENT_TIMESTAMP`
      )
      .run(reason);
  }

  initializeAdminBootstrapFromExistingGoogleAccount() {
    const owner = this.repairOwnerAdministrator();
    if (owner) this.closeBootstrap("owner_administrator");
    else if (this.activeAdminCount() > 0) this.closeBootstrap("administrator_exists");
    return owner;
  }

  repairOwnerAdministrator(input?: { displayName?: string; email?: string; googleSubjectId?: string | null; sourceIp?: string | null }) {
    if (!OWNER_ADMIN_EMAIL) return null;
    const normalized = normalizeEmail(input?.email ?? OWNER_ADMIN_EMAIL);
    const subjectUser = input?.googleSubjectId ? this.findByGoogleSubject(input.googleSubjectId) : undefined;
    const emailUser = this.findByNormalizedEmail(OWNER_ADMIN_EMAIL);
    let owner = subjectUser && isOwnerEmail(input?.email) ? subjectUser : emailUser;
    if (subjectUser && emailUser && subjectUser.id !== emailUser.id && isOwnerEmail(input?.email)) {
      const subjectRefs = this.userReferenceCount(subjectUser.id);
      const emailRefs = this.userReferenceCount(emailUser.id);
      const primary = emailRefs > subjectRefs ? emailUser : subjectUser;
      const duplicate = primary.id === subjectUser.id ? emailUser : subjectUser;
      owner = this.mergeGoogleUsers(primary, duplicate, {
        displayName: input?.displayName ?? primary.displayName,
        email: OWNER_ADMIN_EMAIL,
        googleSubjectId: input?.googleSubjectId
      });
    }
    if (!owner && normalized === OWNER_ADMIN_EMAIL && input?.googleSubjectId) {
      owner = this.createGoogleAccount({
        displayName: input.displayName ?? OWNER_ADMIN_EMAIL,
        email: OWNER_ADMIN_EMAIL,
        googleSubjectId: input.googleSubjectId,
        role: "administrator"
      });
    }
    if (!owner) return null;
    this.db
      .prepare(
        `UPDATE users
         SET display_name = ?,
             email = ?,
             normalized_email = ?,
             google_subject_id = coalesce(?, google_subject_id),
             role = 'administrator',
             account_type = 'google_oauth',
             owner = 1,
             active = 1,
             must_change_pin = 0,
             pin_hash = NULL,
             failed_login_count = 0,
             locked_until = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(input?.displayName ?? owner.displayName, OWNER_ADMIN_EMAIL, OWNER_ADMIN_EMAIL, input?.googleSubjectId ?? null, owner.id);
    const repaired = this.getUser(owner.id)!;
    if (input?.sourceIp) this.audit({ actorUserId: repaired.id, targetUserId: repaired.id, eventType: "owner_admin_repaired", sourceIp: input.sourceIp });
    return repaired;
  }

  authenticateGoogleUser(input: { displayName: string; email: string; googleSubjectId?: string | null; sourceIp?: string | null }) {
    const tx = this.db.transaction(() => {
      const normalizedEmail = normalizeEmail(input.email);
      this.repairOwnerAdministrator();
      if (isOwnerEmail(normalizedEmail)) {
        const before = input.googleSubjectId ? this.findByGoogleSubject(input.googleSubjectId) : this.findByNormalizedEmail(normalizedEmail);
        const owner = this.repairOwnerAdministrator(input)!;
        this.recordLoginSuccess(owner.id);
        this.closeBootstrap("owner_administrator");
        this.audit({
          actorUserId: owner.id,
          targetUserId: owner.id,
          eventType: "owner_google_login",
          metadata: { roleBeforeRepair: before?.role ?? null, roleAfterRepair: "administrator", duplicateIdentityChecked: true },
          sourceIp: input.sourceIp
        });
        return this.getUser(owner.id)!;
      }
      const subjectUser = input.googleSubjectId ? this.findByGoogleSubject(input.googleSubjectId) : undefined;
      const emailUser = this.findByNormalizedEmail(normalizedEmail);
      if (subjectUser?.owner) return null;
      let user = emailUser ?? subjectUser;
      if (subjectUser && emailUser && subjectUser.id !== emailUser.id && subjectUser.normalizedEmail !== normalizedEmail) {
        const subjectRefs = this.userReferenceCount(subjectUser.id);
        const emailRefs = this.userReferenceCount(emailUser.id);
        const primary = emailRefs > subjectRefs ? emailUser : subjectUser;
        const duplicate = primary.id === subjectUser.id ? emailUser : subjectUser;
        user = this.mergeGoogleUsers(primary, duplicate, input);
      }
      if (!user || !user.active) return null;
      const authenticated = this.updateGoogleIdentity(user.id, {
        displayName: input.displayName,
        email: input.email,
        googleSubjectId: input.googleSubjectId
      });
      if (authenticated.role === "administrator") this.closeBootstrap("administrator_exists");
      return authenticated;
    });
    return tx();
  }

  authenticateCloudflareUser(input: { displayName: string; email: string; administratorOverride: boolean }) {
    const tx = this.db.transaction(() => {
      const normalizedEmail = normalizeEmail(input.email);
      const accounts = this.findAllByNormalizedEmail(normalizedEmail);
      if (!accounts.length) {
        if (input.administratorOverride) {
          const administrator = this.createGoogleAccount({
            displayName: input.displayName || normalizedEmail,
            email: normalizedEmail,
            role: "administrator"
          });
          this.closeBootstrap("cloudflare_administrator");
          return administrator;
        }
        throw Object.assign(new Error("Your company identity was verified, but you do not have an MWI account. Contact an administrator."), { status: 403, code: "MWI_USER_NOT_FOUND" });
      }
      const existing = input.administratorOverride ? accounts.find((account) => account.role === "administrator") ?? accounts[0] : accounts.find((account) => account.active) ?? accounts[0];
      if (!existing.active && !input.administratorOverride) {
        throw Object.assign(new Error("Your MWI account is inactive. Contact an administrator."), { status: 403, code: "MWI_USER_INACTIVE" });
      }
      if (existing.owner && !input.administratorOverride) {
        throw Object.assign(new Error("The protected Administrator identity requires an explicit Cloudflare Administrator mapping or MWI_ADMIN_EMAILS override."), { status: 403, code: "CLOUDFLARE_ADMIN_OVERRIDE_REQUIRED" });
      }
      if (input.administratorOverride && (existing.role !== "administrator" || !existing.active)) {
        this.db
          .prepare(
            `UPDATE users
             SET role = 'administrator', account_type = 'google_oauth',
                 active = 1,
                 failed_login_count = 0, locked_until = NULL, must_change_pin = 0,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`
          )
          .run(existing.id);
        this.closeBootstrap("cloudflare_administrator");
        return this.getUser(existing.id)!;
      }
      return existing;
    });
    return tx.immediate();
  }

  audit(input: { actorUserId?: string | null; targetUserId?: string | null; eventType: string; metadata?: unknown; sourceIp?: string | null }) {
    this.db
      .prepare("INSERT INTO audit_events (id, actor_user_id, target_user_id, event_type, metadata_json, source_ip) VALUES (?, ?, ?, ?, ?, ?)")
      .run(crypto.randomUUID(), input.actorUserId ?? null, input.targetUserId ?? null, input.eventType, input.metadata ? JSON.stringify(input.metadata) : null, input.sourceIp ?? null);
  }
}

const jobColumns = `
  j.id,
  j.user_id as userId,
  u.display_name as technicianName,
  j.instruction_id as instructionId,
  i.title as instructionName,
  j.assembly_number as assemblyNumber,
  j.publication_id as publicationId,
  j.pdf_generation_id as pdfGenerationId,
  j.pdf_published_at as pdfPublishedAt,
  j.started_at as startedAt,
  j.active_started_at as activeStartedAt,
  j.accumulated_active_seconds as accumulatedActiveSeconds,
  j.paused_at as pausedAt,
  j.completed_at as completedAt,
  j.ended_at as endedAt,
  j.total_elapsed_seconds as totalElapsedSeconds,
  j.active_viewing_seconds as activeViewingSeconds,
  j.status,
  j.viewing_status as viewingStatus,
  j.abandonment_reason as abandonmentReason,
  j.last_activity_at as lastActivityAt,
  j.created_at as createdAt,
  j.updated_at as updatedAt
`;

const productionJobColumns = `
  p.id,
  p.instruction_id as instructionId,
  p.work_order_id as workOrderId,
  wo.work_order_number as workOrderNumber,
  p.publication_id as mwiPublicationId,
  i.title as instructionName,
  i.requires_ipqc as requiresIpqc,
  coalesce(p.job_type_snapshot, i.job_type) as jobType,
  p.origin_team_id as originTeamId,
  origin_team.name as originTeamName,
  p.assembly_number as assemblyNumber,
  p.status,
  p.priority,
  p.assigned_technician_id as assignedTechnicianId,
  assigned.display_name as assignedTechnicianName,
  p.assigned_group as assignedGroup,
  (
    SELECT coalesce(json_group_array(json_object(
      'id', team_list.id,
      'name', team_list.name,
      'normalizedName', team_list.normalizedName,
      'jobType', team_list.jobType,
      'active', json(team_list.active),
      'createdAt', team_list.createdAt,
      'updatedAt', team_list.updatedAt
    )), '[]')
    FROM (
      SELECT t.id, t.name, t.normalized_name as normalizedName, t.name as jobType, t.active,
             t.created_at as createdAt, t.updated_at as updatedAt
      FROM production_job_teams pjt
      JOIN teams t ON t.id = pjt.team_id
      WHERE pjt.production_job_id = p.id
      ORDER BY t.name
    ) team_list
  ) as teamsJson,
  p.started_by_technician_id as startedByTechnicianId,
  starter.display_name as startedByTechnicianName,
  p.started_at as startedAt,
  CAST(coalesce((
    SELECT SUM((julianday(timing.ended_at) - julianday(timing.started_at)) * 86400)
    FROM production_job_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.ended_at IS NOT NULL
  ), 0) AS INTEGER) as accumulatedExecutionSeconds,
  (
    SELECT timing.started_at
    FROM production_job_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.ended_at IS NULL
    ORDER BY timing.started_at DESC
    LIMIT 1
  ) as activeExecutionStartedAt,
  p.paused_at as pausedAt,
  p.submitted_to_qc_at as submittedToQcAt,
  p.submitted_review_type as submittedReviewType,
  p.qc_started_at as qcStartedAt,
  p.qc_completed_at as qcCompletedAt,
  p.qc_result as qcResult,
  p.qc_reviewer_id as qcReviewerId,
  reviewer.display_name as qcReviewerName,
  CAST(coalesce((
    SELECT SUM(CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER))
    FROM qc_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.review_type = 'IPQC' AND timing.ended_at IS NOT NULL
  ), 0) AS INTEGER) as ipqcCompletedSeconds,
  CAST(coalesce((
    SELECT SUM(CAST(strftime('%s', timing.ended_at) AS INTEGER) - CAST(strftime('%s', timing.started_at) AS INTEGER))
    FROM qc_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.review_type = 'QC' AND timing.ended_at IS NOT NULL
  ), 0) AS INTEGER) as finalQcCompletedSeconds,
  (
    SELECT timing.review_type
    FROM qc_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.ended_at IS NULL
    LIMIT 1
  ) as activeQcReviewType,
  (
    SELECT timing.started_at
    FROM qc_timing_intervals timing
    WHERE timing.production_job_id = p.id AND timing.ended_at IS NULL
    LIMIT 1
  ) as activeQcStartedAt,
  p.qc_document_version as qcDocumentVersion,
  p.qc_document_version_id as qcDocumentVersionId,
  p.qc_document_url as qcDocumentUrl,
  qcd.id as qcDocumentId,
  qcd.title as qcDocumentTitle,
  qcd.review_type as qcDocumentReviewType,
  qcd.source_provider as qcDocumentSourceType,
  qcd.current_version as qcDocumentCurrentVersion,
  qcd.current_version_id as qcDocumentCurrentVersionId,
  qcd.updated_at as qcDocumentUpdatedAt,
  qcd.published_pdf_url as qcDocumentPublishedPdfUrl,
  qcd.source_doc_url as qcDocumentSourceDocumentUrl,
  p.completed_at as completedAt,
  p.failure_reason as failureReason,
  p.rework_count as reworkCount,
  p.notes,
  p.created_by_user_id as createdByUserId,
  p.assigned_by_user_id as assignedByUserId,
  p.assigned_at as assignedAt,
  p.due_date as dueDate,
  p.created_at as createdAt,
  p.updated_at as updatedAt
`;

function productionJobSelect(where = "") {
  return `
    SELECT ${productionJobColumns}
    FROM production_jobs p
    JOIN instructions i ON i.id = p.instruction_id
    LEFT JOIN work_orders wo ON wo.id = p.work_order_id
    LEFT JOIN users assigned ON assigned.id = p.assigned_technician_id
    LEFT JOIN users starter ON starter.id = p.started_by_technician_id
    LEFT JOIN users reviewer ON reviewer.id = p.qc_reviewer_id
    LEFT JOIN teams origin_team ON origin_team.id = p.origin_team_id
    LEFT JOIN qc_documents qcd ON qcd.instruction_id = p.instruction_id AND qcd.archived_at IS NULL
    ${where}
  `;
}

export class ProductionWorkflowRepository {
  private db = getDb();

  listJobs(filter: { user?: UserAccount; scope?: "all" | "available" | "my" | "awaiting_qc" | "history"; search?: string; team?: "my" | "all" | "unassigned" | string } = {}) {
    const user = filter.user;
    const scope = filter.scope ?? "all";
    const params: unknown[] = [];
    const conditions = [
      "i.archived_at IS NULL",
      "NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')"
    ];

    if (scope === "available") {
      conditions.push("p.status IN ('AVAILABLE', 'ASSIGNED', 'QC_FAILED')");
    } else if (scope === "my" && user) {
      conditions.push("(p.assigned_technician_id = ? OR p.started_by_technician_id = ?)");
      params.push(user.id, user.id);
    } else if (scope === "awaiting_qc") {
      conditions.push("p.status = 'AWAITING_QC'");
    } else if (scope === "history") {
      conditions.push("p.status IN ('COMPLETE', 'CANCELLED', 'ARCHIVED')");
    } else {
      conditions.push("p.status NOT IN ('COMPLETE', 'CANCELLED', 'ARCHIVED')");
    }
    if (scope === "my") conditions.push("p.status NOT IN ('COMPLETE', 'CANCELLED', 'ARCHIVED')");

    const search = filter.search?.trim().toLowerCase();
    if (search) {
      conditions.push("(lower(p.assembly_number) LIKE ? ESCAPE '\\' OR lower(i.title) LIKE ? ESCAPE '\\' OR lower(coalesce(wo.work_order_number, '')) LIKE ? ESCAPE '\\')");
      const pattern = containsLikePattern(search);
      params.push(pattern, pattern, pattern);
    }

    const isTechnician = user?.role === "technician" || user?.role === "core_technician";
    const teamFilter = filter.team ?? (isTechnician ? "my" : "all");
    if (isTechnician && user) {
      if (teamFilter === "unassigned") {
        conditions.push("(p.assigned_technician_id = ? OR p.started_by_technician_id = ?)");
        params.push(user.id, user.id);
      } else if (teamFilter !== "my" && teamFilter !== "all") {
        conditions.push(`(
          EXISTS (
            SELECT 1 FROM production_job_teams pjt
            JOIN teams t ON t.id = pjt.team_id AND t.active = 1
            JOIN user_teams ut ON ut.team_id = pjt.team_id
            WHERE pjt.production_job_id = p.id AND ut.user_id = ? AND pjt.team_id = ?
          )
          OR p.assigned_technician_id = ? OR p.started_by_technician_id = ?
        )`);
        params.push(user.id, teamFilter, user.id, user.id);
      } else {
        conditions.push(`(
          EXISTS (
            SELECT 1 FROM production_job_teams pjt
            JOIN teams t ON t.id = pjt.team_id AND t.active = 1
            JOIN user_teams ut ON ut.team_id = pjt.team_id
            WHERE pjt.production_job_id = p.id AND ut.user_id = ?
          )
          OR p.assigned_technician_id = ? OR p.started_by_technician_id = ?
        )`);
        params.push(user.id, user.id, user.id);
      }
    } else if (teamFilter === "unassigned") {
      conditions.push("NOT EXISTS (SELECT 1 FROM production_job_teams pjt JOIN teams t ON t.id = pjt.team_id AND t.active = 1 WHERE pjt.production_job_id = p.id)");
    } else if (teamFilter !== "all" && teamFilter !== "my") {
      conditions.push("EXISTS (SELECT 1 FROM production_job_teams pjt JOIN teams t ON t.id = pjt.team_id AND t.active = 1 WHERE pjt.production_job_id = p.id AND pjt.team_id = ?)");
      params.push(teamFilter);
    }

    return this.db
      .prepare(`${productionJobSelect(`WHERE ${conditions.join(" AND ")}`)} ORDER BY CASE p.priority WHEN 'high' THEN 0 ELSE 1 END, p.updated_at DESC`)
      .all(...params)
      .map((row) => mapProductionJob(row as ProductionJobRow));
  }

  getJob(id: string) {
    return mapProductionJob(this.db.prepare(productionJobSelect("WHERE p.id = ?")).get(id) as ProductionJobRow | undefined);
  }

  listQcJobs() {
    return this.db
      .prepare(
        `${productionJobSelect(`WHERE p.status IN ('AWAITING_QC', 'QC_FAILED')
          AND i.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')
          AND (p.submitted_to_qc_at IS NOT NULL OR p.qc_result IS NOT NULL)`)}
         ORDER BY CASE p.priority WHEN 'high' THEN 0 ELSE 1 END,
                  coalesce(p.submitted_to_qc_at, p.updated_at) ASC`
      )
      .all()
      .map((row) => mapQcJob(row as QcJobRow));
  }

  listQcDocuments(filter: { includeArchived?: boolean } = {}): QcDocumentLink[] {
    const conditions = ["i.archived_at IS NULL"];
    if (!filter.includeArchived) conditions.push("q.archived_at IS NULL");
    return this.db
      .prepare(
        `SELECT q.id,
                q.instruction_id as instructionId,
                i.part_number as assemblyNumber,
                i.title as assemblyName,
                i.requires_ipqc as requiresIpqc,
                q.title,
                q.review_type as reviewType,
                q.source_provider as sourceType,
                q.current_version as currentVersion,
                q.current_version_id as currentVersionId,
                CASE WHEN q.archived_at IS NOT NULL THEN 'archived'
                     WHEN q.current_version_id IS NULL THEN 'draft'
                     ELSE 'published' END as status,
                q.archived_at as archivedAt,
                q.updated_at as updatedAt,
                q.published_pdf_url as documentUrl,
                q.source_doc_url as sourceDocumentUrl
         FROM qc_documents q
         JOIN instructions i ON i.id = q.instruction_id
         WHERE ${conditions.join(" AND ")}
         ORDER BY i.part_number, CASE q.review_type WHEN 'QC' THEN 0 ELSE 1 END, q.title`
      )
      .all()
      .map((document) => ({ ...(document as Omit<QcDocumentLink, "requiresIpqc"> & { requiresIpqc: number }), requiresIpqc: Boolean((document as { requiresIpqc: number }).requiresIpqc) }));
  }

  getQcDocument(id: string): QcDocumentLink | undefined {
    return this.listQcDocuments({ includeArchived: true }).find((document) => document.id === id);
  }

  createQcDocument(input: {
    instructionId: string;
    reviewType: QcDocumentLink["reviewType"];
    title: string;
    sourceProvider: SourceProvider;
    sourceDocumentId?: string | null;
    sourceDocumentUrl?: string | null;
    createdByUserId?: string | null;
  }) {
    const instruction = new InstructionRepository().getInstruction(input.instructionId);
    if (!instruction || instruction.archivedAt) throw Object.assign(new Error("Work instruction not found."), { status: 404, code: "INSTRUCTION_NOT_FOUND" });
    const existing = this.listQcDocuments().find((document) => document.instructionId === input.instructionId);
    if (existing) throw Object.assign(new Error("This assembly already has a QC document."), { status: 409, code: "QC_DOCUMENT_ALREADY_EXISTS" });
    const id = crypto.randomUUID();
    const title = input.title.trim();
    this.db
      .prepare(
        `INSERT INTO qc_documents
          (id, instruction_id, review_type, title, source_provider, source_doc_id, source_doc_url,
           current_version, current_version_id, published_pdf_path, published_pdf_url, created_by_user_id, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, '', NULL, NULL, NULL, ?, ?)`
      )
      .run(id, input.instructionId, "QC", title, input.sourceProvider, input.sourceDocumentId ?? null, input.sourceDocumentUrl ?? null, input.createdByUserId ?? null, input.createdByUserId ?? null);
    return this.getQcDocument(id)!;
  }

  updateQcDocumentSource(id: string, input: { sourceProvider: SourceProvider; sourceDocumentId?: string | null; sourceDocumentUrl?: string | null; updatedByUserId?: string | null }) {
    const result = this.db
      .prepare(
        `UPDATE qc_documents
         SET source_provider = ?,
             source_doc_id = ?,
             source_doc_url = ?,
             updated_by_user_id = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(input.sourceProvider, input.sourceDocumentId ?? null, input.sourceDocumentUrl ?? null, input.updatedByUserId ?? null, id);
    return result.changes === 1 ? this.getQcDocument(id) : undefined;
  }

  createQcDocumentVersion(input: {
    qcDocumentId: string;
    versionNumber: string;
    sourceType: "google_doc" | "uploaded_pdf";
    sourceDocumentId?: string | null;
    sourceDocumentUrl?: string | null;
    artifactPath: string;
    artifactFilename: string;
    artifactChecksum: string;
    sizeBytes: number;
    publishNotes?: string | null;
    publishedByUserId?: string | null;
    publishedBySnapshot: string;
    publishedAt: string;
  }) {
    const document = this.getQcDocument(input.qcDocumentId);
    if (!document) throw Object.assign(new Error("QC document not found."), { status: 404, code: "QC_DOCUMENT_NOT_FOUND" });
    if (document.archivedAt) throw Object.assign(new Error("Archived QC documents cannot be published."), { status: 409, code: "QC_DOCUMENT_ARCHIVED" });
    const id = crypto.randomUUID();
    const tx = this.db.transaction(() => {
      this.db.prepare("UPDATE qc_document_versions SET is_current = 0, status = 'superseded' WHERE qc_document_id = ? AND is_current = 1").run(input.qcDocumentId);
      this.db
        .prepare(
          `INSERT INTO qc_document_versions
            (id, qc_document_id, version_number, title_snapshot, assembly_number_snapshot, assembly_name_snapshot,
             review_type, source_type, source_document_id, source_document_url, artifact_path, artifact_filename,
             artifact_checksum, size_bytes, publish_notes, published_by_user_id, published_by_snapshot,
             published_at, status, is_current)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', 1)`
        )
        .run(
          id,
          input.qcDocumentId,
          input.versionNumber,
          document.title,
          document.assemblyNumber,
          document.assemblyName,
          document.reviewType,
          input.sourceType,
          input.sourceDocumentId ?? null,
          input.sourceDocumentUrl ?? null,
          input.artifactPath,
          input.artifactFilename,
          input.artifactChecksum,
          input.sizeBytes,
          input.publishNotes ?? null,
          input.publishedByUserId ?? null,
          input.publishedBySnapshot,
          input.publishedAt
        );
      const artifactUrl = qcDocumentVersionUrl(input.qcDocumentId, id);
      this.db
        .prepare(
          `UPDATE qc_documents
           SET current_version = ?,
               current_version_id = ?,
               published_pdf_path = ?,
               published_pdf_url = ?,
               updated_by_user_id = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(input.versionNumber, id, input.artifactPath, artifactUrl, input.publishedByUserId ?? null, input.qcDocumentId);
    });
    tx();
    return this.getQcDocumentVersion(input.qcDocumentId, id)!;
  }

  listQcDocumentVersions(qcDocumentId: string) {
    return this.db
      .prepare(
        `SELECT id,
                qc_document_id as qcDocumentId,
                version_number as versionNumber,
                title_snapshot as titleSnapshot,
                assembly_number_snapshot as assemblyNumberSnapshot,
                assembly_name_snapshot as assemblyNameSnapshot,
                review_type as reviewType,
                source_type as sourceType,
                source_document_id as sourceDocumentId,
                source_document_url as sourceDocumentUrl,
                artifact_path as artifactPath,
                artifact_checksum as artifactChecksum,
                size_bytes as sizeBytes,
                publish_notes as publishNotes,
                published_by_user_id as publishedByUserId,
                published_by_snapshot as publishedBySnapshot,
                published_at as publishedAt,
                status,
                is_current as isCurrent
         FROM qc_document_versions
         WHERE qc_document_id = ?
         ORDER BY published_at DESC`
      )
      .all(qcDocumentId)
      .map((row) => mapQcDocumentVersion(row as QcDocumentVersionRow)!);
  }

  getQcDocumentVersion(qcDocumentId: string, versionId: string) {
    return mapQcDocumentVersion(
      this.db
        .prepare(
          `SELECT id,
                  qc_document_id as qcDocumentId,
                  version_number as versionNumber,
                  title_snapshot as titleSnapshot,
                  assembly_number_snapshot as assemblyNumberSnapshot,
                  assembly_name_snapshot as assemblyNameSnapshot,
                  review_type as reviewType,
                  source_type as sourceType,
                  source_document_id as sourceDocumentId,
                  source_document_url as sourceDocumentUrl,
                  artifact_path as artifactPath,
                  artifact_checksum as artifactChecksum,
                  size_bytes as sizeBytes,
                  publish_notes as publishNotes,
                  published_by_user_id as publishedByUserId,
                  published_by_snapshot as publishedBySnapshot,
                  published_at as publishedAt,
                  status,
                  is_current as isCurrent
           FROM qc_document_versions
           WHERE qc_document_id = ? AND id = ?`
        )
        .get(qcDocumentId, versionId) as QcDocumentVersionRow | undefined
    );
  }

  archiveQcDocument(id: string, user: { id: string; displayName: string }) {
    const result = this.db
      .prepare(
        `UPDATE qc_documents
         SET archived_at = CURRENT_TIMESTAMP,
             archived_by_user_id = ?,
             archived_by_snapshot = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND archived_at IS NULL`
      )
      .run(user.id, user.displayName, id);
    return result.changes === 1;
  }

  restoreQcDocument(id: string) {
    const document = this.getQcDocument(id);
    if (!document) return undefined;
    const active = this.listQcDocuments().find((candidate) => candidate.instructionId === document.instructionId);
    if (active && active.id !== id) throw Object.assign(new Error("This assembly already has an active QC document."), { status: 409, code: "QC_DOCUMENT_ALREADY_EXISTS" });
    const result = this.db.prepare("UPDATE qc_documents SET archived_at = NULL, archived_by_user_id = NULL, archived_by_snapshot = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
    return result.changes === 1 ? this.getQcDocument(id) : undefined;
  }

  permanentlyDeleteArchivedQcDocument(id: string) {
    const document = this.getQcDocument(id);
    if (!document) return false;
    if (!document.archivedAt) throw Object.assign(new Error("Only archived QC documents can be permanently deleted."), { status: 409, code: "QC_DOCUMENT_NOT_ARCHIVED" });
    const versions = this.listQcDocumentVersions(id);
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM qc_document_versions WHERE qc_document_id = ?").run(id);
      this.db.prepare("DELETE FROM qc_documents WHERE id = ?").run(id);
    });
    tx();
    for (const version of versions) fs.rmSync(version.artifactPath, { force: true });
    return true;
  }

  upsertQcDocument(input: {
    instructionId: string;
    reviewType: QcDocumentLink["reviewType"];
    title?: string;
    sourceProvider: SourceProvider;
    sourceDocumentId?: string | null;
    sourceDocumentUrl?: string | null;
    currentVersion: string;
    publishedPdfPath?: string | null;
    publishedPdfUrl?: string | null;
  }) {
    const instruction = new InstructionRepository().getInstruction(input.instructionId);
    if (!instruction || instruction.archivedAt) throw Object.assign(new Error("Work instruction not found."), { status: 404, code: "INSTRUCTION_NOT_FOUND" });
    const title = input.title ?? `${instruction.title} QC Instructions`;
    const candidates = this.listQcDocuments({ includeArchived: true }).filter((document) => document.instructionId === input.instructionId);
    const existing = candidates.find((document) => !document.archivedAt) ?? candidates[0];
    const document = existing ?? this.createQcDocument({
      instructionId: input.instructionId,
      reviewType: "QC",
      title,
      sourceProvider: input.sourceProvider,
      sourceDocumentId: input.sourceDocumentId,
      sourceDocumentUrl: input.sourceDocumentUrl
    });
    this.db
      .prepare(
        `UPDATE qc_documents
         SET title = ?,
             source_provider = ?,
             source_doc_id = ?,
             source_doc_url = ?,
             current_version = ?,
             published_pdf_path = ?,
             published_pdf_url = ?,
             archived_at = NULL,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(title, input.sourceProvider, input.sourceDocumentId ?? null, input.sourceDocumentUrl ?? null, input.currentVersion, input.publishedPdfPath ?? null, input.publishedPdfUrl ?? null, document.id);
    return this.listQcDocuments().find((document) => document.instructionId === input.instructionId)!;
  }

  private replaceJobTeams(jobId: string, teamIds: string[]) {
    const uniqueIds = [...new Set(teamIds)];
    if (uniqueIds.length > 0) {
      const placeholders = uniqueIds.map(() => "?").join(", ");
      const count = this.db.prepare(`SELECT COUNT(*) as count FROM teams WHERE active = 1 AND id IN (${placeholders})`).get(...uniqueIds) as { count: number };
      if (count.count !== uniqueIds.length) throw Object.assign(new Error("One or more selected teams are unavailable."), { status: 400, code: "TEAM_NOT_AVAILABLE" });
    }
    this.db.prepare("DELETE FROM production_job_teams WHERE production_job_id = ?").run(jobId);
    const insert = this.db.prepare("INSERT INTO production_job_teams (production_job_id, team_id) VALUES (?, ?)");
    for (const teamId of uniqueIds) insert.run(jobId, teamId);
  }

  private resolveOriginTeam(instructionId: string) {
    const defaultTeam = this.db
      .prepare(
        `SELECT t.id
         FROM instructions i
         JOIN teams t ON t.normalized_name = lower(trim(i.job_type)) AND t.active = 1
         WHERE i.id = ?
         ORDER BY t.created_at, t.id
         LIMIT 1`
      )
      .get(instructionId) as { id: string } | undefined;
    return defaultTeam ?? null;
  }

  private includeOriginTeam(originTeamId: string | null, teamIds: string[]) {
    return originTeamId ? [...new Set([originTeamId, ...teamIds])] : [...new Set(teamIds)];
  }

  createJob(input: {
    instructionId: string;
    workOrderNumber: string;
    assignedGroup: ProductionAssignedGroup;
    priority: ProductionPriority;
    createdByUserId?: string | null;
    assignedByUserId?: string | null;
    assignedTechnicianId?: string | null;
    requiredTeamIds?: string[];
    dueDate?: string | null;
    notes?: string | null;
  }) {
    const instruction = this.db.prepare("SELECT id, part_number as assemblyNumber, current_publication_id as publicationId, job_type as jobType FROM instructions WHERE id = ? AND archived_at IS NULL").get(input.instructionId) as { id: string; assemblyNumber: string; publicationId: string | null; jobType: string } | undefined;
    if (!instruction) throw Object.assign(new Error("Work instruction not found."), { status: 404, code: "INSTRUCTION_NOT_FOUND" });
    const workOrderNumber = normalizeWorkOrderNumber(input.workOrderNumber);
    if (!workOrderNumber) throw Object.assign(new Error("Work order number is required."), { status: 400, code: "WORK_ORDER_REQUIRED" });
    const id = crypto.randomUUID();
    const originTeam = this.resolveOriginTeam(instruction.id);
    const tx = this.db.transaction(() => {
      const existingWorkOrder = this.db
        .prepare("SELECT id, instruction_id as instructionId FROM work_orders WHERE work_order_number = ?")
        .get(workOrderNumber) as { id: string; instructionId: string } | undefined;
      if (existingWorkOrder && existingWorkOrder.instructionId !== instruction.id) {
        throw Object.assign(new Error("This work order is already bound to a different Work Instruction."), {
          status: 409,
          code: "WORK_ORDER_INSTRUCTION_CONFLICT"
        });
      }
      const workOrderId = existingWorkOrder?.id ?? crypto.randomUUID();
      if (!existingWorkOrder) {
        this.db.prepare(
          `INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id)
           VALUES (?, ?, ?, 0, ?, ?)`
        ).run(workOrderId, workOrderNumber, instruction.assemblyNumber, input.dueDate ?? "", instruction.id);
      }
      this.db
        .prepare(
          `INSERT INTO production_jobs
            (id, instruction_id, work_order_id, publication_id, origin_team_id, job_type_snapshot, assembly_number, status, assigned_technician_id, assigned_group, priority,
             notes, created_by_user_id, assigned_by_user_id, assigned_at, due_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?)`
        )
        .run(
          id,
          instruction.id,
          workOrderId,
          instruction.publicationId,
          originTeam?.id ?? null,
          instruction.jobType,
          instruction.assemblyNumber,
          input.assignedTechnicianId ? "ASSIGNED" : "AVAILABLE",
          input.assignedTechnicianId ?? null,
          input.assignedGroup,
          input.priority,
          input.notes ?? null,
          input.createdByUserId ?? null,
          input.assignedByUserId ?? input.createdByUserId ?? null,
          input.dueDate ?? null
        );
      this.replaceJobTeams(id, this.includeOriginTeam(originTeam?.id ?? null, input.requiredTeamIds ?? []));
    });
    tx.immediate();
    return this.getJob(id)!;
  }

  assignJob(id: string, input: { technicianId?: string | null; assignedGroup: ProductionAssignedGroup; priority?: ProductionPriority; assignedByUserId?: string | null; dueDate?: string | null; notes?: string | null; requiredTeamIds?: string[] }) {
    const job = this.getJob(id);
    if (!job) return null;
    if (!["AVAILABLE", "ASSIGNED"].includes(job.status) || job.startedByTechnicianId) throw Object.assign(new Error("Only unstarted jobs can be assigned."), { status: 409, code: "PRODUCTION_JOB_NOT_ASSIGNABLE" });
    const tx = this.db.transaction(() => {
      this.db.prepare(
        `UPDATE production_jobs
         SET status = 'ASSIGNED',
             assigned_technician_id = ?,
             assigned_group = ?,
             priority = coalesce(?, priority),
             assigned_by_user_id = coalesce(?, assigned_by_user_id),
             assigned_at = CURRENT_TIMESTAMP,
             due_date = ?,
             notes = coalesce(?, notes),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      ).run(input.technicianId ?? null, input.assignedGroup, input.priority ?? null, input.assignedByUserId ?? null, input.dueDate ?? null, input.notes ?? null, id);
      if (input.requiredTeamIds) this.replaceJobTeams(id, this.includeOriginTeam(job.originTeamId ?? null, input.requiredTeamIds));
    });
    tx.immediate();
    return this.getJob(id)!;
  }

  startJob(id: string, technician: UserAccount) {
    const tx = this.db.transaction(() => {
      const job = this.getJob(id);
      if (!job) return null;
      if (job.status === "IN_PROGRESS" && job.startedByTechnicianId === technician.id) return this.ensureActiveTimingInterval(id) ?? job;
      if (job.startedByTechnicianId && job.startedByTechnicianId !== technician.id) {
        if (job.status === "IN_PROGRESS") throw Object.assign(new Error("This job was already claimed."), { status: 409, code: "PRODUCTION_JOB_CLAIM_CONFLICT" });
        throw Object.assign(new Error("Only the execution owner can resume this production job."), { status: 403, code: "PRODUCTION_JOB_OWNER_REQUIRED" });
      }
      if (!this.userCanStart(job, technician)) throw Object.assign(new Error("This job is not available to the current technician."), { status: 403, code: "PRODUCTION_JOB_NOT_ELIGIBLE" });
      const result = this.db
        .prepare(
          `UPDATE production_jobs
           SET status = 'IN_PROGRESS',
               started_by_technician_id = coalesce(started_by_technician_id, ?),
               started_at = coalesce(started_at, CURRENT_TIMESTAMP),
               paused_at = NULL,
               qc_result = NULL,
               failure_reason = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?
             AND ((status IN ('AVAILABLE', 'ASSIGNED') AND started_by_technician_id IS NULL)
               OR (status IN ('PAUSED', 'QC_FAILED') AND started_by_technician_id = ?))
             AND (assigned_technician_id IS NULL OR assigned_technician_id = ? OR started_by_technician_id = ?)`
        )
        .run(technician.id, id, technician.id, technician.id, technician.id);
      if (result.changes !== 1) throw Object.assign(new Error("This job was already claimed or is no longer startable."), { status: 409, code: "PRODUCTION_JOB_CLAIM_CONFLICT" });
      this.db.prepare(
        `INSERT INTO production_job_timing_intervals (id, production_job_id, technician_user_id)
         VALUES (?, ?, ?)`
      ).run(crypto.randomUUID(), id, technician.id);
      return this.getJob(id)!;
    });
    return tx.immediate();
  }

  ensureActiveTimingInterval(id: string) {
    const job = this.getJob(id);
    if (!job || job.status !== "IN_PROGRESS" || !job.startedByTechnicianId || job.activeExecutionStartedAt) return job;
    this.db.prepare(
      `INSERT OR IGNORE INTO production_job_timing_intervals
        (id, production_job_id, technician_user_id, started_at)
       VALUES (?, ?, ?, ?)`
    ).run(crypto.randomUUID(), job.id, job.startedByTechnicianId, job.updatedAt || job.startedAt || new Date().toISOString());
    return this.getJob(id);
  }

  resumeJob(id: string, technician: UserAccount) {
    const job = this.getJob(id);
    if (!job) return null;
    if (job.startedByTechnicianId !== technician.id) {
      throw Object.assign(new Error("Only the execution owner can resume this production job."), { status: 403, code: "PRODUCTION_JOB_OWNER_REQUIRED" });
    }
    if (job.status === "IN_PROGRESS") return this.ensureActiveTimingInterval(id) ?? job;
    if (!["PAUSED", "QC_FAILED"].includes(job.status)) {
      throw Object.assign(new Error("This production job is not paused."), { status: 409, code: "PRODUCTION_JOB_NOT_RESUMABLE" });
    }
    return this.startJob(id, technician);
  }

  pauseJob(id: string, technician: UserAccount) {
    const existing = this.getJob(id);
    if (!existing) return null;
    if (existing.startedByTechnicianId !== technician.id) throw Object.assign(new Error("Only the execution owner can pause this production job."), { status: 403, code: "PRODUCTION_JOB_OWNER_REQUIRED" });
    if (existing.status === "PAUSED") return existing;
    const tx = this.db.transaction(() => {
      const result = this.db.prepare(
        `UPDATE production_jobs SET status = 'PAUSED', paused_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'IN_PROGRESS' AND started_by_technician_id = ?`
      ).run(id, technician.id);
      if (result.changes !== 1) return null;
      this.closeOpenTimingInterval(id, "pause");
      return this.getJob(id)!;
    });
    return tx.immediate();
  }

  submitToQc(id: string, technician: UserAccount, _reviewType?: QcReviewType) {
    const existing = this.getJob(id);
    if (!existing) return null;
    if (existing.startedByTechnicianId !== technician.id) throw Object.assign(new Error("Only the execution owner can submit this production job."), { status: 403, code: "PRODUCTION_JOB_OWNER_REQUIRED" });
    const effectiveReviewType = existing.submittedReviewType ?? (existing.requiresIpqc ? "IPQC" : "QC");
    if (existing.status === "AWAITING_QC" && existing.submittedReviewType === effectiveReviewType) return existing;
    if (existing.status !== "IN_PROGRESS") {
      throw Object.assign(new Error("Start or resume this production job before submitting it for review."), { status: 409, code: "PRODUCTION_JOB_NOT_SUBMITTABLE" });
    }
    const tx = this.db.transaction(() => {
      const result = this.db.prepare(
        `UPDATE production_jobs
         SET status = 'AWAITING_QC',
             submitted_review_type = ?,
             submitted_to_qc_at = CURRENT_TIMESTAMP,
             qc_started_at = NULL,
             qc_completed_at = NULL,
             qc_result = NULL,
             qc_reviewer_id = NULL,
             qc_document_version = (
               SELECT current_version
               FROM qc_documents
               WHERE instruction_id = production_jobs.instruction_id
                 AND archived_at IS NULL
             ),
             qc_document_version_id = (
               SELECT current_version_id
               FROM qc_documents
               WHERE instruction_id = production_jobs.instruction_id
                 AND archived_at IS NULL
             ),
             qc_document_url = (
               SELECT published_pdf_url
               FROM qc_documents
               WHERE instruction_id = production_jobs.instruction_id
                 AND archived_at IS NULL
             ),
             completed_at = NULL,
             paused_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'IN_PROGRESS' AND started_by_technician_id = ?`
      )
      .run(effectiveReviewType, id, technician.id);
      if (result.changes !== 1) return null;
      this.closeOpenTimingInterval(id, "submit_qc");
      return this.getJob(id)!;
    });
    return tx.immediate();
  }

  claimQcReview(id: string, reviewer: UserAccount) {
    const tx = this.db.transaction(() => this.claimQcReviewWithinTransaction(id, reviewer));
    return tx.immediate();
  }

  claimNextQcReview(reviewer: UserAccount, orderedJobIds: string[]) {
    const tx = this.db.transaction(() => {
      const owned = this.db.prepare(
        `SELECT p.id
         FROM production_jobs p
         WHERE p.status = 'AWAITING_QC' AND p.qc_reviewer_id = ?
         ORDER BY EXISTS (
                    SELECT 1 FROM qc_timing_intervals timing
                    WHERE timing.production_job_id = p.id AND timing.qc_user_id = ? AND timing.ended_at IS NULL
                  ) DESC,
                  CASE p.priority WHEN 'high' THEN 0 ELSE 1 END,
                  coalesce(p.submitted_to_qc_at, p.updated_at) ASC
         LIMIT 1`
      ).get(reviewer.id, reviewer.id) as { id: string } | undefined;
      if (owned) return this.getJob(owned.id)!;

      for (const candidateId of orderedJobIds) {
        const candidate = this.db.prepare(
          "SELECT id FROM production_jobs WHERE id = ? AND status = 'AWAITING_QC' AND qc_reviewer_id IS NULL"
        ).get(candidateId) as { id: string } | undefined;
        if (candidate) return this.claimQcReviewWithinTransaction(candidate.id, reviewer);
      }

      const next = this.db.prepare(
        `SELECT id FROM production_jobs
         WHERE status = 'AWAITING_QC' AND qc_reviewer_id IS NULL
         ORDER BY CASE priority WHEN 'high' THEN 0 ELSE 1 END,
                  coalesce(submitted_to_qc_at, updated_at) ASC
         LIMIT 1`
      ).get() as { id: string } | undefined;
      return next ? this.claimQcReviewWithinTransaction(next.id, reviewer) : null;
    });
    return tx.immediate();
  }

  pauseQcReview(id: string, reviewer: UserAccount) {
    const tx = this.db.transaction(() => {
      const job = this.requireOwnedQcReview(id, reviewer);
      this.closeOpenQcTimingInterval(id, reviewer.id, null, null);
      return this.getJob(job.id)!;
    });
    return tx.immediate();
  }

  resumeQcReview(id: string, reviewer: UserAccount) {
    const tx = this.db.transaction(() => {
      const job = this.requireOwnedQcReview(id, reviewer);
      const reviewType = job.submittedReviewType ?? qcReviewTypeFor(job);
      this.openQcTimingInterval(id, reviewer.id, reviewType, null);
      return this.getJob(job.id)!;
    });
    return tx.immediate();
  }

  stopQcReview(id: string, reviewer: UserAccount) {
    const tx = this.db.transaction(() => {
      const job = this.requireOwnedQcReview(id, reviewer);
      this.closeOpenQcTimingInterval(id, reviewer.id, null, null);
      const result = this.db.prepare(
        `UPDATE production_jobs
         SET qc_reviewer_id = NULL, qc_started_at = NULL, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'AWAITING_QC' AND qc_reviewer_id = ?`
      ).run(job.id, reviewer.id);
      if (result.changes !== 1) throw Object.assign(new Error("This QC review is no longer owned by you."), { status: 409, code: "QC_REVIEW_OWNER_REQUIRED" });
      return this.getJob(job.id)!;
    });
    return tx.immediate();
  }

  private claimQcReviewWithinTransaction(id: string, reviewer: UserAccount) {
    const existing = this.getJob(id);
    if (!existing) return null;
    if (existing.qcReviewerId && existing.qcReviewerId !== reviewer.id) {
      throw Object.assign(new Error("This QC review is already claimed by another reviewer."), { status: 409, code: "QC_REVIEW_CLAIM_CONFLICT" });
    }
    const reviewType = existing.submittedReviewType ?? qcReviewTypeFor(existing);
    const result = this.db.prepare(
      `UPDATE production_jobs
       SET qc_started_at = coalesce(qc_started_at, CURRENT_TIMESTAMP),
           qc_reviewer_id = coalesce(qc_reviewer_id, ?),
           updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND status = 'AWAITING_QC' AND (qc_reviewer_id IS NULL OR qc_reviewer_id = ?)`
    ).run(reviewer.id, id, reviewer.id);
    if (result.changes !== 1) throw Object.assign(new Error("This QC review is already claimed or unavailable."), { status: 409, code: "QC_REVIEW_CLAIM_CONFLICT" });
    this.openQcTimingInterval(id, reviewer.id, reviewType, existing.qcStartedAt);
    return this.getJob(id)!;
  }

  private requireOwnedQcReview(id: string, reviewer: UserAccount) {
    const job = this.getJob(id);
    if (!job || job.status !== "AWAITING_QC") throw Object.assign(new Error("Production job not found or not awaiting QC."), { status: 404, code: "QC_REVIEW_NOT_FOUND" });
    if (job.qcReviewerId !== reviewer.id) throw Object.assign(new Error("Only the QC review owner can control this review."), { status: 403, code: "QC_REVIEW_OWNER_REQUIRED" });
    return job;
  }

  qcReview(id: string, reviewer: UserAccount, input: { result: "pass" | "fail"; notes?: string | null }) {
    if (input.result === "fail" && !input.notes?.trim()) throw Object.assign(new Error("Failed QC reviews require a reason."), { status: 400, code: "QC_REASON_REQUIRED" });
    const job = this.getJob(id);
    if (!job) return null;
    const priorReviewerId = (job as unknown as ProductionJobRow).qcReviewerId;
    if (job.status !== "AWAITING_QC") {
      if (priorReviewerId === reviewer.id && job.qcResult === input.result && job.qcCompletedAt) return job;
      return null;
    }
    const reviewType = job.submittedReviewType ?? qcReviewTypeFor(job);
    const nextStatus: ProductionJobStatus = input.result === "fail"
      ? "QC_FAILED"
      : reviewType === "QC"
        ? "COMPLETE"
        : "PAUSED";
    const claimedReviewerId = (job as unknown as ProductionJobRow).qcReviewerId;
    if (claimedReviewerId && claimedReviewerId !== reviewer.id) {
      throw Object.assign(new Error("Only the QC review owner can complete this review."), { status: 403, code: "QC_REVIEW_OWNER_REQUIRED" });
    }
    const tx = this.db.transaction(() => {
      if (this.countOpenQcTimingIntervals(id) === 0) {
        const timingCount = (this.db.prepare("SELECT COUNT(*) as count FROM qc_timing_intervals WHERE production_job_id = ?").get(id) as { count: number }).count;
        this.openQcTimingInterval(id, reviewer.id, reviewType, timingCount === 0 ? job.qcStartedAt : null);
      }
      const result = this.db.prepare(
        `UPDATE production_jobs
         SET status = ?,
             qc_started_at = coalesce(qc_started_at, CURRENT_TIMESTAMP),
             qc_completed_at = CURRENT_TIMESTAMP,
             qc_result = ?,
             qc_reviewer_id = coalesce(qc_reviewer_id, ?),
             submitted_review_type = CASE WHEN ? = 'pass' AND ? = 'IPQC' THEN 'QC' ELSE submitted_review_type END,
             completed_at = CASE
               WHEN ? = 'fail' THEN NULL
               WHEN ? = 'pass' AND ? = 'QC' THEN coalesce(completed_at, CURRENT_TIMESTAMP)
               ELSE NULL
             END,
             paused_at = CASE WHEN ? = 'pass' AND ? = 'QC' THEN paused_at ELSE CURRENT_TIMESTAMP END,
             failure_reason = CASE WHEN ? = 'fail' THEN ? ELSE NULL END,
             rework_count = CASE WHEN ? = 'fail' THEN rework_count + 1 ELSE rework_count END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'AWAITING_QC' AND (qc_reviewer_id IS NULL OR qc_reviewer_id = ?)`
      )
      .run(nextStatus, input.result, reviewer.id, input.result, reviewType, input.result, input.result, reviewType, input.result, reviewType, input.result, input.notes ?? null, input.result, id, reviewer.id);
      if (result.changes !== 1) throw Object.assign(new Error("This QC review is already claimed or complete."), { status: 409, code: "QC_REVIEW_CLAIM_CONFLICT" });
      this.closeOpenQcTimingInterval(id, reviewer.id, input.result, input.notes?.trim() || null);
      return this.getJob(id)!;
    });
    return tx.immediate();
  }

  countOpenTimingIntervals(jobId: string) {
    return (this.db.prepare("SELECT COUNT(*) as count FROM production_job_timing_intervals WHERE production_job_id = ? AND ended_at IS NULL").get(jobId) as { count: number }).count;
  }

  countOpenQcTimingIntervals(jobId: string) {
    return (this.db.prepare("SELECT COUNT(*) as count FROM qc_timing_intervals WHERE production_job_id = ? AND ended_at IS NULL").get(jobId) as { count: number }).count;
  }

  private openQcTimingInterval(jobId: string, qcUserId: string, reviewType: "IPQC" | "QC", startedAt: string | null) {
    this.db.prepare(
      `INSERT OR IGNORE INTO qc_timing_intervals
        (id, production_job_id, qc_user_id, review_type, started_at)
       VALUES (?, ?, ?, ?, coalesce(?, CURRENT_TIMESTAMP))`
    ).run(crypto.randomUUID(), jobId, qcUserId, reviewType, startedAt);
    const open = this.db.prepare(
      `SELECT qc_user_id as qcUserId, review_type as reviewType
       FROM qc_timing_intervals
       WHERE production_job_id = ? AND ended_at IS NULL`
    ).get(jobId) as { qcUserId: string; reviewType: "IPQC" | "QC" } | undefined;
    if (!open || open.qcUserId !== qcUserId || open.reviewType !== reviewType) {
      throw Object.assign(new Error("This QC review is already claimed by another reviewer."), { status: 409, code: "QC_REVIEW_CLAIM_CONFLICT" });
    }
  }

  private closeOpenQcTimingInterval(jobId: string, qcUserId: string, reason: "pass" | "fail" | null, decisionNotes: string | null) {
    this.db.prepare(
      `UPDATE qc_timing_intervals
       SET ended_at = coalesce(ended_at, CURRENT_TIMESTAMP),
           end_reason = coalesce(end_reason, ?),
           decision_notes = coalesce(decision_notes, ?)
       WHERE production_job_id = ? AND qc_user_id = ? AND ended_at IS NULL`
    ).run(reason, decisionNotes, jobId, qcUserId);
  }

  private closeOpenTimingInterval(jobId: string, reason: "pause" | "submit_qc" | "archive" | "cancel" | "delete") {
    this.db.prepare(
      `UPDATE production_job_timing_intervals
       SET ended_at = coalesce(ended_at, CURRENT_TIMESTAMP), end_reason = coalesce(end_reason, ?)
       WHERE production_job_id = ? AND ended_at IS NULL`
    ).run(reason, jobId);
  }

  archiveJob(id: string, actor: UserAccount) {
    const tx = this.db.transaction(() => {
      const existing = this.getJob(id);
      if (!existing) return false;
      if (existing.status === "ARCHIVED") return true;
      this.closeOpenTimingInterval(id, "archive");
      this.db.prepare(
        `UPDATE qc_timing_intervals
         SET ended_at = coalesce(ended_at, CURRENT_TIMESTAMP), end_reason = coalesce(end_reason, 'archive')
         WHERE production_job_id = ? AND ended_at IS NULL`
      ).run(id);
      this.db.prepare(
        `INSERT INTO production_job_deletion_audits
          (id, production_job_id, instruction_id_snapshot, instruction_name_snapshot, assembly_number_snapshot,
           work_order_id_snapshot, work_order_number_snapshot, execution_owner_id_snapshot, execution_owner_name_snapshot,
           status_snapshot, deleted_by_user_id_snapshot, deleted_by_name_snapshot, reason, snapshot_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'administrator_archive', ?)`
      ).run(
        crypto.randomUUID(), existing.id, existing.instructionId, existing.instructionName, existing.assemblyNumber,
        existing.workOrderId, existing.workOrderNumber, existing.startedByTechnicianId, existing.startedByTechnicianName,
        existing.status, actor.id, actor.displayName, JSON.stringify(existing)
      );
      this.db.prepare("UPDATE production_jobs SET status = 'ARCHIVED', paused_at = coalesce(paused_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
      return true;
    });
    return tx.immediate();
  }

  getJobDeletionAudit(jobId: string) {
    return this.db.prepare(
      `SELECT production_job_id as productionJobId, instruction_id_snapshot as instructionIdSnapshot,
              instruction_name_snapshot as instructionNameSnapshot, assembly_number_snapshot as assemblyNumberSnapshot,
              work_order_id_snapshot as workOrderIdSnapshot, work_order_number_snapshot as workOrderNumberSnapshot,
              execution_owner_id_snapshot as executionOwnerIdSnapshot, execution_owner_name_snapshot as executionOwnerNameSnapshot,
              status_snapshot as statusSnapshot, deleted_by_user_id_snapshot as deletedByUserIdSnapshot,
              deleted_by_name_snapshot as deletedByNameSnapshot, reason, snapshot_json as snapshotJson, created_at as createdAt
       FROM production_job_deletion_audits WHERE production_job_id = ? ORDER BY created_at DESC LIMIT 1`
    ).get(jobId) as Record<string, string | null> | undefined;
  }

  countJobDeletionAudits(jobId: string) {
    return (this.db.prepare("SELECT COUNT(*) as count FROM production_job_deletion_audits WHERE production_job_id = ? AND reason = 'administrator_archive'").get(jobId) as { count: number }).count;
  }

  createMessage(input: { targetGroup: ProductionAssignedGroup; title: string; body: string; createdByUserId?: string | null }) {
    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO production_messages (id, target_group, title, body, created_by_user_id) VALUES (?, ?, ?, ?, ?)")
      .run(id, input.targetGroup, input.title, input.body, input.createdByUserId ?? null);
    return this.listMessages({ targetGroup: input.targetGroup })[0];
  }

  listMessages(input: { targetGroup?: ProductionAssignedGroup } = {}): ProductionMessage[] {
    const conditions = input.targetGroup ? "WHERE m.target_group IN (?, 'both')" : "";
    const params = input.targetGroup ? [input.targetGroup] : [];
    return this.db
      .prepare(
        `SELECT m.id, m.target_group as targetGroup, m.title, m.body, m.created_by_user_id as createdByUserId,
                u.display_name as createdByName, m.created_at as createdAt
         FROM production_messages m
         LEFT JOIN users u ON u.id = m.created_by_user_id
         ${conditions}
         ORDER BY m.created_at DESC`
      )
      .all(...params) as ProductionMessage[];
  }

  private userCanStart(job: ProductionJob, user: UserAccount) {
    if (!["technician", "core_technician"].includes(user.role)) return false;
    if (!["AVAILABLE", "ASSIGNED", "PAUSED", "QC_FAILED"].includes(job.status)) return false;
    if (job.assignedTechnicianId && job.assignedTechnicianId !== user.id && job.startedByTechnicianId !== user.id) return false;
    if (job.assignedTechnicianId === user.id || job.startedByTechnicianId === user.id) return true;
    const activeJobTeams = job.teams.filter((team) => team.active);
    if (activeJobTeams.length > 0) return activeJobTeams.some((team) => user.teams.some((membership) => membership.active && membership.id === team.id));
    return true;
  }
}

export class TimeRepository {
  private db = getDb();

  private isValidEndedViewingSession(job: JobSessionRow | JobSession) {
    const elapsed = job.accumulatedActiveSeconds;
    return (
      job.status === "completed" &&
      Boolean(job.completedAt) &&
      elapsed >= minimumValidSessionSeconds &&
      elapsed <= maximumValidSessionSeconds
    );
  }

  private activeSecondsAt(job: Pick<JobSession, "status" | "activeStartedAt" | "accumulatedActiveSeconds">, now = new Date().toISOString()) {
    return job.accumulatedActiveSeconds + (job.status === "active" && job.activeStartedAt ? secondsBetween(job.activeStartedAt, now) : 0);
  }

  private activeJobsForUser(userId: string) {
    return this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.user_id = ? AND j.status = 'active'
         ORDER BY j.started_at`
      )
      .all(userId) as JobSessionRow[];
  }

  private closeTimingInterval(userId: string, now: string) {
    const interval = this.db
      .prepare(
        `SELECT id, active_job_ids_json as activeJobIdsJson, interval_started_at as intervalStartedAt
         FROM job_timing_intervals
         WHERE user_id = ? AND interval_ended_at IS NULL
         ORDER BY interval_started_at DESC
         LIMIT 1`
      )
      .get(userId) as { id: string; activeJobIdsJson: string; intervalStartedAt: string } | undefined;
    if (!interval) return false;
    const jobIds = JSON.parse(interval.activeJobIdsJson) as string[];
    const elapsed = secondsBetween(interval.intervalStartedAt, now);
    const share = jobIds.length > 0 ? Math.floor(elapsed / jobIds.length) : 0;
    if (share > 0) {
      const update = this.db.prepare(
        `UPDATE job_sessions
         SET accumulated_active_seconds = accumulated_active_seconds + ?,
             total_elapsed_seconds = accumulated_active_seconds + ?,
             active_viewing_seconds = accumulated_active_seconds + ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status = 'active'`
      );
      for (const jobId of jobIds) update.run(share, share, share, jobId, userId);
    }
    this.db
      .prepare("UPDATE job_timing_intervals SET interval_ended_at = ?, allocated = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND interval_ended_at IS NULL")
      .run(now, interval.id);
    return true;
  }

  private openTimingInterval(userId: string, now: string) {
    const activeJobs = this.activeJobsForUser(userId);
    this.db.prepare("UPDATE job_sessions SET active_started_at = ?, last_activity_at = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND status = 'active'").run(now, now, userId);
    if (activeJobs.length === 0) return;
    const userExists = this.db.prepare("SELECT 1 FROM users WHERE id = ?").get(userId);
    if (!userExists) return;
    const activeJobIdsJson = JSON.stringify(activeJobs.map((job) => job.id).sort());
    const existing = this.db
      .prepare("SELECT id, active_job_ids_json as activeJobIdsJson FROM job_timing_intervals WHERE user_id = ? AND interval_ended_at IS NULL")
      .get(userId) as { id: string; activeJobIdsJson: string } | undefined;
    if (existing) {
      if (existing.activeJobIdsJson === activeJobIdsJson) return;
      this.db.prepare("UPDATE job_timing_intervals SET interval_ended_at = ?, allocated = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(now, existing.id);
    }
    this.db
      .prepare("INSERT INTO job_timing_intervals (id, user_id, active_job_ids_json, interval_started_at) VALUES (?, ?, ?, ?)")
      .run(crypto.randomUUID(), userId, activeJobIdsJson, now);
  }

  private rebalanceActiveSet(userId: string, now: string) {
    this.closeTimingInterval(userId, now);
    this.openTimingInterval(userId, now);
  }

  private getJob(id: string) {
    const row = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.id = ?`
      )
      .get(id) as JobSessionRow | undefined;
    return row ? mapJob(row) : undefined;
  }

  getActiveJobForUser(userId: string) {
    const row = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.user_id = ? AND j.status = 'active'
         ORDER BY j.started_at DESC
         LIMIT 1`
      )
      .get(userId) as JobSessionRow | undefined;
    return row ? mapJob(row) : null;
  }

  listJobsForUser(userId: string) {
    const rows = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.user_id = ?
         ORDER BY j.updated_at DESC, j.started_at DESC
         LIMIT 200`
      )
      .all(userId) as JobSessionRow[];
    return rows.map(mapJob);
  }

  private getPausedJobForAssembly(userId: string, instructionId: string) {
    const row = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.user_id = ? AND j.instruction_id = ? AND j.status = 'paused'
         ORDER BY j.last_activity_at DESC
         LIMIT 1`
      )
      .get(userId, instructionId) as JobSessionRow | undefined;
    return row ? mapJob(row) : null;
  }

  getResumableJobForAssembly(userId: string, instructionId: string, activeThresholdMinutes: number) {
    this.expireStaleActiveSessions(activeThresholdMinutes);
    const rows = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.user_id = ? AND j.instruction_id = ? AND j.status IN ('paused', 'active')
         ORDER BY coalesce(j.paused_at, j.last_activity_at, j.started_at) DESC`
      )
      .all(userId, instructionId) as JobSessionRow[];
    if (rows.length <= 1) return rows[0] ? mapJob(rows[0]) : null;
    const [newest, ...duplicates] = rows;
    const tx = this.db.transaction(() => {
      for (const duplicate of duplicates) this.supersedeJob(userId, duplicate.id);
    });
    tx();
    return mapJob(newest);
  }

  startOrResumeJob(input: { userId: string; instructionId: string; assemblyNumber: string; publication: Publication; startNew?: boolean }) {
    const assemblyNumber = normalizeAssemblyNumber(input.assemblyNumber);
    const tx = this.db.transaction(() => {
      const now = new Date().toISOString();
      this.closeTimingInterval(input.userId, now);
      const activeSame = this.activeJobsForUser(input.userId).find((job) => job.instructionId === input.instructionId && job.publicationId === input.publication.id);
      if (activeSame && !input.startNew) {
        this.openTimingInterval(input.userId, now);
        return { job: mapJob(activeSame), resumed: true, conflict: null };
      }
      const paused = this.getPausedJobForAssembly(input.userId, input.instructionId);
      if (paused && !input.startNew) {
        if (this.activeJobsForUser(input.userId).length >= 2) throw Object.assign(new Error("Pause or complete one of the existing active jobs before starting another."), { status: 409, code: "TWO_ACTIVE_JOB_LIMIT" });
        this.db
          .prepare(
            `UPDATE job_sessions
             SET status = 'active', viewing_status = 'active', active_started_at = ?, paused_at = NULL, ended_at = NULL,
                 last_activity_at = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND user_id = ? AND status = 'paused'`
          )
          .run(now, now, paused.id, input.userId);
        this.openTimingInterval(input.userId, now);
        return { job: this.getJob(paused.id)!, resumed: true, conflict: null };
      }
      if (paused && input.startNew) this.finishJob(input.userId, paused.id, "superseded");
      if (this.activeJobsForUser(input.userId).length >= 2) throw Object.assign(new Error("Pause or complete one of the existing active jobs before starting another."), { status: 409, code: "TWO_ACTIVE_JOB_LIMIT" });
      const id = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO job_sessions
            (id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id,
             pdf_published_at, pdf_checksum, started_at, active_started_at, accumulated_active_seconds, paused_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`
        )
        .run(id, input.userId, input.instructionId, assemblyNumber, input.publication.id, input.publication.id, input.publication.publishedAt, input.publication.id, now, now, now);
      this.openTimingInterval(input.userId, now);
      return { job: this.getJob(id)!, resumed: false, conflict: null };
    });
    return tx();
  }

  completeJob(userId: string, jobId: string) {
    return this.finishJob(userId, jobId, "completed");
  }

  pauseJob(userId: string, jobId: string) {
    return this.finishJob(userId, jobId, "paused");
  }

  supersedeJob(userId: string, jobId: string) {
    return this.finishJob(userId, jobId, "superseded");
  }

  resumeJob(userId: string, jobId: string) {
    const tx = this.db.transaction(() => {
      const now = new Date().toISOString();
      this.closeTimingInterval(userId, now);
      const job = this.getJob(jobId);
      if (!job || job.userId !== userId) return null;
      if (job.status === "active") {
        this.openTimingInterval(userId, now);
        return job;
      }
      if (job.status !== "paused") return job;
      if (this.activeJobsForUser(userId).length >= 2) throw Object.assign(new Error("Pause or complete one of the existing active jobs before resuming another."), { status: 409, code: "TWO_ACTIVE_JOB_LIMIT" });
      this.db
        .prepare(
          `UPDATE job_sessions
           SET status = 'active',
               viewing_status = 'active',
               active_started_at = ?,
               paused_at = NULL,
               ended_at = NULL,
               last_activity_at = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND user_id = ? AND status = 'paused'`
        )
        .run(now, now, jobId, userId);
      this.openTimingInterval(userId, now);
      return this.getJob(jobId)!;
    });
    return tx();
  }

  abandonJob(userId: string, jobId: string, _reason = "Viewing Session Ended") {
    return this.pauseJob(userId, jobId);
  }

  endViewingSession(userId: string, jobId: string) {
    return this.pauseJob(userId, jobId);
  }

  private finishJob(userId: string, jobId: string, status: "paused" | "completed" | "superseded") {
    const job = this.getJob(jobId);
    if (!job || job.userId !== userId) return null;
    if (job.status === "completed") return job;
    if (job.status === "superseded") return job;
    if (job.status === "paused" && status === "paused") return job;
    const now = new Date().toISOString();
    const intervalClosed = this.closeTimingInterval(userId, now);
    const refreshed = this.getJob(jobId) ?? job;
    const accumulated = intervalClosed ? refreshed.accumulatedActiveSeconds : this.activeSecondsAt(refreshed, now);
    const completedAt = status === "completed" ? now : job.completedAt;
    const endedAt = status === "completed" ? now : job.endedAt;
    const pausedAt = status === "paused" ? now : job.pausedAt;
    const supersededAt = status === "superseded" ? now : null;
    this.db
      .prepare(
        `UPDATE job_sessions
         SET status = ?,
             viewing_status = ?,
             active_started_at = NULL,
             accumulated_active_seconds = ?,
             paused_at = ?,
             ended_at = ?,
             completed_at = ?,
             total_elapsed_seconds = ?,
             active_viewing_seconds = ?,
             superseded_at = coalesce(superseded_at, ?),
             last_activity_at = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND user_id = ? AND status IN ('active', 'paused')`
      )
      .run(status, status, accumulated, pausedAt, endedAt, completedAt, accumulated, accumulated, supersededAt, now, jobId, userId);
    this.openTimingInterval(userId, now);
    return this.getJob(jobId)!;
  }

  heartbeatJob(userId: string, jobId: string) {
    const now = new Date().toISOString();
    const result = this.db
      .prepare("UPDATE job_sessions SET last_activity_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND status = 'active'")
      .run(now, jobId, userId);
    if (result.changes > 0) {
      return this.getJob(jobId)!;
    }
    const job = this.getJob(jobId);
    return job?.userId === userId ? job : null;
  }

  expireStaleActiveSessions(activeThresholdMinutes: number) {
    const cutoff = new Date(Date.now() - activeThresholdMinutes * 2 * 60_000).toISOString();
    const stale = this.db
      .prepare("SELECT id, user_id as userId FROM job_sessions WHERE status = 'active' AND last_activity_at < ?")
      .all(cutoff) as Array<{ id: string; userId: string }>;
    for (const job of stale) this.pauseJob(job.userId, job.id);
    return stale.length;
  }

  activeSessions(activeThresholdMinutes: number): ActiveViewingSession[] {
    this.expireStaleActiveSessions(activeThresholdMinutes);
    const now = Date.now();
    const staleCutoff = new Date(now - activeThresholdMinutes * 60_000).toISOString();
    const visibleCutoff = new Date(now - activeThresholdMinutes * 2 * 60_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT ${jobColumns},
                (SELECT page_number
                 FROM job_page_timings p
                 WHERE p.job_session_id = j.id
                 ORDER BY p.last_viewed_at DESC
                 LIMIT 1) as currentPage
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.status = 'active' AND j.last_activity_at >= ?
         ORDER BY j.last_activity_at DESC`
      )
      .all(visibleCutoff) as Array<JobSessionRow & { currentPage: number | null }>;
    return rows.map((row) => {
      const currentElapsedSeconds = this.activeSecondsAt(row, new Date().toISOString());
      return {
        ...mapJob(row),
        totalElapsedSeconds: currentElapsedSeconds,
        activeViewingSeconds: currentElapsedSeconds,
        currentElapsedSeconds,
        currentPage: row.currentPage ?? null,
        connectionStatus: row.lastActivityAt >= staleCutoff ? "current" : "stale"
      };
    });
  }

  cleanupExpiredTimeData(retentionDays: number) {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const tx = this.db.transaction(() => {
      const expired = this.db
        .prepare(
          `SELECT id FROM job_sessions
           WHERE status <> 'active'
             AND coalesce(ended_at, completed_at) IS NOT NULL
             AND coalesce(ended_at, completed_at) < ?`
        )
        .all(cutoff) as Array<{ id: string }>;
      const ids = expired.map((row) => row.id);
      let pageTimeRecordsRemoved = 0;
      let timingUpdatesRemoved = 0;
      let viewingSessionsRemoved = 0;
      if (ids.length > 0) {
        const placeholders = ids.map(() => "?").join(",");
        pageTimeRecordsRemoved = (this.db.prepare(`DELETE FROM job_page_timings WHERE job_session_id IN (${placeholders})`).run(...ids).changes);
        timingUpdatesRemoved = (this.db.prepare(`DELETE FROM job_timing_updates WHERE job_session_id IN (${placeholders})`).run(...ids).changes);
        viewingSessionsRemoved = (this.db.prepare(`DELETE FROM job_sessions WHERE id IN (${placeholders})`).run(...ids).changes);
      }
      this.db
        .prepare("INSERT INTO audit_events (id, event_type, metadata_json) VALUES (?, ?, ?)")
        .run(
          crypto.randomUUID(),
          "time_retention_cleanup",
          JSON.stringify({
            cleanupTimestamp: new Date().toISOString(),
            cutoffTimestamp: cutoff,
            viewingSessionsRemoved,
            pageTimeRecordsRemoved,
            otherTimingRecordsRemoved: timingUpdatesRemoved,
            success: true
          })
        );
      return { cutoff, viewingSessionsRemoved, pageTimeRecordsRemoved, otherTimingRecordsRemoved: timingUpdatesRemoved };
    });
    const result = tx();
    if (process.env.NODE_ENV === "development") console.info("Time retention cleanup complete", result);
    return result;
  }

  recordPageTiming(input: {
    userId: string;
    jobSessionId: string;
    instructionId: string;
    publicationId: string;
    pageNumber: number;
    clientTimingSessionId: string;
    sequence: number;
    cumulativeActiveSeconds: number;
    viewedAt: string;
  }) {
    const cumulative = Math.max(0, Math.floor(input.cumulativeActiveSeconds));
    if (cumulative > 12 * 60 * 60) throw Object.assign(new Error("Timing Update Is Implausibly Large."), { status: 400, code: "INVALID_TIMING" });
    const job = this.getJob(input.jobSessionId);
    if (!job || job.userId !== input.userId) throw Object.assign(new Error("Job Session Not Found."), { status: 404, code: "JOB_NOT_FOUND" });
    if (job.status !== "active") throw Object.assign(new Error("Timing Cannot Be Recorded For A Non-Active Job."), { status: 409, code: "JOB_NOT_ACTIVE" });
    if (job.instructionId !== input.instructionId || job.publicationId !== input.publicationId) {
      throw Object.assign(new Error("Timing Does Not Match The Active Viewing Session Publication."), { status: 409, code: "TIMING_PUBLICATION_MISMATCH" });
    }
    const tx = this.db.transaction(() => {
      const previous = this.db
        .prepare(
          `SELECT last_sequence as lastSequence, cumulative_active_seconds as cumulativeActiveSeconds
           FROM job_timing_updates
           WHERE job_session_id = ? AND client_timing_session_id = ? AND page_number = ?`
        )
        .get(input.jobSessionId, input.clientTimingSessionId, input.pageNumber) as { lastSequence: number; cumulativeActiveSeconds: number } | undefined;
      if (previous && input.sequence <= previous.lastSequence) return;
      const delta = Math.max(0, cumulative - (previous?.cumulativeActiveSeconds ?? 0));
      if (delta > 60 * 60) throw Object.assign(new Error("Timing Delta Is Implausibly Large."), { status: 400, code: "INVALID_TIMING_DELTA" });
      const activeJobCount = this.activeJobsForUser(input.userId).length;
      if (activeJobCount <= 0) return;
      const allocatedDelta = Math.floor(delta / activeJobCount);
      this.db
        .prepare(
          `INSERT INTO job_timing_updates
            (job_session_id, client_timing_session_id, page_number, last_sequence, cumulative_active_seconds)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(job_session_id, client_timing_session_id, page_number) DO UPDATE SET
             last_sequence = excluded.last_sequence,
             cumulative_active_seconds = max(job_timing_updates.cumulative_active_seconds, excluded.cumulative_active_seconds),
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(input.jobSessionId, input.clientTimingSessionId, input.pageNumber, input.sequence, cumulative);
      if (allocatedDelta <= 0) return;
      this.db
        .prepare(
          `INSERT INTO job_page_timings
            (job_session_id, user_id, instruction_id, assembly_number, publication_id, pdf_generation_id,
             page_number, active_seconds, first_viewed_at, last_viewed_at, last_client_timing_session_id, last_sequence)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(job_session_id, page_number) DO UPDATE SET
             active_seconds = active_seconds + ?,
             last_viewed_at = excluded.last_viewed_at,
             last_client_timing_session_id = excluded.last_client_timing_session_id,
             last_sequence = max(job_page_timings.last_sequence, excluded.last_sequence),
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(
          input.jobSessionId,
          input.userId,
          job.instructionId,
          job.assemblyNumber,
          job.publicationId,
          job.pdfGenerationId,
          input.pageNumber,
          allocatedDelta,
          input.viewedAt,
          input.viewedAt,
          input.clientTimingSessionId,
          input.sequence,
          allocatedDelta
        );
      this.db
        .prepare(
          `UPDATE job_sessions
           SET last_activity_at = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(input.viewedAt, input.jobSessionId);
    });
    tx();
  }

  dashboard(rangeInput: { days?: number; from?: string; to?: string; sort?: string; retentionDays?: number }): TimeDashboardRow[] {
    const range = dateRange(rangeInput, rangeInput.retentionDays);
    const rows = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.started_at >= ? AND j.started_at <= ?`
      )
      .all(range.from, range.to) as JobSessionRow[];
    const instructions = this.db.prepare("SELECT id, part_number as assemblyNumber, title FROM instructions WHERE archived_at IS NULL").all() as Array<{ id: string; assemblyNumber: string; title: string }>;
    const byInstruction = new Map<string, JobSessionRow[]>();
    for (const row of rows) {
      const values = byInstruction.get(row.instructionId) ?? [];
      values.push(row);
      byInstruction.set(row.instructionId, values);
    }
    const result = instructions.map((instruction) => {
      const jobs = byInstruction.get(instruction.id) ?? [];
      const sessions = jobs.filter((job) => this.isValidEndedViewingSession(job));
      const durations = sessions.map((job) => job.accumulatedActiveSeconds);
      const activeViewing = sessions.map((job) => job.activeViewingSeconds);
      return {
        instructionId: instruction.id,
        assemblyNumber: instruction.assemblyNumber,
        instructionName: instruction.title,
        completedJobCount: sessions.length,
        activeJobCount: jobs.filter((job) => job.status === "active").length,
        abandonedJobCount: jobs.filter((job) => job.status === "paused" || job.status === "superseded").length,
        averageCompletedJobSeconds: average(durations),
        maximumCompletedJobSeconds: durations.length ? Math.max(...durations) : null,
        averageActiveViewingSeconds: average(activeViewing),
        mostRecentCompletedAt: sessions.map((job) => job.completedAt).filter(Boolean).sort().at(-1) ?? null,
        insufficientData: sessions.length < 3
      } satisfies TimeDashboardRow;
    });
    const sort = rangeInput.sort ?? "average";
    return result.filter((row) => row.completedJobCount > 0).sort((a, b) => {
      if (sort === "assembly") return a.assemblyNumber.localeCompare(b.assemblyNumber);
      if (sort === "average") return (b.averageCompletedJobSeconds ?? -1) - (a.averageCompletedJobSeconds ?? -1);
      if (sort === "maximum") return (b.maximumCompletedJobSeconds ?? -1) - (a.maximumCompletedJobSeconds ?? -1);
      if (sort === "count") return b.completedJobCount - a.completedJobCount;
      if (sort === "activeViewing") return (b.averageActiveViewingSeconds ?? -1) - (a.averageActiveViewingSeconds ?? -1);
      return (b.averageCompletedJobSeconds ?? -1) - (a.averageCompletedJobSeconds ?? -1);
    });
  }

  assemblyDetail(instructionId: string, rangeInput: { days?: number; from?: string; to?: string; generation?: string; retentionDays?: number }): AssemblyTimeDetail | null {
    const instruction = this.db
      .prepare("SELECT id, part_number as assemblyNumber, title as instructionName FROM instructions WHERE id = ?")
      .get(instructionId) as { id: string; assemblyNumber: string; instructionName: string } | undefined;
    if (!instruction) return null;
    const range = dateRange(rangeInput, rangeInput.retentionDays);
    const sessions = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE j.instruction_id = ? AND j.started_at >= ? AND j.started_at <= ?
         ORDER BY coalesce(j.ended_at, j.completed_at, j.last_activity_at) DESC`
      )
      .all(instructionId, range.from, range.to) as JobSessionRow[];
    // Production execution intentionally pauses its viewing session when work is
    // submitted for review. Those ended sessions still contain authoritative
    // page observations even though the legacy viewing status is not "completed".
    const endedObservedSessions = sessions.filter((job) =>
      job.status !== "active"
      && job.accumulatedActiveSeconds >= minimumValidSessionSeconds
      && job.accumulatedActiveSeconds <= maximumValidSessionSeconds
    );
    const currentPublication = this.db.prepare("SELECT current_publication_id as id FROM instructions WHERE id = ?").get(instructionId) as { id: string | null } | undefined;
    const generation = rangeInput.generation ?? currentPublication?.id ?? "";
    const observedSessionIds = endedObservedSessions.map((job) => job.id);
    const pages = observedSessionIds.length
      ? (this.db
          .prepare(
            `SELECT page_number as pageNumber, active_seconds as activeSeconds, pdf_generation_id as pdfGenerationId
             FROM job_page_timings
             WHERE instruction_id = ? AND pdf_generation_id = ? AND job_session_id IN (${observedSessionIds.map(() => "?").join(",")})`
          )
          .all(instructionId, generation, ...observedSessionIds) as Array<{ pageNumber: number; activeSeconds: number; pdfGenerationId: string }>)
      : [];
    const observedIdsWithPageData = new Set(
      pages.length
        ? (this.db.prepare(
            `SELECT DISTINCT job_session_id as jobSessionId
             FROM job_page_timings
             WHERE instruction_id = ? AND pdf_generation_id = ? AND job_session_id IN (${observedSessionIds.map(() => "?").join(",")})`
          ).all(instructionId, generation, ...observedSessionIds) as Array<{ jobSessionId: string }>).map((row) => row.jobSessionId)
        : []
    );
    const observedSessions = endedObservedSessions.filter((job) => observedIdsWithPageData.has(job.id));
    const elapsedValues = observedSessions.map((job) => job.accumulatedActiveSeconds);
    const activeViewingValues = observedSessions.map((job) => job.activeViewingSeconds);
    const summary: TimeDashboardRow = {
      instructionId: instruction.id,
      assemblyNumber: instruction.assemblyNumber,
      instructionName: instruction.instructionName,
      completedJobCount: observedSessions.length,
      activeJobCount: sessions.filter((job) => job.status === "active").length,
      abandonedJobCount: sessions.filter((job) => job.status === "paused" || job.status === "superseded").length,
      averageCompletedJobSeconds: average(elapsedValues),
      maximumCompletedJobSeconds: elapsedValues.length ? Math.max(...elapsedValues) : null,
      averageActiveViewingSeconds: average(activeViewingValues),
      mostRecentCompletedAt: observedSessions.map((job) => job.completedAt ?? job.endedAt).filter((value): value is string => Boolean(value)).sort().at(-1) ?? null,
      insufficientData: observedSessions.length < 3
    };
    const pageMap = new Map<number, number[]>();
    for (const page of pages) {
      const values = pageMap.get(page.pageNumber) ?? [];
      values.push(page.activeSeconds);
      pageMap.set(page.pageNumber, values);
    }
    const pageSummary: PageTimeSummaryRow[] = [...pageMap.entries()]
      .map(([pageNumber, values]) => ({
        pageNumber,
        averageActiveViewingSeconds: average(values) ?? 0,
        maximumActiveViewingSeconds: Math.max(...values),
        totalActiveViewingSeconds: values.reduce((sum, value) => sum + value, 0),
        viewedJobCount: values.length,
        completedJobViewPercent: observedSessions.length ? Math.round((values.length / observedSessions.length) * 100) : 0,
        pdfGenerationId: generation,
        insufficientData: values.length < 3
      }))
      .sort((a, b) => b.averageActiveViewingSeconds - a.averageActiveViewingSeconds);
    const byTech = new Map<string, JobSessionRow[]>();
    for (const job of observedSessions) {
      const jobs = byTech.get(job.userId) ?? [];
      jobs.push(job);
      byTech.set(job.userId, jobs);
    }
    const technicianSummary: TechnicianTimeSummaryRow[] = [...byTech.entries()].map(([userId, jobs]) => ({
      technicianUserId: userId,
      technicianName: jobs[0]?.technicianName ?? "Unknown Technician",
      completedJobCount: jobs.length,
      averageCompletedJobSeconds: average(jobs.map((job) => job.accumulatedActiveSeconds)),
      averageActiveViewingSeconds: average(jobs.map((job) => job.activeViewingSeconds))
    }));
    const recentJobs = this.fullLog({ instructionId, from: range.from, to: range.to, generation }).jobs.slice(0, 100);
    return {
      summary,
      quality: {
        passes: 0,
        fails: 0,
        totalReviews: 0,
        passRate: null,
        passFailRatio: { passes: 0, fails: 0 },
        ipqc: { passes: 0, fails: 0 },
        finalQc: { passes: 0, fails: 0 }
      },
      minimumCompletedJobSeconds: observedSessions.length ? Math.min(...observedSessions.map((job) => job.accumulatedActiveSeconds)) : null,
      pageSummary,
      technicianSummary,
      recentJobs
    };
  }

  fullLog(filters: { instructionId?: string; technicianUserId?: string; status?: JobSessionStatus | "all"; from?: string; to?: string; generation?: string; minSeconds?: number; maxSeconds?: number; retentionDays?: number }): FullTimeLogResult {
    const range = dateRange({ from: filters.from, to: filters.to, days: 30 }, filters.retentionDays);
    const clauses = [
      "j.started_at >= ?",
      "j.started_at <= ?",
      "j.status <> 'active'",
      "j.accumulated_active_seconds >= ?",
      "j.accumulated_active_seconds <= ?"
    ];
    const params: unknown[] = [range.from, range.to, minimumValidSessionSeconds, maximumValidSessionSeconds];
    if (filters.instructionId) {
      clauses.push("j.instruction_id = ?");
      params.push(filters.instructionId);
    }
    if (filters.technicianUserId) {
      clauses.push("j.user_id = ?");
      params.push(filters.technicianUserId);
    }
    if (filters.status && filters.status !== "all") {
      clauses.push("j.status = ?");
      params.push(filters.status);
    }
    if (filters.generation) {
      clauses.push("j.pdf_generation_id = ?");
      params.push(filters.generation);
    }
    if (filters.minSeconds !== undefined) {
      clauses.push("j.accumulated_active_seconds >= ?");
      params.push(filters.minSeconds);
    }
    if (filters.maxSeconds !== undefined) {
      clauses.push("j.accumulated_active_seconds <= ?");
      params.push(filters.maxSeconds);
    }
    const jobs = this.db
      .prepare(
        `SELECT ${jobColumns}
         FROM job_sessions j
         JOIN instructions i ON i.id = j.instruction_id
         LEFT JOIN users u ON u.id = j.user_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY j.started_at DESC
         LIMIT 1000`
      )
      .all(...params) as JobSessionRow[];
    const jobIds = jobs.map((job) => job.id);
    const pageTimings: JobSessionPageTiming[] = jobIds.length
      ? (this.db
          .prepare(
            `SELECT job_session_id as jobSessionId,
                    page_number as pageNumber,
                    active_seconds as activeSeconds,
                    first_viewed_at as firstViewedAt,
                    last_viewed_at as lastViewedAt,
                    1 as visitCount,
                    pdf_generation_id as pdfGenerationId
             FROM job_page_timings
             WHERE job_session_id IN (${jobIds.map(() => "?").join(",")})
             ORDER BY job_session_id, page_number`
          )
          .all(...jobIds) as JobSessionPageTiming[])
      : [];
    return { jobs: jobs.map(mapJob), pageTimings };
  }
}

export class InstructionRepository {
  private db = getDb();

  listInstructions(): Instruction[] {
    return this.db
      .prepare(`SELECT ${instructionColumns} FROM instructions i
                WHERE i.archived_at IS NULL
                  AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')
                ORDER BY i.part_number`)
      .all()
      .map((row) => mapInstruction(row as InstructionRow)!);
  }

  listArchivedInstructions(): ArchivedInstructionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT ${instructionColumns},
                latest.version_number as latestPublishedVersion,
                latest.published_at as latestPublishedAt,
                coalesce(version_counts.versionCount, 0) as versionCount,
                CASE WHEN
                  coalesce(job_counts.count, 0) +
                  coalesce(job_page_counts.count, 0) +
                  coalesce(view_counts.count, 0) +
                  coalesce(page_counts.count, 0) +
                  coalesce(work_order_counts.count, 0) > 0
                THEN 1 ELSE 0 END as hasHistoricalRecords
         FROM instructions i
         LEFT JOIN (
           SELECT instruction_id, COUNT(*) as versionCount
           FROM document_versions
           GROUP BY instruction_id
         ) version_counts ON version_counts.instruction_id = i.id
         LEFT JOIN (
           SELECT instruction_id, version_number, published_at
           FROM document_versions
           WHERE (instruction_id, published_at) IN (
             SELECT instruction_id, MAX(published_at)
             FROM document_versions
             GROUP BY instruction_id
           )
         ) latest ON latest.instruction_id = i.id
         LEFT JOIN (SELECT instruction_id, COUNT(*) as count FROM job_sessions GROUP BY instruction_id) job_counts ON job_counts.instruction_id = i.id
         LEFT JOIN (SELECT instruction_id, COUNT(*) as count FROM job_page_timings GROUP BY instruction_id) job_page_counts ON job_page_counts.instruction_id = i.id
         LEFT JOIN (SELECT instruction_id, COUNT(*) as count FROM technician_view_sessions GROUP BY instruction_id) view_counts ON view_counts.instruction_id = i.id
         LEFT JOIN (SELECT instruction_id, COUNT(*) as count FROM technician_page_timings GROUP BY instruction_id) page_counts ON page_counts.instruction_id = i.id
         LEFT JOIN (SELECT instruction_id, COUNT(*) as count FROM work_orders GROUP BY instruction_id) work_order_counts ON work_order_counts.instruction_id = i.id
         WHERE i.archived_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')
         ORDER BY i.archived_at DESC, i.part_number`
      )
      .all() as ArchivedInstructionRow[];
    return rows.map((row) => ({ ...row, requiresIpqc: Boolean(row.requiresIpqc), versionCount: Number(row.versionCount), hasHistoricalRecords: Boolean(row.hasHistoricalRecords) }));
  }

  getInstruction(id: string): Instruction | undefined {
    return mapInstruction(this.db.prepare(
      `SELECT ${instructionColumns} FROM instructions i WHERE i.id = ?
       AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')`
    ).get(id) as InstructionRow | undefined) as Instruction | undefined;
  }

  getInstructionByPart(partNumber: string): Instruction | undefined {
    return this.getInstructionByAssemblyNumber(partNumber);
  }

  getInstructionByAssemblyNumber(assemblyNumber: string): Instruction | undefined {
    return mapInstruction(this.db
      .prepare(`SELECT ${instructionColumns} FROM instructions i WHERE i.part_number = ? AND i.archived_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')`)
      .get(normalizeAssemblyNumber(assemblyNumber)) as InstructionRow | undefined) as Instruction | undefined;
  }

  getReservedInstructionByAssemblyNumber(assemblyNumber: string): Instruction | undefined {
    return mapInstruction(this.db
      .prepare(`SELECT ${instructionColumns} FROM instructions i WHERE i.part_number = ?`)
      .get(normalizeAssemblyNumber(assemblyNumber)) as InstructionRow | undefined) as Instruction | undefined;
  }

  searchTechnicianInstructions(search: string) {
    const normalized = search.trim().toLowerCase();
    if (!normalized) return [];
    const pattern = containsLikePattern(normalized);
    return this.db.prepare(
      `SELECT i.id as instructionId, i.part_number as assemblyNumber, i.title,
              (SELECT wo.work_order_number
               FROM work_orders wo
               WHERE wo.instruction_id = i.id
                 AND lower(wo.work_order_number) LIKE ? ESCAPE '\\'
               ORDER BY CASE WHEN lower(wo.work_order_number) = ? THEN 0 ELSE 1 END, wo.work_order_number
               LIMIT 1) as workOrderNumber
       FROM instructions i
       WHERE i.archived_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = i.id AND deletion.state <> 'CLEANUP_COMPLETE')
         AND (lower(i.part_number) LIKE ? ESCAPE '\\'
           OR lower(i.title) LIKE ? ESCAPE '\\'
           OR EXISTS (
             SELECT 1 FROM work_orders matching_work_order
             WHERE matching_work_order.instruction_id = i.id
               AND lower(matching_work_order.work_order_number) LIKE ? ESCAPE '\\'
           ))
       ORDER BY i.part_number`
    ).all(pattern, normalized, pattern, pattern, pattern) as Array<{ instructionId: string; assemblyNumber: string; title: string; workOrderNumber: string | null }>;
  }

  createInstruction(input: {
    title: string;
    partNumber: string;
    jobType: string;
    workOrderPattern: string;
    formalRevision: string;
    sourceProvider: SourceProvider;
    sourceDocumentId: string;
    sourceDocumentUrl: string;
    description?: string | null;
  }): Instruction {
    const id = crypto.randomUUID();
    const existingAssemblyOwner = this.getReservedInstructionByAssemblyNumber(input.partNumber);
    if (existingAssemblyOwner) throw assemblyNumberConflict(existingAssemblyOwner);
    this.db
      .prepare(
        `INSERT INTO instructions
          (id, part_number, title, job_type, work_order_pattern, current_revision,
           source_provider, source_doc_id, source_doc_url, description)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        normalizeAssemblyNumber(input.partNumber),
        input.title,
        input.jobType,
        normalizeAssemblyNumber(input.workOrderPattern),
        input.formalRevision.toUpperCase(),
        input.sourceProvider,
        input.sourceDocumentId,
        input.sourceDocumentUrl,
        input.description ?? null
      );

    return this.getInstruction(id)!;
  }

  removeUnpublishedInstructionCreatedByImport(id: string, sourceDocumentId: string) {
    return this.db
      .prepare(
        `DELETE FROM instructions
         WHERE id = ?
           AND source_doc_id = ?
           AND current_publication_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM publications WHERE instruction_id = instructions.id)
           AND NOT EXISTS (SELECT 1 FROM document_versions WHERE instruction_id = instructions.id)`
      )
      .run(id, sourceDocumentId).changes === 1;
  }

  updateInstruction(
    id: string,
    input: Partial<Pick<Instruction, "title" | "partNumber" | "jobType" | "workOrderPattern" | "formalRevision" | "description">>
  ): Instruction | undefined {
    const existing = this.getInstruction(id);
    if (!existing) return undefined;
    this.db
      .prepare(
        `UPDATE instructions
         SET title = ?, part_number = ?, job_type = ?, work_order_pattern = ?, current_revision = ?,
             description = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(
        input.title ?? existing.title,
        normalizeAssemblyNumber(input.partNumber ?? existing.partNumber),
        input.jobType ?? existing.jobType,
        normalizeAssemblyNumber(input.workOrderPattern ?? existing.workOrderPattern),
        (input.formalRevision ?? existing.formalRevision).toUpperCase(),
        input.description ?? existing.description,
        id
      );
    return this.getInstruction(id);
  }

  setRequiresIpqc(id: string, requiresIpqc: boolean) {
    const result = this.db.prepare("UPDATE instructions SET requires_ipqc = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND archived_at IS NULL").run(requiresIpqc ? 1 : 0, id);
    return result.changes === 1 ? this.getInstruction(id) : undefined;
  }

  updateCurrentRevision(id: string, revision: string) {
    const normalizedRevision = revision.trim().toUpperCase();
    const existing = this.getInstruction(id);
    if (!existing) return undefined;
    const tx = this.db.transaction(() => {
      const currentPublication = existing.currentPublicationId
        ? this.db.prepare("SELECT id FROM publications WHERE id = ? AND instruction_id = ?").get(existing.currentPublicationId, id) as { id: string } | undefined
        : undefined;
      if (currentPublication) {
        const conflict = this.db.prepare(
          `SELECT id FROM document_versions
           WHERE instruction_id = ? AND version_number = ? AND coalesce(publication_id, '') <> ?
           LIMIT 1`
        ).get(id, normalizedRevision, currentPublication.id) as { id: string } | undefined;
        if (conflict) throw Object.assign(new Error("That revision already exists for this MWI."), { status: 409, code: "REVISION_ALREADY_EXISTS" });
        this.db.prepare("UPDATE publications SET formal_revision = ? WHERE id = ?").run(normalizedRevision, currentPublication.id);
        this.db.prepare("UPDATE document_versions SET version_number = ? WHERE publication_id = ?").run(normalizedRevision, currentPublication.id);
      }
      this.db.prepare("UPDATE instructions SET current_revision = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(normalizedRevision, id);
      return this.getInstruction(id)!;
    });
    return tx.immediate();
  }

  updateSource(id: string, input: { sourceProvider: SourceProvider; sourceDocumentId: string; sourceDocumentUrl: string }) {
    this.db
      .prepare(
        `UPDATE instructions
         SET source_provider = ?, source_doc_id = ?, source_doc_url = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`
      )
      .run(input.sourceProvider, input.sourceDocumentId, input.sourceDocumentUrl, id);
    return this.getInstruction(id);
  }

  archiveInstruction(id: string, archivedBy?: { id: string; displayName: string } | null): boolean {
    const archivedByUserId = archivedBy?.id && this.db.prepare("SELECT id FROM users WHERE id = ?").get(archivedBy.id) ? archivedBy.id : null;
    const tx = this.db.transaction(() => {
      const result = this.db
        .prepare(
          `UPDATE instructions
           SET archived_at = coalesce(archived_at, CURRENT_TIMESTAMP),
               archived_by_user_id = coalesce(archived_by_user_id, ?),
               archived_by_snapshot = coalesce(archived_by_snapshot, ?),
               status = 'archived',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(archivedByUserId, archivedBy?.displayName ?? null, id);
      this.db.prepare("UPDATE documents SET archived_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
      this.db.prepare("UPDATE document_versions SET status = 'archived' WHERE instruction_id = ?").run(id);
      return result.changes > 0;
    });
    return tx();
  }

  restoreInstruction(id: string): Instruction | undefined {
    const existing = this.getInstruction(id);
    if (!existing) return undefined;
    if (!existing.archivedAt) return existing;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `UPDATE instructions
           SET archived_at = NULL,
               archived_by_user_id = NULL,
               archived_by_snapshot = NULL,
               status = CASE WHEN current_publication_id IS NULL THEN 'never_published' ELSE 'published' END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(id);
      this.db.prepare("UPDATE documents SET archived_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
      this.db
        .prepare(
          `UPDATE document_versions
           SET status = CASE WHEN publication_id = (SELECT current_publication_id FROM instructions WHERE id = ?) THEN 'published' ELSE 'superseded' END
           WHERE instruction_id = ?`
        )
        .run(id, id);
    });
    tx();
    return this.getInstruction(id);
  }

  permanentlyDeleteInstruction(id: string): Instruction | undefined {
    const existing = this.getInstruction(id);
    if (!existing) return undefined;
    const history = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM publications WHERE instruction_id = ?) as publications,
           (SELECT COUNT(*) FROM document_versions WHERE instruction_id = ?) as versions,
           (SELECT COUNT(*) FROM published_artifacts pa JOIN document_versions dv ON dv.id = pa.document_version_id WHERE dv.instruction_id = ?) as artifacts`
      )
      .get(id, id, id) as { publications: number; versions: number; artifacts: number };
    if (existing.currentPublicationId || existing.lastPublishedAt || history.publications > 0 || history.versions > 0 || history.artifacts > 0) {
      throw Object.assign(new Error("Published Work Instructions cannot be permanently deleted. Archive this instruction to preserve its controlled history."), {
        status: 409,
        code: "PUBLISHED_INSTRUCTION_ARCHIVE_ONLY"
      });
    }

    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM document_sources WHERE document_id = ?").run(id);
      this.db.prepare("DELETE FROM documents WHERE id = ?").run(id);
      const result = this.db.prepare("DELETE FROM instructions WHERE id = ?").run(id);
      return result.changes > 0;
    });
    try {
      tx();
    } catch (error) {
      const typed = error as Error & { code?: string };
      if (typed.code?.startsWith("SQLITE_CONSTRAINT") || typed.message.includes("SQLITE_CONSTRAINT") || typed.message.includes("FOREIGN KEY constraint failed")) {
        throw Object.assign(new Error("Work Instruction could not be permanently deleted because related records still reference it."), {
          status: 409,
          code: "INSTRUCTION_DELETE_CONSTRAINT"
        });
      }
      throw error;
    }
    return existing;
  }

  permanentlyDeleteArchivedInstruction(id: string): ArchivedInstructionSummary | undefined {
    const existing = this.listArchivedInstructions().find((instruction) => instruction.id === id);
    if (!existing) return undefined;
    if (!existing.archivedAt) {
      throw Object.assign(new Error("Only archived Work Instructions can be permanently deleted."), {
        status: 409,
        code: "INSTRUCTION_NOT_ARCHIVED"
      });
    }
    const artifactRows = this.db.prepare(
      `SELECT artifact_path as artifactPath FROM document_versions WHERE instruction_id = ?
       UNION
       SELECT pa.artifact_path as artifactPath
       FROM published_artifacts pa
       JOIN document_versions dv ON dv.id = pa.document_version_id
       WHERE dv.instruction_id = ?
       UNION
       SELECT snapshot_path as artifactPath FROM publications WHERE instruction_id = ?
       UNION
       SELECT qv.artifact_path as artifactPath
       FROM qc_document_versions qv JOIN qc_documents q ON q.id = qv.qc_document_id
       WHERE q.instruction_id = ?
       UNION
       SELECT published_pdf_path as artifactPath FROM qc_documents WHERE instruction_id = ?`
    ).all(id, id, id, id, id) as Array<{ artifactPath: string | null }>;
    const files = [...new Set(artifactRows.flatMap((row) => {
      const rawPath = typeof row.artifactPath === "string" ? row.artifactPath.trim() : "";
      return rawPath ? [path.resolve(rawPath)] : [];
    }))];
    for (const file of files) {
      if (!isSafeStoredPdfPath(file)) {
        throw Object.assign(new Error("Archived Work Instruction has an invalid stored PDF path and was not deleted."), {
          status: 409,
          code: "INVALID_STORAGE_PATH"
        });
      }
      if (fs.existsSync(file)) {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          throw Object.assign(new Error("Archived Work Instruction has an invalid stored PDF path and was not deleted."), {
            status: 409,
            code: "INVALID_STORAGE_PATH"
          });
        }
      }
    }

    const operationId = crypto.randomUUID();
    const quarantineDir = path.join(env.dataDir, "pending-deletes", operationId);
    if (path.parse(quarantineDir).root.toLowerCase() !== path.parse(env.dataDir).root.toLowerCase()) {
      throw Object.assign(new Error("Deletion quarantine must be on the same volume as application data."), { status: 409, code: "DELETE_QUARANTINE_VOLUME_MISMATCH" });
    }
    const artifacts: DeletionArtifactPlan[] = files.flatMap((file) => {
      if (!fs.existsSync(file)) return [];
      return [{
        originalPath: file,
        quarantinePath: path.join(quarantineDir, `${crypto.randomUUID()}-${path.basename(file)}`),
        checksum: storedArtifactChecksum(file)
      }];
    });
    const graphSnapshot = {
      instruction: existing,
      publications: this.db.prepare("SELECT * FROM publications WHERE instruction_id = ?").all(id),
      documentVersions: this.db.prepare("SELECT * FROM document_versions WHERE instruction_id = ?").all(id),
      acknowledgements: this.db.prepare("SELECT * FROM technician_acknowledgements WHERE document_version_id IN (SELECT id FROM document_versions WHERE instruction_id = ?)").all(id),
      productionJobs: this.db.prepare("SELECT * FROM production_jobs WHERE instruction_id = ?").all(id),
      qcDocuments: this.db.prepare("SELECT * FROM qc_documents WHERE instruction_id = ?").all(id)
    };
    this.db.prepare(
      `INSERT INTO deletion_operations
        (id, entity_type, entity_id, state, entity_snapshot_json, artifacts_json, quarantine_dir)
       VALUES (?, 'instruction', ?, 'PENDING', ?, ?, ?)`
    ).run(operationId, id, JSON.stringify(graphSnapshot), JSON.stringify(artifacts), quarantineDir);
    try {
      recoverDeletionOperations(this.db, operationId);
    } catch (error) {
      const typed = error as Error & { code?: string };
      if (typed.code?.startsWith("SQLITE_CONSTRAINT") || typed.message.includes("FOREIGN KEY constraint failed")) {
        throw Object.assign(new Error("Work Instruction deletion is pending because a related record could not be removed safely."), {
          status: 409,
          code: "INSTRUCTION_DELETE_CONSTRAINT"
        });
      }
      throw error;
    }
    return existing;
  }

  getCurrentPublication(instructionId: string): Publication | undefined {
    const row = this.db
      .prepare(`SELECT ${publicationColumns} FROM publications WHERE instruction_id = ? AND is_current = 1`)
      .get(instructionId) as (Publication & { isCurrent: number }) | undefined;
    return withPublicationUrl(row);
  }

  resolveByAssemblyNumber(assemblyNumber: string): ResolvedInstruction | undefined {
    const instruction = this.getInstructionByAssemblyNumber(assemblyNumber);
    if (!instruction) return undefined;
    return {
      assemblyNumber: instruction.assemblyNumber,
      instruction,
      publication: this.getCurrentPublication(instruction.id) ?? null
    };
  }

  getPublication(publicationId: string): Publication | undefined {
    const row = this.db
      .prepare(
        `SELECT ${publicationColumns} FROM publications
         WHERE id = ?
           AND NOT EXISTS (SELECT 1 FROM deletion_operations deletion WHERE deletion.entity_type = 'instruction' AND deletion.entity_id = publications.instruction_id AND deletion.state <> 'CLEANUP_COMPLETE')`
      )
      .get(publicationId) as (Publication & { isCurrent: number }) | undefined;
    return withPublicationUrl(row);
  }

  listPublications(instructionId: string): Publication[] {
    return this.db
      .prepare(`SELECT ${publicationColumns} FROM publications WHERE instruction_id = ? ORDER BY published_at DESC`)
      .all(instructionId)
      .map((row) => withPublicationUrl(row as Publication & { isCurrent: number })!) as Publication[];
  }

  listDocumentVersions(instructionId: string): DocumentVersion[] {
    return this.db
      .prepare(
        `SELECT id,
                document_id as documentId,
                instruction_id as instructionId,
                publication_id as publicationId,
                assembly_number_snapshot as assemblyNumberSnapshot,
                title_snapshot as titleSnapshot,
                version_number as versionNumber,
                source_type as sourceType,
                artifact_path as artifactPath,
                artifact_checksum as artifactChecksum,
                published_at as publishedAt,
                published_by_snapshot as publishedBySnapshot,
                status,
                acknowledgement_required as acknowledgementRequired,
                acknowledgement_statement as acknowledgementStatement
         FROM document_versions
         WHERE instruction_id = ?
         ORDER BY published_at DESC`
      )
      .all(instructionId)
      .map((row) => {
        const version = row as Omit<DocumentVersion, "acknowledgementRequired"> & { acknowledgementRequired: number };
        return withVersionUrls({
          id: version.id,
          documentId: version.documentId,
          instructionId: version.instructionId,
          publicationId: version.publicationId,
          assemblyNumberSnapshot: version.assemblyNumberSnapshot,
          titleSnapshot: version.titleSnapshot,
          versionNumber: version.versionNumber,
          sourceType: version.sourceType,
          artifactPath: version.artifactPath,
          artifactChecksum: version.artifactChecksum,
          publishedAt: version.publishedAt,
          publishedBySnapshot: version.publishedBySnapshot,
          status: version.status,
          acknowledgementRequired: Boolean(version.acknowledgementRequired),
          acknowledgementStatement: version.acknowledgementStatement
        } satisfies DocumentVersion);
      });
  }

  getDocumentVersionForInstruction(instructionId: string, versionId: string): DocumentVersion | undefined {
    return this.listDocumentVersions(instructionId).find((version) => version.id === versionId);
  }

  getPublishedArtifactForVersion(instructionId: string, versionId: string, artifactId?: string) {
    const version = this.getDocumentVersionForInstruction(instructionId, versionId);
    if (!version) return undefined;
    const row = this.db
      .prepare(
        `SELECT id, document_version_id as documentVersionId, artifact_path as artifactPath, checksum, size_bytes as sizeBytes
         FROM published_artifacts
         WHERE document_version_id = ?
           AND (? IS NULL OR id = ?)`
      )
      .get(version.id, artifactId ?? null, artifactId ?? null) as { id: string; documentVersionId: string; artifactPath: string; checksum: string | null; sizeBytes: number | null } | undefined;
    if (!row || row.documentVersionId !== version.id) return undefined;
    return { ...row, version };
  }

  getCurrentDocumentVersion(instructionId: string): DocumentVersion | undefined {
    const current = this.getCurrentPublication(instructionId);
    if (!current) return undefined;
    return this.listDocumentVersions(instructionId).find((version) => version.publicationId === current.id);
  }

  acknowledgeVersion(input: { technicianUserId: string; technicianDisplayName: string; versionId: string; confirmation?: string | null; sourceIp?: string | null }) {
    const version = this.db
      .prepare(
        `SELECT id,
                document_id as documentId,
                instruction_id as instructionId,
                assembly_number_snapshot as assemblyNumberSnapshot,
                acknowledgement_required as acknowledgementRequired,
                acknowledgement_statement as acknowledgementStatement
         FROM document_versions
         WHERE id = ?`
      )
      .get(input.versionId) as { id: string; documentId: string; instructionId: string; assemblyNumberSnapshot: string; acknowledgementRequired: number; acknowledgementStatement: string | null } | undefined;
    if (!version) throw Object.assign(new Error("Document version not found."), { status: 404, code: "DOCUMENT_VERSION_NOT_FOUND" });
    if (!version.acknowledgementRequired) throw Object.assign(new Error("Acknowledgement is not required for this version."), { status: 409, code: "ACKNOWLEDGEMENT_NOT_REQUIRED" });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO technician_acknowledgements
            (id, technician_user_id, technician_display_name_snapshot, document_id, document_version_id,
             assembly_number_snapshot, acknowledged_at, acknowledgement_statement, confirmation, audit_metadata_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.technicianUserId,
          input.technicianDisplayName,
          version.documentId,
          version.id,
          version.assemblyNumberSnapshot,
          now,
          version.acknowledgementStatement ?? "I acknowledge that I have reviewed this work instruction version.",
          input.confirmation ?? null,
          JSON.stringify({ sourceIp: input.sourceIp ?? null })
        );
    } catch (error) {
      if ((error as Error).message.includes("UNIQUE constraint failed")) {
        throw Object.assign(new Error("Acknowledgement has already been recorded for this version."), { status: 409, code: "ACKNOWLEDGEMENT_ALREADY_RECORDED" });
      }
      throw error;
    }
    return this.getAcknowledgement(input.technicianUserId, version.id)!;
  }

  getAcknowledgement(technicianUserId: string, versionId: string): TechnicianAcknowledgement | undefined {
    return this.db
      .prepare(
        `SELECT id,
                assignment_id as assignmentId,
                technician_user_id as technicianUserId,
                technician_display_name_snapshot as technicianDisplayNameSnapshot,
                document_id as documentId,
                document_version_id as documentVersionId,
                assembly_number_snapshot as assemblyNumberSnapshot,
                acknowledged_at as acknowledgedAt,
                acknowledgement_statement as acknowledgementStatement,
                confirmation
         FROM technician_acknowledgements
         WHERE technician_user_id = ? AND document_version_id = ?`
      )
      .get(technicianUserId, versionId) as TechnicianAcknowledgement | undefined;
  }

  createPublication(input: {
    instructionId: string;
    formalRevision: string;
    snapshotPath: string;
    snapshotFilename: string;
    publishNotes?: string | null;
    publishedBy: string;
    publishedAt: string;
    sourceDocumentId: string;
    artifactChecksum?: string | null;
    sourceType?: "google_doc" | "uploaded_pdf";
    acknowledgementRequired?: boolean;
    acknowledgementStatement?: string | null;
  }): Publication {
    const id = crypto.randomUUID();
    let publicationStep = "start";
    const tx = this.db.transaction(() => {
      publicationStep = "mark_previous_publications_not_current";
      this.db.prepare("UPDATE publications SET is_current = 0 WHERE instruction_id = ?").run(input.instructionId);
      publicationStep = "insert_publication";
      this.db
        .prepare(
          `INSERT INTO publications
            (id, instruction_id, formal_revision, snapshot_path, snapshot_filename, publish_notes,
             published_by, published_at, source_document_id, is_current)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
        )
        .run(
          id,
          input.instructionId,
          input.formalRevision,
          input.snapshotPath,
          input.snapshotFilename,
          input.publishNotes ?? null,
          input.publishedBy,
          input.publishedAt,
          input.sourceDocumentId
        );
      publicationStep = "update_instruction_current_publication";
      this.db
        .prepare(
          `UPDATE instructions
           SET current_revision = ?, current_publication_id = ?, last_published_at = ?,
               published_pdf_path = ?, published_pdf_url = ?, status = 'published',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(
          input.formalRevision,
          id,
          input.publishedAt,
          input.snapshotPath,
          `/api/instructions/${input.instructionId}/pdf`,
          input.instructionId
        );
      publicationStep = "load_instruction_snapshot";
      const instruction = this.getInstruction(input.instructionId)!;
      publicationStep = "choose_document_version_number";
      let storedVersionNumber = input.formalRevision;
      let suffix = 2;
      while (
        this.db
          .prepare("SELECT 1 FROM document_versions WHERE document_id = ? AND version_number = ?")
          .get(instruction.id, storedVersionNumber)
      ) {
        storedVersionNumber = `${input.formalRevision}-${suffix}`;
        suffix += 1;
      }
      publicationStep = "upsert_document";
      this.db
        .prepare(
          `INSERT INTO documents (id, assembly_number, title, archived_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT(id) DO UPDATE SET
             assembly_number = excluded.assembly_number,
             title = excluded.title,
             archived_at = excluded.archived_at,
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(instruction.id, instruction.assemblyNumber, instruction.title, instruction.archivedAt);
      publicationStep = "upsert_document_source";
      this.db
        .prepare(
          `INSERT OR REPLACE INTO document_sources
            (id, document_id, source_type, source_identifier, source_url, metadata_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`
        )
        .run(
          `${instruction.id}-source`,
          instruction.id,
          input.sourceType ?? (instruction.sourceProvider === "pdf" ? "uploaded_pdf" : "google_doc"),
          input.sourceDocumentId,
          instruction.sourceDocumentUrl,
          JSON.stringify({ sourceProvider: instruction.sourceProvider })
        );
      publicationStep = "insert_document_version";
      this.db
        .prepare(
          `INSERT OR IGNORE INTO document_versions
            (id, document_id, instruction_id, publication_id, assembly_number_snapshot, title_snapshot,
             version_number, source_type, source_metadata_json, artifact_path, artifact_checksum,
             published_at, published_by_user_id, published_by_snapshot, status, acknowledgement_required, acknowledgement_statement)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`
        )
        .run(
          id,
          instruction.id,
          instruction.id,
          id,
          instruction.assemblyNumber,
          instruction.title,
          storedVersionNumber,
          input.sourceType ?? (instruction.sourceProvider === "pdf" ? "uploaded_pdf" : "google_doc"),
          JSON.stringify({ sourceDocumentId: input.sourceDocumentId, publishNotes: input.publishNotes ?? null }),
          input.snapshotPath,
          input.artifactChecksum ?? null,
          input.publishedAt,
          null,
          input.publishedBy,
          input.acknowledgementRequired ? 1 : 0,
          input.acknowledgementStatement ?? null
        );
      publicationStep = "insert_published_artifact";
      this.db
        .prepare(
          `INSERT OR IGNORE INTO published_artifacts (id, document_version_id, artifact_path, checksum, size_bytes)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(`${id}-artifact`, id, input.snapshotPath, input.artifactChecksum ?? null, null);
      publicationStep = "mark_previous_versions_superseded";
      this.db
        .prepare("UPDATE document_versions SET status = 'superseded' WHERE instruction_id = ? AND publication_id <> ? AND status = 'published'")
        .run(input.instructionId, id);
    });
    try {
      tx();
    } catch (error) {
      if (env.NODE_ENV !== "production") {
        const typed = error as Error & { code?: string };
        console.warn("Publication transaction failed", {
          step: publicationStep,
          instructionId: input.instructionId,
          publicationId: id,
          sqliteCode: typed.code,
          message: "database transaction failed"
        });
      }
      throw error;
    }
    return this.getCurrentPublication(input.instructionId)!;
  }

  resolveTechnician(input: { workOrder?: string; partNumber?: string }): ResolvedWorkOrder | undefined {
    let workOrder: WorkOrder | undefined;
    if (input.workOrder) {
      workOrder = this.db
        .prepare(`SELECT ${workOrderColumns} FROM work_orders WHERE work_order_number = ?`)
        .get(input.workOrder.toUpperCase()) as WorkOrder | undefined;
    }

    const instruction = workOrder
      ? this.getInstruction(workOrder.instructionId)
      : input.partNumber
        ? this.getInstructionByPart(input.partNumber.toUpperCase())
        : undefined;
    if (!instruction) return undefined;

    const resolvedOrder =
      workOrder ??
      ({
        id: `part-${instruction.partNumber}`,
        workOrderNumber: "",
        partNumber: instruction.partNumber,
        quantity: 0,
        dueDate: "",
        instructionId: instruction.id
      } satisfies WorkOrder);

    return { ...resolvedOrder, instruction, publication: this.getCurrentPublication(instruction.id) ?? null };
  }

  recordPageTiming(input: {
    sessionId: string;
    technicianName: string;
    userId?: string | null;
    instructionId: string;
    assemblyNumber: string;
    publicationId: string;
    pageNumber: number;
    activeSeconds: number;
    sessionStartedAt: string;
    lastActivityAt: string;
  }) {
    const assemblyNumber = normalizeAssemblyNumber(input.assemblyNumber);
    const activeSeconds = Math.max(0, Math.floor(input.activeSeconds));
    const tx = this.db.transaction(() => {
      const existingSession = this.db
        .prepare(
          `SELECT technician_name as technicianName, user_id as userId, instruction_id as instructionId, assembly_number as assemblyNumber, publication_id as publicationId
           FROM technician_view_sessions
           WHERE id = ?`
        )
        .get(input.sessionId) as { technicianName: string; userId: string | null; instructionId: string; assemblyNumber: string; publicationId: string } | undefined;
      if (existingSession && existingSession.userId !== null && existingSession.userId !== (input.userId ?? null)) {
        throw Object.assign(new Error("Viewing Session Not Found."), { status: 404, code: "VIEWING_SESSION_NOT_FOUND" });
      }
      if (existingSession && (
        existingSession.instructionId !== input.instructionId
        || existingSession.assemblyNumber !== assemblyNumber
        || existingSession.publicationId !== input.publicationId
      )) {
        throw Object.assign(new Error("Timing Does Not Match The Viewing Session Publication."), { status: 409, code: "TIMING_PUBLICATION_MISMATCH" });
      }
      if (existingSession && existingSession.userId === null && input.userId && existingSession.technicianName !== input.technicianName) {
        throw Object.assign(new Error("Viewing Session Not Found."), { status: 404, code: "VIEWING_SESSION_NOT_FOUND" });
      }
      this.db
        .prepare(
          `INSERT INTO technician_view_sessions
            (id, technician_name, user_id, instruction_id, assembly_number, publication_id, started_at, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             user_id = coalesce(technician_view_sessions.user_id, excluded.user_id),
             last_activity_at = excluded.last_activity_at,
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(
          input.sessionId,
          input.technicianName,
          input.userId ?? null,
          input.instructionId,
          assemblyNumber,
          input.publicationId,
          input.sessionStartedAt,
          input.lastActivityAt
        );
      this.db
        .prepare(
          `INSERT INTO technician_page_timings
            (session_id, instruction_id, user_id, assembly_number, publication_id, page_number, active_seconds, last_activity_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(session_id, page_number) DO UPDATE SET
             active_seconds = max(active_seconds, excluded.active_seconds),
             user_id = coalesce(technician_page_timings.user_id, excluded.user_id),
             last_activity_at = excluded.last_activity_at,
             updated_at = CURRENT_TIMESTAMP`
        )
        .run(
          input.sessionId,
          input.instructionId,
          input.userId ?? null,
          assemblyNumber,
          input.publicationId,
          input.pageNumber,
          activeSeconds,
          input.lastActivityAt
        );
    });
    tx();
  }

  getTimeReport(instructionId: string): PageTimingReportRow[] {
    return this.db
      .prepare(
        `SELECT
          t.assembly_number as assemblyNumber,
          i.title as instructionName,
          s.technician_name as technicianName,
          t.page_number as pageNumber,
          t.active_seconds as activeSeconds,
          COUNT(DISTINCT t.session_id) as sessionCount,
          substr(s.started_at, 1, 10) as sessionDate,
          t.publication_id as publicationId,
          p.formal_revision as formalRevision
        FROM technician_page_timings t
        JOIN technician_view_sessions s ON s.id = t.session_id
        JOIN instructions i ON i.id = t.instruction_id
        JOIN publications p ON p.id = t.publication_id
        WHERE t.instruction_id = ?
        GROUP BY t.assembly_number, i.title, s.technician_name, t.page_number, t.session_id, t.publication_id, p.formal_revision, substr(s.started_at, 1, 10)
        ORDER BY t.page_number, s.technician_name, sessionDate DESC`
      )
      .all(instructionId) as PageTimingReportRow[];
  }

  resolveWorkOrder(workOrderNumber: string): ResolvedWorkOrder | undefined {
    return this.resolveTechnician({ workOrder: workOrderNumber });
  }

  private upsertWorkOrderForInstruction(instructionId: string, workOrderPattern: string, partNumber: string) {
    const workOrderNumber = workOrderPattern.toUpperCase();
    if (!workOrderNumber) return;
    const existing = this.db.prepare("SELECT id FROM work_orders WHERE work_order_number = ?").get(workOrderNumber) as { id: string } | undefined;
    if (existing) {
      this.db
        .prepare("UPDATE work_orders SET part_number = ?, instruction_id = ? WHERE work_order_number = ?")
        .run(partNumber.toUpperCase(), instructionId, workOrderNumber);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO work_orders (id, work_order_number, part_number, quantity, due_date, instruction_id)
         VALUES (?, ?, ?, 0, '', ?)`
      )
      .run(crypto.randomUUID(), workOrderNumber, partNumber.toUpperCase(), instructionId);
  }
}

const acknowledgementDocumentColumns = `
  d.id,
  d.type_id as typeId,
  t.name as typeName,
  d.title,
  d.description,
  d.source_provider as sourceProvider,
  d.source_document_id as sourceDocumentId,
  d.source_document_url as sourceDocumentUrl,
  d.current_version_id as currentVersionId,
  cv.version_number as currentVersionNumber,
  cv.published_at as lastPublishedAt,
  d.archived_at as archivedAt,
  d.created_at as createdAt,
  d.updated_at as updatedAt
`;

const acknowledgementVersionColumns = `
  v.id,
  v.acknowledgement_document_id as acknowledgementDocumentId,
  d.title,
  d.type_id as typeId,
  t.name as typeName,
  v.version_number as versionNumber,
  v.source_type as sourceType,
  v.artifact_path as artifactPath,
  v.artifact_checksum as artifactChecksum,
  v.published_at as publishedAt,
  v.published_by_user_id as publishedByUserId,
  v.published_by_snapshot as publishedBySnapshot,
  v.is_current as isCurrent,
  v.archived_at as archivedAt,
  v.signature_statement as signatureStatement,
  v.applicable_population as applicablePopulation
`;

function mapAcknowledgementDocument(row: AcknowledgementDocument | undefined): AcknowledgementDocument | undefined {
  return row;
}

function mapAcknowledgementVersion(row: (Omit<AcknowledgementDocumentVersion, "isCurrent" | "artifactUrl" | "downloadUrl"> & { isCurrent: number }) | undefined): AcknowledgementDocumentVersion | undefined {
  if (!row) return undefined;
  return {
    ...row,
    isCurrent: Boolean(row.isCurrent),
    artifactUrl: `/api/acknowledgement-documents/${row.acknowledgementDocumentId}/versions/${row.id}/pdf`,
    downloadUrl: `/api/acknowledgement-documents/${row.acknowledgementDocumentId}/versions/${row.id}/pdf?download=1`
  };
}

export class AcknowledgementRepository {
  private db = getDb();

  listTypes(includeArchived = false): AcknowledgementDocumentType[] {
    return this.db
      .prepare(
        `SELECT id, name, description, archived_at as archivedAt, created_at as createdAt, updated_at as updatedAt
         FROM acknowledgement_document_types
         WHERE (? = 1 OR archived_at IS NULL)
         ORDER BY name`
      )
      .all(includeArchived ? 1 : 0) as AcknowledgementDocumentType[];
  }

  createType(input: { name: string; description?: string | null }) {
    const id = crypto.randomUUID();
    this.db
      .prepare("INSERT INTO acknowledgement_document_types (id, name, description) VALUES (?, ?, ?)")
      .run(id, input.name.trim(), input.description?.trim() || null);
    return this.listTypes(true).find((type) => type.id === id)!;
  }

  listDocuments(includeArchived = true): AcknowledgementDocumentSummary[] {
    const docs = this.db
      .prepare(
        `SELECT ${acknowledgementDocumentColumns}
         FROM acknowledgement_documents d
         JOIN acknowledgement_document_types t ON t.id = d.type_id
         LEFT JOIN acknowledgement_document_versions cv ON cv.id = d.current_version_id
         WHERE (? = 1 OR d.archived_at IS NULL)
         ORDER BY t.name, d.title`
      )
      .all(includeArchived ? 1 : 0)
      .map((row) => mapAcknowledgementDocument(row as AcknowledgementDocument)!) as AcknowledgementDocument[];
    return docs.map((doc) => ({ ...doc, ...this.signatureStats(doc.currentVersionId) }));
  }

  getDocument(id: string) {
    return mapAcknowledgementDocument(
      this.db
        .prepare(
          `SELECT ${acknowledgementDocumentColumns}
           FROM acknowledgement_documents d
           JOIN acknowledgement_document_types t ON t.id = d.type_id
           LEFT JOIN acknowledgement_document_versions cv ON cv.id = d.current_version_id
           WHERE d.id = ?`
        )
        .get(id) as AcknowledgementDocument | undefined
    );
  }

  createDocument(input: { typeId: string; title: string; description?: string | null; sourceProvider: SourceProvider; sourceDocumentId?: string | null; sourceDocumentUrl?: string | null }) {
    const id = crypto.randomUUID();
    this.db
      .prepare(
        `INSERT INTO acknowledgement_documents
          (id, type_id, title, description, source_provider, source_document_id, source_document_url)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.typeId, input.title.trim(), input.description?.trim() || null, input.sourceProvider, input.sourceDocumentId ?? null, input.sourceDocumentUrl ?? null);
    return this.getDocument(id)!;
  }

  updateSource(id: string, input: { sourceProvider: SourceProvider; sourceDocumentId?: string | null; sourceDocumentUrl?: string | null }) {
    this.db
      .prepare("UPDATE acknowledgement_documents SET source_provider = ?, source_document_id = ?, source_document_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
      .run(input.sourceProvider, input.sourceDocumentId ?? null, input.sourceDocumentUrl ?? null, id);
    return this.getDocument(id);
  }

  archiveDocument(id: string) {
    const result = this.db.prepare("UPDATE acknowledgement_documents SET archived_at = coalesce(archived_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
    return result.changes > 0;
  }

  createVersion(input: {
    acknowledgementDocumentId: string;
    versionNumber: string;
    sourceType: "google_doc" | "uploaded_pdf";
    sourceMetadata?: unknown;
    artifactPath: string;
    artifactChecksum?: string | null;
    publishedAt: string;
    publishedByUserId?: string | null;
    publishedBySnapshot: string;
    signatureStatement: string;
    applicablePopulation?: string;
  }) {
    const id = crypto.randomUUID();
    const tx = this.db.transaction(() => {
      this.db.prepare("UPDATE acknowledgement_document_versions SET is_current = 0 WHERE acknowledgement_document_id = ?").run(input.acknowledgementDocumentId);
      this.db
        .prepare(
          `INSERT INTO acknowledgement_document_versions
            (id, acknowledgement_document_id, version_number, source_type, source_metadata_json, artifact_path,
             artifact_checksum, published_at, published_by_user_id, published_by_snapshot, is_current,
             signature_statement, applicable_population)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          id,
          input.acknowledgementDocumentId,
          input.versionNumber,
          input.sourceType,
          JSON.stringify(input.sourceMetadata ?? null),
          input.artifactPath,
          input.artifactChecksum ?? null,
          input.publishedAt,
          input.publishedByUserId ?? null,
          input.publishedBySnapshot,
          input.signatureStatement,
          input.applicablePopulation ?? "all_active_technicians"
        );
      this.db.prepare("UPDATE acknowledgement_documents SET current_version_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id, input.acknowledgementDocumentId);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO acknowledgement_assignments
            (id, acknowledgement_document_id, acknowledgement_version_id, technician_user_id, status, assigned_at)
           SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
                  ?, ?, u.id, 'not_viewed', ?
           FROM users u
           WHERE u.role = 'technician' AND u.active = 1`
        )
        .run(input.acknowledgementDocumentId, id, input.publishedAt);
    });
    tx();
    return this.getVersion(input.acknowledgementDocumentId, id)!;
  }

  listVersions(documentId: string): AcknowledgementDocumentVersion[] {
    return this.db
      .prepare(
        `SELECT ${acknowledgementVersionColumns}
         FROM acknowledgement_document_versions v
         JOIN acknowledgement_documents d ON d.id = v.acknowledgement_document_id
         JOIN acknowledgement_document_types t ON t.id = d.type_id
         WHERE v.acknowledgement_document_id = ?
         ORDER BY v.published_at DESC`
      )
      .all(documentId)
      .map((row) => mapAcknowledgementVersion(row as Omit<AcknowledgementDocumentVersion, "isCurrent" | "artifactUrl" | "downloadUrl"> & { isCurrent: number })!) as AcknowledgementDocumentVersion[];
  }

  getVersion(documentId: string, versionId: string) {
    return mapAcknowledgementVersion(
      this.db
        .prepare(
          `SELECT ${acknowledgementVersionColumns}
           FROM acknowledgement_document_versions v
           JOIN acknowledgement_documents d ON d.id = v.acknowledgement_document_id
           JOIN acknowledgement_document_types t ON t.id = d.type_id
           WHERE v.acknowledgement_document_id = ? AND v.id = ?`
        )
        .get(documentId, versionId) as (Omit<AcknowledgementDocumentVersion, "isCurrent" | "artifactUrl" | "downloadUrl"> & { isCurrent: number }) | undefined
    );
  }

  currentUnsignedForTechnician(userId: string): AcknowledgementDocumentVersion[] {
    return this.db
      .prepare(
        `SELECT ${acknowledgementVersionColumns}
         FROM acknowledgement_document_versions v
         JOIN acknowledgement_documents d ON d.id = v.acknowledgement_document_id
         JOIN acknowledgement_document_types t ON t.id = d.type_id
         JOIN acknowledgement_assignments a ON a.acknowledgement_version_id = v.id AND a.technician_user_id = ?
         WHERE d.archived_at IS NULL
           AND v.is_current = 1
           AND a.status IN ('not_viewed', 'viewed')
         ORDER BY t.name, d.title`
      )
      .all(userId)
      .map((row) => mapAcknowledgementVersion(row as Omit<AcknowledgementDocumentVersion, "isCurrent" | "artifactUrl" | "downloadUrl"> & { isCurrent: number })!) as AcknowledgementDocumentVersion[];
  }

  markVersionViewed(input: { technicianUserId: string; documentId: string; versionId: string }) {
    const assignment = this.db
      .prepare(
        `SELECT id, status
         FROM acknowledgement_assignments
         WHERE technician_user_id = ? AND acknowledgement_document_id = ? AND acknowledgement_version_id = ?`
      )
      .get(input.technicianUserId, input.documentId, input.versionId) as { id: string; status: "not_viewed" | "viewed" | "signed" } | undefined;
    if (!assignment) throw Object.assign(new Error("Acknowledgement assignment not found."), { status: 404, code: "ACKNOWLEDGEMENT_ASSIGNMENT_NOT_FOUND" });
    if (assignment.status !== "signed") {
      this.db
        .prepare(
          `UPDATE acknowledgement_assignments
           SET status = CASE WHEN status = 'not_viewed' THEN 'viewed' ELSE status END,
               first_viewed_at = coalesce(first_viewed_at, CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(assignment.id);
    }
    return this.db
      .prepare("SELECT id, status, first_viewed_at as firstViewedAt FROM acknowledgement_assignments WHERE id = ?")
      .get(assignment.id);
  }

  signedForTechnician(userId: string): Array<AcknowledgementSignature & { title: string; versionNumber: string; signedArtifactUrl: string; signedArtifactDownloadUrl: string }> {
    return this.db
      .prepare(
        `SELECT s.id,
                s.assignment_id as assignmentId,
                s.technician_user_id as technicianUserId,
                s.technician_name_snapshot as technicianNameSnapshot,
                s.acknowledgement_document_id as acknowledgementDocumentId,
                s.acknowledgement_version_id as acknowledgementVersionId,
                s.original_pdf_checksum as originalPdfChecksum,
                s.signed_at as signedAt,
                s.signature_statement as signatureStatement,
                s.typed_signature as typedSignature,
                s.signature_page_number as signaturePageNumber,
                s.signature_x as signatureX,
                s.signature_y as signatureY,
                s.signature_width as signatureWidth,
                s.signature_height as signatureHeight,
                s.signed_artifact_path as signedArtifactPath,
                s.signed_artifact_checksum as signedArtifactChecksum,
                d.title,
                v.version_number as versionNumber
         FROM acknowledgement_signatures s
         JOIN acknowledgement_documents d ON d.id = s.acknowledgement_document_id
         JOIN acknowledgement_document_versions v ON v.id = s.acknowledgement_version_id
         WHERE s.technician_user_id = ?
         ORDER BY s.signed_at DESC`
      )
      .all(userId)
      .map((row) => {
        const item = row as AcknowledgementSignature & { title: string; versionNumber: string };
        return {
          ...item,
          signedArtifactUrl: `/api/acknowledgement-documents/${item.acknowledgementDocumentId}/versions/${item.acknowledgementVersionId}/signatures/${item.id}/pdf`,
          signedArtifactDownloadUrl: `/api/acknowledgement-documents/${item.acknowledgementDocumentId}/versions/${item.acknowledgementVersionId}/signatures/${item.id}/pdf?download=1`
        };
      });
  }

  signVersion(input: {
    id?: string;
    technicianUserId: string;
    technicianName: string;
    documentId: string;
    versionId: string;
    originalPdfChecksum: string;
    signedAt: string;
    signatureStatement: string;
    typedSignature: string;
    signaturePageNumber?: number | null;
    signatureX?: number | null;
    signatureY?: number | null;
    signatureWidth?: number | null;
    signatureHeight?: number | null;
    signedArtifactPath: string;
    signedArtifactChecksum?: string | null;
  }) {
    const id = input.id ?? crypto.randomUUID();
    try {
      const tx = this.db.transaction(() => {
        const assignment = this.db
          .prepare("SELECT id FROM acknowledgement_assignments WHERE technician_user_id = ? AND acknowledgement_document_id = ? AND acknowledgement_version_id = ?")
          .get(input.technicianUserId, input.documentId, input.versionId) as { id: string } | undefined;
        if (!assignment) throw Object.assign(new Error("Acknowledgement assignment not found."), { status: 404, code: "ACKNOWLEDGEMENT_ASSIGNMENT_NOT_FOUND" });
        this.db
          .prepare(
            `INSERT INTO acknowledgement_signatures
              (id, assignment_id, technician_user_id, technician_name_snapshot, acknowledgement_document_id, acknowledgement_version_id,
               original_pdf_checksum, signed_at, signature_statement, typed_signature, signature_page_number, signature_x, signature_y,
               signature_width, signature_height, pin_verified, signed_artifact_path, signed_artifact_checksum)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
          )
          .run(
            id,
            assignment.id,
            input.technicianUserId,
            input.technicianName,
            input.documentId,
            input.versionId,
            input.originalPdfChecksum,
            input.signedAt,
            input.signatureStatement,
            input.typedSignature,
            input.signaturePageNumber ?? null,
            input.signatureX ?? null,
            input.signatureY ?? null,
            input.signatureWidth ?? null,
            input.signatureHeight ?? null,
            input.signedArtifactPath,
            input.signedArtifactChecksum ?? null
          );
        this.db
          .prepare("UPDATE acknowledgement_assignments SET status = 'signed', signed_at = ?, first_viewed_at = coalesce(first_viewed_at, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?")
          .run(input.signedAt, input.signedAt, assignment.id);
      });
      tx();
    } catch (error) {
      if ((error as Error).message.includes("UNIQUE constraint failed")) {
        throw Object.assign(new Error("You have already signed this version."), { status: 409, code: "ACKNOWLEDGEMENT_ALREADY_SIGNED" });
      }
      throw error;
    }
    return this.getSignature(id)!;
  }

  getSignature(id: string) {
    return this.db
      .prepare(
        `SELECT id,
                technician_user_id as technicianUserId,
                technician_name_snapshot as technicianNameSnapshot,
                acknowledgement_document_id as acknowledgementDocumentId,
                acknowledgement_version_id as acknowledgementVersionId,
                original_pdf_checksum as originalPdfChecksum,
                signed_at as signedAt,
                signature_statement as signatureStatement,
                typed_signature as typedSignature,
                signature_page_number as signaturePageNumber,
                signature_x as signatureX,
                signature_y as signatureY,
                signature_width as signatureWidth,
                signature_height as signatureHeight,
                signed_artifact_path as signedArtifactPath,
                signed_artifact_checksum as signedArtifactChecksum
         FROM acknowledgement_signatures
         WHERE id = ?`
      )
      .get(id) as AcknowledgementSignature | undefined;
  }

  signaturesForVersion(documentId: string, versionId: string) {
    return this.db
      .prepare(
        `SELECT s.id,
                s.assignment_id as assignmentId,
                s.technician_user_id as technicianUserId,
                s.technician_name_snapshot as technicianNameSnapshot,
                s.acknowledgement_document_id as acknowledgementDocumentId,
                s.acknowledgement_version_id as acknowledgementVersionId,
                s.original_pdf_checksum as originalPdfChecksum,
                s.signed_at as signedAt,
                s.signature_statement as signatureStatement,
                s.typed_signature as typedSignature,
                s.signature_page_number as signaturePageNumber,
                s.signature_x as signatureX,
                s.signature_y as signatureY,
                s.signature_width as signatureWidth,
                s.signature_height as signatureHeight,
                s.signed_artifact_path as signedArtifactPath,
                s.signed_artifact_checksum as signedArtifactChecksum
         FROM acknowledgement_signatures s
         WHERE s.acknowledgement_document_id = ? AND s.acknowledgement_version_id = ?
         ORDER BY s.technician_name_snapshot`
      )
      .all(documentId, versionId) as AcknowledgementSignature[];
  }

  unsignedTechniciansForVersion(versionId: string) {
    return this.db
      .prepare(
        `SELECT u.id,
                u.display_name || CASE WHEN u.disambiguation_label IS NOT NULL AND u.disambiguation_label <> '' THEN ' (' || u.disambiguation_label || ')' ELSE '' END as displayLabel,
                u.disambiguation_label as disambiguationLabel,
                a.status
         FROM acknowledgement_assignments a
         JOIN users u ON u.id = a.technician_user_id
         WHERE a.acknowledgement_version_id = ? AND u.active = 1 AND a.status IN ('not_viewed', 'viewed')
         ORDER BY u.display_name`
      )
      .all(versionId);
  }

  private signatureStats(versionId: string | null | undefined) {
    const fallbackTechnicianCount = new UserRepository().listActiveAcknowledgementTechnicians().length;
    if (!versionId) return { applicableTechnicianCount: fallbackTechnicianCount, viewedCount: 0, signedCount: 0, unsignedCount: fallbackTechnicianCount, completionPercent: 0 };
    const counts = this.db
      .prepare(
        `SELECT COUNT(*) as applicableTechnicianCount,
                SUM(CASE WHEN a.status = 'viewed' THEN 1 ELSE 0 END) as viewedCount,
                SUM(CASE WHEN a.status = 'signed' THEN 1 ELSE 0 END) as signedCount
         FROM acknowledgement_assignments a
         JOIN users u ON u.id = a.technician_user_id
         WHERE a.acknowledgement_version_id = ? AND u.active = 1`
      )
      .get(versionId) as { applicableTechnicianCount: number; viewedCount: number | null; signedCount: number | null };
    const applicableTechnicianCount = counts.applicableTechnicianCount;
    const viewedCount = counts.viewedCount ?? 0;
    const signedCount = counts.signedCount ?? 0;
    const unsignedCount = Math.max(0, applicableTechnicianCount - signedCount);
    return {
      applicableTechnicianCount,
      viewedCount,
      signedCount,
      unsignedCount,
      completionPercent: applicableTechnicianCount ? Math.round((signedCount / applicableTechnicianCount) * 100) : 0
    };
  }
}
