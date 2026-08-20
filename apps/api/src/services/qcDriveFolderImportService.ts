import crypto from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { createGoogleFolderProvider, GOOGLE_DOC_MIME_TYPE, GOOGLE_PDF_MIME_TYPE, parseGoogleDriveFolderUrl, type GoogleFolderProvider } from "./documentProvider.js";
import { inspectQcFolderFile, type QcFolderPreviewItem } from "./qcFolderUploadService.js";
import { resolveNamingTemplate, type FolderImportConvention } from "./googleFolderImportService.js";

export type QcDriveFolderItem = QcFolderPreviewItem & {
  fileId: string;
  mimeType: string;
  modifiedTime: string | null;
};

export type QcDriveFolderPlan = {
  id: string;
  folderUrl: string;
  folderId: string;
  reviewType: "QC" | "IPQC";
  convention: FolderImportConvention;
  customTemplate?: string;
  template: string;
  includeSubfolders: boolean;
  expiresAt: string;
  items: QcDriveFolderItem[];
  summary: { selected: number; ready: number; unmatched: number; invalid: number; duplicates: number };
};

export type QcDriveFolderResultItem = QcDriveFolderItem & {
  outcome: "Imported" | "Skipped" | "Upload Failed";
  message: string | null;
};

export type QcDriveFolderResult = {
  planId: string;
  items: QcDriveFolderResultItem[];
  summary: { selected: number; imported: number; skipped: number; failed: number };
};

type StoredPlan = { userId: string; plan: QcDriveFolderPlan; processing: boolean };
const planTtlMilliseconds = 15 * 60 * 1000;
const plans = new Map<string, StoredPlan>();

function cleanupExpiredPlans(now = Date.now()) {
  for (const [id, stored] of plans) {
    if (new Date(stored.plan.expiresAt).getTime() <= now) plans.delete(id);
  }
}

function summary(items: QcDriveFolderItem[]) {
  return {
    selected: items.length,
    ready: items.filter((item) => item.status === "Ready").length,
    unmatched: items.filter((item) => item.status === "Assembly Not Found").length,
    invalid: items.filter((item) => item.status === "Invalid Filename" || item.status === "Invalid PDF").length,
    duplicates: items.filter((item) => item.status === "Duplicate").length
  };
}

function httpError(message: string, status: number, code: string) {
  return Object.assign(new Error(message), { status, code });
}

export class QcDriveFolderImportService {
  constructor(private providerFactory: (userId: string) => GoogleFolderProvider = createGoogleFolderProvider) {}

  async scan(input: { userId: string; folderUrl: string; reviewType: "QC" | "IPQC"; convention?: FolderImportConvention; customTemplate?: string; includeSubfolders: boolean }): Promise<QcDriveFolderPlan> {
    cleanupExpiredPlans();
    const folderId = parseGoogleDriveFolderUrl(input.folderUrl);
    const convention = input.convention ?? "number-dash-name";
    const template = resolveNamingTemplate(convention, input.customTemplate);
    const provider = this.providerFactory(input.userId);
    const files = await provider.listFolderFiles(folderId, input.includeSubfolders);
    const seenNames = new Set<string>();
    const items = files.map((file): QcDriveFolderItem => {
      const supported = file.mimeType === GOOGLE_PDF_MIME_TYPE || file.mimeType === GOOGLE_DOC_MIME_TYPE;
      const parseableFileName = file.mimeType === GOOGLE_DOC_MIME_TYPE && !/\.pdf$/i.test(file.name) ? `${file.name}.pdf` : file.name;
      const inspected = supported
        ? inspectQcFolderFile({ fileName: parseableFileName, relativePath: file.name, sizeBytes: 0, checksum: "0".repeat(64) }, input.reviewType, { convention, customTemplate: input.customTemplate })
        : {
            ...inspectQcFolderFile({ fileName: file.name, relativePath: file.name, sizeBytes: 0, checksum: "0".repeat(64) }, input.reviewType, { convention, customTemplate: input.customTemplate }),
            status: "Invalid PDF" as const,
            reason: "Only Google Docs and PDF files are supported."
          };
      if (inspected.status === "Ready" && inspected.documentName) {
        const key = inspected.documentName.toLowerCase();
        if (seenNames.has(key)) {
          inspected.status = "Duplicate";
          inspected.reason = "Duplicate document in the selected Drive folder.";
        }
        seenNames.add(key);
      }
      return { ...inspected, fileName: file.name, relativePath: file.name, fileId: file.id, mimeType: file.mimeType, modifiedTime: file.modifiedTime };
    });
    const now = Date.now();
    const plan: QcDriveFolderPlan = {
      id: crypto.randomUUID(),
      folderUrl: input.folderUrl,
      folderId,
      reviewType: input.reviewType,
      convention,
      customTemplate: input.customTemplate,
      template,
      includeSubfolders: input.includeSubfolders,
      expiresAt: new Date(now + planTtlMilliseconds).toISOString(),
      items,
      summary: summary(items)
    };
    plans.set(plan.id, { userId: input.userId, plan, processing: false });
    return plan;
  }

