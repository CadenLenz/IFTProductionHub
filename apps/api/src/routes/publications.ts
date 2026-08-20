import path from "node:path";
import { Router } from "express";
import { env } from "../config/env.js";
import { InstructionRepository } from "../db/repository.js";
import { technicianPageRoles, type AuthenticatedRequest, requireAnyRole } from "../middleware/auth.js";
import { sendPdfArtifact } from "../services/artifactStorage.js";

function resolveSnapshotPath(snapshotPath: string) {
  return path.isAbsolute(snapshotPath) ? path.resolve(snapshotPath) : path.resolve(env.apiRoot, snapshotPath);
}

export function publicationRouter() {
  const router = Router();
  const repository = new InstructionRepository();

  router.get("/:id/pdf", requireAnyRole([...technicianPageRoles, "production_manager"]), (req, res) => {
    const publication = repository.getPublication(String(req.params.id));
    if (!publication) {
      return res.status(404).json({ error: "Current publication record missing." });
    }
    const user = (req as AuthenticatedRequest).user;
    if (!publication.isCurrent && user.role !== "engineer" && user.role !== "administrator") {
      return res.status(403).json({ error: "Historical publication PDFs are available to engineers only." });
    }

    const snapshotPath = resolveSnapshotPath(publication.snapshotPath);

    return sendPdfArtifact(res, snapshotPath, env.publishedDir);
  });

  return router;
}
