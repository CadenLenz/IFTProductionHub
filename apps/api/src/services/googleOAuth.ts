import { google } from "googleapis";
import type { Credentials } from "google-auth-library";
import crypto from "node:crypto";
import { env } from "../config/env.js";
import { redactSensitiveText } from "./securityPerimeter.js";
import { envPresence, getEnvironmentLoadDiagnostics } from "../config/envLoader.js";
import { getDb } from "../db/database.js";

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/drive.readonly"
] as const;

export const GOOGLE_OAUTH_CALLBACK_ROUTE = "/google/callback";
export const GOOGLE_OAUTH_CALLBACK_PATH = `/api/auth${GOOGLE_OAUTH_CALLBACK_ROUTE}`;

export class GoogleOAuthConfigurationError extends Error {
  status = 503;
  code = "GOOGLE_OAUTH_CONFIGURATION_MISSING";
  missing: string[];
  invalid: string[];
  constructor(diagnostic = getGoogleOAuthConfigurationDiagnostic()) {
    const issue = diagnostic.invalid.length > 0 ? "invalid" : "missing";
    super(`Google OAuth configuration is ${issue}. Check the server environment variables.`);
    this.code = diagnostic.invalid.length > 0 ? "GOOGLE_OAUTH_CONFIGURATION_INVALID" : "GOOGLE_OAUTH_CONFIGURATION_MISSING";
    this.missing = diagnostic.missing;
    this.invalid = diagnostic.invalid;
  }
}

export class GoogleOAuthConnectionError extends Error {
  status = 401;
  constructor() {
    super("No Google account is connected. Connect Google before adding or publishing work instructions.");
  }
}

export class GoogleOAuthInvalidClientError extends Error {
  status = 400;
  constructor() {
    super("Google rejected the OAuth client. Verify GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI match the same OAuth web client in Google Cloud, then restart the app.");
  }
}

export class GoogleOAuthTokenPersistenceError extends Error {
  status = 500;
  code = "GOOGLE_OAUTH_TOKEN_SAVE_FAILED";
  constructor() {
    super("Google authentication succeeded, but the application could not save the connection. Try reconnecting Google.");
  }
}

const requiredOAuthVariables = ["GOOGLE_PROJECT_ID", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REDIRECT_URI"] as const;
const googleClientIdPattern = /^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/;
const googleClientSecretPattern = /^GOCSPX-[A-Za-z0-9_-]+$/;

export function isValidGoogleClientIdFormat(value: string | undefined) {
  return Boolean(value && googleClientIdPattern.test(value));
}

export function isValidGoogleClientSecretFormat(value: string | undefined) {
  return Boolean(value && googleClientSecretPattern.test(value));
}

export function getGoogleOAuthConfigurationDiagnostic() {
  const variableDiagnostics = requiredOAuthVariables.map((name) => envPresence(name));
  const missing = variableDiagnostics.filter((item) => item.status === "missing").map((item) => item.name);
  const invalid: string[] = [];
  invalid.push(...variableDiagnostics.filter((item) => item.status === "placeholder").map((item) => item.name));
  if (env.GOOGLE_CLIENT_ID && !isValidGoogleClientIdFormat(env.GOOGLE_CLIENT_ID)) {
    invalid.push("GOOGLE_CLIENT_ID");
  }
  if (env.GOOGLE_CLIENT_SECRET && !isValidGoogleClientSecretFormat(env.GOOGLE_CLIENT_SECRET)) {
    invalid.push("GOOGLE_CLIENT_SECRET");
  }
  try {
    new URL(env.GOOGLE_REDIRECT_URI);
  } catch {
    invalid.push("GOOGLE_REDIRECT_URI");
  }
  return {
    configured: missing.length === 0 && invalid.length === 0,
    missing,
    invalid: [...new Set(invalid)],
    variables: variableDiagnostics
  };
}

export function isGoogleOAuthConfigured() {
  return getGoogleOAuthConfigurationDiagnostic().configured;
}

export function assertGoogleOAuthConfigured() {
  const diagnostic = getGoogleOAuthConfigurationDiagnostic();
  if (!diagnostic.configured) throw new GoogleOAuthConfigurationError(diagnostic);
}

export function createOAuthClient() {
  assertGoogleOAuthConfigured();
  return new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.GOOGLE_REDIRECT_URI);
}

