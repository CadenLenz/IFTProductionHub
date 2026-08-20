import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { degrees, PDFDocument, StandardFonts, rgb } from "pdf-lib";
import express, { Router, type Response } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { getDb } from "../db/database.js";
import { UserRepository } from "../db/repository.js";
import { technicianPageRoles, technicianWorkflowRoles, type AuthenticatedRequest, requireAnyRole, requireAuth, requireExactRoles } from "../middleware/auth.js";
import { createSignedAcknowledgementPdf } from "./acknowledgementSignaturePdf.js";
import { sendPdfArtifact, writeArtifactAndPersist } from "../services/artifactStorage.js";
import { BoundedTaskQueue } from "../services/signingQueue.js";

const requireEngineer = requireAuth("engineer");
const requireTechnicianPage = requireAnyRole(technicianPageRoles);
const requireTechnicianWorkflow = requireExactRoles(technicianWorkflowRoles);
const maxSigningInputBytes = 50 * 1024 * 1024;
const maxSigningOutputBytes = 64 * 1024 * 1024;
const signingQueue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 8 });

const uploadQuerySchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  originalFilename: z.string().trim().max(240).optional(),
  assignmentMode: z.enum(["all", "selected"]).default("all"),
  technicianIds: z.string().trim().optional(),
  technicianUserIds: z.string().trim().optional()
});

type LegacyAcknowledgementSignRequest = {
  contractVersion: 1;
  typedName: string;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio: number;
  heightRatio: number;
  fontSize: number;
};

export type AcknowledgementSignRequest = LegacyAcknowledgementSignRequest | {
  contractVersion: 2;
  typedName: string;
  pageIndex: number;
  xRatio: number;
  yRatio: number;
  widthRatio?: number;
  heightRatio?: number;
  fontSize: number;
};

const signRequestSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const body = value as Record<string, unknown>;
  const legacyHeightRatio = typeof body.fontSize === "number" ? Math.min(0.1, Math.max(0.02, body.fontSize / 792)) : 0.06;
  const legacyWidthRatio = 260 / 612;
  const legacyBottomY = typeof body.normalizedY === "number" ? body.normalizedY : typeof body.y === "number" ? body.y : undefined;
  if (body.contractVersion === 2) {
    return {
      contractVersion: 2,
      typedName: body.typedName,
      pageIndex: body.pageIndex,
      xRatio: body.xRatio,
      yRatio: body.yRatio,
      fontSize: body.fontSize
    };
  }
  return {
    contractVersion: 1,
    typedName: body.typedName ?? body.signatureText,
    pageIndex: body.pageIndex ?? (typeof body.pageNumber === "number" ? body.pageNumber - 1 : undefined),
    xRatio: body.xRatio ?? body.normalizedX ?? body.x,
    yRatio: body.yRatio ?? (typeof legacyBottomY === "number" ? 1 - legacyBottomY - legacyHeightRatio : undefined),
    widthRatio: body.widthRatio ?? legacyWidthRatio,
    heightRatio: body.heightRatio ?? legacyHeightRatio,
    fontSize: body.fontSize
  };
}, z.discriminatedUnion("contractVersion", [
  z.object({
    contractVersion: z.literal(1),
    typedName: z.string().trim().min(1, "Typed name is required.").max(160).refine((value) => !/[<>]/.test(value), "Typed name cannot contain angle brackets."),
    pageIndex: z.number({ error: "Page index is required." }).int().min(0),
    xRatio: z.number({ error: "Signature X position is required." }).finite().min(0).max(1),
    yRatio: z.number({ error: "Signature Y position is required." }).finite().min(0).max(1),
    widthRatio: z.number({ error: "Signature width is required." }).finite().gt(0).max(1),
    heightRatio: z.number({ error: "Signature height is required." }).finite().gt(0).max(1),
    fontSize: z.number({ error: "Font size is required." }).finite().min(10).max(36)
  }).refine((value) => value.xRatio + value.widthRatio <= 1.001, "Signature placement exceeds the PDF page width.")
    .refine((value) => value.yRatio + value.heightRatio <= 1.001, "Signature placement exceeds the PDF page height."),
  z.object({
    contractVersion: z.literal(2),
    typedName: z.string().trim().min(1, "Typed name is required.").max(160).refine((value) => !/[<>]/.test(value), "Typed name cannot contain angle brackets."),
    pageIndex: z.number({ error: "Page index is required." }).int().min(0),
    xRatio: z.number({ error: "Signature X position is required." }).finite().min(0).max(1),
    yRatio: z.number({ error: "Signature Y position is required." }).finite().min(0).max(1),
    fontSize: z.number({ error: "Font size is required." }).finite().min(10).max(36)
  })
]) satisfies z.ZodType<AcknowledgementSignRequest>);

type SignRequest = z.infer<typeof signRequestSchema>;

type ArtifactRow = {
  id: string;
  filePath: string;
  checksum: string;
  sizeBytes: number;
  originalFilename: string | null;
  createdAt: string;
};

type DocumentRow = {
  id: string;
  name: string;
  description: string | null;
  originalArtifactId: string;
  uploadedByUserId: string | null;
  uploadedBySnapshot: string;
  createdAt: string;
  archivedAt: string | null;
};