  async confirm(
    planId: string,
    userId: string,
    persist: (item: QcDriveFolderItem, pdf: Buffer) => Promise<void> | void
  ): Promise<QcDriveFolderResult> {
    cleanupExpiredPlans();
    const stored = plans.get(planId);
    if (!stored || stored.userId !== userId) throw httpError("The import preview is invalid or expired. Scan the folder again.", 404, "QC_DRIVE_PLAN_INVALID");
    if (stored.processing) throw httpError("This folder import is already running.", 409, "QC_DRIVE_PLAN_IN_PROGRESS");
    stored.processing = true;
    const provider = this.providerFactory(userId);
    const results: QcDriveFolderResultItem[] = [];
    try {
      for (const item of stored.plan.items) {
        if (item.status !== "Ready") {
          results.push({ ...item, outcome: "Skipped", message: item.reason ?? "Skipped." });
          continue;
        }
        try {
          const metadata = await provider.getFileMetadata(item.fileId);
          if (metadata.name !== item.fileName || metadata.mimeType !== item.mimeType || metadata.modifiedTime !== item.modifiedTime) {
            throw httpError("The Drive file changed after preview. Scan the folder again.", 409, "QC_DRIVE_FILE_CHANGED");
          }
          const pdf = item.mimeType === GOOGLE_DOC_MIME_TYPE
            ? await provider.exportAsPdf(item.fileId)
            : await provider.downloadFile(item.fileId);
          if (pdf.length > 50 * 1024 * 1024) throw httpError("PDF exceeds the 50 MB upload limit.", 413, "PDF_TOO_LARGE");
          const checksum = crypto.createHash("sha256").update(pdf).digest("hex");
          const parseableFileName = item.mimeType === GOOGLE_DOC_MIME_TYPE && !/\.pdf$/i.test(item.fileName) ? `${item.fileName}.pdf` : item.fileName;
          const revalidated = inspectQcFolderFile(
            { fileName: parseableFileName, sizeBytes: pdf.length, checksum },
            stored.plan.reviewType,
            { convention: stored.plan.convention, customTemplate: stored.plan.customTemplate }
          );
          if (revalidated.status !== "Ready" || revalidated.instructionId !== item.instructionId || revalidated.documentName !== item.documentName) {
            throw httpError(revalidated.reason ?? "The import preview is stale. Scan the folder again.", 409, "QC_DRIVE_PLAN_STALE");
          }
          try {
            await PDFDocument.load(pdf);
          } catch {
            throw httpError("Downloaded Drive file is not a valid PDF.", 415, "INVALID_PDF");
          }
          await persist(item, pdf);
          results.push({ ...item, outcome: "Imported", message: null });
        } catch (error) {
          results.push({ ...item, outcome: "Upload Failed", message: error instanceof Error ? error.message : "Upload failed." });
        }
      }
    } finally {
      plans.delete(planId);
    }
    return {
      planId,
      items: results,
      summary: {
        selected: results.length,
        imported: results.filter((item) => item.outcome === "Imported").length,
        skipped: results.filter((item) => item.outcome === "Skipped").length,
        failed: results.filter((item) => item.outcome === "Upload Failed").length
      }
    };
  }
}

export function clearQcDriveFolderPlansForTests() {
  plans.clear();
}
