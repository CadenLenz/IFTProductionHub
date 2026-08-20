import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-auth-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "auth.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_PROJECT_ID = "project";
const fakeGoogleClientId = `${"123456789012"}-${"authabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const fakeGoogleClientSecret = ["GOC", "SPX-", "authSecret_123-ABCdef"].join("");
process.env.GOOGLE_CLIENT_ID = fakeGoogleClientId;
process.env.GOOGLE_CLIENT_SECRET = fakeGoogleClientSecret;
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";
process.env.OWNER_EMAIL = "owner.admin@example.com";

const ownerEmail = "owner.admin@example.com";

const { createApp } = await import("../app.js");
const { UserRepository } = await import("../db/repository.js");
const { getDb } = await import("../db/database.js");
const { establishSession, hashPin } = await import("../services/authService.js");
const { clearGoogleTokens, getGoogleAuthStatus, getSavedGoogleTokens, saveGoogleTokens } = await import("../services/googleOAuth.js");

const app = createApp();
const adminHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "administrator" };
const engineerHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "engineer" };
const technicianHeaders = { "Content-Type": "application/json", "x-mwi-test-role": "technician" };

async function request(pathname: string, init?: RequestInit, cookie?: string) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}), ...(init?.headers ?? {}) },
    });
    const text = await response.text();
    return {
      response,
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? cookie,
      body: text ? JSON.parse(text) : undefined
    };
  } finally {
    server.close();
  }
}

test("an unapproved Google account cannot bootstrap itself as administrator", () => {
  const users = new UserRepository();
  const admin = users.authenticateGoogleUser({
    displayName: "Initial Admin",
    email: "admin@example.com",
    googleSubjectId: "google-admin-subject"
  });
  assert.equal(admin, null);
  assert.equal(users.bootstrapCompleted(), false);

  const later = users.authenticateGoogleUser({
    displayName: "Later Engineer",
    email: "later@example.com",
    googleSubjectId: "google-later-subject"
  });
  assert.equal(later, null);
});

test("verified owner Google login always resolves as active owner administrator", () => {
  const users = new UserRepository();
  const owner = users.authenticateGoogleUser({
    displayName: "Company Owner",
    email: " Owner.Admin@Example.com ",
    googleSubjectId: "owner-google-subject"
  });
  assert.equal(owner?.email, ownerEmail);
  assert.equal(owner?.normalizedEmail, ownerEmail);
  assert.equal(owner?.role, "administrator");
  assert.equal(owner?.active, true);
  assert.equal(owner?.owner, true);
  assert.equal(owner?.accountType, "google_oauth");
});

test("owner Google session replaces a previous technician session identity", async () => {
  const users = new UserRepository();
  const technician = users.createTechnician({ displayName: "Temporary Tech Session", pinHash: await hashPin("123456"), mustChangePin: false });
  const owner = users.authenticateGoogleUser({
    displayName: "Company Owner",
    email: ownerEmail,
    googleSubjectId: "owner-session-replace-subject"
  })!;
  const req = {
    session: {
      userId: technician.id,
      role: "technician",
      authMethod: "technician_pin",
      mustChangePin: false,
      regenerate(callback: (error?: Error) => void) {
        for (const key of Object.keys(this)) {
          if (key !== "regenerate") delete (this as Record<string, unknown>)[key];
        }
        callback();
      }
    }
  };
  await establishSession(req as never, owner);
  assert.equal(req.session.userId, owner.id);
  assert.equal(req.session.role, "administrator");
  assert.equal(req.session.authMethod, "google_oauth");
  assert.equal(typeof (req.session as { csrfToken?: string }).csrfToken, "string");
  assert.equal(typeof (req.session as { createdAt?: number }).createdAt, "number");
  assert.equal(users.getUser(owner.id)?.owner, true);
});

test("startup owner repair restores accidental demotion and disablement", () => {
  const users = new UserRepository();
  const owner = users.findByNormalizedEmail(ownerEmail)!;
  getDb().prepare("UPDATE users SET role = 'engineer', active = 0, owner = 0 WHERE id = ?").run(owner.id);
  const repaired = users.repairOwnerAdministrator({ displayName: "Company Owner", email: ownerEmail, googleSubjectId: "owner-google-subject" })!;
  assert.equal(repaired.role, "administrator");
  assert.equal(repaired.active, true);
  assert.equal(repaired.owner, true);
});

test("duplicate owner subject and email records merge into canonical owner", () => {
  const users = new UserRepository();
  const subjectRecord = users.createGoogleAccount({ displayName: "Owner Subject", email: "owner-subject@example.com", googleSubjectId: "owner-merge-subject", role: "engineer" });
  const emailRecord = users.findByNormalizedEmail(ownerEmail)!;
  const resolved = users.authenticateGoogleUser({
    displayName: "Company Owner",
    email: ownerEmail,
    googleSubjectId: "owner-merge-subject"
  })!;
  assert.equal(resolved.owner, true);
  assert.equal(resolved.role, "administrator");
  assert.equal(new UserRepository().findByGoogleSubject("owner-merge-subject")?.id, resolved.id);
  assert.equal(new UserRepository().findByNormalizedEmail(ownerEmail)?.id, resolved.id);
  const duplicateId = [subjectRecord.id, emailRecord.id].find((id) => id !== resolved.id)!;
  assert.equal(new UserRepository().getUser(duplicateId)?.active, false);
});

test("stale completed bootstrap self-heals when zero active administrators exist", () => {
  const users = new UserRepository();
  for (const user of users.listUsers()) {
    if (user.role === "administrator") {
      getDb().prepare("UPDATE users SET role = 'engineer', active = 0, owner = CASE WHEN normalized_email = ? THEN 1 ELSE owner END WHERE id = ?").run(ownerEmail, user.id);
    }
  }
  users.closeBootstrap("stale_test_flag");
  const repaired = users.authenticateGoogleUser({
    displayName: "Existing Engineer",
    email: "engineer-self-heal@example.com",
    googleSubjectId: "self-heal-subject"
  });
  const owner = users.findByNormalizedEmail(ownerEmail);
  assert.equal(repaired, null);
  assert.equal(owner?.role, "administrator");
  assert.equal(owner?.active, true);
  assert.equal(owner?.owner, true);
});

test("duplicate Google subject and email records merge into one identity", () => {
  const users = new UserRepository();
  const subjectRecord = users.createGoogleAccount({ displayName: "Subject", email: "subject@example.com", googleSubjectId: "duplicate-subject", role: "engineer", active: false });
  const emailRecord = users.createGoogleAccount({ displayName: "Email", email: "duplicate@example.com", role: "engineer" });
  const resolved = users.authenticateGoogleUser({
    displayName: "Merged User",
    email: "duplicate@example.com",
    googleSubjectId: "duplicate-subject"
  });
  assert.ok(resolved);
  assert.equal(new UserRepository().findByGoogleSubject("duplicate-subject")?.id, resolved!.id);
  assert.equal(new UserRepository().findByNormalizedEmail("duplicate@example.com")?.id, resolved!.id);
  const disabled = [subjectRecord.id, emailRecord.id].filter((id) => id !== resolved!.id).map((id) => users.getUser(id)!);
  assert.equal(disabled[0].active, false);
});

test("/auth/me returns the authoritative administrator role from the database", async () => {
  const users = new UserRepository();
  const admin = users.listUsers().find((user) => user.role === "administrator" && user.active) ?? users.authenticateGoogleUser({
    displayName: "Me Admin",
    email: "me-admin@example.com",
    googleSubjectId: "me-admin-subject"
  })!;

  const result = await request("/api/auth/me", { headers: { "x-mwi-test-user-id": admin.id } });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.id, admin.id);
  assert.equal(result.body.data.role, "administrator");
});

test("/auth/me returns unauthenticated without a valid browser session", async () => {
  const result = await request("/api/auth/me");
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data, { authenticated: false });
});

test("stored Google OAuth tokens do not authenticate a new browser", async () => {
  getDb()
    .prepare(
      `INSERT INTO google_oauth_tokens (id, tokens_json, connected_email, connected_at, updated_at)
       VALUES ('default', ?, 'connected@example.com', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET tokens_json = excluded.tokens_json, connected_email = excluded.connected_email, updated_at = excluded.updated_at`
    )
    .run(JSON.stringify({ access_token: "fake-access-token", refresh_token: "fake-refresh-token", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }));
  const result = await request("/api/auth/me");
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data, { authenticated: false });

  const health = await request("/api/health");
  assert.equal(health.response.status, 200);
  assert.equal(health.body.googleAuth.connected, false);
  assert.equal(health.body.provider, "google");
  assert.equal(health.body.googleConfigured, true);
  assert.deepEqual(health.body.checks, { database: true, fileStorage: true });
  assert.equal(health.body.configurationError, null);

  const googleStatus = await request("/api/auth/google/status");
  assert.equal(googleStatus.response.status, 200);
  assert.equal(googleStatus.body.data.connected, false);
  assert.equal(googleStatus.body.data.connectedEmail, null);
});

test("unauthenticated Google status hides connected account email", async () => {
  getDb()
    .prepare(
      `INSERT INTO google_oauth_tokens (id, tokens_json, connected_email, connected_at, updated_at)
       VALUES ('default', ?, 'connected@example.com', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET tokens_json = excluded.tokens_json, connected_email = excluded.connected_email, updated_at = excluded.updated_at`
    )
    .run(JSON.stringify({ access_token: "fake-access-token", refresh_token: "fake-refresh-token", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }));
  const googleStatus = await request("/api/auth/google/status");
  assert.equal(googleStatus.response.status, 200);
  assert.equal(googleStatus.body.data.connected, false);
  assert.equal(googleStatus.body.data.connectedEmail, null);
});

test("Google OAuth connection status is stored per engineer user", () => {
  const users = new UserRepository();
  const first = users.createGoogleAccount({ displayName: "First Engineer", email: "first-google@example.com", role: "engineer", googleSubjectId: "first-google-subject" });
  const second = users.createGoogleAccount({ displayName: "Second Engineer", email: "second-google@example.com", role: "engineer", googleSubjectId: "second-google-subject" });
  saveGoogleTokens(first.id, { access_token: "first-token", refresh_token: "first-refresh", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }, first.email);
  saveGoogleTokens(second.id, { access_token: "second-token", refresh_token: "second-refresh", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }, second.email);

  assert.equal(getGoogleAuthStatus().connected, false);
  assert.equal(getGoogleAuthStatus(first.id).connectedEmail, "first-google@example.com");
  assert.equal(getGoogleAuthStatus(second.id).connectedEmail, "second-google@example.com");

  getDb().prepare("DELETE FROM google_oauth_tokens WHERE user_id = ?").run(first.id);
  assert.equal(getGoogleAuthStatus(first.id).connected, false);
  assert.equal(getGoogleAuthStatus(second.id).connected, true);
});

test("Google OAuth token saves upsert by user and preserve refresh tokens on reconnect", () => {
  const users = new UserRepository();
  const engineer = users.createGoogleAccount({ displayName: "Reconnect Engineer", email: "reconnect@example.com", role: "engineer", googleSubjectId: "reconnect-subject" });
  saveGoogleTokens(engineer.id, { access_token: "access-one", refresh_token: "refresh-one", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }, engineer.email);
  const firstRow = getDb().prepare("SELECT id, connected_at as connectedAt FROM google_oauth_tokens WHERE user_id = ?").get(engineer.id) as { id: string; connectedAt: string };

  saveGoogleTokens(engineer.id, { access_token: "access-two", scope: "openid email profile https://www.googleapis.com/auth/drive.readonly" }, "updated-reconnect@example.com");
  const secondRow = getDb().prepare("SELECT id, connected_at as connectedAt, tokens_json as tokensJson, connected_email as connectedEmail FROM google_oauth_tokens WHERE user_id = ?").get(engineer.id) as { id: string; connectedAt: string; tokensJson: string; connectedEmail: string };
  const tokens = JSON.parse(secondRow.tokensJson) as { access_token?: string; refresh_token?: string };

  assert.equal(secondRow.id, firstRow.id);
  assert.equal(secondRow.connectedAt, firstRow.connectedAt);
  assert.equal(secondRow.connectedEmail, "updated-reconnect@example.com");
  assert.equal(tokens.access_token, "access-two");
  assert.equal(tokens.refresh_token, "refresh-one");
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM google_oauth_tokens WHERE user_id = ?").get(engineer.id) as { count: number }).count, 1);
});

test("Google OAuth token save handles preexisting user unique rows without raw constraint errors", () => {
  const users = new UserRepository();
  const engineer = users.createGoogleAccount({ displayName: "Conflict Engineer", email: "conflict@example.com", role: "engineer", googleSubjectId: "conflict-subject" });
  getDb()
    .prepare(
      `INSERT INTO google_oauth_tokens (id, user_id, tokens_json, connected_email, connected_at, updated_at)
       VALUES ('older-row-id', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(engineer.id, JSON.stringify({ access_token: "old", refresh_token: "old-refresh" }), engineer.email);

  assert.doesNotThrow(() => saveGoogleTokens(engineer.id, { access_token: "new-access" }, engineer.email));
  const row = getDb().prepare("SELECT id, tokens_json as tokensJson FROM google_oauth_tokens WHERE user_id = ?").get(engineer.id) as { id: string; tokensJson: string };
  const tokens = JSON.parse(row.tokensJson) as { access_token?: string; refresh_token?: string };
  assert.equal(row.id, "older-row-id");
  assert.equal(tokens.access_token, "new-access");
  assert.equal(tokens.refresh_token, "old-refresh");
});

test("Google OAuth token rows remain independent across users and same-user concurrent saves", async () => {
  const users = new UserRepository();
  const first = users.createGoogleAccount({ displayName: "Concurrent One", email: "concurrent-one@example.com", role: "engineer", googleSubjectId: "concurrent-one-subject" });
  const second = users.createGoogleAccount({ displayName: "Concurrent Two", email: "concurrent-two@example.com", role: "engineer", googleSubjectId: "concurrent-two-subject" });
  await Promise.all([
    Promise.resolve().then(() => saveGoogleTokens(first.id, { access_token: "first-1", refresh_token: "first-refresh" }, first.email)),
    Promise.resolve().then(() => saveGoogleTokens(first.id, { access_token: "first-2" }, first.email)),
    Promise.resolve().then(() => saveGoogleTokens(second.id, { access_token: "second-1", refresh_token: "second-refresh" }, second.email))
  ]);

  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM google_oauth_tokens WHERE user_id = ?").get(first.id) as { count: number }).count, 1);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM google_oauth_tokens WHERE user_id = ?").get(second.id) as { count: number }).count, 1);
  assert.equal(getSavedGoogleTokens(first.id)?.tokens.refresh_token, "first-refresh");
  assert.equal(getSavedGoogleTokens(second.id)?.tokens.refresh_token, "second-refresh");
  assert.notEqual(getSavedGoogleTokens(first.id)?.connectedEmail, getSavedGoogleTokens(second.id)?.connectedEmail);
});

