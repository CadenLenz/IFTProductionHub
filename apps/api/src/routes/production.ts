import path from "node:path";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { InstructionRepository, ProductionWorkflowRepository, UserRepository } from "../db/repository.js";
import { technicianPageRoles, technicianWorkflowRoles, type AuthenticatedRequest, requireAnyRole, requireExactRoles } from "../middleware/auth.js";
import type { UserAccount } from "../types/domain.js";
import { sendPdfArtifact } from "../services/artifactStorage.js";

const jobsQuerySchema = z.object({
  scope: z.enum(["all", "available", "my", "awaiting_qc", "history"]).optional(),
  search: z.string().trim().max(160).optional(),
  team: z.union([z.enum(["my", "all", "unassigned"]), z.string().uuid()]).optional()
});
const createJobSchema = z.object({
  instructionId: z.string().trim().min(1).max(200),
  workOrderNumber: z.string().trim().min(1).max(120),
  assignedTechnicianId: z.string().uuid().nullable().optional(),
  assignedGroup: z.enum(["floor", "core", "both"]).default("floor"),
  priority: z.enum(["normal", "high"]).default("normal"),
  dueDate: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(1000).optional(),
  requiredTeamIds: z.array(z.string().uuid()).max(50).default([])
});
const assignSchema = z.object({
  technicianId: z.string().uuid().nullable().optional(),
  assignedGroup: z.enum(["floor", "core", "both"]),
  priority: z.enum(["normal", "high"]).optional(),
  dueDate: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  requiredTeamIds: z.array(z.string().uuid()).max(50).optional()
});
const submitSchema = z.object({
  reviewType: z.enum(["QC", "IPQC"]).optional()
});
const messageSchema = z.object({
  targetGroup: z.enum(["floor", "core", "both"]),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(2000)
});

const requireProductionManager = requireAnyRole(["production_manager", "engineer"]);
const requireProductionUser = requireAnyRole([...technicianPageRoles, "production_manager"]);
const requireTechnicianWorkflow = requireExactRoles(technicianWorkflowRoles);

function visibleJob(production: ProductionWorkflowRepository, id: string, user: UserAccount) {
  const currentJob = production.getJob(id);
  const job = currentJob?.status === "IN_PROGRESS" && !currentJob.activeExecutionStartedAt
    ? production.ensureActiveTimingInterval(id)
    : currentJob;
  if (!job || job.status === "ARCHIVED" || job.status === "CANCELLED") return undefined;
  if (user.role === "technician" || user.role === "core_technician") {
    return production.listJobs({ user, scope: "all" }).find((candidate) => candidate?.id === id);
  }
  return job;
}

function jobDocumentContext(production: ProductionWorkflowRepository, instructions: InstructionRepository, id: string, user: UserAccount) {
  const job = visibleJob(production, id, user);
  if (!job) return undefined;
  const instruction = instructions.getInstruction(job.instructionId);
  if (!instruction || instruction.archivedAt) return undefined;
  const publication = job.mwiPublicationId
    ? instructions.getPublication(job.mwiPublicationId)
    : instructions.getCurrentPublication(job.instructionId);
  if (!publication || publication.instructionId !== job.instructionId) return undefined;
  return { job, instruction, publication };
}

export function productionRouter() {
  const router = Router();
  const production = new ProductionWorkflowRepository();
  const instructions = new InstructionRepository();
  const users = new UserRepository();

  router.get("/teams", requireProductionUser, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const freshUser = users.getUser(user.id) ?? user;
    res.json({ data: { teams: users.listTeams(), userTeams: freshUser.teams } });
  });

  router.get("/instructions", requireProductionManager, (_req, res) => {
    res.json({ data: instructions.listInstructions().filter((instruction) => instruction.status === "published") });
  });

  router.get("/jobs", requireProductionUser, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const { scope, search, team } = jobsQuerySchema.parse(req.query);
      res.json({ data: production.listJobs({ user, scope, search, team }) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/jobs/:id/context", requireProductionUser, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const context = jobDocumentContext(production, instructions, String(req.params.id), user);
      if (!context) return res.status(404).json({ error: "Production job not found." });
      return res.json({
        data: {
          job: context.job,
          instruction: context.instruction,
          publication: {
            ...context.publication,
            snapshotPath: "",
            sourceDocumentId: "",
            snapshotUrl: `/api/production/jobs/${encodeURIComponent(context.job.id)}/pdf`
          }
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/jobs/:id/pdf", requireProductionUser, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const context = jobDocumentContext(production, instructions, String(req.params.id), user);
      if (!context) return res.status(404).json({ error: "Production job not found." });
      const snapshotPath = path.isAbsolute(context.publication.snapshotPath)
        ? path.resolve(context.publication.snapshotPath)
        : path.resolve(env.apiRoot, context.publication.snapshotPath);
      return sendPdfArtifact(res, snapshotPath, env.publishedDir);
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs", requireProductionManager, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const body = createJobSchema.parse(req.body);
      const actorUserId = process.env.NODE_ENV === "test" ? null : user.id;
      res.status(201).json({ data: production.createJob({ ...body, createdByUserId: actorUserId, assignedByUserId: actorUserId }) });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/jobs/:id/assign", requireProductionManager, (req, res, next) => {
    try {
      const body = assignSchema.parse(req.body);
      const user = (req as AuthenticatedRequest).user;
      const job = production.assignJob(String(req.params.id), { ...body, assignedByUserId: process.env.NODE_ENV === "test" ? null : user.id });
      if (!job) return res.status(404).json({ error: "Production job not found." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/start", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "technician" && user.role !== "core_technician") return res.status(403).json({ error: "Access denied." });
      const job = production.startJob(String(req.params.id), user);
      if (!job) return res.status(404).json({ error: "Production job not found." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/pause", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "technician" && user.role !== "core_technician") return res.status(403).json({ error: "Access denied." });
      const job = production.pauseJob(String(req.params.id), user);
      if (!job) return res.status(404).json({ error: "Production job not found or not in progress." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/resume", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "technician" && user.role !== "core_technician") return res.status(403).json({ error: "Access denied." });
      const job = production.resumeJob(String(req.params.id), user);
      if (!job) return res.status(404).json({ error: "Production job not found." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/submit-qc", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "technician" && user.role !== "core_technician") return res.status(403).json({ error: "Access denied." });
      const body = submitSchema.parse(req.body ?? {});
      const job = production.submitToQc(String(req.params.id), user, body.reviewType);
      if (!job) return res.status(404).json({ error: "Production job not found or not in progress." });
      res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/jobs/:id", requireAnyRole(["engineer"]), (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      if (user.role !== "engineer" && user.role !== "administrator") return res.status(403).json({ error: "Access denied." });
      if (!production.archiveJob(String(req.params.id), user)) return res.status(404).json({ error: "Production job not found." });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.get("/messages", requireProductionUser, (req, res) => {
    const user = (req as AuthenticatedRequest).user;
    const targetGroup = user.role === "core_technician" ? "core" : user.role === "technician" ? "floor" : undefined;
    res.json({ data: production.listMessages({ targetGroup }) });
  });

  router.post("/messages", requireProductionManager, (req, res, next) => {
    try {
      const user = (req as AuthenticatedRequest).user;
      const body = messageSchema.parse(req.body);
      res.status(201).json({ data: production.createMessage({ ...body, createdByUserId: process.env.NODE_ENV === "test" ? null : user.id }) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