type AssignmentRow = {
  id: string;
  documentId: string;
  technicianUserId: string;
  technicianNameSnapshot: string;
  technicianEmail: string | null;
  assignedAt: string;
  firstViewedAt: string | null;
  signedAt: string | null;
  status: "not_viewed" | "viewed" | "signed";
};

type SignatureRow = {
  id: string;
  assignmentId: string;
  typedName: string;
  pageNumber: number;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  pageIndex: number | null;
  xRatio: number | null;
  yRatio: number | null;
  widthRatio: number | null;
  heightRatio: number | null;
  signedArtifactId: string;
  originalChecksum: string;
  signedChecksum: string;
  createdAt: string;
};

function checksum(buffer: Buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function ensurePdf(buffer: Buffer) {
  return buffer.length >= 5 && buffer.subarray(0, 5).toString("utf8") === "%PDF-";
}

function isInsideDataDir(filePath: string) {
  const relative = path.relative(path.resolve(env.dataDir), path.resolve(filePath));
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function artifactFile(kind: "original" | "signed", documentId: string) {
  const dir = path.join(env.dataDir, "acknowledgement-documents", kind, documentId);
  return path.join(dir, `${crypto.randomUUID()}.pdf`);
}

function sendPdf(res: Response, artifact: ArtifactRow, downloadName: string, download: unknown) {
  const resolved = path.resolve(artifact.filePath);
  return sendPdfArtifact(res, resolved, env.dataDir, {
    invalidPath: "Invalid artifact storage path.",
    invalidPathCode: "INVALID_STORAGE_PATH",
    missing: "PDF artifact missing.",
    missingCode: "PDF_MISSING",
    invalidPdf: "Artifact is not a valid PDF.",
    invalidPdfCode: "INVALID_PDF",
    downloadName: download ? downloadName : undefined
  });
}

function getArtifact(id: string) {
  return getDb()
    .prepare(
      `SELECT id, file_path as filePath, checksum, size_bytes as sizeBytes, original_filename as originalFilename, created_at as createdAt
       FROM acknowledgement_artifacts_v2
       WHERE id = ?`
    )
    .get(id) as ArtifactRow | undefined;
}

function getDocument(id: string) {
  return getDb()
    .prepare(
      `SELECT id, name, description, original_artifact_id as originalArtifactId,
              uploaded_by_user_id as uploadedByUserId, uploaded_by_snapshot as uploadedBySnapshot,
              created_at as createdAt, archived_at as archivedAt
       FROM acknowledgement_documents_v2
       WHERE id = ?`
    )
    .get(id) as DocumentRow | undefined;
}

function signingSourceBytes(artifact: ArtifactRow) {
  const resolved = path.resolve(artifact.filePath);
  if (!isInsideDataDir(resolved)) throw Object.assign(new Error("Invalid artifact storage path."), { status: 400, code: "INVALID_STORAGE_PATH" });
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw Object.assign(new Error("PDF artifact missing."), { status: 404, code: "PDF_MISSING" });
    }
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Invalid artifact storage path."), { status: 400, code: "INVALID_STORAGE_PATH" });
  if (stat.size > maxSigningInputBytes) throw Object.assign(new Error("Acknowledgement PDF is too large to sign safely."), { status: 413, code: "SIGNING_INPUT_TOO_LARGE" });
  let descriptor: number | null = null;
  try {
    descriptor = fs.openSync(resolved, "r");
    const opened = fs.fstatSync(descriptor);
    if (!opened.isFile() || opened.size !== stat.size || opened.dev !== stat.dev || opened.ino !== stat.ino) {
      throw Object.assign(new Error("Stored PDF changed while it was being opened."), { status: 409, code: "ARTIFACT_CHANGED" });
    }
    if (opened.size !== artifact.sizeBytes) throw Object.assign(new Error("Stored PDF size does not match its artifact record."), { status: 409, code: "ARTIFACT_SIZE_MISMATCH" });
    const bytes = fs.readFileSync(descriptor);
    if (bytes.length !== artifact.sizeBytes) throw Object.assign(new Error("Stored PDF size does not match its artifact record."), { status: 409, code: "ARTIFACT_SIZE_MISMATCH" });
    if (checksum(bytes) !== artifact.checksum) throw Object.assign(new Error("Stored PDF checksum does not match its artifact record."), { status: 409, code: "ARTIFACT_CHECKSUM_MISMATCH" });
    return bytes;
  } finally {
    if (descriptor !== null) fs.closeSync(descriptor);
  }
}

function listDocuments(includeArchived: boolean) {
  return getDb()
    .prepare(
      `SELECT d.id, d.name, d.description, d.original_artifact_id as originalArtifactId,
              d.uploaded_by_user_id as uploadedByUserId, d.uploaded_by_snapshot as uploadedBySnapshot,
              d.created_at as createdAt, d.archived_at as archivedAt
       FROM acknowledgement_documents_v2 d
       WHERE (? = 1 OR d.archived_at IS NULL)
       ORDER BY coalesce(d.archived_at, d.created_at) DESC`
    )
    .all(includeArchived ? 1 : 0) as DocumentRow[];
}

function getAssignmentForTechnician(assignmentId: string, technicianUserId: string) {
  return getDb()
    .prepare(
      `SELECT id, document_id as documentId, technician_user_id as technicianUserId,
              technician_name_snapshot as technicianNameSnapshot, NULL as technicianEmail, assigned_at as assignedAt,
              first_viewed_at as firstViewedAt, signed_at as signedAt, status
       FROM acknowledgement_assignments_v2
       WHERE id = ? AND technician_user_id = ?`
    )
    .get(assignmentId, technicianUserId) as AssignmentRow | undefined;
}

function placementForPdfPage(input: LegacyAcknowledgementSignRequest, pageWidth: number, pageHeight: number, rotationAngle: number) {
  const normalizedRotation = ((rotationAngle % 360) + 360) % 360;
  const rotated = normalizedRotation === 90 || normalizedRotation === 270;
  const visibleWidth = rotated ? pageHeight : pageWidth;
  const visibleHeight = rotated ? pageWidth : pageHeight;
  if (input.xRatio + input.widthRatio > 1.001 || input.yRatio + input.heightRatio > 1.001) {
    throw Object.assign(new Error("Signature placement is outside the selected PDF page."), { status: 400, code: "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS" });
  }
  const left = input.xRatio * visibleWidth;
  const top = input.yRatio * visibleHeight;
  const width = input.widthRatio * visibleWidth;
  const height = input.heightRatio * visibleHeight;
  let x = left;
  let y = pageHeight - top - height;
  if (normalizedRotation === 90) {
    x = top;
    y = left;
  } else if (normalizedRotation === 180) {
    x = pageWidth - left - width;
    y = top;
  } else if (normalizedRotation === 270) {
    x = pageHeight - top - height;
    y = pageWidth - left - width;
  }
  return {
    pageNumber: input.pageIndex + 1,
    pageIndex: input.pageIndex,
    x,
    y,
    width,
    height,
    xRatio: input.xRatio,
    yRatio: input.yRatio,
    widthRatio: input.widthRatio,
    heightRatio: input.heightRatio,
    rotationAngle: normalizedRotation,
    fontSize: input.fontSize,
    visibleWidth,
    visibleHeight
  };
}

function flateDecodedPdfStreams(buffer: Buffer) {
  const source = buffer.toString("latin1");
  const streams: string[] = [];
  const streamPattern = /<<(?:.|\n|\r)*?\/Filter\s*\/FlateDecode(?:.|\n|\r)*?>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamPattern.exec(source))) {
    try {
      streams.push(zlib.inflateSync(Buffer.from(match[1], "latin1")).toString("latin1"));
    } catch {
      // Ignore unrelated or malformed streams; PDFDocument.load verifies the file itself.
    }
  }
  return streams;
}

