import path from "node:path";
import { getDb } from "../db/database.js";
import { InstructionRepository, normalizeAssemblyNumber } from "../db/repository.js";
import { parseImportFileName, resolveNamingTemplate, type FolderImportConvention } from "./googleFolderImportService.js";

export type QcFolderPreviewStatus = "Ready" | "Invalid Filename" | "Assembly Not Found" | "Duplicate" | "Invalid PDF";

export type QcFolderPreviewInput = {
  fileName: string;
  relativePath?: string;
  sizeBytes: number;
  checksum: string;
};

export type ParsedQcFolderFilename = {
  fileName: string;
  assemblyNumber: string;
  documentName: string;
};

export type QcFolderPreviewItem = QcFolderPreviewInput & {
  assemblyNumber: string | null;
  documentName: string | null;
  instructionId: string | null;
  matchedAssembly: string | null;
  reviewType: "QC" | "IPQC";
  status: QcFolderPreviewStatus;
  reason: string | null;
};

function baseFileName(value: string) {
  return path.posix.basename(value.replaceAll("\\", "/")).trim();
}

export function parseQcFolderFilename(value: string, convention: FolderImportConvention = "number-dash-name", customTemplate?: string): ParsedQcFolderFilename | null {
  const fileName = baseFileName(value);
  if (!/\.pdf$/i.test(fileName)) return null;
  const withoutExtension = fileName.replace(/\.pdf$/i, "");
  const parsed = parseImportFileName(withoutExtension, resolveNamingTemplate(convention, customTemplate));
  if ("error" in parsed) return null;
  const assemblyNumber = normalizeAssemblyNumber(parsed.assemblyNumber);
  const documentName = parsed.name.trim();
  if (!assemblyNumber || documentName.length < 2 || documentName.length > 200) return null;
  return { fileName, assemblyNumber, documentName };
}

function existingDocument(input: { instructionId: string; checksum: string }) {
  return getDb().prepare(
    `SELECT q.id,
            q.instruction_id as instructionId,
            q.review_type as reviewType,
            q.title,
            EXISTS (
              SELECT 1 FROM qc_document_versions version
              WHERE version.qc_document_id = q.id AND version.artifact_checksum = ?
            ) as checksumMatches
     FROM qc_documents q
     WHERE q.instruction_id = ? AND q.archived_at IS NULL
     LIMIT 1`
  ).get(input.checksum, input.instructionId) as {
    id: string;
    instructionId: string;
    reviewType: "QC" | "IPQC";
    title: string;
    checksumMatches: number;
  } | undefined;
}

export function inspectQcFolderFile(input: QcFolderPreviewInput, reviewType: "QC" | "IPQC", naming: { convention?: FolderImportConvention; customTemplate?: string } = {}): QcFolderPreviewItem {
  const displayPath = input.relativePath?.trim() || input.fileName;
  const fileName = baseFileName(input.fileName || displayPath);
  const common = { ...input, fileName, relativePath: displayPath, reviewType };
  if (input.sizeBytes > 50 * 1024 * 1024) {
    return { ...common, assemblyNumber: null, documentName: null, instructionId: null, matchedAssembly: null, status: "Invalid PDF", reason: "PDF exceeds the 50 MB upload limit." };
  }
  if (!/\.pdf$/i.test(fileName)) {
    return { ...common, assemblyNumber: null, documentName: null, instructionId: null, matchedAssembly: null, status: "Invalid PDF", reason: "Only PDF files are supported." };
  }
  const parsed = parseQcFolderFilename(fileName, naming.convention, naming.customTemplate);
  if (!parsed) {
    return { ...common, assemblyNumber: null, documentName: null, instructionId: null, matchedAssembly: null, status: "Invalid Filename", reason: "Filename does not match the selected naming convention." };
  }
  const instruction = new InstructionRepository().getInstructionByAssemblyNumber(parsed.assemblyNumber);
  if (!instruction) {
    return { ...common, assemblyNumber: parsed.assemblyNumber, documentName: parsed.documentName, instructionId: null, matchedAssembly: null, status: "Assembly Not Found", reason: "No active assembly has this exact assembly number." };
  }
  const existing = existingDocument({ instructionId: instruction.id, checksum: input.checksum });
  if (existing) {
    const exact = Boolean(existing.checksumMatches);
    return {
      ...common,
      assemblyNumber: instruction.assemblyNumber,
      documentName: parsed.documentName,
      instructionId: instruction.id,
      matchedAssembly: instruction.title,
      status: "Duplicate",
      reason: exact ? "This exact document is already imported." : "This assembly already has a QC document."
    };
  }
  return {
    ...common,
    assemblyNumber: instruction.assemblyNumber,
    documentName: parsed.documentName,
    instructionId: instruction.id,
    matchedAssembly: instruction.title,
    status: "Ready",
    reason: null
  };
}

export function previewQcFolder(files: QcFolderPreviewInput[], reviewType: "QC" | "IPQC", naming: { convention?: FolderImportConvention; customTemplate?: string } = {}) {
  const seen = new Set<string>();
  return files.map((file) => {
    const item = inspectQcFolderFile(file, reviewType, naming);
    if (item.status !== "Ready" || !item.instructionId || !item.documentName) return item;
    const key = item.instructionId;
    if (seen.has(key)) return { ...item, status: "Duplicate" as const, reason: "Duplicate document in the selected folder." };
    seen.add(key);
    return item;
  });
}
