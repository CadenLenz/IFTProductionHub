import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";

process.env.NODE_ENV = "development";
process.env.APP_ENV = "demo";
process.env.ALLOW_DEMO_SEED = "true";

const required = ["MWI_DATA_DIR", "DATABASE_URL", "SESSION_SECRET", "MWI_LOAD_METRICS_PATH", "MWI_LOAD_READY_PATH", "MWI_LOAD_SESSION_CONTROL_PATH", "MWI_LOAD_SESSION_ACK_PATH"] as const;
for (const name of required) if (!process.env[name]) throw new Error(`Load launcher requires ${name}.`);
if (process.env.SESSION_SECRET !== process.env.MWI_LOAD_SESSION_SECRET) throw new Error("Load-only session secret must match SESSION_SECRET.");

const dataDir = path.resolve(process.env.MWI_DATA_DIR!);
const dbPath = path.resolve(process.env.DATABASE_URL!);
function canonicalizeMissing(target: string) {
  const tail: string[] = [];
  let cursor = path.resolve(target);
  while (!fs.existsSync(cursor)) { tail.unshift(path.basename(cursor)); const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent; }
  const real = fs.existsSync(cursor) ? fs.realpathSync.native(cursor) : cursor;
  return path.resolve(real, ...tail);
}
const canonicalDataDir = canonicalizeMissing(dataDir);
const canonicalDbPath = canonicalizeMissing(dbPath);
const forbidden = canonicalizeMissing("C:\\MWI\\data").toLowerCase();
if (path.basename(dataDir) !== ".demo-data" || path.basename(dbPath) !== "demo.sqlite" || path.dirname(dbPath) !== dataDir) {
  throw new Error("Load tests require <run>/.demo-data/demo.sqlite.");
}
if (canonicalDataDir.toLowerCase() === forbidden || canonicalDataDir.toLowerCase().startsWith(`${forbidden}${path.sep}`) || canonicalDbPath.toLowerCase().startsWith(`${forbidden}${path.sep}`)) {
  throw new Error("Refusing to use the production data tree.");
}

const [{ seedDemo }, { createApp }, { getDb, closeDb }, { env }, { getActiveArtifactStreamCount }] = await Promise.all([
  import("./demo-support.js"), import("../src/app.js"), import("../src/db/database.js"), import("../src/config/env.js"), import("../src/services/artifactStorage.js")
]);
const effectivePublished = canonicalizeMissing(env.publishedDir);
if (path.resolve(env.dataDir) !== dataDir || path.resolve(env.databasePath) !== dbPath || env.APP_ENV !== "demo" || !effectivePublished.startsWith(`${canonicalDataDir}${path.sep}`)) throw new Error("Effective application configuration or artifact root escaped the isolated load-test tree.");
console.info("Load-test isolation", { dataBasename: path.basename(dataDir), databaseBasename: path.basename(dbPath), databaseContained: path.dirname(dbPath) === dataDir, productionContained: dataDir.toLowerCase().startsWith(forbidden) });
await seedDemo();
const db = getDb();
const metricsPath = path.resolve(process.env.MWI_LOAD_METRICS_PATH!);
const sessionControlPath = path.resolve(process.env.MWI_LOAD_SESSION_CONTROL_PATH!);
const sessionAckPath = path.resolve(process.env.MWI_LOAD_SESSION_ACK_PATH!);
if (path.dirname(sessionControlPath) !== path.dirname(metricsPath) || path.dirname(sessionAckPath) !== path.dirname(metricsPath)) {
  throw new Error("Load session control files must remain beside the metrics file.");
}

const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
const privileged: Record<string, { sid: string; csrfToken: string; userId: string }> = {};
for (const role of ["administrator", "engineer", "production_manager"] as const) {
  const user = db.prepare("SELECT id FROM users WHERE role = ? AND active = 1 ORDER BY id LIMIT 1").get(role) as { id: string } | undefined;
  if (!user) throw new Error(`Missing seeded ${role} user.`);
  const sid = crypto.randomBytes(24).toString("base64url");
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  const session = { cookie: { originalMaxAge: 43_200_000, expires: new Date(expiresAt).toISOString(), httpOnly: true, path: "/", sameSite: "lax", secure: false }, userId: user.id, role, authMethod: "google_oauth", mustChangePin: false, createdAt: Date.now(), csrfToken };
  db.prepare("INSERT INTO app_sessions (sid, session_json, expires_at) VALUES (?, ?, ?)").run(sid, JSON.stringify(session), expiresAt);
  privileged[role] = { sid, csrfToken, userId: user.id };
}