function signatureTextWasEmbedded(buffer: Buffer, signatureText: string) {
  const encodedHex = Buffer.from(signatureText, "latin1").toString("hex").toUpperCase();
  return flateDecodedPdfStreams(buffer).some((stream) => stream.includes(`<${encodedHex}> Tj`) || stream.includes(encodedHex));
}

function collectAcknowledgementDocumentArtifacts(documentId: string) {
  return getDb()
    .prepare(
      `SELECT id, file_path as filePath, checksum, size_bytes as sizeBytes, original_filename as originalFilename, created_at as createdAt
       FROM acknowledgement_artifacts_v2
       WHERE id IN (
         SELECT original_artifact_id FROM acknowledgement_documents_v2 WHERE id = ?
         UNION
         SELECT s.signed_artifact_id
         FROM acknowledgement_signatures_v2 s
         JOIN acknowledgement_assignments_v2 a ON a.id = s.assignment_id
         WHERE a.document_id = ?
       )`
    )
    .all(documentId, documentId) as ArtifactRow[];
}

function validateOwnedArtifactFiles(artifacts: ArtifactRow[]) {
  const files = [...new Set(artifacts.map((artifact) => path.resolve(artifact.filePath)))];
  for (const file of files) {
    if (!isInsideDataDir(file)) throw Object.assign(new Error("Acknowledgement document has an invalid stored PDF path and was not deleted."), { status: 409, code: "INVALID_STORAGE_PATH" });
    const outsideRefs = getDb()
      .prepare(
        `SELECT COUNT(*) as count
         FROM acknowledgement_artifacts_v2
         WHERE file_path = ?
           AND id NOT IN (${artifacts.map(() => "?").join(",") || "''"})`
      )
      .get(file, ...artifacts.map((artifact) => artifact.id)) as { count: number };
    if (outsideRefs.count > 0) throw Object.assign(new Error("Acknowledgement PDF is still referenced by another record and was not deleted."), { status: 409, code: "ACKNOWLEDGEMENT_FILE_STILL_REFERENCED" });
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Acknowledgement document has an invalid stored PDF path and was not deleted."), { status: 409, code: "INVALID_STORAGE_PATH" });
    }
  }
  return files;
}

