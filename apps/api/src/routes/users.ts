import { Router } from "express";
import { z } from "zod";
import { UserRepository, normalizeEmail } from "../db/repository.js";
import { type AuthenticatedRequest, requireEngineeringManager } from "../middleware/auth.js";
import { assertFinalAdminSafe, generateTemporaryPin, hashPin, publicUser } from "../services/authService.js";

const technicianSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().transform(normalizeEmail),
  disambiguationLabel: z.string().trim().max(80).optional(),
  role: z.enum(["technician", "core_technician", "qc"]).default("technician")
});
const engineerSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().transform(normalizeEmail)
});
const googleAccountSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  email: z.string().trim().email().transform(normalizeEmail)
});
const updateSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().transform(normalizeEmail).optional(),
  disambiguationLabel: z.string().trim().max(80).nullable().optional(),
  active: z.boolean().optional(),
  role: z.enum(["technician", "core_technician", "qc", "production_manager", "engineer"]).optional()
});
const teamSchema = z.object({ name: z.string().trim().min(1).max(80) });
const teamUpdateSchema = z.object({ name: z.string().trim().min(1).max(80) });
const userTeamsSchema = z.object({ teamIds: z.array(z.string().uuid()).max(50) });

function auditActorId(req: Parameters<typeof requireEngineeringManager>[0]) {
  if (process.env.NODE_ENV === "test") return null;
  return (req as unknown as AuthenticatedRequest).user.id;
}

export function usersRouter() {
  const router = Router();
  const users = new UserRepository();

  router.use(requireEngineeringManager);

  router.get("/", (_req, res) => {
    res.json({ data: users.listUsers().map(publicUser) });
  });

  router.get("/teams", (_req, res) => {
    res.json({ data: users.listTeams() });
  });

  router.post("/teams", (req, res, next) => {
    try {
      const body = teamSchema.parse(req.body);
      res.status(201).json({ data: users.createTeam(body.name) });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/teams/:teamId", (req, res, next) => {
    try {
      const body = teamUpdateSchema.parse(req.body);
      const team = users.updateTeam(String(req.params.teamId), body);
      if (!team) return res.status(404).json({ error: "Team not found." });
      return res.json({ data: team });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/teams/:teamId", (req, res, next) => {
    try {
      const team = users.deleteTeam(String(req.params.teamId));
      if (!team) return res.status(404).json({ error: "Team not found." });
      users.audit({ actorUserId: auditActorId(req), eventType: "team_deleted", metadata: { teamId: team.id, teamName: team.name }, sourceIp: req.ip });
      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.put("/:id/teams", (req, res, next) => {
    try {
      const body = userTeamsSchema.parse(req.body);
      const user = users.setUserTeams(String(req.params.id), body.teamIds);
      if (!user) return res.status(404).json({ error: "Account not found." });
      users.audit({ actorUserId: auditActorId(req), targetUserId: user.id, eventType: "user_teams_updated", metadata: { teamIds: body.teamIds }, sourceIp: req.ip });
      return res.json({ data: publicUser(user) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/technicians", async (req, res, next) => {
    try {
      const body = technicianSchema.parse(req.body);
      if (users.findByNormalizedEmailAndRole(body.email, body.role)) {
        return res.status(409).json({ error: "A user with this email and role already exists.", code: "USER_EMAIL_ROLE_CONFLICT" });
      }
      const user = users.approveGoogleAccount(body.email, body.role, body.displayName);
      if (body.disambiguationLabel) users.updateUser(user.id, { disambiguationLabel: body.disambiguationLabel });
      users.audit({ actorUserId: auditActorId(req), targetUserId: user.id, eventType: "technician_created", sourceIp: req.ip });
      res.status(201).json({ data: publicUser(users.getUser(user.id)!) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/engineers", (req, res, next) => {
    try {
      const body = engineerSchema.parse(req.body);
      if (users.findByNormalizedEmailAndRole(body.email, "engineer")) {
        return res.status(409).json({ error: "A user with this email and role already exists.", code: "USER_EMAIL_ROLE_CONFLICT" });
      }
      const user = users.approveGoogleAccount(body.email, "engineer", body.displayName);
      users.audit({ actorUserId: auditActorId(req), targetUserId: user.id, eventType: "engineer_approved", sourceIp: req.ip });
      res.status(201).json({ data: publicUser(user) });
    } catch (error) {
      next(error);
    }
  });

  router.post("/production-managers", (req, res, next) => {
    try {
      const body = googleAccountSchema.parse(req.body);
      if (users.findByNormalizedEmailAndRole(body.email, "production_manager")) {
        return res.status(409).json({ error: "A user with this email and role already exists.", code: "USER_EMAIL_ROLE_CONFLICT" });
      }
      const user = users.approveGoogleAccount(body.email, "production_manager", body.displayName);
      users.audit({ actorUserId: auditActorId(req), targetUserId: user.id, eventType: "production_manager_approved", sourceIp: req.ip });
      res.status(201).json({ data: publicUser(user) });
    } catch (error) {
      next(error);
    }
  });

  router.patch("/:id", (req, res, next) => {
    try {
      const body = updateSchema.parse(req.body);
      const target = users.getUser(req.params.id);
      if (!target) return res.status(404).json({ error: "Account not found." });
      assertFinalAdminSafe(target, body);
      const updated = users.updateUser(target.id, body)!;
      users.audit({
        actorUserId: auditActorId(req),
        targetUserId: updated.id,
        eventType: "account_updated",
        metadata: body,
        sourceIp: req.ip
      });
      res.json({ data: publicUser(updated) });
    } catch (error) {
      next(error);
    }
  });

  router.delete("/:id", (req, res, next) => {
    try {
      const target = users.getUser(req.params.id);
      if (!target) return res.status(404).json({ error: "Account not found." });
      const actorId = auditActorId(req);
      if (actorId && actorId === target.id) return res.status(409).json({ error: "You cannot delete your own account from this screen.", code: "SELF_DELETE_NOT_SUPPORTED" });
      const deleted = users.deleteUser(target.id, actorId, req.ip);
      if (!deleted) return res.status(404).json({ error: "Account not found." });
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  });

  router.post("/:id/reset-pin", async (req, res, next) => {
    try {
      const target = users.getUser(req.params.id);
      if (!target || target.accountType !== "technician_pin") return res.status(404).json({ error: "Technician account not found." });
      const temporaryPin = generateTemporaryPin();
      const updated = users.setTechnicianPin(target.id, await hashPin(temporaryPin), true)!;
      users.audit({ actorUserId: auditActorId(req), targetUserId: updated.id, eventType: "technician_pin_reset", sourceIp: req.ip });
      res.json({ data: { user: publicUser(updated), temporaryPin } });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
