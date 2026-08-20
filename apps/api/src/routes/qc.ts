import crypto from "node:crypto";
import path from "node:path";
import type { Response } from "express";
import express, { Router } from "express";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { env } from "../config/env.js";
import { getDb } from "../db/database.js";
import { ProductionWorkflowRepository } from "../db/repository.js";
import { qcPageRoles, qcWorkflowRoles, type AuthenticatedRequest, requireAnyRole, requireExactRoles } from "../middleware/auth.js";
import { createDocumentProvider, normalizeGoogleDocUrl, parseGoogleDocUrl } from "../services/documentProvider.js";
import { sendPdfArtifact, writeArtifactAndPersist } from "../services/artifactStorage.js";
import { inspectQcFolderFile, previewQcFolder } from "../services/qcFolderUploadService.js";
import { QcDriveFolderImportService } from "../services/qcDriveFolderImportService.js";

const qcSchema = z.object({
  result: z.enum(["pass", "fail"]),
  notes: z.string().trim().max(1000).optional()
}).superRefine((value, ctx) => {
  if (value.result === "fail" && !value.notes?.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["notes"], message: "Failed QC reviews require a reason." });
  }
});
const reviewNextSchema = z.object({ orderedJobIds: z.array(z.string().uuid()).max(500).default([]) });

const requireQc = requireExactRoles(qcWorkflowRoles);
const requireQcAccess = requireAnyRole(qcPageRoles);
const requireEngineer = requireAnyRole(["engineer"]);
const sharedQcDocumentTypeSchema = z.enum(["IPQC", "QC"]).optional().transform(() => "QC" as const);

const qcDocumentSchema = z.object({
  title: z.string().trim().min(2).max(200),
  instructionId: z.string().trim().min(1),
  reviewType: sharedQcDocumentTypeSchema,
  googleDocUrl: z.string().trim().min(1).optional(),
  revision: z.string().trim().min(1).max(32).default("A"),
  notes: z.string().trim().max(1000).optional()
});

const qcPublishSchema = z.object({
  revision: z.string().trim().min(1).max(32),
  notes: z.string().trim().max(1000).optional()
});

const qcPdfUploadQuerySchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  instructionId: z.string().trim().min(1).optional(),
  reviewType: sharedQcDocumentTypeSchema,
  revision: z.string().trim().min(1).max(32),
  originalFilename: z.string().trim().max(240).optional()
});

const qcFolderPreviewSchema = z.object({
  reviewType: sharedQcDocumentTypeSchema,
  convention: z.enum(["number-dash-name", "number-underscore-name", "name-dash-number", "custom"]).default("number-dash-name"),
  customTemplate: z.string().trim().max(240).optional(),
  files: z.array(z.object({
    fileName: z.string().trim().min(1).max(240),
    relativePath: z.string().trim().min(1).max(500).optional(),
    sizeBytes: z.number().int().nonnegative().max(2_147_483_647),
    checksum: z.string().regex(/^[a-f0-9]{64}$/i)
  })).min(1).max(500)
});

const qcFolderUploadQuerySchema = z.object({
  reviewType: sharedQcDocumentTypeSchema,
  convention: z.enum(["number-dash-name", "number-underscore-name", "name-dash-number", "custom"]).default("number-dash-name"),
  customTemplate: z.string().trim().max(240).optional(),
  revision: z.string().trim().min(1).max(32).default("A"),
  originalFilename: z.string().trim().min(1).max(240)
});

const qcDriveFolderScanSchema = z.object({
  folderUrl: z.string().trim().min(1).max(2048),
  reviewType: sharedQcDocumentTypeSchema,
  convention: z.enum(["number-dash-name", "number-underscore-name", "name-dash-number", "custom"]).default("number-dash-name"),
  customTemplate: z.string().trim().max(240).optional(),
  includeSubfolders: z.boolean().default(false)
});

function sendPdf(res: Response, pdfPath: string, downloadName?: string) {
  return sendPdfArtifact(res, pdfPath, env.publishedDir, { downloadName });
}