async function verifySignedPdf(input: { signedPdfBytes: Buffer; originalPdfBytes: Buffer; pageCount: number; signatureText?: string; encodedSignatureText?: string }) {
  const reopened = await PDFDocument.load(input.signedPdfBytes);
  if (reopened.getPageCount() !== input.pageCount) {
    throw Object.assign(new Error("Signed PDF verification failed."), { status: 500, code: "SIGNED_PDF_VERIFICATION_FAILED" });
  }
  if (checksum(input.signedPdfBytes) === checksum(input.originalPdfBytes)) {
    throw Object.assign(new Error("Signed PDF verification failed."), { status: 500, code: "SIGNED_PDF_VERIFICATION_FAILED" });
  }
  const streams = flateDecodedPdfStreams(input.signedPdfBytes);
  const embedded = input.encodedSignatureText
    ? streams.some((stream) => stream.includes(`${input.encodedSignatureText} Tj`))
    : Boolean(input.signatureText && signatureTextWasEmbedded(input.signedPdfBytes, input.signatureText));
  if (!embedded) {
    throw Object.assign(new Error("Signed PDF verification failed because the signature text was not embedded."), { status: 500, code: "SIGNED_PDF_TEXT_MISSING" });
  }
}

async function createSignedPdf(input: {
  originalPdfBytes: Buffer;
  typedName: string;
  signedAt: string;
  placement: SignRequest;
}) {
  const originalPdfBytes = input.originalPdfBytes;
  if (input.placement.contractVersion === 2) {
    const signed = await createSignedAcknowledgementPdf({
      originalPdfBytes,
      typedName: input.typedName,
      pageIndex: input.placement.pageIndex,
      xRatio: input.placement.xRatio,
      yRatio: input.placement.yRatio,
      fontSize: input.placement.fontSize
    });
    await verifySignedPdf({
      signedPdfBytes: signed.signedPdfBytes,
      originalPdfBytes,
      pageCount: signed.pageCount,
      encodedSignatureText: signed.encodedSignatureText
    });
    return { signedPdfBytes: signed.signedPdfBytes, placement: signed.placement };
  }
  const pdf = await PDFDocument.load(originalPdfBytes);
  const pages = pdf.getPages();
  if (pages.length === 0) throw Object.assign(new Error("Original PDF has no pages."), { status: 422, code: "INVALID_PDF" });
  const pageIndex = input.placement.pageIndex;
  if (pageIndex < 0 || pageIndex >= pages.length) throw Object.assign(new Error("Signature page number is outside the PDF page range."), { status: 400, code: "SIGNATURE_PLACEMENT_OUT_OF_BOUNDS" });
  const page = pdf.getPage(pageIndex);
  const size = page.getSize();
  const placement = placementForPdfPage(input.placement, size.width, size.height, page.getRotation().angle);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(input.typedName, {
    x: placement.x,
    y: placement.y,
    size: placement.fontSize,
    font,
    color: rgb(0, 0, 0),
    rotate: degrees(placement.rotationAngle)
  });
  pdf.setSubject(`Signed acknowledgement created ${input.signedAt}`);
  const signedPdfBytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
  await verifySignedPdf({ signedPdfBytes, originalPdfBytes, pageCount: pages.length, signatureText: input.typedName });
  return { signedPdfBytes, placement };
}

function mapAssignment(row: AssignmentRow & DocumentRow & { signedPdfUrl?: string | null; signedPdfDownloadUrl?: string | null }) {
  return {
    id: row.id,
    documentId: row.documentId,
    name: row.name,
    description: row.description,
    assignedAt: row.assignedAt,
    firstViewedAt: row.firstViewedAt,
    signedAt: row.signedAt,
    status: row.status,
    originalPdfUrl: `/api/acknowledgement-documents/technician/assignments/${row.id}/pdf`,
    signedPdfUrl: row.signedPdfUrl ?? null,
    signedPdfDownloadUrl: row.signedPdfDownloadUrl ?? null
  };
}

