import { Router } from "express";
import { z } from "zod";
import { normalizeEmail, UserRepository } from "../db/repository.js";
import { env } from "../config/env.js";
import { currentUser, requirePinChangeSession, safeReturnPath } from "../middleware/auth.js";
import { changeTechnicianPin, destroySession, establishSession, loginPinUser, loginTechnician, publicUser } from "../services/authService.js";
import { clearGoogleTokens, exchangeGoogleCode, getGoogleAuthStatus, getGoogleAuthUrl, GOOGLE_OAUTH_CALLBACK_ROUTE, saveGoogleTokens } from "../services/googleOAuth.js";
import { consumeGoogleOAuthState, generateGoogleOAuthState } from "../services/googleOAuthState.js";
import { TimeRepository } from "../db/repository.js";
import { enforceAuthenticationRateLimit, ensureCsrfToken } from "../services/securityPerimeter.js";

const currentPinSchema = z.string().regex(/^(\d{4}|\d{6})$/, "PIN must contain exactly four numbers. Existing six-digit PINs are accepted only as current credentials during transition.");
const newPinSchema = z.string().regex(/^\d{4}$/, "PIN must contain exactly four numbers.");
const technicianLoginSchema = z.object({
  userId: z.string().uuid(),
  pin: currentPinSchema,
  returnTo: z.string().optional()
});
const pinChangeSchema = z.object({
  currentPin: currentPinSchema,
  newPin: newPinSchema,
  confirmPin: newPinSchema
});
const accountSelectionSchema = z.object({ userId: z.string().uuid() });

function selectableAccounts(req: Parameters<typeof currentUser>[0]) {
  const email = req.session.verifiedIdentityEmail;
  if (!email) return [];
  return new UserRepository().findAllByNormalizedEmail(email).filter((user) => user.active).map(publicUser);
}

function landingPath(role: string, owner = false) {
  if (owner || role === "administrator") return "/admin";
  if (role === "engineer") return "/engineering";
  if (role === "production_manager") return "/production";
  if (role === "qc") return "/qc";
  return "/technician";
}

