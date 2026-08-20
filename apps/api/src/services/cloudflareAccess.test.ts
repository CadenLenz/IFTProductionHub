import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPair, SignJWT } from "jose";
import type { Request, Response } from "express";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-cloudflare-access-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "cloudflare.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.OWNER_EMAIL = "existing.admin@example.com";
process.env.MWI_ADMIN_EMAILS = "lenzcaden@gmail.com";
process.env.CLOUDFLARE_ACCESS_ENABLED = "false";

const {
  cloudflareAccessConfig,
  createCloudflareAccessMiddleware,
  isConfiguredAdministrator,
  parseCloudflareAccessConfig,
  resolveCloudflareIdentity,
  resolveCloudflareUser,
  verifyCloudflareJwt
} = await import("./cloudflareAccess.js");
const { UserRepository } = await import("../db/repository.js");
const { closeDb } = await import("../db/database.js");
const { requireApplicationManager } = await import("../middleware/auth.js");

const config = parseCloudflareAccessConfig({
  enabled: true,
  teamDomain: "https://test.cloudflareaccess.com",
  audience: "mwi-audience",
  allowedEmailDomain: "example.com",
  adminEmails: " existing.admin@example.com, LenzCaden@Gmail.com, "
});

test("verified company identities do not derive an MWI role from claims", () => {
  const identity = resolveCloudflareIdentity({ email: "tech@example.com", identity: { groups: ["admins"] } }, config);
  assert.equal(identity.role, null);
  assert.equal(identity.roleSource, "database");
});

test("admin override requires a verified payload email but not a group claim", () => {
  const identity = resolveCloudflareIdentity({ email: " Existing.Admin@Example.com " }, config);
  assert.equal(identity.role, "administrator");
  assert.equal(identity.roleSource, "admin_override");
});

test("configured break-glass Gmail administrator bypasses domain and group mapping after verification", () => {
  const identity = resolveCloudflareIdentity({ email: " LenzCaden@Gmail.com ", identity: { groups: [] } }, config);
  assert.equal(identity.email, "lenzcaden@gmail.com");
  assert.equal(identity.role, "administrator");
  assert.equal(identity.roleSource, "admin_override");
});

test("unconfigured Gmail identity remains denied by the company-domain restriction", () => {
  assert.throws(
    () => resolveCloudflareIdentity({ email: "different@gmail.com", identity: { groups: ["admins"] } }, config),
    /not permitted/i
  );
});

test("unmapped company identities pass identity verification while wrong-domain identities fail closed", () => {
  assert.equal(resolveCloudflareIdentity({ email: "worker@example.com", identity: { groups: ["unknown"] } }, config).email, "worker@example.com");
  assert.throws(() => resolveCloudflareIdentity({ email: "worker@outside.example", identity: { groups: ["tech"] } }, config), /not permitted/i);
});

test("claim order cannot affect the role resolved from the MWI database", () => {
  const identity = resolveCloudflareIdentity({ email: "multi@example.com", identity: { groups: ["qc", "core", "engineering", "production"] } }, config);
  assert.equal(identity.role, null);
});

test("role mapping is not required", () => {
  assert.doesNotThrow(() => parseCloudflareAccessConfig({ enabled: true, teamDomain: "test.cloudflareaccess.com", audience: "aud" }));
});

test("OWNER_EMAIL and multiple MWI_ADMIN_EMAILS are exact normalized administrator aliases", () => {
  const aliases = parseCloudflareAccessConfig({
    enabled: false,
    ownerEmail: " Owner@Example.com ",
    adminEmails: " first@example.com, SECOND@example.com "
  }).adminEmails;
  assert.deepEqual([...aliases], ["owner@example.com", "first@example.com", "second@example.com"]);
  assert.equal(aliases.has("other@example.com"), false);
});

