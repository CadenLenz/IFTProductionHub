import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

const sensitiveName = /^(?:authorization|code|cookie|currentpin|newpin|confirmpin|pin|refresh_token|access_token|id_token|state|token|client_secret|secret)$/i;

export function redactSensitiveUrl(rawUrl: string) {
  try {
    const parsed = new URL(rawUrl, "http://mwi.invalid");
    for (const name of new Set(parsed.searchParams.keys())) {
      if (sensitiveName.test(name)) parsed.searchParams.set(name, "[REDACTED]");
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash ? "#[REDACTED]" : ""}`;
  } catch {
    return rawUrl.replace(/([?&](?:authorization|code|cookie|currentpin|newpin|confirmpin|pin|refresh_token|access_token|id_token|state|token|client_secret|secret)=)[^&#\s]*/gi, "$1[REDACTED]");
  }
}

export function redactSensitiveText(value: unknown) {
  if (!(value instanceof Error) && typeof value !== "string") return "Unexpected error";
  const text = value instanceof Error ? value.message : value;
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/((?:authorization|code|cookie|currentpin|newpin|confirmpin|pin|refresh_token|access_token|id_token|state|token|client_secret|secret)\s*[=:]\s*)[^\s,;&]+/gi, "$1[REDACTED]");
}

const publicServerErrorCodes = new Set(["SIGNING_QUEUE_FULL"]);

export function publicErrorFields(error: Error & { code?: string }, status: number, nodeEnv: string) {
  if (status < 500 || nodeEnv !== "production" || (error.code && publicServerErrorCodes.has(error.code))) {
    return {
      error: error.message || "Unexpected server error",
      code: error.code ?? (status === 401 ? "UNAUTHORIZED" : status === 403 ? "FORBIDDEN" : "REQUEST_FAILED")
    };
  }
  return { error: "Unexpected server error", code: "INTERNAL_SERVER_ERROR" };
}

export function sessionCookieName(nodeEnv: string) {
  return nodeEnv === "production" ? "__Host-mwi.sid" : "mwi.sid";
}

export function sessionCookieOptions(nodeEnv: string) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: nodeEnv === "production",
    path: "/",
    priority: "high" as const,
    maxAge: 8 * 60 * 60 * 1000
  };
}

export const absoluteSessionLifetimeMs = 24 * 60 * 60 * 1000;

export function absoluteSessionExpired(createdAt: number, now = Date.now()) {
  return !Number.isFinite(createdAt) || createdAt <= 0 || now - createdAt >= absoluteSessionLifetimeMs;
}

export function enforceAbsoluteSessionLifetime(nodeEnv: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.session.userId) return next();
    if (req.session.createdAt === undefined) {
      req.session.createdAt = Date.now();
      return next();
    }
    if (!absoluteSessionExpired(req.session.createdAt)) return next();
    return req.session.destroy((error) => {
      if (error) return next(error);
      res.clearCookie(sessionCookieName(nodeEnv), {
        httpOnly: true,
        sameSite: "lax",
        secure: nodeEnv === "production",
        path: "/"
      });
      return res.status(401).json({
        error: "Your session expired. Sign in again.",
        code: "SESSION_ABSOLUTE_LIFETIME_EXCEEDED",
        correlationId: correlationId(res)
      });
    });
  };
}

export function correlationAndCacheHeaders(req: Request, res: Response, next: NextFunction) {
  const correlationId = crypto.randomUUID();
  res.locals.correlationId = correlationId;
  res.setHeader("X-Correlation-ID", correlationId);
  if (req.path === "/api" || req.path.startsWith("/api/") || req.path === "/published" || req.path.startsWith("/published/")) {
    res.setHeader("Cache-Control", "no-store, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.vary("Cookie");
    res.vary("Authorization");
  }
  next();
}

function defaultErrorCode(status: number) {
  if (status === 400) return "BAD_REQUEST";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "NOT_FOUND";
  if (status === 409) return "CONFLICT";
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 429) return "RATE_LIMITED";
  return status >= 500 ? "INTERNAL_SERVER_ERROR" : "REQUEST_FAILED";
}

export function structuredErrorResponses(_req: Request, res: Response, next: NextFunction) {
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode >= 400 && body && typeof body === "object" && !Array.isArray(body) && "error" in body) {
      const errorBody = body as Record<string, unknown>;
      body = {
        ...errorBody,
        code: typeof errorBody.code === "string" ? errorBody.code : defaultErrorCode(res.statusCode),
        correlationId: typeof errorBody.correlationId === "string" ? errorBody.correlationId : correlationId(res)
      };
    }
    return originalJson(body);
  }) as Response["json"];
  next();
}

export function correlationId(res: Response) {
  return typeof res.locals.correlationId === "string" ? res.locals.correlationId : "unknown";
}

export function ensureCsrfToken(req: Request) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString("base64url");
  return req.session.csrfToken;
}

function tokenMatches(expected: string, candidate: unknown) {
  if (typeof candidate !== "string") return false;
  const expectedBytes = Buffer.from(expected);
  const candidateBytes = Buffer.from(candidate);
  return expectedBytes.length === candidateBytes.length && crypto.timingSafeEqual(expectedBytes, candidateBytes);
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const loginPaths = new Set(["/api/auth/technician/login", "/api/auth/qc/login"]);

export function csrfProtection(req: Request, res: Response, next: NextFunction) {
  if (safeMethods.has(req.method) || loginPaths.has(req.path)) return next();
  if (process.env.NODE_ENV === "test" && (req.header("x-mwi-test-role") || req.header("x-mwi-test-user-id"))) return next();
  if (!req.session.userId) return next();

  const candidate = req.header("x-csrf-token") ?? (req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>)._csrf : undefined);
  if (req.session.csrfToken && tokenMatches(req.session.csrfToken, candidate)) return next();
  return res.status(403).json({
    error: "The request could not be verified. Refresh the page and try again.",
    code: "CSRF_TOKEN_INVALID",
    correlationId: correlationId(res)
  });
}

export type RateLimitScope = "account" | "ip" | "global";

type RateLimitRule = { limit: number; windowMs: number };
export type RateLimitConfig = Record<RateLimitScope, RateLimitRule>;

const defaultRateLimits: RateLimitConfig = {
  account: { limit: 10, windowMs: 15 * 60_000 },
  ip: { limit: 60, windowMs: 15 * 60_000 },
  global: { limit: 600, windowMs: 60_000 }
};

export class HierarchicalRateLimiter {
  private readonly attempts = new Map<string, number[]>();
  private operations = 0;
  private cleanups = 0;

  constructor(
    private readonly config: RateLimitConfig = defaultRateLimits,
    private readonly now: () => number = Date.now,
    private readonly options: { cleanupEvery?: number; maxBuckets?: number } = {}
  ) {}

  reset() {
    this.attempts.clear();
    this.operations = 0;
    this.cleanups = 0;
  }

  bucketCount() {
    return this.attempts.size;
  }

  cleanupCount() {
    return this.cleanups;
  }

  private cleanup(now: number) {
    this.cleanups += 1;
    for (const [key, timestamps] of this.attempts) {
      const scope = key.slice(0, key.indexOf(":")) as RateLimitScope;
      const active = timestamps.filter((timestamp) => timestamp > now - this.config[scope].windowMs);
      if (active.length === 0) this.attempts.delete(key);
      else this.attempts.set(key, active);
    }
  }

  private boundedKey(scope: RateLimitScope, rawKey: string) {
    const rawBucketCeiling = Math.max(1, (this.options.maxBuckets ?? 10_000) - 3);
    if (this.attempts.has(rawKey) || this.attempts.size < rawBucketCeiling) return rawKey;
    return `${scope}:__overflow__`;
  }

  consume(input: { account?: string | null; ip: string }):
    | { allowed: true }
    | { allowed: false; scope: RateLimitScope; retryAfterSeconds: number } {
    const now = this.now();
    this.operations += 1;
    if (this.operations % (this.options.cleanupEvery ?? 256) === 0) {
      this.cleanup(now);
    }
    const keys: Array<{ scope: RateLimitScope; key: string }> = [
      { scope: "global", key: "global:*" },
      { scope: "ip", key: this.boundedKey("ip", `ip:${input.ip}`) }
    ];
    if (input.account) keys.push({ scope: "account", key: this.boundedKey("account", `account:${input.account.trim().toLowerCase()}`) });

    for (const item of keys) {
      const rule = this.config[item.scope];
      const active = (this.attempts.get(item.key) ?? []).filter((timestamp) => timestamp > now - rule.windowMs);
      this.attempts.set(item.key, active);
      if (active.length >= rule.limit) {
        return {
          allowed: false,
          scope: item.scope,
          retryAfterSeconds: Math.max(1, Math.ceil((active[0] + rule.windowMs - now) / 1000))
        };
      }
    }

    for (const item of keys) this.attempts.set(item.key, [...(this.attempts.get(item.key) ?? []), now]);
    return { allowed: true };
  }
}

export const authenticationRateLimiter = new HierarchicalRateLimiter();

export class GlobalRequestRateLimiter {
  private windowStartedAt: number | null = null;
  private count = 0;

  constructor(
    private readonly limit = 60_000,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  reset() {
    this.windowStartedAt = null;
    this.count = 0;
  }

  consume() {
    const now = this.now();
    if (this.windowStartedAt === null || now - this.windowStartedAt >= this.windowMs) {
      this.windowStartedAt = now;
      this.count = 0;
    }
    this.count += 1;
    if (this.count <= this.limit) return { allowed: true as const };
    return { allowed: false as const, retryAfterSeconds: Math.max(1, Math.ceil((this.windowStartedAt + this.windowMs - now) / 1000)) };
  }
}

export const globalApiRateLimiter = new GlobalRequestRateLimiter();

export function enforceGlobalApiRateLimit(req: Request, res: Response, next: NextFunction) {
  if (!(req.path === "/api" || req.path.startsWith("/api/"))) return next();
  const result = globalApiRateLimiter.consume();
  if (result.allowed) return next();
  res.setHeader("Retry-After", result.retryAfterSeconds);
  return res.status(429).json({
    error: "The service is receiving too many requests. Try again shortly.",
    code: "GLOBAL_RATE_LIMITED",
    correlationId: correlationId(res)
  });
}

export function enforceAuthenticationRateLimit(req: Request, res: Response, account?: string | null) {
  const result = authenticationRateLimiter.consume({ account, ip: req.ip || "unknown" });
  if (result.allowed) return true;
  res.setHeader("Retry-After", result.retryAfterSeconds);
  res.status(429).json({
    error: "Too many authentication attempts. Try again later.",
    code: "AUTH_RATE_LIMITED",
    correlationId: correlationId(res)
  });
  return false;
}