function persistQcPdf<T>(documentId: string, pdf: Buffer, persist: (artifact: {
  publishedAt: string;
  fileName: string;
  artifactPath: string;
  checksum: string;
  sizeBytes: number;
}) => T) {
  if (pdf.length < 5 || pdf.subarray(0, 5).toString("utf8") !== "%PDF-") {
    throw Object.assign(new Error("Uploaded file is not a valid PDF."), { status: 415, code: "INVALID_PDF" });
  }
  const publishedAt = new Date().toISOString();
  const fileName = `${publishedAt.replace(/[:.]/g, "-")}-${crypto.randomUUID()}.pdf`;
  const documentDir = path.join(env.publishedDir, "qc", documentId);
  const artifactPath = path.join(documentDir, fileName);
  const artifact = {
    publishedAt,
    fileName,
    artifactPath,
    checksum: crypto.createHash("sha256").update(pdf).digest("hex"),
    sizeBytes: pdf.length
  };
  return { artifact, persisted: writeArtifactAndPersist(artifactPath, pdf, () => persist(artifact)) };
}

function removeEmptyQcDocument(documentId: string) {
  getDb()
    .prepare(
      `DELETE FROM qc_documents
       WHERE id = ?
         AND current_version_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM qc_document_versions WHERE qc_document_id = qc_documents.id)`
    )
    .run(documentId);
}

function createUploadedQcDocument(
  production: ProductionWorkflowRepository,
  user: AuthenticatedRequest["user"],
  input: { title: string; instructionId: string; reviewType: "IPQC" | "QC"; revision: string; originalFilename: string },
  pdf: Buffer
) {
  let createdDocumentId: string | null = null;
  let versionPersisted = false;
  try {
    const document = production.createQcDocument({
      title: input.title,
      instructionId: input.instructionId,
      reviewType: input.reviewType,
      sourceProvider: "pdf",
      sourceDocumentId: `uploaded-qc-pdf-${crypto.randomUUID()}`,
      sourceDocumentUrl: null,
      createdByUserId: user.id
    });
    createdDocumentId = document.id;
    const { persisted: version } = persistQcPdf(document.id, pdf, (artifact) => production.createQcDocumentVersion({
      qcDocumentId: document.id,
      versionNumber: input.revision,
      sourceType: "uploaded_pdf",
      sourceDocumentUrl: null,
      artifactPath: artifact.artifactPath,
      artifactFilename: artifact.fileName,
      artifactChecksum: artifact.checksum,
      sizeBytes: artifact.sizeBytes,
      publishNotes: `Uploaded PDF: ${path.basename(input.originalFilename)}`,
      publishedByUserId: user.id,
      publishedBySnapshot: user.displayName,
      publishedAt: artifact.publishedAt
    }));
    versionPersisted = true;
    return { document: production.getQcDocument(document.id), version };
  } catch (error) {
    if (createdDocumentId && !versionPersisted) removeEmptyQcDocument(createdDocumentId);
    throw error;
  }
}