export function getGoogleOAuthDiagnostics() {
  let redirect: URL | null = null;
  try {
    redirect = env.GOOGLE_REDIRECT_URI ? new URL(env.GOOGLE_REDIRECT_URI) : null;
  } catch {
    redirect = null;
  }
  const config = getGoogleOAuthConfigurationDiagnostic();
  const parsedValueDiagnostics = config.variables.map((item) => ({
    name: item.name,
    length: item.length,
    blank: item.blank,
    placeholder: item.placeholder,
    validFormat:
      item.name === "GOOGLE_CLIENT_ID"
        ? isValidGoogleClientIdFormat(env.GOOGLE_CLIENT_ID)
        : item.name === "GOOGLE_CLIENT_SECRET"
          ? isValidGoogleClientSecretFormat(env.GOOGLE_CLIENT_SECRET)
          : item.status === "populated"
  }));
  return {
    missingVariables: config.missing,
    invalidVariables: config.invalid,
    variableSources: config.variables,
    parsedValueDiagnostics,
    environment: getEnvironmentLoadDiagnostics([
      "GOOGLE_PROJECT_ID",
      "GOOGLE_CLIENT_ID",
      "GOOGLE_CLIENT_SECRET",
      "GOOGLE_REDIRECT_URI",
      "VITE_GOOGLE_CLIENT_ID",
      "SESSION_SECRET",
      "OWNER_EMAIL"
    ]),
    projectIdPresent: Boolean(env.GOOGLE_PROJECT_ID),
    clientIdPresent: Boolean(env.GOOGLE_CLIENT_ID),
    clientSecretPresent: Boolean(env.GOOGLE_CLIENT_SECRET),
    redirectUriPresent: Boolean(env.GOOGLE_REDIRECT_URI),
    redirectUriMatchesLocalCallback: env.GOOGLE_REDIRECT_URI === "http://127.0.0.1:3000/api/auth/google/callback",
    redirectUriUsesPublicBase: Boolean(env.PUBLIC_BASE_URL && env.GOOGLE_REDIRECT_URI?.startsWith(env.PUBLIC_BASE_URL)),
    viteClientIdPresent: Boolean(env.VITE_GOOGLE_CLIENT_ID),
    viteClientIdMatchesServer: env.VITE_GOOGLE_CLIENT_ID ? env.VITE_GOOGLE_CLIENT_ID === env.GOOGLE_CLIENT_ID : null,
    viteApiBaseMatchesServer: env.VITE_API_BASE_URL ? env.VITE_API_BASE_URL === `${env.PUBLIC_BASE_URL}/api` : null,
    redirectHost: redirect?.host ?? null,
    redirectPath: redirect?.pathname ?? null
  };
}

function parseGrantedScopes(tokens?: Credentials | null) {
  const scopeValue = typeof tokens?.scope === "string" ? tokens.scope : "";
  return scopeValue.split(/\s+/).filter(Boolean);
}

export function getGoogleTokenDiagnostics(tokens?: Credentials | null) {
  const grantedScopes = parseGrantedScopes(tokens);
  return {
    grantedScopes,
    hasFullDriveScope: grantedScopes.includes("https://www.googleapis.com/auth/drive"),
    hasDriveReadonlyScope: grantedScopes.includes("https://www.googleapis.com/auth/drive.readonly"),
    hasUsableDriveReadScope:
      grantedScopes.includes("https://www.googleapis.com/auth/drive.readonly") ||
      grantedScopes.includes("https://www.googleapis.com/auth/drive"),
    accessTokenConfigured: Boolean(tokens?.access_token),
    refreshTokenConfigured: Boolean(tokens?.refresh_token)
  };
}