test("configured administrator matching is canonical, exact, and case-insensitive", () => {
  assert.equal(isConfiguredAdministrator(" LenzCaden@Gmail.com ", config), true);
  assert.equal(isConfiguredAdministrator("prefix-lenzcaden@gmail.com", config), false);
  assert.equal(isConfiguredAdministrator("lenzcaden@gmail.com.attacker.example", config), false);
  assert.equal(isConfiguredAdministrator("not-an-email", config), false);
});

test("malformed configured administrator emails fail closed", () => {
  assert.throws(
    () => parseCloudflareAccessConfig({ adminEmails: "valid@example.com, malformed-address" }),
    (error: unknown) => (error as { code?: string }).code === "CLOUDFLARE_ACCESS_CONFIGURATION_INVALID"
  );
});

test("runtime Cloudflare configuration consumes both production administrator variables", () => {
  const runtime = cloudflareAccessConfig();
  assert.equal(runtime.adminEmails.has("existing.admin@example.com"), true);
  assert.equal(runtime.adminEmails.has("lenzcaden@gmail.com"), true);
});

const { publicKey, privateKey } = await generateKeyPair("RS256");
const { publicKey: otherPublicKey, privateKey: otherPrivateKey } = await generateKeyPair("RS256");

function token(input: { email?: string; name?: string; groups?: string[]; issuer?: string; audience?: string; expires?: string | number; notBefore?: string | number; key?: typeof privateKey } = {}) {
  let builder = new SignJWT({ email: input.email ?? "tech@example.com", ...(input.name ? { name: input.name } : {}), identity: { groups: input.groups ?? ["tech"] } })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(input.issuer ?? config.teamDomain!)
    .setAudience(input.audience ?? config.audience!)
    .setIssuedAt()
    .setExpirationTime(input.expires ?? "5m");
  if (input.notBefore !== undefined) builder = builder.setNotBefore(input.notBefore);
  return builder.sign(input.key ?? privateKey);
}

test("JWT validation accepts the configured issuer and audience", async () => {
  const payload = await verifyCloudflareJwt(await token(), config, publicKey);
  assert.equal(payload.email, "tech@example.com");
});

test("valid admin JWT resolves the configured Gmail identity without a role claim", async () => {
  const payload = await verifyCloudflareJwt(await token({ email: "lenzcaden@gmail.com", groups: [] }), config, publicKey);
  const identity = resolveCloudflareIdentity(payload, config);
  assert.equal(identity.role, "administrator");
  assert.equal(identity.roleSource, "admin_override");
});

test("invalid admin JWT is denied before the email override is evaluated", async () => {
  await assert.rejects(
    async () => verifyCloudflareJwt(await token({ email: "lenzcaden@gmail.com", groups: [], key: otherPrivateKey }), config, publicKey)
  );
});

test("JWT validation rejects invalid signature, audience, issuer, and expiry", async () => {
  await assert.rejects(async () => verifyCloudflareJwt(await token({ key: otherPrivateKey }), config, publicKey));
  await assert.rejects(async () => verifyCloudflareJwt(await token(), config, otherPublicKey));
  await assert.rejects(async () => verifyCloudflareJwt(await token({ audience: "wrong" }), config, publicKey));
  await assert.rejects(async () => verifyCloudflareJwt(await token({ issuer: "https://wrong.cloudflareaccess.com" }), config, publicKey));
  await assert.rejects(async () => verifyCloudflareJwt(await token({ expires: Math.floor(Date.now() / 1000) - 30 }), config, publicKey));
  await assert.rejects(async () => verifyCloudflareJwt(await token({ notBefore: "5m" }), config, publicKey));
  const noExpiry = await new SignJWT({ email: "tech@example.com", identity: { groups: ["tech"] } })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(config.teamDomain!)
    .setAudience(config.audience!)
    .sign(privateKey);
  await assert.rejects(() => verifyCloudflareJwt(noExpiry, config, publicKey), /missing its expiry/i);
});

