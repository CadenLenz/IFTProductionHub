import crypto from "node:crypto";
import { InstructionRepository, UserRepository } from "../db/repository.js";
import type { Instruction } from "../types/domain.js";
import {
  createGoogleFolderProvider,
  GOOGLE_DOC_MIME_TYPE,
  normalizeGoogleDocUrl,
  parseGoogleDriveFolderUrl,
  type GoogleDriveFileMetadata,
  type GoogleFolderProvider
} from "./documentProvider.js";
import { PublishService } from "./publishService.js";

export const folderImportPresetTemplates = {
  "number-dash-name": "{assemblyNumber} - {name}",
  "number-underscore-name": "{assemblyNumber}_{name}",
  "name-dash-number": "{name} - {assemblyNumber}"
} as const;

export type FolderImportConvention = keyof typeof folderImportPresetTemplates | "custom";
export type FolderImportItemStatus = "ready" | "existing" | "skip" | "warning" | "error";
export type FolderImportPlannedAction = "create" | "publish_new_version" | "skip";

export type FolderImportItem = {
  fileId: string;
  fileName: string;
  mimeType: string;
  modifiedTime: string | null;
  assemblyNumber: string | null;
  assemblyName: string | null;
  existingInstructionId: string | null;
  existingSourceDocumentId: string | null;
  existingMwi: boolean;
  plannedAction: FolderImportPlannedAction;
  status: FolderImportItemStatus;
  reason: string | null;
};

export type FolderImportPlan = {
  id: string;
  folderId: string;
  folderUrl: string;
  template: string;
  convention: FolderImportConvention;
  includeSubfolders: boolean;
  jobType: string;
  createdAt: string;
  expiresAt: string;
  summary: { documentsFound: number; readyToImport: number; existingMwis: number; skipped: number; errors: number; createCount: number; updateCount: number };
  items: FolderImportItem[];
};

export type FolderImportResultItem = FolderImportItem & {
  outcome: "created" | "updated" | "skipped" | "failed";
  revision: string | null;
  message: string;
};

export type FolderImportResult = {
  planId: string;
  summary: { created: number; updated: number; skipped: number; failed: number; processed: number; total: number };
  items: FolderImportResultItem[];
};

type StoredPlan = { userId: string; plan: FolderImportPlan; processing: boolean };
const planTtlMilliseconds = 15 * 60 * 1000;
const importPlans = new Map<string, StoredPlan>();

function httpError(message: string, status: number, code: string) {
  return Object.assign(new Error(message), { status, code });
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function resolveNamingTemplate(convention: FolderImportConvention, customTemplate?: string) {
  const template = convention === "custom" ? customTemplate?.trim() ?? "" : folderImportPresetTemplates[convention];
  if (!template || [...template.matchAll(/\{assemblyNumber\}/g)].length !== 1 || [...template.matchAll(/\{name\}/g)].length !== 1) {
    throw httpError("Naming convention must contain {assemblyNumber} and {name} exactly once.", 400, "INVALID_NAMING_CONVENTION");
  }
  const unknownPlaceholder = template.match(/\{[^}]+\}/g)?.find((placeholder) => placeholder !== "{assemblyNumber}" && placeholder !== "{name}" && placeholder !== "{ignore}");
  if (unknownPlaceholder) throw httpError(`Unsupported naming placeholder: ${unknownPlaceholder}.`, 400, "INVALID_NAMING_CONVENTION");
  return template;
}

export function parseImportFileName(fileName: string, template: string): { assemblyNumber: string; name: string } | { error: string } {
  const tokenPattern = /(\{assemblyNumber\}|\{name\}|\{ignore\})/g;
  const tokens = [...template.matchAll(tokenPattern)];
  if (tokens.length < 2) return { error: "The naming convention is invalid." };
  let cursor = 0;
  let expression = "^";
  const groups: string[] = [];
  for (const token of tokens) {
    expression += escapeRegex(template.slice(cursor, token.index));
    expression += "(.+?)";
    groups.push(token[0]);
    cursor = (token.index ?? 0) + token[0].length;
  }
  expression += `${escapeRegex(template.slice(cursor))}$`;
  const match = fileName.trim().match(new RegExp(expression));
  if (!match) return { error: "Naming convention did not match." };
  const values = new Map(groups.map((group, index) => [group, match[index + 1]?.trim() ?? ""]));
  const assemblyNumber = values.get("{assemblyNumber}") ?? "";
  const name = values.get("{name}") ?? "";
  if (!assemblyNumber) return { error: "Could not determine Assembly Number." };
  if (!name) return { error: "Could not determine Assembly Name." };
  return { assemblyNumber, name };
}

function cleanupExpiredPlans(now = Date.now()) {
  for (const [id, stored] of importPlans) {
    if (new Date(stored.plan.expiresAt).getTime() <= now) importPlans.delete(id);
  }
}