export function authRouter() {
  const router = Router();

  function endCurrentTechnicianViewingSession(userId: string | undefined) {
    if (!userId) return null;
    const time = new TimeRepository();
    const active = time.getActiveJobForUser(userId);
    if (!active) return null;
    return time.pauseJob(userId, active.id);
  }

  router.get("/google/status", (req, res) => {
    const user = currentUser(req);
    const status = getGoogleAuthStatus(user?.id);
    res.json({ data: user ? status : { ...status, connectedEmail: null } });
  });

  router.get("/session", (req, res) => {
    const user = currentUser(req);
    const csrfToken = ensureCsrfToken(req);
    res.setHeader("X-CSRF-Token", csrfToken);
    res.json({
      data: {
        authenticated: Boolean(user),
        locked: false,
        mustChangePin: Boolean(user?.mustChangePin || req.session.mustChangePin),
        authMethod: req.session.authMethod ?? null,
        verifiedIdentityEmail: req.session.verifiedIdentityEmail ?? null,
        accountSelectionRequired: Boolean(req.session.accountSelectionRequired),
        availableAccounts: selectableAccounts(req),
        user: user ? publicUser(user) : null,
        csrfToken
      }
    });
  });

  router.get("/me", (req, res) => {
    const testUserId = env.NODE_ENV === "test" ? req.header("x-mwi-test-user-id") : undefined;
    const users = new UserRepository();
    let user = testUserId ? users.getUser(testUserId) ?? null : currentUser(req);
    if (user?.owner) user = users.repairOwnerAdministrator({ displayName: user.displayName, email: user.email ?? undefined, googleSubjectId: user.googleSubjectId }) ?? user;
    res.json({ data: user ? { authenticated: true, ...publicUser(user) } : { authenticated: false } });
  });

  router.get("/technicians", (_req, res) => {
    res.json({ data: new UserRepository().listActiveTechniciansForLogin() });
  });

  router.get("/qc-users", (_req, res) => {
    res.json({ data: new UserRepository().listActivePinUsersForLogin("qc") });
  });

  router.post("/technician/login", async (req, res, next) => {
    try {
      if (env.CLOUDFLARE_ACCESS_ENABLED) return res.status(403).json({ error: "Cloudflare Access authentication is required in this environment." });
      const body = technicianLoginSchema.parse(req.body);
      if (!enforceAuthenticationRateLimit(req, res, body.userId)) return;
      const user = await loginTechnician(req, body);
      req.session.returnTo = safeReturnPath(body.returnTo);
      const csrfToken = ensureCsrfToken(req);
      res.setHeader("X-CSRF-Token", csrfToken);
      res.json({ data: { user: publicUser(user), returnTo: req.session.returnTo, mustChangePin: user.mustChangePin, csrfToken } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/qc/login", async (req, res, next) => {
    try {
      if (env.CLOUDFLARE_ACCESS_ENABLED) return res.status(403).json({ error: "Cloudflare Access authentication is required in this environment." });
      const body = technicianLoginSchema.parse(req.body);
      if (!enforceAuthenticationRateLimit(req, res, body.userId)) return;
      const user = await loginPinUser(req, { userId: body.userId, pin: body.pin, role: "qc" });
      req.session.returnTo = safeReturnPath(body.returnTo);
      const csrfToken = ensureCsrfToken(req);
      res.setHeader("X-CSRF-Token", csrfToken);
      res.json({ data: { user: publicUser(user), returnTo: req.session.returnTo, mustChangePin: user.mustChangePin, csrfToken } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/technician/change-pin", requirePinChangeSession, async (req, res, next) => {
    try {
      const body = pinChangeSchema.parse(req.body);
      if (body.newPin !== body.confirmPin) return res.status(400).json({ error: "PIN confirmation does not match." });
      const user = await changeTechnicianPin(req, body.currentPin, body.newPin);
      const csrfToken = ensureCsrfToken(req);
      res.setHeader("X-CSRF-Token", csrfToken);
      res.json({ data: { user: publicUser(user), returnTo: safeReturnPath(req.session.returnTo), csrfToken } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/logout", async (req, res, next) => {
    try {
      const verifiedEmail = req.session.authMethod === "cloudflare_access" ? req.session.verifiedIdentityEmail : undefined;
      if (!verifiedEmail) {
        await destroySession(req);
        return res.status(204).send();
      }
      endCurrentTechnicianViewingSession(req.session.userId);
      delete req.session.userId;
      delete req.session.role;
      delete req.session.selectedIdentityAccountId;
      req.session.mustChangePin = false;
      req.session.authMethod = "cloudflare_access";
      req.session.accountSelectionRequired = true;
      req.session.verifiedIdentityEmail = normalizeEmail(verifiedEmail);
      const csrfToken = ensureCsrfToken(req);
      return res.json({ data: {
        authenticated: false,
        authMethod: "cloudflare_access",
        verifiedIdentityEmail: req.session.verifiedIdentityEmail,
        accountSelectionRequired: true,
        availableAccounts: selectableAccounts(req),
        csrfToken
      } });
    } catch (error) {
      next(error);
    }
  });

  router.post("/select-account", async (req, res, next) => {
    try {
      const body = accountSelectionSchema.parse(req.body);
      const verifiedEmail = req.session.verifiedIdentityEmail;
      if (!verifiedEmail || req.session.authMethod !== "cloudflare_access") return res.status(401).json({ error: "Verify your email before selecting an account.", code: "VERIFIED_IDENTITY_REQUIRED" });
      if (!req.session.accountSelectionRequired) return res.status(409).json({ error: "Account selection is not active.", code: "ACCOUNT_SELECTION_NOT_ACTIVE" });
      const users = new UserRepository();
      const selected = users.selectVerifiedIdentityAccount(verifiedEmail, body.userId);
      const returnTo = safeReturnPath(req.session.returnTo) || "/";
      await establishSession(req, selected);
      req.session.authMethod = "cloudflare_access";
      req.session.verifiedIdentityEmail = normalizeEmail(verifiedEmail);
      req.session.accountSelectionRequired = false;
      req.session.roleResolutionSource = "database";
      req.session.selectedIdentityAccountId = selected.id;
      users.recordLoginSuccess(selected.id);
      users.audit({ actorUserId: selected.id, targetUserId: selected.id, eventType: "identity_account_selected", metadata: { selectedRole: selected.role, effectiveRole: selected.role }, sourceIp: req.ip });
      const csrfToken = ensureCsrfToken(req);
      return res.json({ data: { user: publicUser(selected), returnTo, csrfToken } });
    } catch (error) {
      next(error);
    }
  });

  router.get("/google", (req, res, next) => {
    try {
      if (!enforceAuthenticationRateLimit(req, res)) return;
      res.redirect(getGoogleAuthUrl(generateGoogleOAuthState(req)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/google/url", (req, res, next) => {
    try {
      if (!enforceAuthenticationRateLimit(req, res)) return;
      res.json({ data: { url: getGoogleAuthUrl(generateGoogleOAuthState(req)) } });
    } catch (error) {
      next(error);
    }
  });

  router.get(GOOGLE_OAUTH_CALLBACK_ROUTE, async (req, res, next) => {
    try {
      if (!enforceAuthenticationRateLimit(req, res)) return;
      consumeGoogleOAuthState(req, req.query.state);
      const code = typeof req.query.code === "string" ? req.query.code : "";
      if (!code) return res.status(400).send("Missing Google OAuth authorization code.");
      const result = await exchangeGoogleCode(code);
      const profile = result.profile;
      if (!profile.email) return res.status(403).send("Access Not Approved.");
      const users = new UserRepository();
      if (env.CLOUDFLARE_ACCESS_ENABLED) {
        const user = currentUser(req);
        if (!user || req.session.authMethod !== "cloudflare_access" || normalizeEmail(profile.email) !== user.normalizedEmail) {
          return res.status(403).send("The connected Google account must match the verified Cloudflare identity.");
        }
        if (!user.active || !["engineer", "administrator", "production_manager"].includes(user.role)) {
          return res.status(403).send("Access Not Approved.");
        }
        saveGoogleTokens(user.id, result.tokens, profile.email);
        users.audit({ actorUserId: user.id, targetUserId: user.id, eventType: "google_connection_success", metadata: { authenticationProvider: "cloudflare_access" }, sourceIp: req.ip });
        return res.redirect(303, "/engineering");
      }
      const previousAuth = {
        userId: req.session.userId ?? null,
        role: req.session.role ?? null,
        authMethod: req.session.authMethod ?? null
      };
      endCurrentTechnicianViewingSession(req.session.userId);
      const beforeAdminCount = users.activeAdminCount();
      const beforeBootstrapComplete = users.bootstrapCompleted();
      let user = users.authenticateGoogleUser({
        displayName: profile.displayName ?? profile.email,
        email: profile.email,
        googleSubjectId: profile.subject,
        sourceIp: req.ip
      });
      if (env.NODE_ENV === "development") {
        console.info("Google application login resolved", {
          userId: user?.id ?? null,
          hasGoogleSubjectId: Boolean(profile.subject),
          storedRole: user?.role ?? null,
          active: user?.active ?? null,
          owner: user?.owner ?? null,
          previousAuth,
          activeAdministratorCountBefore: beforeAdminCount,
          activeAdministratorCountAfter: users.activeAdminCount(),
          bootstrapCompleteBefore: beforeBootstrapComplete,
          bootstrapCompleteAfter: users.bootstrapCompleted(),
          outcome: user ? "matched_or_updated" : "not_approved",
          redirectDestination: "/engineering"
        });
      }
      if (!user || !user.active) {
        return res.status(403).send("Access Not Approved.");
      }
      saveGoogleTokens(user.id, result.tokens, profile.email);
      users.audit({ actorUserId: user.id, targetUserId: user.id, eventType: "google_login_success", sourceIp: req.ip });
      await establishSession(req, user);
      req.session.verifiedIdentityEmail = normalizeEmail(profile.email);
      res.redirect(303, landingPath(user.role, user.owner));
    } catch (error) {
      next(error);
    }
  });

  router.post("/google/disconnect", async (req, res, next) => {
    try {
      const user = currentUser(req);
      if (user) await clearGoogleTokens(user.id);
    } catch (error) {
      next(error);
      return;
    }
    res.json({ data: getGoogleAuthStatus(currentUser(req)?.id) });
  });

  return router;
}