const { createApp } = await import("../app.js");
const { getDb } = await import("../db/database.js");
const cloudflareApp = createApp({
  cloudflareAccessMiddleware: createCloudflareAccessMiddleware(config, (assertion) => verifyCloudflareJwt(assertion, config, publicKey))
});

async function httpRequest(pathname: string, assertion: string, cookie?: string, headers: Record<string, string> = {}, init: RequestInit = {}) {
  const server = cloudflareApp.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  try {
    const response = await fetch(`http://127.0.0.1:${(address as { port: number }).port}${pathname}`, {
      ...init,
      headers: {
        "cf-access-jwt-assertion": assertion,
        ...(cookie ? { cookie } : {}),
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...headers
      }
    });
    const text = await response.text();
    return {
      response,
      body: text ? JSON.parse(text) : undefined,
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? cookie
    };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function mutateStoredSession(cookie: string, mutate: (session: Record<string, unknown>) => void) {
  const signedValue = decodeURIComponent(cookie.split("=")[1]);
  const sessionId = signedValue.replace(/^s:/, "").split(".")[0];
  const row = getDb().prepare("SELECT session_json as sessionJson FROM app_sessions WHERE sid = ?").get(sessionId) as { sessionJson: string };
  const stored = JSON.parse(row.sessionJson) as Record<string, unknown>;
  mutate(stored);
  getDb().prepare("UPDATE app_sessions SET session_json = ? WHERE sid = ?").run(JSON.stringify(stored), sessionId);
}

function readStoredSession(cookie: string) {
  const signedValue = decodeURIComponent(cookie.split("=")[1]);
  const sessionId = signedValue.replace(/^s:/, "").split(".")[0];
  const row = getDb().prepare("SELECT session_json as sessionJson FROM app_sessions WHERE sid = ?").get(sessionId) as { sessionJson: string };
  return JSON.parse(row.sessionJson) as Record<string, unknown>;
}

test("full HTTP chain bootstraps configured administrator and authorizes the protected users endpoint", async () => {
  const users = new UserRepository();
  assert.equal(users.findByNormalizedEmail("lenzcaden@gmail.com"), undefined);
  const assertion = await token({ email: "lenzcaden@gmail.com", name: "Caden Lenz", groups: [] });

  const session = await httpRequest("/api/auth/session", assertion);
  assert.equal(session.response.status, 200);
  assert.equal(session.body.data.authenticated, true);
  assert.equal(session.body.data.accountSelectionRequired, false);
  assert.equal(session.body.data.authMethod, "cloudflare_access");
  assert.equal(session.body.data.verifiedIdentityEmail, "lenzcaden@gmail.com");
  assert.equal(session.body.data.user.role, "administrator");
  assert.equal(session.body.data.user.displayName, "Caden Lenz");
  assert.ok(session.cookie);
  const stored = readStoredSession(session.cookie!);
  assert.equal(stored.userId, session.body.data.user.id);
  assert.equal(stored.role, "administrator");
  assert.equal(stored.authMethod, "cloudflare_access");
  assert.equal(stored.verifiedIdentityEmail, "lenzcaden@gmail.com");
  assert.equal(stored.roleResolutionSource, "admin_override");
  assert.equal(stored.accountSelectionRequired, false);
  assert.equal(stored.mustChangePin, false);
  assert.equal(typeof stored.createdAt, "number");

  const me = await httpRequest("/api/auth/me", assertion, session.cookie);
  assert.equal(me.response.status, 200);
  assert.equal(me.body.data.authenticated, true);
  assert.equal(me.body.data.role, "administrator");
  assert.equal(me.body.data.id, session.body.data.user.id);

  const protectedResult = await httpRequest("/api/users", assertion, me.cookie);
  assert.equal(protectedResult.response.status, 200);
  assert.ok(protectedResult.body.data.some((user: { id: string }) => user.id === session.body.data.user.id));
  assert.equal(users.findAllByNormalizedEmail("lenzcaden@gmail.com").length, 1);
});

test("Cloudflare account switching preserves identity, lists exact-email accounts, and establishes the selected role", async () => {
  const users = new UserRepository();
  const email = "switchable@example.com";
  const technician = users.createGoogleAccount({ displayName: "Switch Technician", email, role: "technician" });
  const qc = users.createGoogleAccount({ displayName: "Switch QC", email, role: "qc" });
  const assertion = await token({ email });

  const initial = await httpRequest("/api/auth/session", assertion);
  assert.equal(initial.body.data.user.id, qc.id);
  const logout = await httpRequest("/api/auth/logout", assertion, initial.cookie, {
    "x-csrf-token": initial.body.data.csrfToken
  }, { method: "POST" });
  assert.equal(logout.response.status, 200);
  assert.equal(logout.body.data.authenticated, false);
  assert.equal(logout.body.data.verifiedIdentityEmail, email);
  assert.equal(logout.body.data.accountSelectionRequired, true);
  assert.deepEqual(logout.body.data.availableAccounts.map((account: { id: string }) => account.id), [qc.id, technician.id]);
  const signedOutSession = readStoredSession(logout.cookie!);
  assert.equal(signedOutSession.userId, undefined);
  assert.equal(signedOutSession.role, undefined);
  assert.equal(signedOutSession.authMethod, "cloudflare_access");
  assert.equal(signedOutSession.verifiedIdentityEmail, email);
  assert.equal(signedOutSession.accountSelectionRequired, true);

  const refreshed = await httpRequest("/api/auth/session", assertion, logout.cookie);
  assert.equal(refreshed.body.data.authenticated, false);
  assert.equal(refreshed.body.data.accountSelectionRequired, true);
  assert.deepEqual(refreshed.body.data.availableAccounts.map((account: { id: string }) => account.id), [qc.id, technician.id]);

  const selected = await httpRequest("/api/auth/select-account", assertion, refreshed.cookie, {
    "x-csrf-token": refreshed.body.data.csrfToken
  }, { method: "POST", body: JSON.stringify({ userId: technician.id }) });
  assert.equal(selected.response.status, 200);
  assert.equal(selected.body.data.user.id, technician.id);
  assert.equal(selected.body.data.user.role, "technician");

  const established = await httpRequest("/api/auth/session", assertion, selected.cookie);
  assert.equal(established.body.data.authenticated, true);
  assert.equal(established.body.data.accountSelectionRequired, false);
  assert.equal(established.body.data.user.id, technician.id);
  assert.equal(established.body.data.user.role, "technician");
});

test("account selection rejects an active account belonging to another verified email", async () => {
  const users = new UserRepository();
  const email = "selection-owner@example.com";
  users.createGoogleAccount({ displayName: "Selection Owner", email, role: "engineer" });
  const other = users.createGoogleAccount({ displayName: "Different Identity", email: "different-identity@example.com", role: "qc" });
  const assertion = await token({ email });
  const initial = await httpRequest("/api/auth/session", assertion);
  const logout = await httpRequest("/api/auth/logout", assertion, initial.cookie, {
    "x-csrf-token": initial.body.data.csrfToken
  }, { method: "POST" });
  const denied = await httpRequest("/api/auth/select-account", assertion, logout.cookie, {
    "x-csrf-token": logout.body.data.csrfToken
  }, { method: "POST", body: JSON.stringify({ userId: other.id }) });
  assert.equal(denied.response.status, 403);
  assert.equal(denied.body.code, "ACCOUNT_IDENTITY_MISMATCH");
});

test("Cloudflare JWT remains mandatory before account-selection state is available", async () => {
  const result = await httpRequest("/api/auth/session", "");
  assert.equal(result.response.status, 403);
  assert.equal(result.body.code, "CLOUDFLARE_ACCESS_REQUIRED");
});

test("configured administrator overrides a stale same-email lower-role session", async () => {
  const users = new UserRepository();
  const admin = users.findByNormalizedEmail("lenzcaden@gmail.com")!;
  const prior = users.createGoogleAccount({ displayName: "Prior Session", email: "prior-session@example.com", role: "engineer" });
  const priorLogin = await httpRequest("/api/auth/session", await token({ email: prior.email! }));
  assert.ok(priorLogin.cookie);
  getDb().prepare("UPDATE users SET role = 'technician', active = 1 WHERE id = ?").run(admin.id);
  mutateStoredSession(priorLogin.cookie!, (stored) => {
    stored.userId = admin.id;
    stored.role = "technician";
    stored.authMethod = "cloudflare_access";
    stored.verifiedIdentityEmail = "lenzcaden@gmail.com";
    stored.roleResolutionSource = "database";
    stored.accountSelectionRequired = false;
  });

  const result = await httpRequest("/api/auth/session", await token({ email: "LenzCaden@Gmail.com" }), priorLogin.cookie);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.authenticated, true);
  assert.equal(result.body.data.user.id, admin.id);
  assert.equal(result.body.data.user.role, "administrator");
  assert.equal(users.getUser(admin.id)?.role, "administrator");
});

test("configured administrator reactivates an inactive existing account through the HTTP chain", async () => {
  const users = new UserRepository();
  const admin = users.findByNormalizedEmail("lenzcaden@gmail.com")!;
  getDb().prepare("UPDATE users SET active = 0 WHERE id = ?").run(admin.id);
  const result = await httpRequest("/api/auth/session", await token({ email: "lenzcaden@gmail.com" }));
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.user.role, "administrator");
  assert.equal(result.body.data.user.active, true);
  assert.equal(users.getUser(admin.id)?.active, true);
});