export async function getActiveGoogleTokenInfo(userId: string) {
  const saved = getSavedGoogleTokens(userId);
  if (!saved) throw new GoogleOAuthConnectionError();

  const client = createOAuthClient();
  client.setCredentials(saved.tokens);
  const accessToken = await client.getAccessToken();
  if (!accessToken.token) throw new GoogleOAuthConnectionError();

  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken.token)}`);
  const payload = (await response.json().catch(() => ({}))) as {
    scope?: string;
    email?: string;
    expires_in?: string;
    error?: string;
    error_description?: string;
  };
  const grantedScopes = typeof payload.scope === "string" ? payload.scope.split(/\s+/).filter(Boolean) : [];
  return {
    ok: response.ok,
    status: response.status,
    connectedEmail: saved.connectedEmail,
    tokenInfoEmail: payload.email ?? null,
    grantedScopes,
    hasDriveReadonlyScope: grantedScopes.includes("https://www.googleapis.com/auth/drive.readonly"),
    hasUsableDriveReadScope:
      grantedScopes.includes("https://www.googleapis.com/auth/drive.readonly") ||
      grantedScopes.includes("https://www.googleapis.com/auth/drive"),
    expiresInSeconds: payload.expires_in ? Number(payload.expires_in) : null,
    error: payload.error ?? null,
    errorDescription: payload.error_description ?? null
  };
}

export function getGoogleAuthUrl(state: string) {
  const client = createOAuthClient();
  return client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: [...GOOGLE_SCOPES],
    state
  });
}

export function saveGoogleTokens(userId: string, tokens: Credentials, connectedEmail?: string | null) {
  const now = new Date().toISOString();
  const db = getDb();
  const tx = db.transaction(() => {
    const existing = db
      .prepare("SELECT id, tokens_json as tokensJson, connected_email as connectedEmail, connected_at as connectedAt FROM google_oauth_tokens WHERE user_id = ? LIMIT 1")
      .get(userId) as { id: string; tokensJson: string; connectedEmail: string | null; connectedAt: string } | undefined;
    const previousTokens = existing ? JSON.parse(existing.tokensJson) as Credentials : {};
    const mergedTokens = mergeGoogleCredentials(previousTokens, tokens);
    if (existing) {
      db
        .prepare(
          `UPDATE google_oauth_tokens
           SET tokens_json = ?,
               connected_email = ?,
               updated_at = ?
           WHERE user_id = ?`
        )
        .run(JSON.stringify(mergedTokens), connectedEmail ?? existing.connectedEmail ?? null, now, userId);
      return;
    }
    try {
      db
        .prepare(
          `INSERT INTO google_oauth_tokens (id, user_id, tokens_json, connected_email, connected_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(crypto.randomUUID(), userId, JSON.stringify(mergedTokens), connectedEmail ?? null, now, now);
    } catch (error) {
      if (isSqliteUniqueConstraint(error)) {
        const current = db
          .prepare("SELECT tokens_json as tokensJson, connected_email as connectedEmail FROM google_oauth_tokens WHERE user_id = ? LIMIT 1")
          .get(userId) as { tokensJson: string; connectedEmail: string | null } | undefined;
        const currentTokens = current ? JSON.parse(current.tokensJson) as Credentials : {};
        db
          .prepare(
            `UPDATE google_oauth_tokens
             SET tokens_json = ?,
                 connected_email = ?,
                 updated_at = ?
             WHERE user_id = ?`
          )
          .run(JSON.stringify(mergeGoogleCredentials(currentTokens, tokens)), connectedEmail ?? current?.connectedEmail ?? null, now, userId);
        return;
      }
      throw error;
    }
  });
  try {
    tx();
  } catch (error) {
    if (env.NODE_ENV === "development") {
      console.warn("Google OAuth token save failed", {
        code: (error as { code?: string })?.code ?? null,
        message: isSqliteUniqueConstraint(error) ? "unique constraint" : "token persistence failed"
      });
    }
    throw new GoogleOAuthTokenPersistenceError();
  }
}