export function qcRouter() {
  const router = Router();
  const production = new ProductionWorkflowRepository();
  const driveFolderImport = new QcDriveFolderImportService();

  router.get("/jobs", requireQcAccess, (_req, res, next) => {
    try {
      res.json({ data: production.listQcJobs() });
    } catch (error) {
      next(error);
    }
  });

  router.get("/documents", requireQcAccess, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const includeArchived = req.query.includeArchived === "true" && (user.role === "engineer" || user.role === "administrator" || user.owner);
      res.json({ data: production.listQcDocuments({ includeArchived }) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/bulk-preview", requireEngineer, (req, res, next) => {
    try {
      const body = qcFolderPreviewSchema.parse(req.body);
      const items = previewQcFolder(body.files, body.reviewType, body);
      res.json({
        data: {
          items,
          summary: {
            selected: items.length,
            ready: items.filter((item) => item.status === "Ready").length,
            unmatched: items.filter((item) => item.status === "Assembly Not Found").length,
            invalid: items.filter((item) => item.status === "Invalid Filename" || item.status === "Invalid PDF").length,
            duplicates: items.filter((item) => item.status === "Duplicate").length
          }
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/drive-folder/scan", requireEngineer, async (req, res, next) => {
    try {
      const body = qcDriveFolderScanSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const plan = await driveFolderImport.scan({ userId: user.id, ...body });
      res.json({ data: plan });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/drive-folder/:planId/confirm", requireEngineer, async (req, res, next) => {
    try {
      const planId = z.string().uuid().parse(req.params.planId);
      const user = (req as AuthenticatedRequest).user;
      const result = await driveFolderImport.confirm(planId, user.id, (item, pdf) => {
        if (!item.instructionId || !item.documentName) throw Object.assign(new Error("The import preview is incomplete."), { status: 409, code: "QC_DRIVE_PLAN_INVALID" });
        createUploadedQcDocument(production, user, {
          title: item.documentName,
          instructionId: item.instructionId,
          reviewType: item.reviewType,
          revision: "A",
          originalFilename: item.fileName
        }, pdf);
      });
      res.json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/bulk-upload-pdf", requireEngineer, express.raw({ type: "application/pdf", limit: "50mb" }), async (req, res, next) => {
    try {
      const body = qcFolderUploadQuerySchema.parse(req.query);
      const pdf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const checksum = crypto.createHash("sha256").update(pdf).digest("hex");
      const inspected = inspectQcFolderFile({ fileName: body.originalFilename, sizeBytes: pdf.length, checksum }, body.reviewType, body);
      if (inspected.status === "Invalid PDF") throw Object.assign(new Error(inspected.reason ?? "Uploaded file is not a valid PDF."), { status: 415, code: "INVALID_PDF" });
      if (inspected.status === "Invalid Filename") throw Object.assign(new Error(inspected.reason ?? "Invalid filename."), { status: 400, code: "INVALID_QC_FILENAME" });
      if (inspected.status === "Assembly Not Found") throw Object.assign(new Error(inspected.reason ?? "Assembly not found."), { status: 404, code: "INSTRUCTION_NOT_FOUND" });
      if (inspected.status === "Duplicate") throw Object.assign(new Error(inspected.reason ?? "Duplicate QC document."), { status: 409, code: "QC_DOCUMENT_DUPLICATE" });
      if (!inspected.instructionId || !inspected.documentName) throw Object.assign(new Error("The QC document could not be matched."), { status: 400, code: "INVALID_QC_IMPORT" });
      try {
        await PDFDocument.load(pdf);
      } catch {
        throw Object.assign(new Error("Uploaded file is not a valid PDF."), { status: 415, code: "INVALID_PDF" });
      }
      const user = (req as AuthenticatedRequest).user;
      const result = createUploadedQcDocument(production, user, {
        title: inspected.documentName,
        instructionId: inspected.instructionId,
        reviewType: body.reviewType,
        revision: body.revision,
        originalFilename: inspected.fileName
      }, pdf);
      res.status(201).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/validate-source", requireEngineer, async (req, res, next) => {
    try {
      const body = z.object({ googleDocUrl: z.string().trim().min(1) }).parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const documentId = parseGoogleDocUrl(body.googleDocUrl);
      const provider = createDocumentProvider(user.id);
      await provider.validateDocument(documentId);
      res.json({ data: { valid: true, sourceDocumentId: documentId, sourceDocumentUrl: normalizeGoogleDocUrl(documentId) } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents", requireEngineer, async (req, res, next) => {
    let createdDocumentId: string | null = null;
    let versionPersisted = false;
    try {
      const body = qcDocumentSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const documentId = body.googleDocUrl ? parseGoogleDocUrl(body.googleDocUrl) : null;
      if (!documentId) throw Object.assign(new Error("Google Document URL is required."), { status: 400, code: "INVALID_DOCUMENT_URL" });
      const provider = createDocumentProvider(user.id);
      await provider.validateDocument(documentId);
      const document = production.createQcDocument({
        title: body.title,
        instructionId: body.instructionId,
        reviewType: body.reviewType,
        sourceProvider: "google",
        sourceDocumentId: documentId,
        sourceDocumentUrl: normalizeGoogleDocUrl(documentId),
        createdByUserId: user.id
      });
      createdDocumentId = document.id;
      const pdf = await provider.exportAsPdf(documentId);
      const { persisted: version } = persistQcPdf(document.id, pdf, (artifact) => production.createQcDocumentVersion({
        qcDocumentId: document.id,
        versionNumber: body.revision,
        sourceType: "google_doc",
        sourceDocumentId: documentId,
        sourceDocumentUrl: normalizeGoogleDocUrl(documentId),
        artifactPath: artifact.artifactPath,
        artifactFilename: artifact.fileName,
        artifactChecksum: artifact.checksum,
        sizeBytes: artifact.sizeBytes,
        publishNotes: body.notes,
        publishedByUserId: user.id,
        publishedBySnapshot: user.displayName,
        publishedAt: artifact.publishedAt
      }));
      versionPersisted = true;
      res.status(201).json({ data: { document: production.getQcDocument(document.id), version } });
    } catch (error) {
      if (createdDocumentId && !versionPersisted) removeEmptyQcDocument(createdDocumentId);
      next(error);
    }
  });

  router.post("/documents/upload-pdf", requireEngineer, express.raw({ type: "application/pdf", limit: "50mb" }), (req, res, next) => {
    try {
      const body = qcPdfUploadQuerySchema.parse(req.query);
      if (!body.title || !body.instructionId) throw Object.assign(new Error("Title and instruction are required."), { status: 400 });
      const filename = body.originalFilename ?? "uploaded.pdf";
      if (!filename.toLowerCase().endsWith(".pdf")) throw Object.assign(new Error("Uploaded file must use a .pdf extension."), { status: 415, code: "INVALID_PDF" });
      const user = (req as AuthenticatedRequest).user;
      const pdf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = createUploadedQcDocument(production, user, {
        title: body.title,
        instructionId: body.instructionId,
        reviewType: body.reviewType,
        revision: body.revision,
        originalFilename: filename
      }, pdf);
      res.status(201).json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/:id/publish", requireEngineer, async (req, res, next) => {
    try {
      const body = qcPublishSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const document = production.getQcDocument(String(req.params.id));
      if (!document) return res.status(404).json({ error: "QC document not found." });
      if (!document.sourceDocumentUrl) throw Object.assign(new Error("No source Google Doc has been connected."), { status: 400 });
      const documentId = parseGoogleDocUrl(document.sourceDocumentUrl);
      const provider = createDocumentProvider(user.id);
      const pdf = await provider.exportAsPdf(documentId);
      const { persisted: version } = persistQcPdf(document.id, pdf, (artifact) => production.createQcDocumentVersion({
        qcDocumentId: document.id,
        versionNumber: body.revision,
        sourceType: "google_doc",
        sourceDocumentId: documentId,
        sourceDocumentUrl: normalizeGoogleDocUrl(documentId),
        artifactPath: artifact.artifactPath,
        artifactFilename: artifact.fileName,
        artifactChecksum: artifact.checksum,
        sizeBytes: artifact.sizeBytes,
        publishNotes: body.notes,
        publishedByUserId: user.id,
        publishedBySnapshot: user.displayName,
        publishedAt: artifact.publishedAt
      }));
      res.status(201).json({ data: { document: production.getQcDocument(document.id), version } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/documents/:id/upload-pdf", requireEngineer, express.raw({ type: "application/pdf", limit: "50mb" }), (req, res, next) => {
    try {
      const body = qcPdfUploadQuerySchema.parse(req.query);
      const user = (req as AuthenticatedRequest).user;
      const document = production.getQcDocument(String(req.params.id));
      if (!document) return res.status(404).json({ error: "QC document not found." });
      const pdf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const sourceDocumentId = `uploaded-qc-pdf-${crypto.randomUUID()}`;
      const { persisted: version } = persistQcPdf(document.id, pdf, (artifact) => getDb().transaction(() => {
        production.updateQcDocumentSource(document.id, { sourceProvider: "pdf", sourceDocumentId, sourceDocumentUrl: null, updatedByUserId: user.id });
        return production.createQcDocumentVersion({
          qcDocumentId: document.id,
          versionNumber: body.revision,
          sourceType: "uploaded_pdf",
          artifactPath: artifact.artifactPath,
          artifactFilename: artifact.fileName,
          artifactChecksum: artifact.checksum,
          sizeBytes: artifact.sizeBytes,
          publishNotes: body.originalFilename ? `Uploaded PDF: ${body.originalFilename}` : undefined,
          publishedByUserId: user.id,
          publishedBySnapshot: user.displayName,
          publishedAt: artifact.publishedAt
        });
      })());
      res.status(201).json({ data: { document: production.getQcDocument(document.id), version } });
    } catch (error) {
      next(error);
    }
  });

  router.get("/documents/:id/versions", requireEngineer, (req, res) => {
    const document = production.getQcDocument(String(req.params.id));
    if (!document) return res.status(404).json({ error: "QC document not found." });
    return res.json({ data: production.listQcDocumentVersions(document.id) });
  });

  router.get("/documents/:id/pdf", requireQcAccess, (req, res) => {
    const document = production.getQcDocument(String(req.params.id));
    if (!document) return res.status(404).json({ error: "QC document not found." });
    if (!document.currentVersionId) return res.status(404).json({ error: "No current published PDF is available for this QC document." });
    const version = production.getQcDocumentVersion(document.id, document.currentVersionId);
    if (!version) return res.status(404).json({ error: "QC document version not found." });
    return sendPdf(res, version.artifactPath);
  });

  router.get("/documents/:id/versions/:versionId/pdf", requireQcAccess, (req, res) => {
    const version = production.getQcDocumentVersion(String(req.params.id), String(req.params.versionId));
    if (!version) return res.status(404).json({ error: "QC document version not found." });
    res.setHeader("X-Artifact-Checksum", version.artifactChecksum);
    const downloadName = req.query.download ? `${version.titleSnapshot}-${version.versionNumber}.pdf` : undefined;
    return sendPdf(res, version.artifactPath, downloadName);
  });

  router.delete("/documents/:id", requireEngineer, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    if (!production.archiveQcDocument(String(req.params.id), { id: user.id, displayName: user.displayName })) return res.status(404).json({ error: "QC document not found." });
    return res.status(204).send();
  });

  router.post("/documents/archived/:id/restore", requireEngineer, (req, res) => {
    const document = production.restoreQcDocument(String(req.params.id));
    if (!document) return res.status(404).json({ error: "QC document not found." });
    return res.json({ data: document });
  });

  router.delete("/documents/archived/:id/permanent", requireEngineer, (req, res, next) => {
    try {
      const deleted = production.permanentlyDeleteArchivedQcDocument(String(req.params.id));
      if (!deleted) return res.status(404).json({ error: "QC document not found." });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/claim", requireQc, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "qc") return res.status(403).json({ error: "Access denied." });
      const job = production.claimQcReview(String(req.params.id), user);
      if (!job) return res.status(404).json({ error: "Production job not found or not awaiting QC." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/review-next", requireQc, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "qc") return res.status(403).json({ error: "Access denied." });
      const body = reviewNextSchema.parse(req.body ?? {});
      const job = production.claimNextQcReview(user, body.orderedJobIds);
      if (!job) return res.status(404).json({ error: "No QC jobs are currently available." });
      return res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  for (const [action, run] of [
    ["pause", (id: string, user: AuthenticatedRequest["user"]) => production.pauseQcReview(id, user)],
    ["resume", (id: string, user: AuthenticatedRequest["user"]) => production.resumeQcReview(id, user)],
    ["stop", (id: string, user: AuthenticatedRequest["user"]) => production.stopQcReview(id, user)]
  ] as const) {
    router.post(`/jobs/:id/${action}`, requireQc, (req, res, next) => {
      try {
        const user = (req as AuthenticatedRequest).user;
        if (user.role !== "qc") return res.status(403).json({ error: "Access denied." });
        return res.json({ data: run(String(req.params.id), user) });
      } catch (error) {
        next(error);
      }
    });
  }

  router.post("/jobs/:id/review", requireQc, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "qc") return res.status(403).json({ error: "Access denied." });
      const body = qcSchema.parse(req.body);
      const job = production.qcReview(String(req.params.id), user, body);
      if (!job) return res.status(404).json({ error: "Production job not found or not awaiting QC." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
