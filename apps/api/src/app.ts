import express, { type RequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import session from "express-session";
import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import { env } from "./config/env.js";
import { instructionRouter } from "./routes/instructions.js";
import { acknowledgementDocumentsRouter } from "./routes/acknowledgementDocuments.js";
import { technicianRouter } from "./routes/technician.js";
import { authRouter } from "./routes/auth.js";
import { publicationRouter } from "./routes/publications.js";
import { usersRouter } from "./routes/users.js";
import { timeRouter } from "./routes/time.js";
import { productionRouter } from "./routes/production.js";
import { qcRouter } from "./routes/qc.js";
import { currentUser } from "./middleware/auth.js";
import { getGoogleAuthStatus } from "./services/googleOAuth.js";
import { SqliteSessionStore } from "./services/sqliteSessionStore.js";
import { getDb } from "./db/database.js";
import { assertFrontendBuildReady } from "./services/productionConfig.js";
import { createCloudflareAccessMiddleware } from "./services/cloudflareAccess.js";
import { googleFolderImportRouter } from "./routes/googleFolderImport.js";
import {
  correlationAndCacheHeaders,
  correlationId,
  csrfProtection,
  enforceAbsoluteSessionLifetime,
  enforceGlobalApiRateLimit,
  publicErrorFields,
  redactSensitiveUrl,
  sessionCookieName,
  sessionCookieOptions,
  structuredErrorResponses
} from "./services/securityPerimeter.js";

type SafeValidationDiagnostic = {
  code?: string;
  documentId?: string;
  grantedScopes?: string[];
  driveStatus?: number | null;
  googleReason?: string | null;
  googleMessage?: string;
};

function toSafeValidationDiagnostic(error: Error & { code?: string; diagnostic?: unknown }) {
  const diagnostic = (error.diagnostic ?? {}) as SafeValidationDiagnostic;
  return {
    applicationErrorCode: error.code ?? diagnostic.code ?? "VALIDATION_FAILED",
    googleHttpStatus: diagnostic.driveStatus ?? null,
    googleErrorReason: diagnostic.googleReason ?? null,
    googleErrorMessage: diagnostic.googleMessage ?? null,
    extractedGoogleDocumentId: diagnostic.documentId ?? null,
    grantedOAuthScopes: Array.isArray(diagnostic.grantedScopes) ? diagnostic.grantedScopes : []
  };
}

export function createApp(options: { cloudflareAccessMiddleware?: RequestHandler } = {}) {
  const app = express();

  app.disable("etag");
  if (env.NODE_ENV === "production") app.set("trust proxy", "loopback");
  app.use(correlationAndCacheHeaders);
  app.use(structuredErrorResponses);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        "base-uri": ["'none'"],
        "object-src": ["'none'"],
        "frame-ancestors": ["'self'"]
      }
    },
    crossOriginResourcePolicy: { policy: "same-origin" },
    referrerPolicy: { policy: "no-referrer" },
    strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true }
  }));
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const publicOrigin = new URL(env.PUBLIC_BASE_URL).origin;
      if (origin === publicOrigin) return callback(null, true);
      if (env.NODE_ENV !== "production") {
        try {
          const candidate = new URL(origin);
          if (candidate.protocol === "http:" && ["localhost", "127.0.0.1"].includes(candidate.hostname)) return callback(null, true);
        } catch {
          // Invalid origins are denied below.
        }
      }
      return callback(null, false);
    }
  }));
  app.use(enforceGlobalApiRateLimit);
  app.use(express.json({ limit: "1mb" }));
  app.use(
    session({
      name: sessionCookieName(env.NODE_ENV),
      store: new SqliteSessionStore(),
      secret: env.SESSION_SECRET || (env.NODE_ENV === "production" ? cryptoRandomProductionSecretError() : "development-only-change-me"),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: sessionCookieOptions(env.NODE_ENV)
    })
  );
  app.use(enforceAbsoluteSessionLifetime(env.NODE_ENV));
  morgan.token("safe-url", (req) => redactSensitiveUrl(req.url ?? "/"));
  morgan.token("correlation-id", (_req, res) => String(res.getHeader("X-Correlation-ID") ?? "unknown"));
  app.use(morgan(":remote-addr :method :safe-url :status :res[content-length] :response-time ms correlation=:correlation-id"));
  app.use("/api", options.cloudflareAccessMiddleware ?? createCloudflareAccessMiddleware());
  app.use(csrfProtection);

  app.get("/api/health", (req, res) => {
    const user = currentUser(req);
    const googleAuth = getGoogleAuthStatus(user?.id);
    const safeGoogleAuth = user ? googleAuth : { ...googleAuth, connectedEmail: null };
    const checks = {
      database: (() => {
        try {
          return (getDb().prepare("SELECT 1 AS healthy").get() as { healthy: number }).healthy === 1;
        } catch {
          return false;
        }
      })(),
      fileStorage: (() => {
        try {
          fs.accessSync(env.dataDir, fs.constants.R_OK | fs.constants.W_OK);
          fs.accessSync(env.publishedDir, fs.constants.R_OK | fs.constants.W_OK);
          return true;
        } catch {
          return false;
        }
      })()
    };
    const status = Object.values(checks).every(Boolean) ? "ok" : "degraded";
    const cloudflareAccess = env.CLOUDFLARE_ACCESS_ENABLED && env.CLOUDFLARE_ACCESS_TEAM_DOMAIN && env.CLOUDFLARE_ACCESS_AUD
      ? { teamDomain: env.CLOUDFLARE_ACCESS_TEAM_DOMAIN, audience: env.CLOUDFLARE_ACCESS_AUD }
      : null;
    if (env.NODE_ENV === "production") {
      return res.status(status === "ok" ? 200 : 503).json({ status, checks, cloudflareAccessEnabled: env.CLOUDFLARE_ACCESS_ENABLED, cloudflareAccess });
    }
    res.json({
      status,
      checks,
      provider: "google",
      googleAuth: safeGoogleAuth,
      googleConfigured: safeGoogleAuth.configured,
      configurationError: safeGoogleAuth.configurationError,
      technicianInactivityMinutes: env.TECHNICIAN_INACTIVITY_MINUTES,
      timeDataRetentionDays: env.TIME_DATA_RETENTION_DAYS,
      timestamp: new Date().toISOString(),
      cloudflareAccessEnabled: env.CLOUDFLARE_ACCESS_ENABLED,
      cloudflareAccess
    });
  });

  app.use("/api/auth", authRouter());
  app.use("/api/technician", technicianRouter());
  app.use("/api/instructions", instructionRouter());
  app.use("/api/import/google-folder", googleFolderImportRouter());
  app.use("/api/acknowledgement-documents", acknowledgementDocumentsRouter());
  app.use("/api/users", usersRouter());
  app.use("/api/time", timeRouter());
  app.use("/api/qc", qcRouter());
  app.use("/api/production", productionRouter());
  app.use("/api/publications", publicationRouter());
  app.use("/published", (_req, res) => {
    res.status(404).json({ error: "Not found.", code: "NOT_FOUND", correlationId: correlationId(res) });
  });
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API endpoint not found.", code: "NOT_FOUND", correlationId: correlationId(res) });
  });

  if (env.NODE_ENV === "production") {
    assertFrontendBuildReady();
    app.use(express.static(env.webDistDir));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(env.webDistDir, "index.html"));
    });
  }

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof ZodError) {
      const flattened = error.flatten();
      const messages = Object.entries(flattened.fieldErrors)
        .flatMap(([field, values]) => (Array.isArray(values) ? values.map((value: string) => `${field}: ${value}`) : []));
      return res.status(400).json({
        error: messages.length > 0 ? messages.join(" ") : "Validation failed",
        code: "VALIDATION_ERROR",
        details: flattened,
        correlationId: correlationId(res)
      });
    }

    const typed = error as Error & { status?: number; code?: string; diagnostic?: unknown };
    if (typed.message?.includes("invalid_client")) {
      return res.status(400).json({ error: "Google rejected the OAuth client. Verify GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI match the same OAuth web client in Google Cloud, then restart the app.", code: "GOOGLE_OAUTH_CLIENT_REJECTED", correlationId: correlationId(res) });
    }
    if (typed.code === "GOOGLE_OAUTH_CONFIGURATION_MISSING" || typed.code === "GOOGLE_OAUTH_CONFIGURATION_INVALID") {
      const safe = {
        code: typed.code,
        missingVariables: (typed as { missing?: string[] }).missing ?? [],
        invalidVariables: (typed as { invalid?: string[] }).invalid ?? []
      };
      console.warn("Google OAuth configuration problem", safe);
      return res.status(typed.status ?? 503).json({
        error: typed.code === "GOOGLE_OAUTH_CONFIGURATION_INVALID"
          ? "Google OAuth configuration is invalid. Check the server environment variables."
          : "Google OAuth is not configured. Check the server environment variables.",
        ...safe,
        correlationId: correlationId(res)
      });
    }
    if (typed.message?.includes("invalid_grant")) {
      return res.status(401).json({ error: "Google authorization expired. Reconnect Google and try again.", code: "GOOGLE_AUTHORIZATION_EXPIRED", correlationId: correlationId(res) });
    }
    if (typed.code === "GOOGLE_OAUTH_TOKEN_SAVE_FAILED") {
      return res.status(typed.status ?? 500).json({ error: "Google connection details could not be saved.", code: typed.code, correlationId: correlationId(res) });
    }
    if (typed.message?.includes("UNIQUE constraint failed: instructions.part_number")) {
      return res.status(409).json({ error: "A Work Instruction Already Exists For This Assembly Number.", code: "ASSEMBLY_NUMBER_RESERVED", correlationId: correlationId(res) });
    }
    if (typed.message?.includes("UNIQUE constraint failed: qc_documents.title")) {
      return res.status(409).json({ error: "A QC document already exists with this name.", code: "QC_DOCUMENT_NAME_RESERVED", correlationId: correlationId(res) });
    }
    const safeDiagnostic = toSafeValidationDiagnostic(typed);
    if (env.NODE_ENV === "development") {
      console.warn("Safe validation diagnostic", safeDiagnostic);
    }
    const status = typed.status ?? 500;
    if (env.NODE_ENV === "production" && status >= 500) {
      console.error("API request failed", { correlationId: correlationId(res), code: typed.code ?? "INTERNAL_SERVER_ERROR", status });
    }
    const publicFields = publicErrorFields(typed, status, env.NODE_ENV);
    const body: { error: string; code: string; correlationId: string; diagnostic?: unknown } = {
      ...publicFields,
      correlationId: correlationId(res)
    };
    const assemblyConflict = typed as Error & { assemblyNumber?: string };
    if (assemblyConflict.assemblyNumber) body.diagnostic = { assemblyNumber: assemblyConflict.assemblyNumber };
    if (env.NODE_ENV === "development") body.diagnostic = safeDiagnostic;
    return res.status(status).json(body);
  });

  return app;
}

function cryptoRandomProductionSecretError(): string {
  throw new Error("SESSION_SECRET is required in production.");
}