test("Google OAuth disconnect and lookup are scoped to the authenticated user", async () => {
  const users = new UserRepository();
  const first = users.createGoogleAccount({ displayName: "Disconnect One", email: "disconnect-one@example.com", role: "engineer", googleSubjectId: "disconnect-one-subject" });
  const second = users.createGoogleAccount({ displayName: "Disconnect Two", email: "disconnect-two@example.com", role: "engineer", googleSubjectId: "disconnect-two-subject" });
  saveGoogleTokens(first.id, { refresh_token: "disconnect-one-refresh" }, first.email);
  saveGoogleTokens(second.id, { refresh_token: "disconnect-two-refresh" }, second.email);

  await clearGoogleTokens(first.id);
  assert.equal(getSavedGoogleTokens(first.id), null);
  assert.equal(getSavedGoogleTokens(second.id)?.tokens.refresh_token, "disconnect-two-refresh");
  assert.equal(getSavedGoogleTokens("00000000-0000-4000-8000-000000000000"), null);
});

test("legacy global Google OAuth row is ignored by user-scoped lookup", () => {
  getDb()
    .prepare(
      `INSERT INTO google_oauth_tokens (id, user_id, tokens_json, connected_email, connected_at, updated_at)
       VALUES ('default', NULL, ?, 'legacy-global@example.com', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET user_id = NULL, tokens_json = excluded.tokens_json, connected_email = excluded.connected_email, updated_at = excluded.updated_at`
    )
    .run(JSON.stringify({ access_token: "legacy-access", refresh_token: "legacy-refresh" }));
  assert.equal(getSavedGoogleTokens("default"), null);
  assert.equal(getGoogleAuthStatus("default").connected, false);
});

