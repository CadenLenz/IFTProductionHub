import path from "node:path";
import crypto from "node:crypto";
import { env } from "../config/env.js";
import { InstructionRepository } from "../db/repository.js";
import { createDocumentProvider } from "./documentProvider.js";
import { writeArtifactAndPersist } from "./artifactStorage.js";
import type { Instruction } from "../types/domain.js";

function nextRevision(current: string) {
  const code = current.trim().toUpperCase();
  if (/^[A-Z]$/.test(code)) return String.fromCharCode(code.charCodeAt(0) + 1);
  const numeric = Number(code);
  if (Number.isFinite(numeric)) return String(numeric + 1);
  return `${code}.1`;
}

export function isEligibleForPublishAll(instruction: Instruction) {
  return instruction.status === "never_published" && !instruction.archivedAt && Boolean(instruction.sourceDocumentId);
}

export class PublishService {
  private repository = new InstructionRepository();

  async publishInstruction(instructionId: string, userId: string, publishedBy: string, requestedRevision?: string, notes?: string) {
    const instruction = this.repository.getInstruction(instructionId);
    if (!instruction) {
      const error = new Error("Instruction not found");
      (error as Error & { status?: number }).status = 404;
      throw error;
    }

    if (!instruction.sourceDocumentId) {
      throw Object.assign(new Error("No source Google Doc has been connected."), { status: 400 });
    }
    const sourceDocumentId = instruction.sourceDocumentId;
    const documentProvider = createDocumentProvider(userId);
    await documentProvider.validateDocument(sourceDocumentId);

    const pdf = await documentProvider.exportAsPdf(sourceDocumentId);
    return this.publishPreparedPdf({ instructionId, userId, publishedBy, pdf, sourceDocumentId, requestedRevision, notes });
  }

  publishPreparedPdf(input: {
    instructionId: string;
    userId: string;
    publishedBy: string;
    pdf: Buffer;
    sourceDocumentId: string;
    requestedRevision?: string;
    notes?: string;
  }) {
    const instruction = this.repository.getInstruction(input.instructionId);
    if (!instruction) throw Object.assign(new Error("Instruction not found"), { status: 404 });
    if (!input.sourceDocumentId || instruction.sourceDocumentId !== input.sourceDocumentId) {
      throw Object.assign(new Error("The instruction source changed before publication. Scan the folder again."), { status: 409, code: "IMPORT_SOURCE_CHANGED" });
    }
    const revision = input.requestedRevision?.trim().toUpperCase() || nextRevision(instruction.formalRevision);
    const publishedAt = new Date().toISOString();
    const fileName = `${publishedAt.replace(/[:.]/g, "-")}-${crypto.randomUUID()}.pdf`;
    const instructionDir = path.join(env.publishedDir, instruction.id);
    const destinationPath = path.join(instructionDir, fileName);
    if (input.pdf.length === 0 || input.pdf.subarray(0, 5).toString("utf8") !== "%PDF-") {
      throw Object.assign(new Error("The Google export did not return a valid PDF. The currently published version was not changed."), { status: 502 });
    }

    const publication = writeArtifactAndPersist(destinationPath, input.pdf, () => this.repository.createPublication({
        instructionId: input.instructionId,
        formalRevision: revision,
        publishedAt,
        publishedBy: input.publishedBy,
        snapshotPath: destinationPath,
        snapshotFilename: fileName,
        sourceDocumentId: input.sourceDocumentId,
        artifactChecksum: crypto.createHash("sha256").update(input.pdf).digest("hex"),
        sourceType: instruction.sourceProvider === "pdf" ? "uploaded_pdf" : "google_doc",
        publishNotes: input.notes
      }));

    return {
      instruction: this.repository.getInstruction(input.instructionId),
      publication
    };
  }

  async publishAll(userId: string, publishedBy: string) {
    const instructions = this.repository.listInstructions().filter(isEligibleForPublishAll);
    const succeeded: Array<{ assemblyNumber: string; publicationId: string }> = [];
    const failed: Array<{ assemblyNumber: string; error: string }> = [];

    for (const instruction of instructions) {
      try {
        const result = await this.publishInstruction(instruction.id, userId, publishedBy, instruction.formalRevision, "Publish All");
        if (result.publication) {
          succeeded.push({ assemblyNumber: instruction.assemblyNumber, publicationId: result.publication.id });
        }
      } catch (error) {
        failed.push({
          assemblyNumber: instruction.assemblyNumber,
          error: error instanceof Error ? error.message : "Publish failed."
        });
      }
    }

    return { total: instructions.length, succeeded, failed };
  }
}