function count(sql: string) {
  try { return (db.prepare(sql).get() as { count: number }).count; } catch { return null; }
}
function artifactStats(root: string) {
  let files = 0, bytes = 0;
  const excluded = new Set([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((item) => path.resolve(item).toLowerCase()));
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (!excluded.has(path.resolve(target).toLowerCase())) { files += 1; bytes += fs.statSync(target).size; }
    }
  };
  if (fs.existsSync(root)) visit(root);
  return { files, bytes };
}
function fileSize(file: string) { try { return fs.statSync(file).size; } catch { return 0; } }
function handleCounts() {
  const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();
  return handles.reduce<Record<string, number>>((result, value) => {
    const name = (value as { constructor?: { name?: string } })?.constructor?.name ?? "Unknown";
    result[name] = (result[name] ?? 0) + 1; return result;
  }, {});
}

const histogram = monitorEventLoopDelay({ resolution: 20 });
histogram.enable();
fs.mkdirSync(path.dirname(metricsPath), { recursive: true });
function sample() {
  const memory = process.memoryUsage();
  const row = {
    timestamp: new Date().toISOString(), memory: { rss: memory.rss, heapUsed: memory.heapUsed, heapTotal: memory.heapTotal, external: memory.external },
    operatingSystem: { freeMemory: os.freemem(), totalMemory: os.totalmem() },
    cpuUsage: process.cpuUsage(),
    eventLoopP99Ms: Number(histogram.percentile(99) / 1e6), activeHandles: handleCounts(),
    storage: { database: fileSize(dbPath), wal: fileSize(`${dbPath}-wal`), shm: fileSize(`${dbPath}-shm`), artifacts: artifactStats(dataDir) },
    resources: { activeArtifactStreams: getActiveArtifactStreamCount(), appSessions: count("SELECT COUNT(*) count FROM app_sessions"), loadVirtualSessions: count("SELECT COUNT(*) count FROM app_sessions WHERE sid LIKE 'load-vu-%'"), openProductionIntervals: count("SELECT COUNT(*) count FROM production_job_timing_intervals WHERE ended_at IS NULL"), openJobIntervals: count("SELECT COUNT(*) count FROM job_timing_intervals WHERE interval_ended_at IS NULL"), jobs: count("SELECT COUNT(*) count FROM production_jobs"), acknowledgements: count("SELECT COUNT(*) count FROM acknowledgement_assignments_v2"), signatures: count("SELECT COUNT(*) count FROM acknowledgement_signatures_v2") }
  };
  fs.appendFileSync(metricsPath, `${JSON.stringify(row)}\n`); histogram.reset(); return row;
}

const app = createApp();
const server = app.listen(Number(process.env.PORT ?? 4400), "127.0.0.1", () => {
  fs.writeFileSync(path.resolve(process.env.MWI_LOAD_READY_PATH!), JSON.stringify({ port: Number(process.env.PORT ?? 4400), dataDir, dbPath, privileged }, null, 2));
  sample();
});
const timer = setInterval(sample, 1_000);
let appliedSessionVersion = "";
const sessionControlTimer = setInterval(() => {
  if (!fs.existsSync(sessionControlPath)) return;
  const control = JSON.parse(fs.readFileSync(sessionControlPath, "utf8")) as {
    version: string;
    sessions: Array<{ sid: string; session: Record<string, unknown>; expiresAt: number }>;
  };
  if (control.version === appliedSessionVersion) return;
  if (!Array.isArray(control.sessions) || control.sessions.length > 200 || control.sessions.some((item) => !item.sid.startsWith("load-vu-"))) {
    throw new Error("Invalid virtual-session control request.");
  }
  db.transaction(() => {
    db.prepare("DELETE FROM app_sessions WHERE sid LIKE 'load-vu-%'").run();
    const insert = db.prepare("INSERT INTO app_sessions (sid, session_json, expires_at) VALUES (?, ?, ?)");
    for (const item of control.sessions) insert.run(item.sid, JSON.stringify(item.session), item.expiresAt);
  })();
  appliedSessionVersion = control.version;
  fs.writeFileSync(sessionAckPath, JSON.stringify({ version: control.version, count: control.sessions.length }));
}, 50);
let closing = false;
function shutdown() {
  if (closing) return; closing = true; clearInterval(timer); clearInterval(sessionControlTimer); sample(); histogram.disable();
  server.close(() => { closeDb(); process.exit(0); });
  setTimeout(() => { closeDb(); process.exit(1); }, 10_000).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
