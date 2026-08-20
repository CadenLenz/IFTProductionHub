import { Router } from "express";
import { z } from "zod";
import { type AuthenticatedRequest, requireEngineeringManager } from "../middleware/auth.js";
import { GoogleFolderImportService } from "../services/googleFolderImportService.js";
import { UserRepository } from "../db/repository.js";

const scanSchema = z.object({
  folderUrl: z.string().trim().min(1).max(2048),
  convention: z.enum(["number-dash-name", "number-underscore-name", "name-dash-number", "custom"]),
  customTemplate: z.string().trim().max(240).optional(),
  includeSubfolders: z.boolean().default(false),
  jobType: z.string().trim().min(1).max(80)
});

type FolderImportServiceLike = Pick<GoogleFolderImportService, "scan" | "confirm">;

export function googleFolderImportRouter(service: FolderImportServiceLike = new GoogleFolderImportService()) {
  const router = Router();
  const users = new UserRepository();

  router.post("/scan", requireEngineeringManager, async (req, res, next) => {
    try {
      const body = scanSchema.parse(req.body);
      const team = users.listTeams().find((item) => item.name.toLowerCase() === body.jobType.toLowerCase());
      if (!team) {
        return res.status(400).json({ error: "Choose an active team for Job Type.", code: "JOB_TYPE_NOT_AVAILABLE" });
      }
      const user = (req as AuthenticatedRequest).user;
      const plan = await service.scan({ userId: user.id, ...body, jobType: team.name });
      res.json({ data: plan });
    } catch (error) {
      next(error);
    }
  });

  router.post("/:planId/confirm", requireEngineeringManager, async (req, res, next) => {
    try {
      const planId = z.string().uuid().parse(req.params.planId);
      const user = (req as AuthenticatedRequest).user;
      const result = await service.confirm(planId, { id: user.id, displayName: user.displayName });
      res.json({ data: result });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