export function acknowledgementDocumentsRouter() {
  const router = Router();

  router.get("/technicians", requireEngineer, (_req, res) => {
    const users = new UserRepository();
    res.json({
      data: users.listActiveAcknowledgementTechnicians().map((technician) => ({
        ...technician,
        teams: users.getUser(technician.id)?.teams ?? []
      }))
    });
  });

  router.post("/upload-pdf", requireEngineer, express.raw({ type: "application/pdf", limit: "50mb" }), (req, res, next) => {
    const db = getDb();
    try {
      const body = uploadQuerySchema.parse(req.query);
      const user = (req as AuthenticatedRequest).user;
      const pdf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const filename = body.originalFilename ?? "acknowledgement.pdf";
      if (!filename.toLowerCase().endsWith(".pdf") || !ensurePdf(pdf)) throw Object.assign(new Error("Uploaded acknowledgement document must be a valid PDF."), { status: 415, code: "INVALID_PDF" });
      const selectedIds = [...new Set((body.technicianIds ?? body.technicianUserIds ?? "").split(",").map((id) => id.trim()).filter(Boolean))];
      const activeTechnicians = new UserRepository().listActiveAcknowledgementTechnicians();
      const technicianById = new Map(activeTechnicians.map((technician) => [technician.id, technician]));
      if (body.assignmentMode === "selected" && selectedIds.length === 0) throw Object.assign(new Error("Select at least one active technician."), { status: 400, code: "NO_TECHNICIANS_SELECTED" });
      const missingIds = selectedIds.filter((id) => !technicianById.has(id));
      if (missingIds.length > 0) throw Object.assign(new Error("One or more selected technicians are inactive, missing, or not eligible to sign acknowledgements."), { status: 400, code: "INVALID_TECHNICIAN_SELECTION" });
      const technicians = body.assignmentMode === "all" ? activeTechnicians : selectedIds.map((id) => technicianById.get(id)!);
      if (technicians.length === 0) throw Object.assign(new Error("Select at least one active technician."), { status: 400, code: "NO_TECHNICIANS_SELECTED" });

      const documentId = crypto.randomUUID();
      const artifactId = crypto.randomUUID();
      const writtenFile = artifactFile("original", documentId);
      const result = writeArtifactAndPersist(writtenFile, pdf, () => db.transaction(() => {
        db.prepare(
          `INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes, original_filename)
           VALUES (?, ?, ?, ?, ?)`
        ).run(artifactId, writtenFile, checksum(pdf), pdf.length, filename);
        db.prepare(
          `INSERT INTO acknowledgement_documents_v2
            (id, name, description, original_artifact_id, uploaded_by_user_id, uploaded_by_snapshot)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).run(documentId, body.name, body.description ?? null, artifactId, user.id, user.displayName);
        const insertAssignment = db.prepare(
          `INSERT INTO acknowledgement_assignments_v2
            (id, document_id, technician_user_id, assigned_by_user_id, technician_name_snapshot)
           VALUES (?, ?, ?, ?, ?)`
        );
        for (const technician of technicians) insertAssignment.run(crypto.randomUUID(), documentId, technician.id, user.id, technician.displayLabel);
        return getDocument(documentId)!;
      })());
      res.status(201).json({ data: documentSummary(result) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/", requireEngineer, (req, res) => {
    const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const rows = listDocuments(false).filter((doc) => {
      const matchesSearch = !search || doc.name.toLowerCase().includes(search);
      const matchesStatus = !status || Boolean(getDb().prepare("SELECT 1 FROM acknowledgement_assignments_v2 WHERE document_id = ? AND status = ?").get(doc.id, status));
      return matchesSearch && matchesStatus;
    });
    res.json({ data: rows.map(documentSummary) });
  });

  router.get("/archived", requireEngineer, (_req, res) => {
    res.json({ data: listDocuments(true).filter((doc) => doc.archivedAt).map(documentSummary) });
  });

  router.post("/archived/:id/restore", requireEngineer, (req, res) => {
    const result = getDb()
      .prepare("UPDATE acknowledgement_documents_v2 SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL")
      .run(String(req.params.id));
    if (result.changes === 0) return res.status(404).json({ error: "Archived acknowledgement document not found." });
    const doc = getDocument(String(req.params.id))!;
    res.json({ data: documentSummary(doc) });
  });

  router.delete("/archived/:id/permanent", requireEngineer, (req, res, next) => {
    const documentId = String(req.params.id);
    const doc = getDocument(documentId);
    if (!doc) return res.status(404).json({ error: "Acknowledgement document not found." });
    if (!doc.archivedAt) return res.status(409).json({ error: "Archive acknowledgement document before permanent deletion.", code: "ACKNOWLEDGEMENT_NOT_ARCHIVED" });
    const artifacts = collectAcknowledgementDocumentArtifacts(documentId);
    const files = validateOwnedArtifactFiles(artifacts);
    const trashDir = path.join(env.dataDir, "pending-deletes", crypto.randomUUID());
    const movedFiles: Array<{ from: string; to: string }> = [];
    try {
      fs.mkdirSync(trashDir, { recursive: true });
      for (const file of files) {
        if (!fs.existsSync(file)) continue;
        const to = path.join(trashDir, `${crypto.randomUUID()}-${path.basename(file)}`);
        fs.renameSync(file, to);
        movedFiles.push({ from: file, to });
      }
      getDb().transaction(() => {
        getDb().prepare("DELETE FROM acknowledgement_signatures_v2 WHERE assignment_id IN (SELECT id FROM acknowledgement_assignments_v2 WHERE document_id = ?)").run(documentId);
        getDb().prepare("DELETE FROM acknowledgement_assignments_v2 WHERE document_id = ?").run(documentId);
        getDb().prepare("DELETE FROM acknowledgement_documents_v2 WHERE id = ? AND archived_at IS NOT NULL").run(documentId);
        if (artifacts.length > 0) {
          getDb().prepare(`DELETE FROM acknowledgement_artifacts_v2 WHERE id IN (${artifacts.map(() => "?").join(",")})`).run(...artifacts.map((artifact) => artifact.id));
        }
      })();
      const result = getDb().prepare("SELECT changes() as count").get() as { count: number };
      if (result.count === 0) {
        throw Object.assign(new Error("Acknowledgement document was not deleted."), { status: 404, code: "ACKNOWLEDGEMENT_NOT_FOUND" });
      }
      fs.rmSync(trashDir, { recursive: true, force: true });
      res.status(204).send();
    } catch (error) {
      for (const moved of movedFiles.reverse()) {
        if (!fs.existsSync(moved.to)) continue;
        fs.mkdirSync(path.dirname(moved.from), { recursive: true });
        try {
          fs.renameSync(moved.to, moved.from);
        } catch {
          if (env.NODE_ENV !== "production") console.warn("Failed to restore acknowledgement artifact after delete rollback", { documentId, restoredPath: moved.from });
        }
      }
      const typed = error as Error & { code?: string };
      if (typed.code?.startsWith("SQLITE_CONSTRAINT") || typed.message.includes("SQLITE_CONSTRAINT") || typed.message.includes("FOREIGN KEY constraint failed")) {
        next(Object.assign(new Error("Acknowledgement document could not be permanently deleted because related records still reference it."), {
          status: 409,
          code: "ACKNOWLEDGEMENT_DELETE_CONSTRAINT"
        }));
        return;
      }
      next(error);
    }
  });

  router.get("/technician", requireTechnicianPage, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const rows = getDb()
      .prepare(
        `SELECT a.id, a.document_id as documentId, a.technician_user_id as technicianUserId,
                a.technician_name_snapshot as technicianNameSnapshot, a.assigned_at as assignedAt,
                a.first_viewed_at as firstViewedAt, a.signed_at as signedAt, a.status,
                d.name, d.description, d.original_artifact_id as originalArtifactId,
                d.uploaded_by_user_id as uploadedByUserId, d.uploaded_by_snapshot as uploadedBySnapshot,
                d.created_at as createdAt, d.archived_at as archivedAt,
                CASE WHEN s.id IS NOT NULL THEN '/api/acknowledgement-documents/technician/assignments/' || a.id || '/signed-pdf' ELSE NULL END as signedPdfUrl,
                CASE WHEN s.id IS NOT NULL THEN '/api/acknowledgement-documents/technician/assignments/' || a.id || '/signed-pdf?download=1' ELSE NULL END as signedPdfDownloadUrl
         FROM acknowledgement_assignments_v2 a
         JOIN acknowledgement_documents_v2 d ON d.id = a.document_id
         LEFT JOIN acknowledgement_signatures_v2 s ON s.assignment_id = a.id
         WHERE a.technician_user_id = ? AND d.archived_at IS NULL
         ORDER BY a.assigned_at DESC`
      )
      .all(user.id) as Array<AssignmentRow & DocumentRow & { signedPdfUrl: string | null; signedPdfDownloadUrl: string | null }>;
    res.json({ data: rows.map(mapAssignment) });
  });

  router.get("/:id", requireEngineer, (req, res) => {
    const doc = getDocument(String(req.params.id));
    if (!doc || doc.archivedAt) return res.status(404).json({ error: "Acknowledgement document not found." });
    res.json({ data: { ...documentSummary(doc), assignments: assignmentStatusRows(doc.id), originalPdfUrl: `/api/acknowledgement-documents/${doc.id}/pdf` } });
  });

  router.get("/:id/pdf", requireEngineer, (req, res) => {
    const doc = getDocument(String(req.params.id));
    if (!doc || doc.archivedAt) return res.status(404).json({ error: "Acknowledgement document not found." });
    const artifact = getArtifact(doc.originalArtifactId);
    if (!artifact) return res.status(404).json({ error: "PDF artifact missing.", code: "PDF_MISSING" });
    return sendPdf(res, artifact, `${doc.name}.pdf`, req.query.download);
  });

  router.get("/technician/assignments/:assignmentId/pdf", requireTechnicianPage, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const assignment = getAssignmentForTechnician(String(req.params.assignmentId), user.id);
    if (!assignment) return res.status(404).json({ error: "Acknowledgement assignment not found." });
    const doc = getDocument(assignment.documentId);
    if (!doc || doc.archivedAt) return res.status(404).json({ error: "Acknowledgement document not found." });
    const artifact = getArtifact(doc.originalArtifactId);
    if (!artifact) return res.status(404).json({ error: "PDF artifact missing.", code: "PDF_MISSING" });
    return sendPdf(res, artifact, `${doc.name}.pdf`, req.query.download);
  });

  router.post("/technician/assignments/:assignmentId/viewed", requireTechnicianWorkflow, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const assignment = getAssignmentForTechnician(String(req.params.assignmentId), user.id);
    if (!assignment) return res.status(404).json({ error: "Acknowledgement assignment not found." });
    if (assignment.status !== "signed") {
      getDb()
        .prepare(
          `UPDATE acknowledgement_assignments_v2
           SET status = CASE WHEN status = 'not_viewed' THEN 'viewed' ELSE status END,
               first_viewed_at = coalesce(first_viewed_at, CURRENT_TIMESTAMP),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(assignment.id);
    }
    res.json({ data: getAssignmentForTechnician(assignment.id, user.id) });
  });

  router.post("/technician/assignments/:assignmentId/acknowledged", requireTechnicianWorkflow, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const assignment = getAssignmentForTechnician(String(req.params.assignmentId), user.id);
    if (!assignment) return res.status(404).json({ error: "Acknowledgement assignment not found." });
    if (assignment.status !== "signed") {
      const acknowledgedAt = new Date().toISOString();
      getDb()
        .prepare(
          `UPDATE acknowledgement_assignments_v2
           SET status = 'signed',
               signed_at = ?,
               first_viewed_at = coalesce(first_viewed_at, ?),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        )
        .run(acknowledgedAt, acknowledgedAt, assignment.id);
    }
    res.json({ data: getAssignmentForTechnician(assignment.id, user.id) });
  });

  router.post("/technician/assignments/:assignmentId/sign", requireTechnicianWorkflow, async (req, res, next) => {
    const db = getDb();
    const controller = new AbortController();
    const abort = () => controller.abort();
    req.once("aborted", abort);
    res.once("close", abort);
    try {
      const user = (req as AuthenticatedRequest).user;
      const body = signRequestSchema.parse(req.body);
      const assignment = getAssignmentForTechnician(String(req.params.assignmentId), user.id);
      if (!assignment) return res.status(404).json({ error: "Acknowledgement assignment not found." });
      if (assignment.status === "signed") return res.status(409).json({ error: "Document has already been signed.", code: "ACKNOWLEDGEMENT_ALREADY_SIGNED" });
      const doc = getDocument(assignment.documentId);
      if (!doc || doc.archivedAt) return res.status(404).json({ error: "Acknowledgement document not found." });
      const original = getArtifact(doc.originalArtifactId);
      if (!original) return res.status(404).json({ error: "PDF artifact missing.", code: "PDF_MISSING" });
      const signature = await signingQueue.run(async () => {
        const currentAssignment = getAssignmentForTechnician(assignment.id, user.id);
        if (!currentAssignment) throw Object.assign(new Error("Acknowledgement assignment not found."), { status: 404, code: "ACKNOWLEDGEMENT_ASSIGNMENT_NOT_FOUND" });
        if (currentAssignment.status === "signed" || getSignatureByAssignment(currentAssignment.id)) {
          throw Object.assign(new Error("Document has already been signed."), { status: 409, code: "ACKNOWLEDGEMENT_ALREADY_SIGNED" });
        }
        const currentDocument = getDocument(currentAssignment.documentId);
        if (!currentDocument || currentDocument.archivedAt) throw Object.assign(new Error("Acknowledgement document not found."), { status: 404, code: "ACKNOWLEDGEMENT_DOCUMENT_NOT_FOUND" });
        const currentOriginal = getArtifact(currentDocument.originalArtifactId);
        if (!currentOriginal) throw Object.assign(new Error("PDF artifact missing."), { status: 404, code: "PDF_MISSING" });
        const originalPdfBytes = signingSourceBytes(currentOriginal);
        const signedAt = new Date().toISOString();
        const signed = await createSignedPdf({ originalPdfBytes, typedName: body.typedName, signedAt, placement: body });
        if (controller.signal.aborted) throw new DOMException("The signing request was aborted.", "AbortError");
        const signedBytes = Buffer.from(signed.signedPdfBytes);
        if (signedBytes.length > maxSigningOutputBytes) throw Object.assign(new Error("Signed acknowledgement PDF is too large to store safely."), { status: 413, code: "SIGNING_OUTPUT_TOO_LARGE" });
        const outputPath = artifactFile("signed", currentDocument.id);
        return writeArtifactAndPersist(outputPath, signedBytes, () => db.transaction(() => {
          const signedArtifactId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes, original_filename)
             VALUES (?, ?, ?, ?, ?)`
          ).run(signedArtifactId, outputPath, checksum(signedBytes), signedBytes.length, null);
          const signatureId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO acknowledgement_signatures_v2
              (id, assignment_id, typed_name, page_number, page_index, x, y, width, height, x_ratio, y_ratio, width_ratio, height_ratio, font_size, signed_artifact_id, original_checksum, signed_checksum)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            signatureId,
            currentAssignment.id,
            body.typedName,
            signed.placement.pageNumber,
            signed.placement.pageIndex,
            signed.placement.x,
            signed.placement.y,
            signed.placement.width,
            signed.placement.height,
            signed.placement.xRatio,
            signed.placement.yRatio,
            signed.placement.widthRatio,
            signed.placement.heightRatio,
            signed.placement.fontSize,
            signedArtifactId,
            currentOriginal.checksum,
            checksum(signedBytes)
          );
          db.prepare("UPDATE acknowledgement_assignments_v2 SET status = 'signed', signed_at = ?, first_viewed_at = coalesce(first_viewed_at, ?), updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(signedAt, signedAt, currentAssignment.id);
          return getSignature(signatureId)!;
        })());
      }, controller.signal);
      res.status(201).json({ data: signature });
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      next(error);
    } finally {
      req.removeListener("aborted", abort);
      res.removeListener("close", abort);
    }
  });

  router.get("/technician/assignments/:assignmentId/signed-pdf", requireTechnicianPage, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const assignment = getAssignmentForTechnician(String(req.params.assignmentId), user.id);
    if (!assignment) return res.status(404).json({ error: "Acknowledgement assignment not found." });
    const signature = getSignatureByAssignment(assignment.id);
    if (!signature) return res.status(404).json({ error: "Signed PDF not found." });
    const artifact = getArtifact(signature.signedArtifactId);
    if (!artifact) return res.status(404).json({ error: "Signed PDF artifact missing.", code: "PDF_MISSING" });
    return sendPdf(res, artifact, `signed-acknowledgement-${assignment.id}.pdf`, req.query.download);
  });

  router.get("/:id/assignments/:assignmentId/signed-pdf", requireEngineer, (req, res) => {
    const doc = getDocument(String(req.params.id));
    if (!doc || doc.archivedAt) return res.status(404).json({ error: "Acknowledgement document not found." });
    const signature = getSignatureByAssignment(String(req.params.assignmentId));
    if (!signature) return res.status(404).json({ error: "Signed PDF not found." });
    const assignment = getAssignment(String(req.params.assignmentId));
    if (!assignment || assignment.documentId !== doc.id) return res.status(404).json({ error: "Signed PDF not found." });
    const artifact = getArtifact(signature.signedArtifactId);
    if (!artifact) return res.status(404).json({ error: "Signed PDF artifact missing.", code: "PDF_MISSING" });
    return sendPdf(res, artifact, `signed-acknowledgement-${assignment.id}.pdf`, req.query.download);
  });

  router.delete("/:id", requireEngineer, (req, res) => {
    const result = getDb().prepare("UPDATE acknowledgement_documents_v2 SET archived_at = coalesce(archived_at, CURRENT_TIMESTAMP) WHERE id = ?").run(String(req.params.id));
    if (result.changes === 0) return res.status(404).json({ error: "Acknowledgement document not found." });
    res.status(204).send();
  });

  return router;
}

