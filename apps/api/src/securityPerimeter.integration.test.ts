import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-security-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "security.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
process.env.OWNER_EMAIL = "owner.security@example.com";

const { createApp } = await import("./app.js");
const { closeDb, getDb } = await import("./db/database.js");
const { UserRepository } = await import("./db/repository.js");
const { hashPin } = await import("./services/authService.js");
const { purgeExpiredSessions } = await import("./services/sqliteSessionStore.js");
const { scheduleTimeRetentionCleanup } = await import("./services/timeRetention.js");

const app = createApp();

async function request(pathname: string, init: RequestInit = {}, cookie?: string) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  try {
    const response = await fetch(`http://127.0.0.1:${(address as { port: number }).port}${pathname}`, {
      ...init,
      headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) }
    });
    const text = await response.text();
    let body: any;
    try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
    return { response, body, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? cookie };
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function createAndLogin(name: string, pin: string) {
  const user = new UserRepository().createTechnician({ displayName: name, pinHash: await hashPin(pin), mustChangePin: false });
  const result = await request("/api/auth/technician/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: user.id, pin })
  });
  assert.equal(result.response.status, 200);
  assert.ok(result.cookie);
  assert.equal(typeof result.body.data.csrfToken, "string");
  return { user, cookie: result.cookie!, csrfToken: result.body.data.csrfToken as string, response: result.response };
}

test("cookie sessions require synchronizer CSRF while login remains practical", async () => {
  const login = await createAndLogin("Security CSRF Tech", "1042");
  const setCookie = login.response.headers.get("set-cookie") ?? "";
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);
  assert.match(setCookie, /Path=\//i);
  assert.match(setCookie, /Priority=High/i);

  const missing = await request("/api/auth/logout", { method: "POST" }, login.cookie);
  assert.equal(missing.response.status, 403);
  assert.equal(missing.body.code, "CSRF_TOKEN_INVALID");
  assert.equal(missing.body.correlationId, missing.response.headers.get("x-correlation-id"));

  const logout = await request("/api/auth/logout", {
    method: "POST",
    headers: { "X-CSRF-Token": login.csrfToken }
  }, login.cookie);
  assert.equal(logout.response.status, 204);
});

test("API responses are non-cacheable, strongly headed, correlated, and never conditional 304s", async () => {
  const unauthenticated = await request("/api/acknowledgement-documents/technician");
  assert.equal(unauthenticated.response.status, 401);
  assert.equal(unauthenticated.body.code, "UNAUTHORIZED");
  assert.equal(unauthenticated.body.correlationId, unauthenticated.response.headers.get("x-correlation-id"));

  const first = await createAndLogin("Cache Boundary Tech A", "2042");
  const initial = await request("/api/acknowledgement-documents/technician", {}, first.cookie);
  assert.equal(initial.response.status, 200);
  assert.match(initial.response.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(initial.response.headers.get("etag"), null);
  assert.match(initial.response.headers.get("content-security-policy") ?? "", /base-uri 'none'/);
  assert.match(initial.response.headers.get("content-security-policy") ?? "", /object-src 'none'/);
  assert.match(initial.response.headers.get("content-security-policy") ?? "", /frame-ancestors 'self'/);
  assert.match(initial.response.headers.get("strict-transport-security") ?? "", /max-age=31536000/i);
  assert.match(initial.response.headers.get("strict-transport-security") ?? "", /includeSubDomains/i);
  assert.equal(initial.response.headers.get("referrer-policy"), "no-referrer");
  assert.equal(initial.response.headers.get("cross-origin-resource-policy"), "same-origin");

  await request("/api/auth/logout", { method: "POST", headers: { "X-CSRF-Token": first.csrfToken } }, first.cookie);
  const second = await createAndLogin("Cache Boundary Tech B", "3042");
  const afterIdentityChange = await request("/api/acknowledgement-documents/technician", {
    headers: { "If-None-Match": "*" }
  }, second.cookie);
  assert.equal(afterIdentityChange.response.status, 200);
  assert.match(afterIdentityChange.response.headers.get("vary") ?? "", /Cookie/i);

  const missing = await request("/api/does-not-exist");
  assert.equal(missing.response.status, 404);
  assert.equal(missing.body.code, "NOT_FOUND");
  assert.equal(missing.body.correlationId, missing.response.headers.get("x-correlation-id"));
});

test("the published storage tree is not mounted as unauthenticated static content", async () => {
  const result = await request("/published/guessed/private-artifact.pdf");
  assert.equal(result.response.status, 404);
  const appSource = fs.readFileSync(path.resolve("src/app.ts"), "utf8");
  assert.equal(appSource.includes('app.use("/published", express.static'), false);
  assert.ok(appSource.indexOf('app.use("/published"') < appSource.indexOf("assertFrontendBuildReady()"));
});

test("untrusted forwarding headers are ignored outside the loopback production proxy boundary", () => {
  assert.equal(app.get("trust proxy"), false);
  const appSource = fs.readFileSync(path.resolve("src/app.ts"), "utf8");
  assert.match(appSource, /env\.NODE_ENV === "production"\) app\.set\("trust proxy", "loopback"\)/);
});

test("absolute session lifetime is enforced by the server", async () => {
  const login = await createAndLogin("Absolute Lifetime Tech", "4042");
  const encoded = login.cookie.split("=")[1];
  const signedValue = decodeURIComponent(encoded);
  const sid = signedValue.replace(/^s:/, "").split(".")[0];
  const row = getDb().prepare("SELECT session_json as sessionJson FROM app_sessions WHERE sid = ?").get(sid) as { sessionJson: string };
  const stored = JSON.parse(row.sessionJson) as Record<string, unknown>;
  stored.createdAt = Date.now() - 25 * 60 * 60 * 1000;
  getDb().prepare("UPDATE app_sessions SET session_json = ? WHERE sid = ?").run(JSON.stringify(stored), sid);

  const expired = await request("/api/auth/session", {}, login.cookie);
  assert.equal(expired.response.status, 401);
  assert.equal(expired.body.code, "SESSION_ABSOLUTE_LIFETIME_EXCEEDED");
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM app_sessions WHERE sid = ?").get(sid) as { count: number }).count, 0);
});

test("expired sessions are purged in bounded batches", () => {
  const now = Date.now();
  const insert = getDb().prepare("INSERT OR REPLACE INTO app_sessions (sid, session_json, expires_at) VALUES (?, '{}', ?)");
  insert.run("expired-one", now - 2);
  insert.run("expired-two", now - 1);
  insert.run("active-one", now + 60_000);
  assert.equal(purgeExpiredSessions(1, now), 1);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM app_sessions WHERE expires_at <= ?").get(now) as { count: number }).count, 1);
  assert.equal((getDb().prepare("SELECT COUNT(*) as count FROM app_sessions WHERE sid = 'active-one'").get() as { count: number }).count, 1);
});

test("retention timers do not keep shutdown alive and the database close path is idempotent", () => {
  const timer = scheduleTimeRetentionCleanup();
  assert.equal(timer.hasRef(), false);
  clearInterval(timer);
  assert.equal(closeDb(), true);
  assert.equal(closeDb(), false);
  assert.equal((getDb().prepare("SELECT 1 as ok").get() as { ok: number }).ok, 1);
});