test("configured administrator clears stale account selection and replaces the previous session", async () => {
  const users = new UserRepository();
  const previous = users.createGoogleAccount({ displayName: "Stale Account", email: "stale-account@example.com", role: "engineer" });
  const priorLogin = await httpRequest("/api/auth/session", await token({ email: previous.email! }));
  assert.ok(priorLogin.cookie);
  mutateStoredSession(priorLogin.cookie!, (stored) => {
    stored.userId = previous.id;
    stored.role = "engineer";
    stored.authMethod = "cloudflare_access";
    stored.verifiedIdentityEmail = previous.email;
    stored.roleResolutionSource = "database";
    stored.accountSelectionRequired = true;
    stored.mustChangePin = true;
  });

  const assertion = await token({ email: "lenzcaden@gmail.com" });
  const result = await httpRequest("/api/auth/session", assertion, priorLogin.cookie);
  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.authenticated, true);
  assert.equal(result.body.data.accountSelectionRequired, false);
  assert.equal(result.body.data.mustChangePin, false);
  assert.equal(result.body.data.user.role, "administrator");
  assert.notEqual(result.cookie, priorLogin.cookie);
  const stored = readStoredSession(result.cookie!);
  assert.equal(stored.role, "administrator");
  assert.equal(stored.roleResolutionSource, "admin_override");
  assert.equal(stored.accountSelectionRequired, false);
  assert.equal(stored.mustChangePin, false);
  const protectedResult = await httpRequest("/api/users", assertion, result.cookie);
  assert.equal(protectedResult.response.status, 200);
});