function documentSummary(doc: DocumentRow) {
  const counts = getDb()
    .prepare(
      `SELECT COUNT(*) as assignedCount,
              SUM(CASE WHEN status = 'viewed' THEN 1 ELSE 0 END) as viewedCount,
              SUM(CASE WHEN status = 'signed' THEN 1 ELSE 0 END) as signedCount
       FROM acknowledgement_assignments_v2
       WHERE document_id = ?`
    )
    .get(doc.id) as { assignedCount: number; viewedCount: number | null; signedCount: number | null };
  const assignedCount = counts.assignedCount;
  const viewedCount = counts.viewedCount ?? 0;
  const signedCount = counts.signedCount ?? 0;
  const unsignedCount = Math.max(0, assignedCount - signedCount);
  const overallStatus = doc.archivedAt
    ? "Archived"
    : assignedCount === 0
      ? "No signers"
      : signedCount === assignedCount
        ? "Complete"
        : signedCount === 0
          ? "Pending"
          : "Partially signed";
  return {
    ...doc,
    uploadDate: doc.createdAt,
    assignedCount,
    applicableTechnicianCount: assignedCount,
    viewedCount,
    signedCount,
    unsignedCount,
    completionPercent: assignedCount ? Math.round((signedCount / assignedCount) * 100) : 0,
    overallStatus,
    originalPdfUrl: `/api/acknowledgement-documents/${doc.id}/pdf`
  };
}

