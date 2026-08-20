import { Router } from "express";
import { z } from "zod";
import { InstructionRepository, ProductionWorkflowRepository, TimeRepository, normalizeAssemblyNumber } from "../db/repository.js";
import { technicianPageRoles, technicianWorkflowRoles, type AuthenticatedRequest, requireAnyRole, requireExactRoles } from "../middleware/auth.js";
import { env } from "../config/env.js";

const querySchema = z.object({
  assemblyNumber: z.string().optional()
});
const instructionSearchSchema = z.object({
  search: z.string().trim().min(1).max(160)
});
const assemblyParamSchema = z.string().trim().min(1).max(128);
const timingSchema = z.object({
  sessionId: z.string().trim().min(8).max(160).regex(/^[A-Za-z0-9._:-]+$/, "Session ID contains unsupported characters."),
  instructionId: z.string().uuid(),
  assemblyNumber: z.string().trim().min(1).max(128),
  publicationId: z.string().uuid(),
  pageNumber: z.number().int().min(1).max(5000),
  activeSeconds: z.number().int().min(0).max(24 * 60 * 60),
  sessionStartedAt: z.string().datetime(),
  lastActivityAt: z.string().datetime()
});
const startJobSchema = z.object({
  instructionId: z.string().uuid(),
  assemblyNumber: z.string().trim().min(1).max(128),
  publicationId: z.string().uuid(),
  productionJobId: z.string().uuid().optional(),
  startNew: z.boolean().optional()
});
const resumableQuerySchema = z.object({
  instructionId: z.string().uuid(),
  assemblyNumber: z.string().trim().min(1).max(128)
});
const jobTimingSchema = z.object({
  instructionId: z.string().uuid(),
  publicationId: z.string().uuid(),
  pageNumber: z.number().int().min(1).max(5000),
  clientTimingSessionId: z.string().trim().min(8).max(160).regex(/^[A-Za-z0-9._:-]+$/),
  sequence: z.number().int().min(1).max(10_000_000),
  cumulativeActiveSeconds: z.number().int().min(0).max(12 * 60 * 60),
  viewedAt: z.string().datetime()
});
const abandonSchema = z.object({ reason: z.string().trim().max(300).optional() });

function technicianPayload<
  T extends {
    instruction: { sourceDocumentId: string | null; sourceDocumentUrl: string | null };
    publication: { snapshotPath: string; sourceDocumentId: string } | null;
  }
>(resolved: T): T {
  return {
    ...resolved,
    instruction: {
      ...resolved.instruction,
      sourceDocumentId: null,
      sourceDocumentUrl: null
    },
    publication: resolved.publication
      ? {
          ...resolved.publication,
          snapshotPath: "",
          sourceDocumentId: ""
        }
      : null
  };
}

