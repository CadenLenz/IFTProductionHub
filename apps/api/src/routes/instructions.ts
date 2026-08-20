import path from "node:path";
import crypto from "node:crypto";
import type { Response } from "express";
import express, { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { getDb } from "../db/database.js";
import { InstructionRepository, UserRepository } from "../db/repository.js";
import { technicianPageRoles, type AuthenticatedRequest, requireAnyRole, requireAuth } from "../middleware/auth.js";
import { createDocumentProvider, normalizeGoogleDocUrl, parseGoogleDocUrl } from "../services/documentProvider.js";
import { PublishService } from "../services/publishService.js";
import { sendPdfArtifact, writeArtifactAndPersist } from "../services/artifactStorage.js";
import type { SourceProvider } from "../types/domain.js";

const trimmed = z.string().trim();
const compatibleJobTypeSchema = trimmed.min(1, "Job Type is required.").max(80, "Job Type is too long.").optional().default("General");
const instructionFieldsSchema = z.object({
  name: trimmed.min(2, "Name is required."),
  assemblyNumber: trimmed.min(1, "Assembly Number is required.").max(128, "Assembly Number is too long."),
  jobType: compatibleJobTypeSchema,
  googleDocUrl: trimmed.min(1, "Google Document URL is required.")
});
const instructionSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const body = value as Record<string, unknown>;
  const assemblyNumber = body.assemblyNumber ?? body.assembly ?? body.partNumber ?? body.part ?? body.part_number;
  const name = body.name ?? body.instructionName ?? body.title;
  return {
    ...body,
    name,
    assemblyNumber,
    googleDocUrl: body.googleDocUrl ?? body.googleDocumentUrl ?? body.googleDocURL ?? body.sourceDocumentUrl ?? body.sourceUrl ?? body.documentUrl
  };
}, instructionFieldsSchema);

const patchSchema = instructionFieldsSchema.partial().extend({ googleDocUrl: z.string().optional() });
const publishSchema = z.object({
  publishedBy: z.string().min(1).default("engineer"),
  revision: z.string().min(1).max(8).optional(),
  notes: z.string().optional()
});
const sourceSchema = z.object({ googleDocUrl: z.string().min(1) });
const revisionCorrectionSchema = z.object({ revision: trimmed.min(1).max(32) });
const ipqcRequirementSchema = z.object({ requiresIpqc: z.boolean() });
const pdfUploadQuerySchema = z.object({
  assemblyNumber: trimmed.min(1).max(128),
  name: trimmed.min(2).max(200),
  jobType: compatibleJobTypeSchema,
  revision: trimmed.min(1).max(32).default("A"),
  originalFilename: trimmed.max(240).optional()
});

const requireEngineer = requireAuth("engineer");
const requireCurrentInstructionReader = requireAnyRole([...technicianPageRoles, "production_manager"]);
const requireEngineeringManager = requireAuth("engineer");

function sendPdf(res: Response, pdfPath: string, downloadName?: string) {
  return sendPdfArtifact(res, pdfPath, env.publishedDir, { downloadName });
}

function sourceFromUrl(url: string): { sourceProvider: SourceProvider; sourceDocumentId: string; sourceDocumentUrl: string } {
  const id = parseGoogleDocUrl(url);
  return { sourceProvider: "google", sourceDocumentId: id, sourceDocumentUrl: normalizeGoogleDocUrl(id) };
}

