import { Router } from "express";
import { z } from "zod";
import { TimeRepository } from "../db/repository.js";
import { requireAuth } from "../middleware/auth.js";
import { env } from "../config/env.js";
import { TimeAnalyticsService } from "../services/timeAnalyticsService.js";

const requireEngineer = requireAuth("engineer");

const dashboardQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(366).optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  sort: z.enum(["average", "maximum", "count", "activeViewing", "assembly"]).optional()
});

const analyticsQuerySchema = z.object({
  range: z.enum(["7d", "30d", "90d", "6m", "12m", "all"]).default("90d"),
  assemblyId: z.string().uuid().optional(),
  teamId: z.string().uuid().optional(),
  employeeId: z.string().uuid().optional(),
  laborType: z.enum(["all", "technician", "ipqc", "final_qc"]).default("all")
});

const logQuerySchema = dashboardQuerySchema.extend({
  instructionId: z.string().uuid().optional(),
  technicianUserId: z.string().optional(),
  generation: z.string().optional(),
  minSeconds: z.coerce.number().int().min(0).optional(),
  maxSeconds: z.coerce.number().int().min(0).optional()
});

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function resolvedDetailRange(query: { days?: number; from?: string; to?: string }) {
  const to = query.to ? new Date(query.to) : new Date();
  const requestedFrom = query.from ? new Date(query.from) : new Date(to.getTime() - (query.days ?? 30) * 86_400_000);
  const retentionCutoff = new Date(Date.now() - env.TIME_DATA_RETENTION_DAYS * 86_400_000);
  return { from: (requestedFrom < retentionCutoff ? retentionCutoff : requestedFrom).toISOString(), to: to.toISOString() };
}

export function timeRouter() {
  const router = Router();
  const time = new TimeRepository();
  const analytics = new TimeAnalyticsService();

  router.use(requireEngineer);

  router.get("/dashboard", (req, res, next) => {
    try {
      const query = dashboardQuerySchema.parse(req.query);
      res.json({ data: time.dashboard({ days: query.days ?? 30, from: query.from, to: query.to, sort: query.sort, retentionDays: env.TIME_DATA_RETENTION_DAYS }) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/analytics", (req, res, next) => {
    try {
      res.json({ data: analytics.dashboard(analyticsQuerySchema.parse(req.query)) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/active-sessions", (_req, res, next) => {
    try {
      res.json({ data: time.activeSessions(env.TECHNICIAN_INACTIVITY_MINUTES) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/assemblies/:instructionId", (req, res, next) => {
    try {
      const query = dashboardQuerySchema.extend({ generation: z.string().optional() }).parse(req.query);
      const detail = time.assemblyDetail(String(req.params.instructionId), { days: query.days ?? 30, from: query.from, to: query.to, generation: query.generation, retentionDays: env.TIME_DATA_RETENTION_DAYS });
      if (!detail) return res.status(404).json({ error: "Assembly not found." });
      const range = resolvedDetailRange(query);
      detail.quality = analytics.qualityForAssembly(String(req.params.instructionId), range.from, range.to);
      res.json({ data: detail });
    } catch (error) {
      next(error);
    }
  });

  router.get("/log", (req, res, next) => {
    try {
      const query = logQuerySchema.parse(req.query);
      res.json({ data: time.fullLog({ ...query, retentionDays: env.TIME_DATA_RETENTION_DAYS }) });
    } catch (error) {
      next(error);
    }
  });

  router.get("/log.csv", (req, res, next) => {
    try {
      const query = logQuerySchema.parse(req.query);
      const rows = time.fullLog({ ...query, retentionDays: env.TIME_DATA_RETENTION_DAYS }).jobs;
      const header = [
        "Technician Display Name",
        "Assembly Number",
        "Instruction Name",
        "Status",
        "Session Start",
        "Paused At",
        "Completed At",
        "Accumulated Active Seconds",
        "Active Viewing Seconds",
        "Last Activity",
        "PDF Generation"
      ];
      const csv = [
        header.join(","),
        ...rows.map((row) =>
          [
            row.technicianName,
            row.assemblyNumber,
            row.instructionName,
            row.status,
            row.startedAt,
            row.pausedAt,
            row.completedAt,
            row.accumulatedActiveSeconds,
            row.activeViewingSeconds,
            row.lastActivityAt,
            row.pdfGenerationId
          ].map(csvCell).join(",")
        )
      ].join("\n");
      res.type("text/csv").send(csv);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