function assignmentStatusRows(documentId: string) {
  return getDb()
    .prepare(
      `SELECT a.id,
              a.document_id as documentId,
              a.technician_user_id as technicianUserId,
              a.technician_name_snapshot as technicianNameSnapshot,
              u.email as technicianEmail,
              a.assigned_at as assignedAt,
              a.first_viewed_at as firstViewedAt,
              a.signed_at as signedAt,
              a.status,
              CASE WHEN s.id IS NOT NULL THEN '/api/acknowledgement-documents/' || a.document_id || '/assignments/' || a.id || '/signed-pdf' ELSE NULL END as signedPdfUrl,
              CASE WHEN s.id IS NOT NULL THEN '/api/acknowledgement-documents/' || a.document_id || '/assignments/' || a.id || '/signed-pdf?download=1' ELSE NULL END as signedPdfDownloadUrl
       FROM acknowledgement_assignments_v2 a
       LEFT JOIN users u ON u.id = a.technician_user_id
       LEFT JOIN acknowledgement_signatures_v2 s ON s.assignment_id = a.id
       WHERE a.document_id = ?
       ORDER BY a.status, a.technician_name_snapshot`
    )
    .all(documentId);
}

function getAssignment(id: string) {
  return getDb()
    .prepare(
      `SELECT id, document_id as documentId, technician_user_id as technicianUserId,
              technician_name_snapshot as technicianNameSnapshot, NULL as technicianEmail, assigned_at as assignedAt,
              first_viewed_at as firstViewedAt, signed_at as signedAt, status
       FROM acknowledgement_assignments_v2
       WHERE id = ?`
    )
    .get(id) as AssignmentRow | undefined;
}