test("configured administrator can deliberately select a lower-role same-email account", async () => {
  const users = new UserRepository();
  const technician = users.createGoogleAccount({ displayName: "Administrator Technician", email: "lenzcaden@gmail.com", role: "technician" });
  const assertion = await token({ email: "lenzcaden@gmail.com" });
  const initial = await httpRequest("/api/auth/session", assertion);
  assert.equal(initial.body.data.user.role, "administrator");
  const logout = await httpRequest("/api/auth/logout", assertion, initial.cookie, {
    "x-csrf-token": initial.body.data.csrfToken
  }, { method: "POST" });
  assert.equal(logout.response.status, 200);
  const selection = await httpRequest("/api/auth/session", assertion, logout.cookie);
  assert.equal(selection.body.data.authenticated, false);
  assert.equal(selection.body.data.accountSelectionRequired, true);
  assert.ok(selection.body.data.availableAccounts.some((account: { id: string }) => account.id === technician.id));
  const selected = await httpRequest("/api/auth/select-account", assertion, selection.cookie, {
    "x-csrf-token": selection.body.data.csrfToken
  }, { method: "POST", body: JSON.stringify({ userId: technician.id }) });
  assert.equal(selected.response.status, 200);
  assert.equal(selected.body.data.user.id, technician.id);
  assert.equal(selected.body.data.user.role, "technician");
  const established = await httpRequest("/api/auth/session", assertion, selected.cookie);
  assert.equal(established.body.data.user.id, technician.id);
  assert.equal(established.body.data.user.role, "technician");
  assert.equal(established.body.data.accountSelectionRequired, false);
  const engineeringDenied = await httpRequest("/api/users", assertion, established.cookie);
  assert.equal(engineeringDenied.response.status, 403);
});

