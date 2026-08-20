import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { apiRoot, loadEnvironment, projectRoot } from "./envLoader.js";

loadEnvironment();

const runningFromBuiltApi = fileURLToPath(import.meta.url).split(path.sep).includes("dist");
const defaultNodeEnv = runningFromBuiltApi ? "production" : "development";

const trimmedString = z.preprocess((value) => (typeof value === "string" ? value.trim() : value), z.string());
const optionalTrimmedString = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() : value),
  z.string().optional()
);
const booleanString = z.preprocess(
  (value) => typeof value === "string" ? value.trim().toLowerCase() : value,
  z.enum(["true", "false"]).transform((value) => value === "true").default(false)
);

const schema = z.object({
  APP_ENV: trimmedString.default("application"),
  ALLOW_DEMO_SEED: optionalTrimmedString,
  NODE_ENV: trimmedString.default(defaultNodeEnv),
  MWI_HOST: trimmedString.default("127.0.0.1"),
  PORT: z.coerce.number().int().nonnegative().max(65535).default(3000),
  MWI_DATA_DIR: optionalTrimmedString,
  DATABASE_URL: trimmedString.default("./storage/work_instructions.sqlite"),
  PUBLIC_BASE_URL: trimmedString.pipe(z.string().url()).default("http://127.0.0.1:3000"),
  GOOGLE_PROJECT_ID: optionalTrimmedString,
  GOOGLE_CLIENT_ID: optionalTrimmedString,
  GOOGLE_CLIENT_SECRET: optionalTrimmedString,
  GOOGLE_REDIRECT_URI: trimmedString.pipe(z.string().url()).default("http://127.0.0.1:3000/api/auth/google/callback"),
  VITE_GOOGLE_CLIENT_ID: optionalTrimmedString,
  VITE_API_BASE_URL: optionalTrimmedString,
  SESSION_SECRET: optionalTrimmedString,
  OWNER_EMAIL: optionalTrimmedString,
  CLOUDFLARE_ACCESS_ENABLED: booleanString,
  CLOUDFLARE_ACCESS_TEAM_DOMAIN: optionalTrimmedString,
  CLOUDFLARE_ACCESS_AUD: optionalTrimmedString,
  CLOUDFLARE_ALLOWED_EMAIL_DOMAIN: optionalTrimmedString,
  MWI_ADMIN_EMAILS: optionalTrimmedString,
  TECHNICIAN_INACTIVITY_MINUTES: z.coerce.number().int().positive().default(15),
  TIME_DATA_RETENTION_DAYS: z.coerce.number().int().positive().default(90)
});

const parsed = schema.parse(process.env);

function resolveFromApiRoot(value: string) {
  return path.isAbsolute(value) ? value : path.resolve(apiRoot, value);
}

const useConfiguredDataDir = Boolean(parsed.MWI_DATA_DIR);
const dataDir = useConfiguredDataDir && parsed.MWI_DATA_DIR
  ? (path.isAbsolute(parsed.MWI_DATA_DIR) ? parsed.MWI_DATA_DIR : path.resolve(projectRoot, parsed.MWI_DATA_DIR))
  : resolveFromApiRoot("./storage");
const databasePath = parsed.APP_ENV === "demo"
  ? (path.isAbsolute(parsed.DATABASE_URL) ? parsed.DATABASE_URL : path.resolve(projectRoot, parsed.DATABASE_URL))
  : useConfiguredDataDir
  ? path.join(dataDir, "work_instructions.sqlite")
  : resolveFromApiRoot(parsed.DATABASE_URL);
const cloudflareAccessEnabled = parsed.NODE_ENV === "test" ? false : parsed.CLOUDFLARE_ACCESS_ENABLED;

export const env = {
  ...parsed,
  CLOUDFLARE_ACCESS_ENABLED: cloudflareAccessEnabled,
  HOST: parsed.MWI_HOST,
  apiRoot,
  projectRoot,
  webDistDir: path.resolve(projectRoot, "apps/web/dist"),
  dataDir,
  databasePath,
  storageDir: dataDir,
  publishedDir: path.join(dataDir, "published")
};