export function getSavedGoogleTokens(userId?: string | null): { tokens: Credentials; connectedEmail: string | null; connectedAt: string; updatedAt: string } | null {
  if (!userId) return null;
  const row = getDb()
    .prepare("SELECT tokens_json as tokensJson, connected_email as connectedEmail, connected_at as connectedAt, updated_at as updatedAt FROM google_oauth_tokens WHERE user_id = ? LIMIT 1")
    .get(userId) as { tokensJson: string; connectedEmail: string | null; connectedAt: string; updatedAt: string } | undefined;
  if (!row) return null;
  return { tokens: JSON.parse(row.tokensJson) as Credentials, connectedEmail: row.connectedEmail, connectedAt: row.connectedAt, updatedAt: row.updatedAt };
}

export async function clearGoogleTokens(userId: string) {
  const saved = getSavedGoogleTokens(userId);
  if (saved?.tokens.access_token) {
    try {
      await createOAuthClient().revokeToken(saved.tokens.access_token);
    } catch (error) {
      if (env.NODE_ENV === "development") {
        console.warn("Google token revoke failed during disconnect", {
          status: (error as { code?: number; status?: number })?.code ?? (error as { status?: number })?.status ?? null,
          reason: redactSensitiveText(error)
        });
      }
    }
  }
  getDb().prepare("DELETE FROM google_oauth_tokens WHERE user_id = ?").run(userId);
}

export function getGoogleAuthStatus(userId?: string | null) {
  const saved = getSavedGoogleTokens(userId);
  const tokenDiagnostics = getGoogleTokenDiagnostics(saved?.tokens ?? null);
  return {
    configured: isGoogleOAuthConfigured(),
    connected: Boolean(saved),
    connectedEmail: saved?.connectedEmail ?? null,
    connectedAt: saved?.connectedAt ?? null,
    configurationError: isGoogleOAuthConfigured() ? null : "Google OAuth is not configured. Check the server environment variables.",
    diagnostics: {
      ...getGoogleOAuthDiagnostics(),
      ...tokenDiagnostics
    }
  };
}

function mergeGoogleCredentials(previous: Credentials, next: Credentials): Credentials {
  const merged: Credentials = { ...previous, ...next };
  if (!next.refresh_token && previous.refresh_token) merged.refresh_token = previous.refresh_token;
  return Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined && value !== "")) as Credentials;
}

function isSqliteUniqueConstraint(error: unknown) {
  const typed = error as { code?: string; message?: string };
  return typed.code === "SQLITE_CONSTRAINT_UNIQUE" || Boolean(typed.message?.includes("UNIQUE constraint failed: google_oauth_tokens"));
}

export function getAuthorizedOAuthClient(userId: string) {
  const client = createOAuthClient();
  const saved = getSavedGoogleTokens(userId);
  if (!saved) throw new GoogleOAuthConnectionError();
  client.setCredentials(saved.tokens);
  client.on("tokens", (tokens) => {
    saveGoogleTokens(userId, { ...saved.tokens, ...tokens }, saved.connectedEmail);
  });
  return client;
}

export async function exchangeGoogleCode(code: string) {
  const client = createOAuthClient();
  let tokens: Credentials;
  try {
    const result = await client.getToken({
      code,
      redirect_uri: env.GOOGLE_REDIRECT_URI
    });
    tokens = result.tokens;
  } catch (error) {
    if ((error as { message?: string })?.message?.includes("invalid_client")) {
      throw new GoogleOAuthInvalidClientError();
    }
    throw error;
  }
  client.setCredentials(tokens);
  let email: string | null = null;
  let subject: string | null = null;
  let displayName: string | null = null;
  try {
    const oauth2 = google.oauth2({ version: "v2", auth: client });
    const profile = await oauth2.userinfo.get();
    email = profile.data.email ?? null;
    subject = profile.data.id ?? null;
    displayName = profile.data.name ?? profile.data.email ?? null;
  } catch {
    email = null;
  }
  return { configured: isGoogleOAuthConfigured(), connected: false, connectedEmail: email, connectedAt: null, configurationError: null, diagnostics: getGoogleOAuthDiagnostics(), tokens, profile: { email, subject, displayName } };
}