function summarize(items: FolderImportItem[]) {
  return {
    documentsFound: items.length,
    readyToImport: items.filter((item) => item.plannedAction !== "skip" && item.status !== "error").length,
    existingMwis: items.filter((item) => item.existingMwi).length,
    skipped: items.filter((item) => item.plannedAction === "skip").length,
    errors: items.filter((item) => item.status === "error").length,
    createCount: items.filter((item) => item.plannedAction === "create" && item.status !== "error").length,
    updateCount: items.filter((item) => item.plannedAction === "publish_new_version" && item.status !== "error").length
  };
}

export class GoogleFolderImportService {
  constructor(
    private repository = new InstructionRepository(),
    private publishService = new PublishService(),
    private providerFactory: (userId: string) => GoogleFolderProvider = createGoogleFolderProvider,
    private users = new UserRepository()
  ) {}

  async scan(input: {
    userId: string;
    folderUrl: string;
    convention: FolderImportConvention;
    customTemplate?: string;
    includeSubfolders: boolean;
    jobType: FolderImportPlan["jobType"];
  }): Promise<FolderImportPlan> {
    cleanupExpiredPlans();
    const selectedTeam = this.users.listTeams().find((team) => team.name.toLowerCase() === input.jobType.toLowerCase());
    if (!selectedTeam) throw httpError("Choose an active team for Job Type.", 400, "JOB_TYPE_NOT_AVAILABLE");
    const folderId = parseGoogleDriveFolderUrl(input.folderUrl);
    const template = resolveNamingTemplate(input.convention, input.customTemplate);
    const provider = this.providerFactory(input.userId);
    const driveFiles = await provider.listFolderFiles(folderId, input.includeSubfolders);
    const docs = driveFiles.filter((file) => file.mimeType === GOOGLE_DOC_MIME_TYPE);
    const items = docs.map((file) => this.planFile(file, template));
    const assemblyCounts = new Map<string, number>();
    for (const item of items) {
      if (item.assemblyNumber) assemblyCounts.set(item.assemblyNumber.toLowerCase(), (assemblyCounts.get(item.assemblyNumber.toLowerCase()) ?? 0) + 1);
    }
    for (const item of items) {
      if (item.assemblyNumber && (assemblyCounts.get(item.assemblyNumber.toLowerCase()) ?? 0) > 1) {
        item.status = "error";
        item.plannedAction = "skip";
        item.reason = "Duplicate assembly number in import.";
      }
    }
    const now = new Date();
    const plan: FolderImportPlan = {
      id: crypto.randomUUID(),
      folderId,
      folderUrl: input.folderUrl,
      template,
      convention: input.convention,
      includeSubfolders: input.includeSubfolders,
      jobType: selectedTeam.name,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + planTtlMilliseconds).toISOString(),
      summary: summarize(items),
      items
    };
    importPlans.set(plan.id, { userId: input.userId, plan, processing: false });
    return plan;
  }

  private planFile(file: GoogleDriveFileMetadata, template: string): FolderImportItem {
    const parsed = parseImportFileName(file.name, template);
    if ("error" in parsed) {
      return { fileId: file.id, fileName: file.name, mimeType: file.mimeType, modifiedTime: file.modifiedTime, assemblyNumber: null, assemblyName: null, existingInstructionId: null, existingSourceDocumentId: null, existingMwi: false, plannedAction: "skip", status: "skip", reason: parsed.error };
    }
    const existing = this.repository.getReservedInstructionByAssemblyNumber(parsed.assemblyNumber);
    if (existing?.archivedAt) {
      return { fileId: file.id, fileName: file.name, mimeType: file.mimeType, modifiedTime: file.modifiedTime, assemblyNumber: parsed.assemblyNumber, assemblyName: parsed.name, existingInstructionId: existing.id, existingSourceDocumentId: existing.sourceDocumentId, existingMwi: true, plannedAction: "skip", status: "error", reason: "An archived MWI already reserves this Assembly Number." };
    }
    return {
      fileId: file.id,
      fileName: file.name,
      mimeType: file.mimeType,
      modifiedTime: file.modifiedTime,
      assemblyNumber: parsed.assemblyNumber,
      assemblyName: parsed.name,
      existingInstructionId: existing?.id ?? null,
      existingSourceDocumentId: existing?.sourceDocumentId ?? null,
      existingMwi: Boolean(existing),
      plannedAction: existing ? "publish_new_version" : "create",
      status: existing ? "existing" : "ready",
      reason: null
    };
  }

  async confirm(planId: string, user: { id: string; displayName: string }): Promise<FolderImportResult> {
    cleanupExpiredPlans();
    const stored = importPlans.get(planId);
    if (!stored || stored.userId !== user.id) throw httpError("The import plan is invalid or expired. Scan the folder again.", 404, "IMPORT_PLAN_INVALID");
    if (stored.processing) throw httpError("This import plan is already being processed.", 409, "IMPORT_PLAN_IN_PROGRESS");
    if (!this.users.listTeams().some((team) => team.name.toLowerCase() === stored.plan.jobType.toLowerCase())) {
      importPlans.delete(planId);
      throw httpError("The selected Job Type is no longer available. Scan the folder again.", 409, "IMPORT_PLAN_STALE");
    }
    stored.processing = true;
    const provider = this.providerFactory(user.id);
    const results: FolderImportResultItem[] = [];
    try {
      for (const item of stored.plan.items) {
        if (item.plannedAction === "skip" || item.status === "error") {
          results.push({ ...item, outcome: "skipped", revision: null, message: item.reason ?? "Skipped." });
          continue;
        }
        results.push(await this.executeItem(stored.plan, item, user, provider));
      }
    } finally {
      importPlans.delete(planId);
    }
    return {
      planId,
      summary: {
        created: results.filter((item) => item.outcome === "created").length,
        updated: results.filter((item) => item.outcome === "updated").length,
        skipped: results.filter((item) => item.outcome === "skipped").length,
        failed: results.filter((item) => item.outcome === "failed").length,
        processed: results.length,
        total: stored.plan.items.length
      },
      items: results
    };
  }

  private async executeItem(plan: FolderImportPlan, item: FolderImportItem, user: { id: string; displayName: string }, provider: GoogleFolderProvider): Promise<FolderImportResultItem> {
    try {
      const metadata = await provider.getFileMetadata(item.fileId);
      if (metadata.mimeType !== item.mimeType || metadata.name !== item.fileName || metadata.modifiedTime !== item.modifiedTime) {
        throw httpError("The Drive document changed after the scan. Scan the folder again.", 409, "IMPORT_FILE_CHANGED");
      }
      const pdf = await provider.exportAsPdf(item.fileId);
      if (pdf.length < 5 || pdf.subarray(0, 5).toString("utf8") !== "%PDF-") throw httpError("Google export did not return a valid PDF.", 502, "INVALID_PDF_EXPORT");
      return item.plannedAction === "create"
        ? this.createAndPublish(plan, item, user, pdf)
        : this.updateAndPublish(item, user, pdf);
    } catch (error) {
      return { ...item, outcome: "failed", revision: null, message: error instanceof Error ? error.message : "Import failed." };
    }
  }

  private createAndPublish(plan: FolderImportPlan, item: FolderImportItem, user: { id: string; displayName: string }, pdf: Buffer): FolderImportResultItem {
    if (!item.assemblyNumber || !item.assemblyName) throw httpError("Import plan metadata is incomplete.", 409, "IMPORT_PLAN_INVALID");
    let instruction: Instruction | null = null;
    try {
      instruction = this.repository.createInstruction({
        title: item.assemblyName,
        partNumber: item.assemblyNumber,
        jobType: plan.jobType,
        workOrderPattern: item.assemblyNumber,
        formalRevision: "A",
        description: null,
        sourceProvider: "google",
        sourceDocumentId: item.fileId,
        sourceDocumentUrl: normalizeGoogleDocUrl(item.fileId)
      });
      const published = this.publishService.publishPreparedPdf({ instructionId: instruction.id, userId: user.id, publishedBy: user.displayName, pdf, sourceDocumentId: item.fileId, requestedRevision: "A", notes: `Imported from Google Drive folder: ${item.fileName}` });
      return { ...item, existingInstructionId: instruction.id, existingSourceDocumentId: item.fileId, outcome: "created", revision: published.publication.formalRevision, message: `Created and published Revision ${published.publication.formalRevision}.` };
    } catch (error) {
      if (instruction) this.repository.removeUnpublishedInstructionCreatedByImport(instruction.id, item.fileId);
      throw error;
    }
  }

  private updateAndPublish(item: FolderImportItem, user: { id: string; displayName: string }, pdf: Buffer): FolderImportResultItem {
    if (!item.existingInstructionId) throw httpError("Existing MWI could not be resolved.", 409, "IMPORT_PLAN_INVALID");
    const existing = this.repository.getInstruction(item.existingInstructionId);
    if (!existing || existing.archivedAt || existing.assemblyNumber.toLowerCase() !== item.assemblyNumber?.toLowerCase()) {
      throw httpError("The existing MWI changed after the scan. Scan the folder again.", 409, "IMPORT_PLAN_STALE");
    }
    if (existing.sourceDocumentId !== item.existingSourceDocumentId) {
      throw httpError("The existing MWI source changed after the scan. Scan the folder again.", 409, "IMPORT_PLAN_STALE");
    }
    const previousSource = { sourceProvider: existing.sourceProvider, sourceDocumentId: existing.sourceDocumentId ?? "", sourceDocumentUrl: existing.sourceDocumentUrl ?? "" };
    try {
      this.repository.updateSource(existing.id, { sourceProvider: "google", sourceDocumentId: item.fileId, sourceDocumentUrl: normalizeGoogleDocUrl(item.fileId) });
      const published = this.publishService.publishPreparedPdf({ instructionId: existing.id, userId: user.id, publishedBy: user.displayName, pdf, sourceDocumentId: item.fileId, notes: `Imported new version from Google Drive folder: ${item.fileName}` });
      return { ...item, outcome: "updated", revision: published.publication.formalRevision, message: `Published Revision ${published.publication.formalRevision}.` };
    } catch (error) {
      this.repository.updateSource(existing.id, previousSource);
      throw error;
    }
  }
}

export function clearGoogleFolderImportPlansForTests() {
  importPlans.clear();
}