test("/auth/google/url returns an authorization URL when OAuth server variables are configured", async () => {
  const result = await request("/api/auth/google/url");
  assert.equal(result.response.status, 200);
  assert.match(result.body.data.url, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/);
  const authUrl = new URL(result.body.data.url);
  assert.equal(authUrl.searchParams.get("client_id"), fakeGoogleClientId);
  assert.match(authUrl.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]+$/);
  assert.notEqual(authUrl.searchParams.get("client_id"), "your-oauth-client-id.apps.googleusercontent.com");
  assert.equal(result.body.data.url.includes(fakeGoogleClientSecret), false);
});

test("/auth/google/url ignores caller supplied OAuth state", async () => {
  const result = await request("/api/auth/google/url?state=caller-controlled");
  assert.equal(result.response.status, 200);
  const authUrl = new URL(result.body.data.url);
  assert.notEqual(authUrl.searchParams.get("state"), "caller-controlled");
  assert.match(authUrl.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]+$/);
});

test("/auth/google/callback rejects missing and mismatched OAuth state before token exchange", async () => {
  const started = await request("/api/auth/google/url");
  assert.equal(started.response.status, 200);
  assert.ok(started.cookie);

  const missing = await request("/api/auth/google/callback?code=fake-code", {}, started.cookie);
  assert.equal(missing.response.status, 400);
  assert.equal(missing.body.code, "GOOGLE_OAUTH_STATE_MISSING");

  const restarted = await request("/api/auth/google/url", {}, started.cookie);
  const mismatched = await request("/api/auth/google/callback?code=fake-code&state=wrong-state", {}, restarted.cookie);
  assert.equal(mismatched.response.status, 400);
  assert.equal(mismatched.body.code, "GOOGLE_OAUTH_STATE_MISMATCH");
});

