import type { NextFunction, Request, Response } from "express";
import type { Role, UserAccount } from "../types/domain.js";
import { UserRepository, isOwnerEmail } from "../db/repository.js";

export type AuthenticatedRequest = Request & { user: UserAccount };

const roleRank: Record<Role, number> = {
  technician: 1,
  core_technician: 1,
  qc: 2,
  production_manager: 1,
  engineer: 3,
  administrator: 3
};

export const technicianPageRoles: Role[] = ["technician", "core_technician", "qc", "engineer"];
export const technicianWorkflowRoles: Role[] = ["technician", "core_technician"];
export const qcPageRoles: Role[] = ["qc", "engineer"];
export const qcWorkflowRoles: Role[] = ["qc"];
export const engineeringRoles: Role[] = ["engineer"];

function testUserForRole(role: Role): UserAccount {
  return {
    id: "00000000-0000-4000-8000-000000000999",
    displayName: role === "technician" ? "Test Technician" : role === "qc" ? "Test QC" : "Test Engineer",
    disambiguationLabel: null,
    email: role === "technician" || role === "core_technician" || role === "qc" ? null : "test@example.com",
    normalizedEmail: role === "technician" || role === "core_technician" || role === "qc" ? null : "test@example.com",
    googleSubjectId: null,
    role,
    accountType: role === "technician" || role === "core_technician" || role === "qc" ? "technician_pin" : "google_oauth",
    owner: false,
    active: true,
    mustChangePin: false,
    failedLoginCount: 0,
    lockedUntil: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastLoginAt: null,
    teams: []
  };
}

export function currentUser(req: Request) {
  if (!req.session.userId) return null;
  const users = new UserRepository();
  let user = users.getUser(req.session.userId);
  if (user?.owner && isOwnerEmail(user.normalizedEmail ?? user.email)) {
    user = users.repairOwnerAdministrator({
      displayName: user.displayName,
      email: user.normalizedEmail ?? user.email ?? undefined,
      googleSubjectId: user.googleSubjectId
    }) ?? user;
  }
  if (!user || !user.active) return null;
  return user;
}

export function requireAuth(minRole: Role = "technician") {
  return (req: Request, res: Response, next: NextFunction) => {
    const testRole = req.header("x-mwi-test-role") as Role | undefined;
    if (process.env.NODE_ENV === "test" && testRole && roleRank[testRole] >= roleRank[minRole]) {
      (req as AuthenticatedRequest).user = testUserForRole(testRole);
      return next();
    }
    if (process.env.NODE_ENV === "test" && testRole) return res.status(403).json({ error: "Access denied." });
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Sign in required." });
    if (user.mustChangePin || req.session.mustChangePin) return res.status(403).json({ error: "PIN change required.", code: "PIN_CHANGE_REQUIRED" });
    if (roleRank[user.role] < roleRank[minRole]) return res.status(403).json({ error: "Access denied." });
    (req as AuthenticatedRequest).user = user;
    return next();
  };
}

function requireRoles(allowedRoles: Role[], includeAdministrator: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    const testRole = req.header("x-mwi-test-role") as Role | undefined;
    const testUserId = req.header("x-mwi-test-user-id");
    if (process.env.NODE_ENV === "test" && testUserId) {
      const user = new UserRepository().getUser(testUserId);
      if (user && ((includeAdministrator && user.role === "administrator") || allowedRoles.includes(user.role))) {
        (req as AuthenticatedRequest).user = user;
        return next();
      }
      if (user) return res.status(403).json({ error: "Access denied." });
    }
    if (process.env.NODE_ENV === "test" && testRole && (allowedRoles.includes(testRole) || (includeAdministrator && testRole === "administrator"))) {
      (req as AuthenticatedRequest).user = testUserForRole(testRole);
      return next();
    }
    if (process.env.NODE_ENV === "test" && testRole) return res.status(403).json({ error: "Access denied." });
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: "Sign in required." });
    if (user.mustChangePin || req.session.mustChangePin) return res.status(403).json({ error: "PIN change required.", code: "PIN_CHANGE_REQUIRED" });
    if (!allowedRoles.includes(user.role) && !(includeAdministrator && user.role === "administrator")) return res.status(403).json({ error: "Access denied." });
    (req as AuthenticatedRequest).user = user;
    return next();
  };
}

export function requireAnyRole(allowedRoles: Role[]) {
  return requireRoles(allowedRoles, true);
}

export function requireExactRoles(allowedRoles: Role[]) {
  return requireRoles(allowedRoles, false);
}

export function canManageApplication(user: UserAccount | null | undefined) {
  return Boolean(user?.active && (user.role === "engineer" || user.role === "administrator"));
}

export function canManageUsers(user: UserAccount | null | undefined) {
  return Boolean(user?.active && (user.role === "engineer" || user.role === "administrator"));
}

export function requireApplicationManager(req: Request, res: Response, next: NextFunction) {
  const testRole = req.header("x-mwi-test-role") as Role | undefined;
  if (process.env.NODE_ENV === "test" && testRole && (testRole === "engineer" || testRole === "administrator")) {
    return requireAuth(testRole)(req, res, next);
  }
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "Sign in required." });
  if (user.mustChangePin || req.session.mustChangePin) return res.status(403).json({ error: "PIN change required.", code: "PIN_CHANGE_REQUIRED" });
  if (!canManageApplication(user)) return res.status(403).json({ error: "Access denied." });
  (req as AuthenticatedRequest).user = user;
  return next();
}

export function requireEngineeringManager(req: Request, res: Response, next: NextFunction) {
  return requireAnyRole(["engineer"])(req, res, next);
}

export function requirePinChangeSession(req: Request, res: Response, next: NextFunction) {
  const user = currentUser(req);
  if (!user) return res.status(401).json({ error: "Sign in required." });
  if (!user.mustChangePin && !req.session.mustChangePin) return res.status(409).json({ error: "PIN change is not required." });
  (req as AuthenticatedRequest).user = user;
  return next();
}

export function safeReturnPath(value: unknown) {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.startsWith("/api/")) return "/";
  return value;
}