test("valid non-admin JWT plus spoofed administrator header cannot gain administrator access", async () => {
  const users = new UserRepository();
  const attacker = users.createGoogleAccount({ displayName: "Attacker", email: "attacker@example.com", role: "qc" });
  const result = await httpRequest("/api/users", await token({ email: attacker.email! }), undefined, {
    "cf-access-authenticated-user-email": "lenzcaden@gmail.com",
    "x-user-email": "lenzcaden@gmail.com"
  });
  assert.equal(result.response.status, 403);
  assert.equal(users.getUser(attacker.id)?.role, "qc");
});

test("existing users are reused case-insensitively and the database role remains authoritative", () => {
  const users = new UserRepository();
  const existing = users.createGoogleAccount({ displayName: "Existing", email: "Person@Example.com", role: "engineer" });
  const resolved = resolveCloudflareUser(resolveCloudflareIdentity({ email: " person@example.com ", identity: { groups: ["qc"] } }, config), users);
  assert.equal(resolved?.id, existing.id);
  assert.equal(resolved?.role, "engineer");
});

test("active technician, core technician, QC, engineer, production manager, and administrator roles come from MWI records", () => {
  const users = new UserRepository();
  for (const role of ["technician", "core_technician", "qc", "engineer", "production_manager"] as const) {
    const email = `database-${role}@example.com`;
    const existing = users.createGoogleAccount({ displayName: role, email, role });
    const resolved = resolveCloudflareUser(resolveCloudflareIdentity({ email, identity: { groups: ["admins"] } }, config), users);
    assert.equal(resolved.id, existing.id);
    assert.equal(resolved.role, role);
  }
  const administrator = users.createGoogleAccount({ displayName: "Database Admin", email: "database-admin@example.com", role: "administrator" });
  const resolvedAdministrator = resolveCloudflareUser(resolveCloudflareIdentity({ email: administrator.email! }, config), users);
  assert.equal(resolvedAdministrator.role, "administrator");
});

test("one verified email may select multiple role accounts and defaults to the highest role", () => {
  const users = new UserRepository();
  const email = "multi-role@example.com";
  const technician = users.createGoogleAccount({ displayName: "Multi Role Tech", email, role: "technician" });
  const qc = users.createGoogleAccount({ displayName: "Multi Role QC", email, role: "qc" });
  const engineer = users.createGoogleAccount({ displayName: "Multi Role Engineer", email, role: "engineer" });
  const accounts = users.findAllByNormalizedEmail(email);
  assert.deepEqual(accounts.map((account) => account.role), ["engineer", "qc", "technician"]);
  const resolved = resolveCloudflareUser(resolveCloudflareIdentity({ email }, config), users);
  assert.equal(resolved.id, engineer.id);
  assert.equal(users.selectVerifiedIdentityAccount(email, technician.id).id, technician.id);
  assert.equal(users.selectVerifiedIdentityAccount(email, qc.id).id, qc.id);
});