function getSignature(id: string) {
  return getDb()
    .prepare(
      `SELECT id, assignment_id as assignmentId, typed_name as typedName, page_number as pageNumber,
              page_index as pageIndex, x, y, width, height, x_ratio as xRatio, y_ratio as yRatio,
              width_ratio as widthRatio, height_ratio as heightRatio,
              font_size as fontSize, signed_artifact_id as signedArtifactId,
              original_checksum as originalChecksum, signed_checksum as signedChecksum, created_at as createdAt
       FROM acknowledgement_signatures_v2
       WHERE id = ?`
    )
    .get(id) as SignatureRow | undefined;
}

function getSignatureByAssignment(assignmentId: string) {
  return getDb()
    .prepare(
      `SELECT id, assignment_id as assignmentId, typed_name as typedName, page_number as pageNumber,
              page_index as pageIndex, x, y, width, height, x_ratio as xRatio, y_ratio as yRatio,
              width_ratio as widthRatio, height_ratio as heightRatio,
              font_size as fontSize, signed_artifact_id as signedArtifactId,
              original_checksum as originalChecksum, signed_checksum as signedChecksum, created_at as createdAt
       FROM acknowledgement_signatures_v2
       WHERE assignment_id = ?`
    )
    .get(assignmentId) as SignatureRow | undefined;
}