export function technicianRouter() {
  const router = Router();
  const repository = new InstructionRepository();
  const timeRepository = new TimeRepository();
  const productionRepository = new ProductionWorkflowRepository();

  const requireTechnicianPage = requireAnyRole(technicianPageRoles);
  const requireInstructionReader = requireAnyRole([...technicianPageRoles, "production_manager"]);
  const requireTechnicianWorkflow = requireExactRoles(technicianWorkflowRoles);

  router.get("/resolve", requireInstructionReader, (req, res, next) => {
    try {
      const query = querySchema.parse(req.query);
      if (!query.assemblyNumber) {
        return res.status(400).json({ error: "Enter an Assembly Number." });
      }
      const resolved = repository.resolveByAssemblyNumber(query.assemblyNumber);
      if (!resolved) return res.status(404).json({ error: "No Matching Work Instruction Was Found." });
      return res.json({ data: technicianPayload(resolved) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/instructions/search", requireInstructionReader, (req, res, next) => {
    try {
      const { search } = instructionSearchSchema.parse(req.query);
      const user = (req as unknown as AuthenticatedRequest).user;
      const jobs = productionRepository.listJobs({ user, scope: "all", search });
      return res.json({
        data: repository.searchTechnicianInstructions(search).map(({ instructionId, ...result }) => ({
          ...result,
          jobId: jobs.find((job) =>
            job?.instructionId === instructionId &&
            (!result.workOrderNumber || job.workOrderNumber === result.workOrderNumber)
          )?.id ?? null
        }))
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/instructions/:assemblyNumber", requireInstructionReader, (req, res, next) => {
    try {
      const assemblyNumber = normalizeAssemblyNumber(assemblyParamSchema.parse(decodeURIComponent(String(req.params.assemblyNumber))));
      const resolved = repository.resolveByAssemblyNumber(assemblyNumber);
      if (!resolved) return res.status(404).json({ error: "No Matching Work Instruction Was Found." });
      return res.json({ data: technicianPayload(resolved) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/instructions/:assemblyNumber/current-version", requireInstructionReader, (req, res, next) => {
    try {
      const assemblyNumber = normalizeAssemblyNumber(assemblyParamSchema.parse(decodeURIComponent(String(req.params.assemblyNumber))));
      const resolved = repository.resolveByAssemblyNumber(assemblyNumber);
      if (!resolved) return res.status(404).json({ error: "No Matching Work Instruction Was Found." });
      const version = repository.getCurrentDocumentVersion(resolved.instruction.id);
      return res.json({ data: version ?? null });
    } catch (error) {
      next(error);
    }
  });

  router.post("/timing", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const body = timingSchema.parse(req.body);
      const user = (req as unknown as AuthenticatedRequest).user;
      const resolved = repository.resolveByAssemblyNumber(body.assemblyNumber);
      if (!resolved || resolved.instruction.id !== body.instructionId) {
        return res.status(404).json({ error: "Instruction Not Found." });
      }
      if (!resolved.publication || resolved.publication.id !== body.publicationId) {
        return res.status(409).json({ error: "The Viewed Publication Is No Longer Current." });
      }
      repository.recordPageTiming({ ...body, technicianName: user.displayName, userId: process.env.NODE_ENV === "test" ? null : user.id });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.get("/jobs/active", requireTechnicianPage, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    res.json({ data: timeRepository.getActiveJobForUser(user.id) });
  });

  router.get("/jobs", requireTechnicianPage, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    res.json({ data: timeRepository.listJobsForUser(user.id) });
  });

  router.get("/jobs/resumable", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const query = resumableQuerySchema.parse(req.query);
      const user = (req as unknown as AuthenticatedRequest).user;
      const resolved = repository.resolveByAssemblyNumber(query.assemblyNumber);
      if (!resolved || resolved.instruction.id !== query.instructionId) return res.status(404).json({ error: "Instruction Not Found." });
      const job = timeRepository.getResumableJobForAssembly(user.id, resolved.instruction.id, env.TECHNICIAN_INACTIVITY_MINUTES);
      return res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/start", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const body = startJobSchema.parse(req.body);
      const user = (req as unknown as AuthenticatedRequest).user;
      const resolved = repository.resolveByAssemblyNumber(body.assemblyNumber);
      if (!resolved || resolved.instruction.id !== body.instructionId) return res.status(404).json({ error: "Instruction Not Found." });
      let publication = resolved.publication;
      if (body.productionJobId) {
        const productionJob = productionRepository.getJob(body.productionJobId);
        if (!productionJob || productionJob.instructionId !== body.instructionId) return res.status(404).json({ error: "Production job not found." });
        if (productionJob.startedByTechnicianId !== user.id) return res.status(403).json({ error: "Only the execution owner can track this production job." });
        if (productionJob.status !== "IN_PROGRESS") return res.status(409).json({ error: "The production job is not in progress." });
        publication = productionJob.mwiPublicationId ? repository.getPublication(productionJob.mwiPublicationId) ?? null : resolved.publication;
      }
      if (!publication || publication.id !== body.publicationId) return res.status(409).json({ error: "The viewed publication does not match this job." });
      const result = timeRepository.startOrResumeJob({
        userId: user.id,
        instructionId: resolved.instruction.id,
        assemblyNumber: resolved.assemblyNumber,
        publication,
        startNew: body.startNew
      });
      if (result.conflict) {
        return res.status(409).json({
          error: "A Different Job Is Already Active.",
          code: "ACTIVE_JOB_CONFLICT",
          data: { activeJob: result.conflict }
        });
      }
      return res.status(result.resumed ? 200 : 201).json({ data: { job: result.job, resumed: result.resumed } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/timing", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const body = jobTimingSchema.parse(req.body);
      const user = (req as unknown as AuthenticatedRequest).user;
      timeRepository.recordPageTiming({ ...body, userId: user.id, jobSessionId: String(req.params.id) });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/:id/complete", requireTechnicianWorkflow, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    const job = timeRepository.completeJob(user.id, String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job Session Not Found." });
    return res.json({ data: job });
  });

  router.post("/jobs/:id/resume", requireTechnicianWorkflow, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    const job = timeRepository.resumeJob(user.id, String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job Session Not Found." });
    return res.json({ data: job });
  });

  router.post("/jobs/:id/pause", requireTechnicianWorkflow, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    const job = timeRepository.pauseJob(user.id, String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job Session Not Found." });
    return res.json({ data: job });
  });

  router.post("/jobs/:id/heartbeat", requireTechnicianWorkflow, (req, res) => {
    const user = (req as unknown as AuthenticatedRequest).user;
    const job = timeRepository.heartbeatJob(user.id, String(req.params.id));
    if (!job) return res.status(404).json({ error: "Job Session Not Found." });
    return res.json({ data: job });
  });

  router.post("/jobs/:id/abandon", requireTechnicianWorkflow, (req, res, next) => {
    try {
      const body = abandonSchema.parse(req.body);
      const user = (req as unknown as AuthenticatedRequest).user;
      const job = timeRepository.abandonJob(user.id, String(req.params.id), body.reason);
      if (!job) return res.status(404).json({ error: "Job Session Not Found." });
      return res.json({ data: job });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