test("account selection rechecks verified email and active state", () => {
  const users = new UserRepository();
  const selected = users.createGoogleAccount({ displayName: "Selectable", email: "selectable@example.com", role: "technician" });
  assert.throws(() => users.selectVerifiedIdentityAccount("different@example.com", selected.id), (error: unknown) => (error as { code?: string }).code === "ACCOUNT_IDENTITY_MISMATCH");
  users.updateUser(selected.id, { active: false });
  assert.throws(() => users.selectVerifiedIdentityAccount("selectable@example.com", selected.id), (error: unknown) => (error as { code?: string }).code === "ACCOUNT_IDENTITY_MISMATCH");
});

test("inactive existing users remain denied and are not reactivated", () => {
  const users = new UserRepository();
  const existing = users.createGoogleAccount({ displayName: "Disabled", email: "disabled@example.com", role: "engineer" });
  users.updateUser(existing.id, { active: false });
  assert.throws(
    () => resolveCloudflareUser(resolveCloudflareIdentity({ email: "disabled@example.com", identity: { groups: ["tech"] } }, config), users),
    (error: unknown) => (error as { code?: string }).code === "MWI_USER_INACTIVE"
  );
  assert.equal(users.getUser(existing.id)?.active, false);
});

test("verified unknown users are not provisioned automatically", () => {
  const users = new UserRepository();
  const identity = resolveCloudflareIdentity({ email: "new.user@example.com", name: "New User", identity: { groups: ["production"] } }, config);
  assert.throws(() => resolveCloudflareUser(identity, users), (error: unknown) => (error as { code?: string }).code === "MWI_USER_NOT_FOUND");
  assert.equal(users.findByNormalizedEmail("new.user@example.com"), undefined);
});

test("full HTTP authentication chain accepts every active MWI role from its database account", async () => {
  const users = new UserRepository();
  for (const role of ["technician", "core_technician", "qc", "engineer", "production_manager", "administrator"] as const) {
    const email = `http-${role}@example.com`;
    const account = users.createGoogleAccount({ displayName: `HTTP ${role}`, email, role });
    const session = await httpRequest("/api/auth/session", await token({ email, groups: ["untrusted-claim"] }));
    assert.equal(session.response.status, 200, role);
    assert.equal(session.body.data.authenticated, true, role);
    assert.equal(session.body.data.accountSelectionRequired, false, role);
    assert.equal(session.body.data.user.id, account.id, role);
    assert.equal(session.body.data.user.role, role, role);
    assert.ok(session.cookie, role);

    const me = await httpRequest("/api/auth/me", await token({ email }), session.cookie);
    assert.equal(me.response.status, 200, role);
    assert.equal(me.body.data.authenticated, true, role);
    assert.equal(me.body.data.id, account.id, role);
    assert.equal(me.body.data.role, role, role);
  }
});

test("verified configured administrator is provisioned once when no database account exists", () => {
  const users = new UserRepository();
  const email = "bootstrap.admin@gmail.com";
  const bootstrapConfig = parseCloudflareAccessConfig({ enabled: false, adminEmails: email });
  const before = users.findAllByNormalizedEmail(email).length;
  assert.equal(before, 0);
  const identity = resolveCloudflareIdentity({ email: " Bootstrap.Admin@Gmail.com ", name: "Bootstrap Admin" }, bootstrapConfig);
  const first = resolveCloudflareUser(identity, users);
  const second = resolveCloudflareUser(identity, users);
  assert.equal(first.id, second.id);
  assert.equal(first.role, "administrator");
  assert.equal(first.active, true);
  assert.equal(users.findAllByNormalizedEmail(email).length, 1);
});

