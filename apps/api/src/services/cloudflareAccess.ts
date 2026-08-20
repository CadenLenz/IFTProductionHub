import type { NextFunction, Request, Response } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type KeyInput, type JWTVerifyGetKey } from "jose";
import { env } from "../config/env.js";
import { normalizeEmail, UserRepository } from "../db/repository.js";
import type { Role } from "../types/domain.js";
import { correlationId } from "./securityPerimeter.js";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type CloudflareRoleSource = "database" | "admin_override";
export type CloudflareAccessIdentity = {
  email: string;
  name: string;
  groups: string[];
  provider: "cloudflare_access";
  role: Role | null;
  roleSource: CloudflareRoleSource;
};

export type CloudflareAccessConfig = {
  enabled: boolean;
  teamDomain: string | null;
  audience: string | null;
  allowedEmailDomain: string | null;
  adminEmails: ReadonlySet<string>;
};

function configurationError(message: string) {
  return Object.assign(new Error(message), { code: "CLOUDFLARE_ACCESS_CONFIGURATION_INVALID", status: 503 });
}

function accessDenied(message: string, code: string) {
  return Object.assign(new Error(message), { code, status: 403 });
}

function maskedEmail(email: string) {
  const [local, domain] = normalizeEmail(email).split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

function normalizeTeamDomain(value: string | undefined) {
  if (!value?.trim()) return null;
  const candidate = value.trim().replace(/\/$/, "");
  const url = new URL(candidate.includes("://") ? candidate : `https://${candidate}`);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) {
    throw configurationError("CLOUDFLARE_ACCESS_TEAM_DOMAIN must be an HTTPS Cloudflare Access team origin.");
  }
  return url.origin;
}

function parseAdminEmails(...values: Array<string | undefined>) {
  const result = new Set<string>();
  for (const value of values) {
    for (const item of value?.split(",") ?? []) {
      const normalized = normalizeEmail(item);
      if (!normalized) continue;
      if (!emailPattern.test(normalized)) throw configurationError(`Configured administrator emails contain an invalid email address: ${item.trim()}`);
      result.add(normalized);
    }
  }
  return result;
}

export function parseCloudflareAccessConfig(input: {
  enabled?: boolean;
  teamDomain?: string;
  audience?: string;
  allowedEmailDomain?: string;
  adminEmails?: string;
  ownerEmail?: string;
}): CloudflareAccessConfig {
  const enabled = input.enabled === true;
  const teamDomain = normalizeTeamDomain(input.teamDomain);
  const audience = input.audience?.trim() || null;
  const allowedEmailDomain = input.allowedEmailDomain?.trim().toLowerCase().replace(/^@/, "") || null;
  const adminEmails = parseAdminEmails(input.ownerEmail, input.adminEmails);
  if (enabled) {
    const missing = [!teamDomain && "CLOUDFLARE_ACCESS_TEAM_DOMAIN", !audience && "CLOUDFLARE_ACCESS_AUD"].filter(Boolean);
    if (missing.length) throw configurationError(`Cloudflare Access is enabled but required configuration is missing: ${missing.join(", ")}.`);
  }
  return { enabled, teamDomain, audience, allowedEmailDomain, adminEmails };
}

export function cloudflareAccessConfig() {
  return parseCloudflareAccessConfig({
    enabled: env.CLOUDFLARE_ACCESS_ENABLED,
    teamDomain: env.CLOUDFLARE_ACCESS_TEAM_DOMAIN,
    audience: env.CLOUDFLARE_ACCESS_AUD,
    allowedEmailDomain: env.CLOUDFLARE_ALLOWED_EMAIL_DOMAIN,
    adminEmails: env.MWI_ADMIN_EMAILS,
    ownerEmail: env.OWNER_EMAIL
  });
}

export function isConfiguredAdministrator(email: string, config = cloudflareAccessConfig()) {
  const normalized = normalizeEmail(email);
  return emailPattern.test(normalized) && config.adminEmails.has(normalized);
}

export function resolveCloudflareIdentity(payload: JWTPayload, config: CloudflareAccessConfig): CloudflareAccessIdentity {
  if (typeof payload.email !== "string" || !emailPattern.test(normalizeEmail(payload.email))) {
    throw accessDenied("Cloudflare Access did not provide a valid verified email address.", "CLOUDFLARE_EMAIL_REQUIRED");
  }
  const email = normalizeEmail(payload.email);
  const groups: string[] = [];
  if (isConfiguredAdministrator(email, config)) {
    return { email, name: typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : email, groups, provider: "cloudflare_access", role: "administrator", roleSource: "admin_override" };
  }
  if (config.allowedEmailDomain && email.split("@").at(-1) !== config.allowedEmailDomain) {
    throw accessDenied("Your verified company identity is not permitted to access MWI.", "CLOUDFLARE_EMAIL_DOMAIN_DENIED");
  }
  return { email, name: typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : email, groups, provider: "cloudflare_access", role: null, roleSource: "database" };
}

export type CloudflareTokenVerifier = (token: string) => Promise<JWTPayload>;

export async function verifyCloudflareJwt(token: string, config: CloudflareAccessConfig, key: KeyInput | JWTVerifyGetKey) {
  if (!config.enabled || !config.teamDomain || !config.audience) throw configurationError("Cloudflare Access JWT verifier is not fully configured.");
  const payload = (await jwtVerify(token, key, {
    algorithms: ["RS256"],
    issuer: config.teamDomain,
    audience: config.audience
  })).payload;
  if (typeof payload.exp !== "number") throw accessDenied("Cloudflare Access assertion is missing its expiry.", "CLOUDFLARE_ACCESS_INVALID");
  return payload;
}