test("unknown API routes return JSON 404", async () => {
  const result = await request("/api/unknown-route");
  assert.equal(result.response.status, 404);
  assert.match(result.response.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(result.body.error, "API endpoint not found.");
});

test("/auth/me repairs and returns owner administrator role", async () => {
  const users = new UserRepository();
  const owner = users.findByNormalizedEmail(ownerEmail)!;
  getDb().prepare("UPDATE users SET role = 'engineer', active = 0, owner = 1 WHERE id = ?").run(owner.id);
  const result = await request("/api/auth/me", { headers: { "x-mwi-test-user-id": owner.id } });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.role, "administrator");
  assert.equal(result.body.data.active, true);
  assert.equal(result.body.data.owner, true);
});

test("administrator creates an email-backed technician without a PIN", async () => {
  const created = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Alex Tech", email: "alex.tech@example.com", disambiguationLabel: "Line 1" })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.email, "alex.tech@example.com");
  assert.equal(created.body.data.accountType, "google_oauth");
  assert.equal(created.body.data.mustChangePin, false);

  const list = await request("/api/users", { headers: adminHeaders });
  assert.equal(list.response.status, 200);
  assert.equal(JSON.stringify(list.body).includes("alex.tech@example.com"), true);
});

test("protected owner email can also have a separate technician account", async () => {
  const users = new UserRepository();
  const owner = users.repairOwnerAdministrator({ displayName: "Company Owner", email: ownerEmail, googleSubjectId: "owner-multi-role-subject" })!;
  const created = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Owner Technician", email: ownerEmail, role: "technician" })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.role, "technician");
  assert.equal(created.body.data.owner, false);
  assert.notEqual(created.body.data.id, owner.id);
  assert.equal(users.findByNormalizedEmailAndRole(ownerEmail, "administrator")?.id, owner.id);
  assert.equal(users.findByNormalizedEmailAndRole(ownerEmail, "technician")?.id, created.body.data.id);

  const me = await request("/api/auth/me", { headers: { "x-mwi-test-user-id": created.body.data.id } });
  assert.equal(me.response.status, 200);
  assert.equal(me.body.data.id, created.body.data.id);
  assert.equal(me.body.data.role, "technician");
  assert.equal(me.body.data.owner, false);
});