test("verified configured administrator promotes and reactivates the existing account without duplication", () => {
  const users = new UserRepository();
  const email = "promoted.admin@gmail.com";
  const promotionConfig = parseCloudflareAccessConfig({ enabled: false, adminEmails: email });
  const existing = users.createGoogleAccount({ displayName: "Keep This Name", email, role: "engineer", active: false });
  const countBefore = users.listUsers().length;
  const resolved = resolveCloudflareUser(resolveCloudflareIdentity({ email, name: "Different Name" }, promotionConfig), users);
  assert.equal(resolved.id, existing.id);
  assert.equal(resolved.displayName, "Keep This Name");
  assert.equal(resolved.role, "administrator");
  assert.equal(resolved.active, true);
  assert.equal(users.listUsers().length, countBefore);
});

test("existing Administrator is preserved by verified admin override", () => {
  const users = new UserRepository();
  const administrator = users.upsertInitialAdmin({ displayName: "Existing Admin", email: "existing.admin@example.com" });
  const resolved = resolveCloudflareUser(resolveCloudflareIdentity({ email: "existing.admin@example.com" }, config), users);
  assert.equal(resolved?.id, administrator.id);
  assert.equal(resolved?.role, "administrator");
  assert.equal(resolved?.active, true);
});

test("existing Gmail administrator database user is reused without duplication", () => {
  const users = new UserRepository();
  const existing = users.findByNormalizedEmail("lenzcaden@gmail.com") ?? users.createGoogleAccount({ displayName: "Break Glass Admin", email: "LenzCaden@Gmail.com", role: "administrator" });
  const countBefore = users.listUsers().length;
  const identity = resolveCloudflareIdentity({ email: "lenzcaden@gmail.com" }, config);
  const resolved = resolveCloudflareUser(identity, users);
  assert.equal(resolved?.id, existing.id);
  assert.equal(resolved?.role, "administrator");
  assert.equal(resolved?.active, true);
  assert.equal(users.listUsers().length, countBefore);
});

test("plain spoofed email header without a signed assertion is denied", async () => {
  let status = 200;
  let body: unknown;
  let nextCalled = false;
  const req = {
    path: "/auth/session",
    header(name: string) {
      return name.toLowerCase() === "cf-access-authenticated-user-email" ? "lenzcaden@gmail.com" : undefined;
    },
    session: {},
    ip: "127.0.0.1"
  } as unknown as Request;
  const res = {
    locals: { correlationId: "test-correlation" },
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; },
    getHeader() { return "test-correlation"; }
  } as unknown as Response;
  await createCloudflareAccessMiddleware(config, async () => { throw new Error("must not be called"); })(req, res, () => { nextCalled = true; });
  assert.equal(status, 403);
  assert.equal((body as { code: string }).code, "CLOUDFLARE_ACCESS_REQUIRED");
  assert.equal(nextCalled, false);
});

test("frontend role input cannot override the verified role and authorization remains enforced", async () => {
  const databaseUser = new UserRepository().createGoogleAccount({ displayName: "Body Role", email: "body-role@example.com", role: "qc" });
  let status = 200;
  let nextCalled = false;
  const req = {
    path: "/users",
    body: { role: "administrator", email: "existing.admin@example.com" },
    header(name: string) { return name.toLowerCase() === "cf-access-jwt-assertion" ? "signed-token" : undefined; },
    session: {},
    ip: "127.0.0.1"
  } as unknown as Request;
  const res = {
    locals: { correlationId: "test-correlation" },
    status(value: number) { status = value; return this; },
    json() { return this; },
    getHeader() { return "test-correlation"; }
  } as unknown as Response;
  await createCloudflareAccessMiddleware(config, async () => ({ email: "body-role@example.com", identity: { groups: ["qc"] } }))(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.session.userId, databaseUser.id);
  assert.equal(req.session.role, "qc");
  requireApplicationManager(req, res, () => assert.fail("QC identity must not pass Engineering authorization."));
  assert.equal(status, 403);
});

test.after(() => {
  closeDb();
  fs.rmSync(root, { recursive: true, force: true });
});