export function createCloudflareTokenVerifier(config: CloudflareAccessConfig): CloudflareTokenVerifier {
  if (!config.enabled || !config.teamDomain || !config.audience) throw configurationError("Cloudflare Access JWT verifier is not fully configured.");
  const jwks = createRemoteJWKSet(new URL(`${config.teamDomain}/cdn-cgi/access/certs`));
  return async (token) => verifyCloudflareJwt(token, config, jwks);
}

export function resolveCloudflareUser(identity: CloudflareAccessIdentity, users = new UserRepository()) {
  return users.authenticateCloudflareUser({ displayName: identity.name, email: identity.email, administratorOverride: identity.role === "administrator" });
}

export function createCloudflareAccessMiddleware(config = cloudflareAccessConfig(), verifyToken = config.enabled ? createCloudflareTokenVerifier(config) : null) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (!config.enabled || req.path === "/health") return next();
    const assertion = req.header("cf-access-jwt-assertion");
    if (!assertion || !verifyToken) return res.status(403).json({ error: "Valid Cloudflare Access authentication is required.", code: "CLOUDFLARE_ACCESS_REQUIRED", correlationId: correlationId(res) });
    try {
      const payload = await verifyToken(assertion);
      const identity = resolveCloudflareIdentity(payload, config);
      const previous = {
        userId: req.session.userId,
        role: req.session.role,
        authMethod: req.session.authMethod,
        roleResolutionSource: req.session.roleResolutionSource,
        verifiedIdentityEmail: req.session.verifiedIdentityEmail,
        accountSelectionRequired: req.session.accountSelectionRequired,
        selectedIdentityAccountId: req.session.selectedIdentityAccountId,
        mustChangePin: req.session.mustChangePin
      };
      const users = new UserRepository();
      const identityAccounts = users.findAllByNormalizedEmail(identity.email);
      const configuredAdminMatch = identity.roleSource === "admin_override";
      const deliberateAccountSelection = req.session.accountSelectionRequired === true
        && req.session.authMethod === "cloudflare_access"
        && normalizeEmail(req.session.verifiedIdentityEmail ?? "") === identity.email;
      if (deliberateAccountSelection) {
        req.session.verifiedIdentityEmail = identity.email;
        req.session.authMethod = "cloudflare_access";
        req.session.roleResolutionSource = identity.roleSource;
        delete req.session.userId;
        delete req.session.role;
        delete req.session.selectedIdentityAccountId;
        return next();
      }
      const selectedAccount = req.session.userId ? users.getUser(req.session.userId) : null;
      const preserveSelectedDatabaseAccount = previous.authMethod === "cloudflare_access"
        && previous.roleResolutionSource === "database"
        && previous.selectedIdentityAccountId === selectedAccount?.id
        && selectedAccount?.active
        && selectedAccount.normalizedEmail === identity.email;
      const roleResolutionSource = preserveSelectedDatabaseAccount ? "database" : identity.roleSource;
      const user = preserveSelectedDatabaseAccount
        ? selectedAccount
        : configuredAdminMatch
          ? resolveCloudflareUser(identity, users)
          : selectedAccount?.active && selectedAccount.normalizedEmail === identity.email
            ? selectedAccount
            : resolveCloudflareUser(identity, users);
      const changed = previous.userId !== user.id ||
        previous.role !== user.role ||
        previous.authMethod !== "cloudflare_access" ||
        previous.roleResolutionSource !== roleResolutionSource ||
        previous.verifiedIdentityEmail !== identity.email ||
        previous.accountSelectionRequired === true ||
        previous.mustChangePin === true;
      if (changed && typeof req.session.regenerate === "function") {
        await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
      }
      req.session.userId = user.id;
      req.session.role = user.role;
      req.session.authMethod = "cloudflare_access";
      req.session.mustChangePin = false;
      req.session.createdAt ??= Date.now();
      req.session.roleResolutionSource = roleResolutionSource;
      req.session.verifiedIdentityEmail = identity.email;
      req.session.accountSelectionRequired = false;
      if (preserveSelectedDatabaseAccount) req.session.selectedIdentityAccountId = user.id;
      else delete req.session.selectedIdentityAccountId;
      if (changed) {
        const loggedInUser = users.recordLoginSuccess(user.id);
        users.audit({
          actorUserId: loggedInUser.id,
          targetUserId: loggedInUser.id,
          eventType: "cloudflare_access_session_resolved",
          metadata: {
            provider: identity.provider,
            configuredAdminMatch,
            accountFound: identityAccounts.length > 0,
            resolvedRole: loggedInUser.role,
            roleResolutionSource: identity.roleSource,
            accountSelectionRequired: false,
            sessionEstablished: true
          },
          sourceIp: req.ip
        });
        if (env.NODE_ENV !== "test") console.info("Cloudflare authentication resolved", {
          correlationId: correlationId(res),
          verifiedIdentity: maskedEmail(identity.email),
          userId: loggedInUser.id,
          configuredAdminMatch,
          accountFound: identityAccounts.length > 0,
          effectiveRole: loggedInUser.role,
          roleResolutionSource: identity.roleSource,
          accountSelectionRequired: false,
          sessionEstablished: true
        });
        if (configuredAdminMatch && env.NODE_ENV !== "test") {
          console.info("Cloudflare configured administrator override accepted.", { correlationId: correlationId(res), verifiedIdentity: maskedEmail(identity.email), userId: loggedInUser.id });
        }
      }
      return next();
    } catch (error) {
      const typed = error as Error & { status?: number; code?: string };
      const status = typed.status ?? 403;
      return res.status(status).json({
        error: typed.status ? typed.message : "Cloudflare Access authentication could not be verified.",
        code: typed.code ?? "CLOUDFLARE_ACCESS_INVALID",
        correlationId: correlationId(res)
      });
    }
  };
}
