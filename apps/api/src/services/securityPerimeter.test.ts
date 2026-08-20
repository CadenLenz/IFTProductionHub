import test from "node:test";
import assert from "node:assert/strict";
import {
  GlobalRequestRateLimiter,
  HierarchicalRateLimiter,
  absoluteSessionExpired,
  absoluteSessionLifetimeMs,
  publicErrorFields,
  redactSensitiveText,
  redactSensitiveUrl,
  sessionCookieName,
  sessionCookieOptions,
  type RateLimitConfig
} from "./securityPerimeter.js";

const roomy: RateLimitConfig = {
  account: { limit: 100, windowMs: 1_000 },
  ip: { limit: 100, windowMs: 1_000 },
  global: { limit: 100, windowMs: 1_000 }
};

test("authentication throttling enforces account, IP, and global scopes deterministically", () => {
  let now = 1_000;
  const accountLimiter = new HierarchicalRateLimiter({ ...roomy, account: { limit: 2, windowMs: 1_000 } }, () => now);
  assert.equal(accountLimiter.consume({ account: "user-a", ip: "10.0.0.1" }).allowed, true);
  assert.equal(accountLimiter.consume({ account: "user-a", ip: "10.0.0.2" }).allowed, true);
  assert.deepEqual(accountLimiter.consume({ account: "user-a", ip: "10.0.0.3" }), { allowed: false, scope: "account", retryAfterSeconds: 1 });

  const ipLimiter = new HierarchicalRateLimiter({ ...roomy, ip: { limit: 2, windowMs: 1_000 } }, () => now);
  ipLimiter.consume({ account: "a", ip: "10.0.0.9" });
  ipLimiter.consume({ account: "b", ip: "10.0.0.9" });
  assert.equal((ipLimiter.consume({ account: "c", ip: "10.0.0.9" }) as { scope: string }).scope, "ip");

  const globalLimiter = new HierarchicalRateLimiter({ ...roomy, global: { limit: 2, windowMs: 1_000 } }, () => now);
  globalLimiter.consume({ account: "a", ip: "10.0.0.1" });
  globalLimiter.consume({ account: "b", ip: "10.0.0.2" });
  assert.equal((globalLimiter.consume({ account: "c", ip: "10.0.0.3" }) as { scope: string }).scope, "global");

  now += 1_001;
  assert.equal(accountLimiter.consume({ account: "user-a", ip: "10.0.0.1" }).allowed, true);
});

test("authentication throttle storage is bounded and periodically removes expired attacker keys", () => {
  let now = 1_000;
  const limiter = new HierarchicalRateLimiter(roomy, () => now, { cleanupEvery: 2, maxBuckets: 8 });
  for (let index = 0; index < 100; index += 1) {
    limiter.consume({ account: `account-${index}`, ip: `192.0.2.${index}` });
  }
  assert.ok(limiter.bucketCount() <= 8);
  now += 1_001;
  limiter.consume({ account: "fresh", ip: "198.51.100.1" });
  limiter.consume({ account: "fresh-2", ip: "198.51.100.2" });
  assert.ok(limiter.bucketCount() <= 5);
});

test("saturated active throttle buckets do not trigger a full cleanup on every request", () => {
  const limiter = new HierarchicalRateLimiter(roomy, () => 1_000, { cleanupEvery: 10, maxBuckets: 8 });
  for (let index = 0; index < 100; index += 1) limiter.consume({ account: `active-${index}`, ip: `203.0.113.${index}` });
  assert.equal(limiter.cleanupCount(), 10);
  assert.ok(limiter.bucketCount() <= 8);
});

test("the global API limiter provides a deterministic high-capacity backstop", () => {
  let now = 10_000;
  const limiter = new GlobalRequestRateLimiter(2, 1_000, () => now);
  assert.equal(limiter.consume().allowed, true);
  assert.equal(limiter.consume().allowed, true);
  assert.deepEqual(limiter.consume(), { allowed: false, retryAfterSeconds: 1 });
  now += 1_000;
  assert.equal(limiter.consume().allowed, true);
});

test("sensitive OAuth, cookie, token, PIN, and secret values are redacted from log material", () => {
  const url = redactSensitiveUrl("/api/auth/google/callback?code=oauth-code&state=oauth-state&safe=kept");
  assert.equal(url.includes("oauth-code"), false);
  assert.equal(url.includes("oauth-state"), false);
  assert.equal(url.includes("safe=kept"), true);

  const message = redactSensitiveText("Bearer access-token token=refresh-value pin=1234 client_secret=shh");
  for (const secret of ["access-token", "refresh-value", "1234", "shh"]) assert.equal(message.includes(secret), false);
});

test("coded internal production errors are generic while approved operational errors remain useful", () => {
  assert.deepEqual(
    publicErrorFields(Object.assign(new Error("ENOENT C:\\secret\\token.txt"), { code: "ENOENT" }), 500, "production"),
    { error: "Unexpected server error", code: "INTERNAL_SERVER_ERROR" }
  );
  assert.deepEqual(
    publicErrorFields(Object.assign(new Error("PDF signing is busy. Try again shortly."), { code: "SIGNING_QUEUE_FULL" }), 503, "production"),
    { error: "PDF signing is busy. Try again shortly.", code: "SIGNING_QUEUE_FULL" }
  );
});

test("production uses a host-only cookie name and sessions have an absolute lifetime", () => {
  assert.equal(sessionCookieName("production"), "__Host-mwi.sid");
  assert.equal(sessionCookieName("test"), "mwi.sid");
  assert.deepEqual(sessionCookieOptions("production"), {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    path: "/",
    priority: "high",
    maxAge: 8 * 60 * 60 * 1000
  });
  assert.equal(absoluteSessionExpired(1_000, 1_000 + absoluteSessionLifetimeMs - 1), false);
  assert.equal(absoluteSessionExpired(1_000, 1_000 + absoluteSessionLifetimeMs), true);
});