test("display name is required on creation and remains editable independently of email", async () => {
  const rejected = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "   ", email: "empty-name@example.com" })
  });
  assert.equal(rejected.response.status, 400);

  const created = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Original Name", email: "editable-name@example.com" })
  });
  assert.equal(created.response.status, 201);

  const updated = await request(`/api/users/${created.body.data.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Updated Human Name", email: "editable-name@example.com" })
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.data.displayName, "Updated Human Name");
  assert.equal(updated.body.data.email, "editable-name@example.com");
});

test("new users require email uniqueness per role while allowing one account of each role", async () => {
  const missing = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Missing Email" })
  });
  assert.equal(missing.response.status, 400);

  const created = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Normalized Email", email: "normalized.email@example.com" })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.email, "normalized.email@example.com");

  const duplicate = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Duplicate Email", email: "  NORMALIZED.EMAIL@EXAMPLE.COM " })
  });
  assert.equal(duplicate.response.status, 409);
  assert.equal(duplicate.body.code, "USER_EMAIL_ROLE_CONFLICT");

  const qc = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Normalized Email QC", email: "  NORMALIZED.EMAIL@EXAMPLE.COM ", role: "qc" })
  });
  assert.equal(qc.response.status, 201);
  assert.equal(qc.body.data.role, "qc");

  const engineer = await request("/api/users/engineers", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Normalized Email Engineer", email: "normalized.email@example.com" })
  });
  assert.equal(engineer.response.status, 201);
  assert.equal(engineer.body.data.role, "engineer");
  assert.deepEqual(new UserRepository().findAllByNormalizedEmail("normalized.email@example.com").map((user) => user.role), ["engineer", "qc", "technician"]);

  const legacy = new UserRepository().createTechnician({ displayName: "Legacy Email User", pinHash: await hashPin("2468"), mustChangePin: false });
  const duplicateEdit = await request(`/api/users/${legacy.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: legacy.displayName, email: " NORMALIZED.EMAIL@EXAMPLE.COM " })
  });
  assert.equal(duplicateEdit.response.status, 409);

  const updated = await request(`/api/users/${legacy.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: legacy.displayName, email: " Legacy.User@Example.com " })
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.data.email, "legacy.user@example.com");
});

test("engineer manages users with the consolidated engineering permissions", async () => {
  const created = await request("/api/users/technicians", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ displayName: "Engineer Created Tech", email: "engineer-created-tech@example.com" })
  });
  assert.equal(created.response.status, 201);

  const engineer = await request("/api/users/engineers", {
    method: "POST",
    headers: engineerHeaders,
    body: JSON.stringify({ displayName: "Engineer Created", email: "engineer-created@example.com" })
  });
  assert.equal(engineer.response.status, 201);

  const list = await request("/api/users", { headers: engineerHeaders });
  assert.equal(list.response.status, 200);
});

test("technician cannot access management APIs", async () => {
  const denied = await request("/api/users", { headers: technicianHeaders });
  assert.equal(denied.response.status, 403);
});

test("Google Sheets job-status API has been removed", async () => {
  const removed = await request("/api/job-status", { headers: technicianHeaders });
  assert.equal(removed.response.status, 404);
});

test("engineering managers create email-backed engineer, QC, and production manager accounts", async () => {
  const engineer = await request("/api/users/engineers", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Pending Engineer", email: "pending-engineer@example.com" })
  });
  assert.equal(engineer.response.status, 201);
  assert.equal(engineer.body.data.role, "engineer");
  assert.equal(new UserRepository().authenticateGoogleUser({
    displayName: "Pending Engineer",
    email: "pending-engineer@example.com",
    googleSubjectId: "pending-engineer-subject"
  })?.role, "engineer");

  const qc = await request("/api/users/technicians", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Pending QC", email: "pending-qc@example.com", role: "qc" })
  });
  assert.equal(qc.response.status, 201);
  assert.equal(qc.body.data.role, "qc");
  assert.equal(qc.body.data.accountType, "google_oauth");
  assert.equal(qc.body.data.mustChangePin, false);

  const productionManager = await request("/api/users/production-managers", {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ displayName: "Pending Production Manager", email: "pending-production-manager@example.com" })
  });
  assert.equal(productionManager.response.status, 201);
  assert.equal(productionManager.body.data.role, "production_manager");
  assert.equal(new UserRepository().authenticateGoogleUser({
    displayName: "Pending Production Manager",
    email: "pending-production-manager@example.com",
    googleSubjectId: "pending-production-manager-subject"
  })?.role, "production_manager");
});

test("owner account is protected from API disabling and demotion", async () => {
  const owner = new UserRepository().findByNormalizedEmail(ownerEmail)!;
  const disabled = await request(`/api/users/${owner.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ active: false })
  });
  assert.equal(disabled.response.status, 409);
  assert.equal(disabled.body.code, "OWNER_ACCOUNT_PROTECTED");

  const demoted = await request(`/api/users/${owner.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ role: "engineer" })
  });
  assert.equal(demoted.response.status, 409);
  assert.equal(demoted.body.code, "OWNER_ACCOUNT_PROTECTED");
});

test("legacy six-digit technician login requires immediate four-digit PIN change", async () => {
  const pin = "123456";
  const user = new UserRepository().createTechnician({ displayName: "Casey Tech", pinHash: await hashPin(pin), mustChangePin: false });
  const login = await request("/api/auth/technician/login", {
    method: "POST",
    body: JSON.stringify({ userId: user.id, pin, returnTo: "/instructions/ASM-1" })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.data.mustChangePin, true);
  assert.equal(new UserRepository().getUser(user.id)?.mustChangePin, true);
  assert.ok(login.cookie);

  const blocked = await request("/api/technician/resolve?assemblyNumber=ASM-1", {}, login.cookie);
  assert.equal(blocked.response.status, 403);
  assert.equal(blocked.body.code, "PIN_CHANGE_REQUIRED");

  const changed = await request("/api/auth/technician/change-pin", {
    method: "POST",
    headers: { "x-csrf-token": login.body.data.csrfToken },
    body: JSON.stringify({ currentPin: pin, newPin: "6543", confirmPin: "6543" })
  }, login.cookie);
  assert.equal(changed.response.status, 200);
  assert.equal(changed.body.data.returnTo, "/instructions/ASM-1");
});

test("four-digit technician PIN login supports leading zeros", async () => {
  const user = new UserRepository().createTechnician({ displayName: "Leading Zero Tech", pinHash: await hashPin("0047"), mustChangePin: false });
  const login = await request("/api/auth/technician/login", {
    method: "POST",
    body: JSON.stringify({ userId: user.id, pin: "0047", returnTo: "/" })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.data.mustChangePin, false);
});

test("legacy QC PIN login remains separate while email-backed QC identity is supported", async () => {
  const users = new UserRepository();
  const qc = users.createTechnician({ displayName: "QC Pin Reviewer", pinHash: await hashPin("9090"), mustChangePin: false, role: "qc" });
  const technician = users.createTechnician({ displayName: "Floor Pin User", pinHash: await hashPin("9090"), mustChangePin: false });
  const googleQc = users.createGoogleAccount({ displayName: "Google QC", email: "google-qc@example.com", googleSubjectId: "google-qc-subject", role: "qc" });

  const qcUsers = await request("/api/auth/qc-users");
  assert.equal(qcUsers.response.status, 200);
  assert.equal(qcUsers.body.data.some((user: { id: string }) => user.id === qc.id), true);
  assert.equal(qcUsers.body.data.some((user: { id: string }) => user.id === technician.id), false);

  const login = await request("/api/auth/qc/login", {
    method: "POST",
    body: JSON.stringify({ userId: qc.id, pin: "9090", returnTo: "/qc" })
  });
  assert.equal(login.response.status, 200);
  assert.equal(login.body.data.user.role, "qc");

  assert.equal(users.authenticateGoogleUser({
    displayName: "Google QC",
    email: googleQc.email!,
    googleSubjectId: googleQc.googleSubjectId!
  })?.id, googleQc.id);
});

test("invalid technician PIN lengths and nonnumeric values are rejected", async () => {
  const user = new UserRepository().createTechnician({ displayName: "Invalid Pin Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  for (const pin of ["123", "12345", "12a4"]) {
    const result = await request("/api/auth/technician/login", {
      method: "POST",
      body: JSON.stringify({ userId: user.id, pin })
    });
    assert.equal(result.response.status, 400);
  }
});

test("PIN reset returns a four-digit temporary PIN and requires change", async () => {
  const users = new UserRepository();
  const technician = users.createTechnician({ displayName: "Reset Four Digit Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reset = await request(`/api/users/${technician.id}/reset-pin`, {
    method: "POST",
    headers: adminHeaders
  });
  assert.equal(reset.response.status, 200);
  assert.match(reset.body.data.temporaryPin, /^\d{4}$/);
  assert.equal(reset.body.data.user.mustChangePin, true);
});

test("invalid PIN attempts temporarily lock technician account", async () => {
  const user = new UserRepository().createTechnician({ displayName: "Jordan Tech", pinHash: await hashPin("1111"), mustChangePin: false });
  for (let index = 0; index < 5; index += 1) {
    const result = await request("/api/auth/technician/login", {
      method: "POST",
      body: JSON.stringify({ userId: user.id, pin: "2222" })
    });
    assert.equal(result.response.status, 401);
    assert.equal(result.body.error, "Invalid name or PIN.");
  }
  const locked = new UserRepository().getUser(user.id)!;
  assert.ok(locked.lockedUntil);
});

test("final active administrator cannot be disabled or demoted", async () => {
  const users = new UserRepository();
  const admin = users.listUsers().find((user) => user.role === "administrator") ?? users.createGoogleAccount({
    displayName: "Final Admin",
    email: "final-admin@example.com",
    googleSubjectId: "final-admin-subject",
    role: "administrator"
  });
  for (const user of users.listUsers()) {
    if (user.id === admin.id) {
      users.updateUser(user.id, { role: "administrator", active: true });
    } else if (user.role === "administrator" && user.active) {
      users.updateUser(user.id, { active: false });
    }
  }
  const disabled = await request(`/api/users/${admin.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ active: false })
  });
  assert.equal(disabled.response.status, 409);

  const demoted = await request(`/api/users/${admin.id}`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ role: "engineer" })
  });
  assert.equal(demoted.response.status, 409);
});