export function instructionRouter() {
  const router = Router();
  const repository = new InstructionRepository();
  const users = new UserRepository();
  const publishService = new PublishService();

  function resolveAvailableJobType(jobType: string) {
    if (jobType === "General") return;
    const team = users.listTeams().find((item) => item.name.toLowerCase() === jobType.toLowerCase());
    if (!team) {
      throw Object.assign(new Error("Choose an active team for Job Type."), { status: 400, code: "JOB_TYPE_NOT_AVAILABLE" });
    }
    return team.name;
  }

  router.post("/", requireEngineer, async (req, res, next) => {
    try {
      const body = instructionSchema.parse(req.body);
      const jobType = resolveAvailableJobType(body.jobType) ?? "General";
      const user = (req as AuthenticatedRequest).user;
      const source = sourceFromUrl(body.googleDocUrl);
      await createDocumentProvider(user.id).validateDocument(source.sourceDocumentId);
      const instruction = repository.createInstruction({
        title: body.name,
        partNumber: body.assemblyNumber,
        jobType,
        workOrderPattern: body.assemblyNumber,
        formalRevision: "A",
        description: null,
        ...source
      });
      res.status(201).json({ data: instruction });
    } catch (error) {
      next(error);
    }
  });

  router.post("/upload-pdf", requireEngineer, express.raw({ type: "application/pdf", limit: "50mb" }), (req, res, next) => {
    let createdInstructionId: string | null = null;
    let publicationPersisted = false;
    try {
      const body = pdfUploadQuerySchema.parse(req.query);
      const jobType = resolveAvailableJobType(body.jobType) ?? "General";
      const user = (req as AuthenticatedRequest).user;
      const pdf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const filename = body.originalFilename ?? "uploaded.pdf";
      if (!filename.toLowerCase().endsWith(".pdf")) throw Object.assign(new Error("Uploaded file must use a .pdf extension."), { status: 415, code: "INVALID_PDF" });
      if (pdf.length < 5 || pdf.subarray(0, 5).toString("utf8") !== "%PDF-") throw Object.assign(new Error("Uploaded file is not a valid PDF."), { status: 415, code: "INVALID_PDF" });
      const instruction = repository.createInstruction({
        title: body.name,
        partNumber: body.assemblyNumber,
        jobType,
        workOrderPattern: body.assemblyNumber,
        formalRevision: body.revision,
        description: null,
        sourceProvider: "pdf",
        sourceDocumentId: `uploaded-pdf-${crypto.randomUUID()}`,
        sourceDocumentUrl: ""
      });
      createdInstructionId = instruction.id;
      const publishedAt = new Date().toISOString();
      const instructionDir = path.join(env.publishedDir, instruction.id);
      const safeName = `${publishedAt.replace(/[:.]/g, "-")}-${crypto.randomUUID()}.pdf`;
      const snapshotPath = path.join(instructionDir, safeName);
      const publication = writeArtifactAndPersist(snapshotPath, pdf, () => repository.createPublication({
          instructionId: instruction.id,
          formalRevision: body.revision,
          snapshotPath,
          snapshotFilename: safeName,
          publishedAt,
          publishedBy: user.displayName,
          sourceDocumentId: instruction.sourceDocumentId ?? "",
          sourceType: "uploaded_pdf",
          artifactChecksum: crypto.createHash("sha256").update(pdf).digest("hex"),
          publishNotes: `Uploaded PDF: ${filename}`
        }));
      publicationPersisted = true;
      res.status(201).json({ data: { instruction: repository.getInstruction(instruction.id), publication } });
    } catch (error) {
      if (createdInstructionId && !publicationPersisted) {
        getDb()
          .prepare(
            `DELETE FROM instructions
             WHERE id = ?
               AND current_publication_id IS NULL
               AND NOT EXISTS (SELECT 1 FROM publications WHERE instruction_id = instructions.id)
               AND NOT EXISTS (SELECT 1 FROM document_versions WHERE instruction_id = instructions.id)`
          )
          .run(createdInstructionId);
      }
      next(error);
    }
  });

  router.get("/", requireEngineer, (_req, res) => {
    res.json({ data: repository.listInstructions() });
  });

  router.get("/archived", requireEngineer, (_req, res) => {
    res.json({ data: repository.listArchivedInstructions() });
  });

  router.post("/archived/:id/restore", requireEngineer, (req, res) => {
    const instruction = repository.restoreInstruction(String(req.params.id));
    if (!instruction) return res.status(404).json({ error: "Instruction not found" });
    return res.json({ data: instruction });
  });

  router.delete("/archived/:id/permanent", requireEngineeringManager, (req, res, next) => {
    try {
      const deleted = repository.permanentlyDeleteArchivedInstruction(String(req.params.id));
      if (!deleted) return res.status(404).json({ error: "Instruction not found" });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/pdf", requireCurrentInstructionReader, (req, res) => {
    const instruction = repository.getInstruction(String(req.params.id));
    if (!instruction || instruction.archivedAt) return res.status(404).json({ error: "Instruction not found", code: "INSTRUCTION_NOT_FOUND" });
    const publication = repository.getCurrentPublication(String(req.params.id));
    if (!publication) return res.status(404).json({ error: "No current published PDF is available for this instruction." });
    return sendPdf(res, publication.snapshotPath);
  });

  router.get("/:id/versions", requireEngineer, (req, res) => {
    const instruction = repository.getInstruction(String(req.params.id));
    if (!instruction) return res.status(404).json({ error: "Instruction not found" });
    return res.json({ data: repository.listDocumentVersions(instruction.id) });
  });

  router.get("/:id/versions/:versionId/pdf", requireEngineer, (req, res) => {
    const instruction = repository.getInstruction(String(req.params.id));
    if (!instruction) return res.status(404).json({ error: "Instruction not found" });
    const artifact = repository.getPublishedArtifactForVersion(instruction.id, String(req.params.versionId), typeof req.query.artifactId === "string" ? req.query.artifactId : undefined);
    if (!artifact) return res.status(404).json({ error: "Published version artifact not found." });
    res.setHeader("X-Artifact-Checksum", artifact.checksum ?? "");
    const downloadName = req.query.download ? `${artifact.version.titleSnapshot}-${artifact.version.versionNumber}.pdf` : undefined;
    return sendPdf(res, artifact.artifactPath, downloadName);
  });

  router.get("/:id", requireEngineer, (req, res) => {
    const instruction = repository.getInstruction(String(req.params.id));
    if (!instruction) return res.status(404).json({ error: "Instruction not found" });
    return res.json({ data: instruction });
  });

  router.patch("/:id", requireEngineer, (req, res, next) => {
    try {
      const body = patchSchema.parse(req.body);
      const id = String(req.params.id);
      let instruction = repository.updateInstruction(id, {
        title: body.name,
        partNumber: body.assemblyNumber
      });
      if (!instruction) return res.status(404).json({ error: "Instruction not found" });
      if (body.googleDocUrl) {
        instruction = repository.updateSource(id, sourceFromUrl(body.googleDocUrl));
      }
      return res.json({ data: instruction });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id/ipqc", requireEngineer, (req, res, next) => {
    try {
      const body = ipqcRequirementSchema.parse(req.body);
      const instruction = repository.setRequiresIpqc(String(req.params.id), body.requiresIpqc);
      if (!instruction) return res.status(404).json({ error: "Instruction not found." });
      return res.json({ data: instruction });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id/revision", requireEngineer, (req, res, next) => {
    try {
      const body = revisionCorrectionSchema.parse(req.body);
      const instruction = repository.updateCurrentRevision(String(req.params.id), body.revision);
      if (!instruction) return res.status(404).json({ error: "Instruction not found" });
      return res.json({ data: instruction });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:id", requireEngineer, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    if (!repository.archiveInstruction(String(req.params.id), { id: user.id, displayName: user.displayName })) return res.status(404).json({ error: "Instruction not found" });
    return res.status(204).send();
  });

  router.delete("/:id/permanent", requireEngineer, (_req, _res, next) => {
    try {
      throw Object.assign(new Error("Only archived Work Instructions can be permanently deleted from Archived Instructions."), {
        status: 409,
        code: "INSTRUCTION_NOT_ARCHIVED"
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/source", requireEngineer, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      if (!repository.getInstruction(id)) return res.status(404).json({ error: "Instruction not found" });
      const body = sourceSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const source = sourceFromUrl(body.googleDocUrl);
      await createDocumentProvider(user.id).validateDocument(source.sourceDocumentId);
      const instruction = repository.updateSource(id, source);
      return res.json({ data: instruction });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/validate-source", requireEngineer, async (req, res, next) => {
    try {
      const instruction = repository.getInstruction(String(req.params.id));
      const user = (req as AuthenticatedRequest).user;
      if (!instruction) return res.status(404).json({ error: "Instruction not found" });
      if (!instruction.sourceDocumentId) return res.json({ data: { valid: false, message: "No source Google Doc has been connected." } });
      const provider = createDocumentProvider(user.id);
      await provider.validateDocument(instruction.sourceDocumentId);
      return res.json({
        data: {
          valid: true,
          editUrl: provider.getEditUrl(instruction.sourceDocumentId),
          message: "Source document is accessible to the connected Google account."
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/publish", requireEngineer, async (req, res, next) => {
    try {
      const body = publishSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const result = await publishService.publishInstruction(String(req.params.id), user.id, body.publishedBy, body.revision, body.notes);
      res.status(201).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.post("/publish-all", requireEngineer, async (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const result = await publishService.publishAll(user.id, "engineer");
      res.status(207).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.get("/:id/time-report", requireEngineer, (req, res) => {
    res.json({ data: repository.getTimeReport(String(req.params.id)) });
  });

  router.get("/:id/current-publication", requireCurrentInstructionReader, (req, res) => {
    const instruction = repository.getInstruction(String(req.params.id));
    if (!instruction || instruction.archivedAt) return res.status(404).json({ error: "Instruction not found", code: "INSTRUCTION_NOT_FOUND" });
    const publication = repository.getCurrentPublication(String(req.params.id));
    if (!publication) return res.status(404).json({ error: "No released work instruction is currently available for this job." });
    return res.json({ data: publication });
  });

  return router;
}