test("administrators permanently delete non-owner accounts and owned auth data", async () => {
  const users = new UserRepository();
  const technician = users.createTechnician({
    displayName: "Old Technician",
    disambiguationLabel: null,
    pinHash: await hashPin("1234"),
    mustChangePin: true
  });
  saveGoogleTokens(technician.id, { access_token: "deleted-user-token", refresh_token: "deleted-user-refresh" }, null);
  getDb()
    .prepare("INSERT INTO app_sessions (sid, session_json, expires_at) VALUES ('delete-user-session', ?, ?)")
    .run(JSON.stringify({ cookie: {}, userId: technician.id }), Date.now() + 60_000);

  const deleted = await request(`/api/users/${technician.id}`, {
    method: "DELETE",
    headers: adminHeaders
  });
  assert.equal(deleted.response.status, 204);
  assert.equal(users.getUser(technician.id), undefined);
  assert.equal(getSavedGoogleTokens(technician.id), null);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM app_sessions WHERE session_json LIKE ?").get(`%${technician.id}%`) as { count: number }).count, 0);
  const login = await request("/api/auth/technician/login", {
    method: "POST",
    body: JSON.stringify({ userId: technician.id, pin: "1234" })
  });
  assert.equal(login.response.status, 401);
});

test("administrators delete accounts referenced by production, QC, and acknowledgement records", async () => {
  const users = new UserRepository();
  const target = users.createTechnician({
    displayName: "Referenced Technician",
    disambiguationLabel: null,
    pinHash: await hashPin("2345"),
    mustChangePin: false
  });
  const db = getDb();
  const suffix = crypto.randomUUID();
  const instructionId = `delete-ref-instruction-${suffix}`;
  const qcDocumentId = `delete-ref-qc-document-${suffix}`;
  const productionJobId = `delete-ref-job-${suffix}`;
  const productionMessageId = `delete-ref-message-${suffix}`;
  const originalArtifactId = `delete-ref-original-artifact-${suffix}`;
  const signedArtifactId = `delete-ref-signed-artifact-${suffix}`;
  const acknowledgementDocumentId = `delete-ref-ack-document-${suffix}`;
  const acknowledgementAssignmentId = `delete-ref-ack-assignment-${suffix}`;
  const acknowledgementSignatureId = `delete-ref-ack-signature-${suffix}`;
  const technicianTimingId = `delete-ref-technician-timing-${suffix}`;
  const qcTimingId = `delete-ref-qc-timing-${suffix}`;

  db.prepare("INSERT INTO instructions (id, part_number, title, source_doc_id, source_doc_url) VALUES (?, ?, ?, ?, ?)").run(
    instructionId,
    `DEL-${suffix}`,
    "Delete Reference Instruction",
    `source-${suffix}`,
    "https://example.com/source"
  );
  db.prepare(
    `INSERT INTO production_jobs
      (id, instruction_id, assembly_number, status, priority, assigned_technician_id, assigned_group,
       started_by_technician_id, qc_reviewer_id, created_by_user_id, assigned_by_user_id)
     VALUES (?, ?, ?, 'IN_PROGRESS', 'normal', ?, 'floor', ?, ?, ?, ?)`
  ).run(productionJobId, instructionId, `DEL-${suffix}`, target.id, target.id, target.id, target.id, target.id);
  db.prepare(
    "INSERT INTO production_job_timing_intervals (id, production_job_id, technician_user_id, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?, ?, 'pause')"
  ).run(technicianTimingId, productionJobId, target.id, "2026-08-11T10:00:00.000Z", "2026-08-11T10:15:00.000Z");
  db.prepare(
    "INSERT INTO qc_timing_intervals (id, production_job_id, qc_user_id, review_type, started_at, ended_at, end_reason) VALUES (?, ?, ?, 'QC', ?, ?, 'pass')"
  ).run(qcTimingId, productionJobId, target.id, "2026-08-11T10:20:00.000Z", "2026-08-11T10:25:00.000Z");
  db.prepare("INSERT INTO production_messages (id, target_group, title, body, created_by_user_id) VALUES (?, 'floor', ?, ?, ?)").run(
    productionMessageId,
    "Delete Reference Message",
    "Message body",
    target.id
  );
  db.prepare(
    `INSERT INTO qc_documents
      (id, instruction_id, review_type, title, source_provider, current_version, created_by_user_id, updated_by_user_id, archived_by_user_id)
     VALUES (?, ?, 'QC', ?, 'google', 'A', ?, ?, ?)`
  ).run(qcDocumentId, instructionId, `Delete Reference QC ${suffix}`, target.id, target.id, target.id);
  db.prepare("INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes) VALUES (?, ?, ?, ?)").run(
    originalArtifactId,
    `ack/original-${suffix}.pdf`,
    `original-${suffix}`,
    1
  );
  db.prepare("INSERT INTO acknowledgement_artifacts_v2 (id, file_path, checksum, size_bytes) VALUES (?, ?, ?, ?)").run(
    signedArtifactId,
    `ack/signed-${suffix}.pdf`,
    `signed-${suffix}`,
    1
  );
  db.prepare(
    `INSERT INTO acknowledgement_documents_v2
      (id, name, original_artifact_id, uploaded_by_user_id, uploaded_by_snapshot)
     VALUES (?, ?, ?, ?, ?)`
  ).run(acknowledgementDocumentId, "Delete Reference Acknowledgement", originalArtifactId, target.id, target.displayName);
  db.prepare(
    `INSERT INTO acknowledgement_assignments_v2
      (id, document_id, technician_user_id, assigned_by_user_id, technician_name_snapshot)
     VALUES (?, ?, ?, ?, ?)`
  ).run(acknowledgementAssignmentId, acknowledgementDocumentId, target.id, target.id, target.displayName);
  db.prepare(
    `INSERT INTO acknowledgement_signatures_v2
      (id, assignment_id, typed_name, page_number, x, y, width, height, signed_artifact_id, original_checksum, signed_checksum)
     VALUES (?, ?, ?, 1, 0, 0, 100, 30, ?, ?, ?)`
  ).run(acknowledgementSignatureId, acknowledgementAssignmentId, target.displayName, signedArtifactId, `original-${suffix}`, `signed-${suffix}`);
  users.audit({ actorUserId: target.id, targetUserId: target.id, eventType: "delete_reference_seed" });

  const deleted = await request(`/api/users/${target.id}`, {
    method: "DELETE",
    headers: adminHeaders
  });

  assert.equal(deleted.response.status, 204);
  assert.equal(users.getUser(target.id), undefined);
  assert.equal((db.prepare("SELECT assigned_technician_id FROM production_jobs WHERE id = ?").get(productionJobId) as { assigned_technician_id: string | null }).assigned_technician_id, null);
  assert.equal((db.prepare("SELECT created_by_user_id FROM production_messages WHERE id = ?").get(productionMessageId) as { created_by_user_id: string | null }).created_by_user_id, null);
  assert.equal((db.prepare("SELECT created_by_user_id FROM qc_documents WHERE id = ?").get(qcDocumentId) as { created_by_user_id: string | null }).created_by_user_id, null);
  assert.equal((db.prepare("SELECT uploaded_by_user_id FROM acknowledgement_documents_v2 WHERE id = ?").get(acknowledgementDocumentId) as { uploaded_by_user_id: string | null }).uploaded_by_user_id, null);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM acknowledgement_assignments_v2 WHERE id = ?").get(acknowledgementAssignmentId) as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM production_job_timing_intervals WHERE id = ?").get(technicianTimingId) as { count: number }).count, 0);
  assert.equal((db.prepare("SELECT COUNT(*) as count FROM qc_timing_intervals WHERE id = ?").get(qcTimingId) as { count: number }).count, 0);
});

test("permanent owner administrator cannot be deleted", async () => {
  const users = new UserRepository();
  const owner = users.findByNormalizedEmail(ownerEmail)!;
  const deleted = await request(`/api/users/${owner.id}`, {
    method: "DELETE",
    headers: adminHeaders
  });
  assert.equal(deleted.response.status, 409);
  assert.equal(deleted.body.code, "OWNER_ACCOUNT_PROTECTED");
  assert.equal(users.getUser(owner.id)?.owner, true);
});
