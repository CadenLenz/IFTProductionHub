import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = Object.fromEntries(process.argv.slice(2).map((arg) => { const [key, value = "true"] = arg.replace(/^--/, "").split("="); return [key, value]; }));
const profiles = { smoke: [1, 4], "1": [1, 30], "25": [25, 60], "50": [50, 60], "100": [100, 60], beyond: [150, 60], full: [150, 150], endurance: [150, 5_400], "lifecycle-focus": [100, 480], soak: [100, 28_800] };
const profile = args.profile ?? "smoke";
if (!profiles[profile]) throw new Error(`Unknown profile ${profile}. Use smoke, 1, 25, 50, 100, beyond, full, endurance, lifecycle-focus, or soak.`);
const [defaultVus, defaultSeconds] = profiles[profile];
const vus = Number(args.vus ?? defaultVus), seconds = Number(args.duration ?? defaultSeconds), rampDownSeconds = Number(args["ramp-down"] ?? (profile === "smoke" ? 0 : 10));
const enduranceScale = Number(args["endurance-scale"] ?? 1);
if (!Number.isInteger(vus) || vus < 1 || !Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(rampDownSeconds) || rampDownSeconds < 0 || !Number.isFinite(enduranceScale) || enduranceScale <= 0 || enduranceScale > 1) {
  throw new Error("Virtual users and durations must be positive finite values.");
}
const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`;
const reportDir = path.resolve(args["report-dir"] ?? path.join(os.tmpdir(), "mwi-load-tests", runId));
function canonicalizeMissing(target) {
  const tail = [];
  let cursor = path.resolve(target);
  while (!fs.existsSync(cursor)) {
    tail.unshift(path.basename(cursor));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  const real = fs.existsSync(cursor) ? fs.realpathSync.native(cursor) : cursor;
  return path.resolve(real, ...tail);
}
const forbiddenDataDir = canonicalizeMissing("C:\\MWI\\data").toLowerCase();
const canonicalReportDir = canonicalizeMissing(reportDir).toLowerCase();
if (canonicalReportDir === forbiddenDataDir || canonicalReportDir.startsWith(`${forbiddenDataDir}${path.sep}`)) {
  throw new Error("Refusing to write load-test evidence beneath the production data tree.");
}
if (fs.existsSync(reportDir) && fs.readdirSync(reportDir).length > 0) {
  throw new Error("Load-test report directory must be new or empty.");
}
const dataDir = path.join(reportDir, ".demo-data"), dbPath = path.join(dataDir, "demo.sqlite"), metricsPath = path.join(reportDir, "server-metrics.jsonl"), readyPath = path.join(reportDir, "ready.json"), stagePath = path.join(reportDir, "stage-state.json"), rawPath = path.join(reportDir, "requests.jsonl"), summaryPath = path.join(reportDir, "summary.json"), sessionControlPath = path.join(reportDir, "session-control.json"), sessionAckPath = path.join(reportDir, "session-control-ack.json");
fs.mkdirSync(reportDir, { recursive: true });
const port = Number(args.port ?? 42000 + Math.floor(Math.random() * 15000));
const secret = crypto.randomBytes(48).toString("base64url");
const output = fs.createWriteStream(path.join(reportDir, "server.log"), { flags: "a" });
const child = spawn(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(root, "apps", "api", "scripts", "start-load-test.ts")], { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NODE_ENV: "development", APP_ENV: "demo", ALLOW_DEMO_SEED: "true", PORT: String(port), PUBLIC_BASE_URL: `http://127.0.0.1:${port}`, GOOGLE_REDIRECT_URI: `http://127.0.0.1:${port}/api/auth/google/callback`, MWI_DATA_DIR: dataDir, DATABASE_URL: dbPath, SESSION_SECRET: secret, MWI_LOAD_SESSION_SECRET: secret, MWI_LOAD_METRICS_PATH: metricsPath, MWI_LOAD_READY_PATH: readyPath, MWI_LOAD_SESSION_CONTROL_PATH: sessionControlPath, MWI_LOAD_SESSION_ACK_PATH: sessionAckPath } });
let childStopped = false;
const stopChild = () => { if (!childStopped && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM"); childStopped = true; };
process.once("exit", stopChild);
process.once("SIGINT", () => { stopChild(); process.exit(130); });
process.once("SIGTERM", () => { stopChild(); process.exit(143); });
child.stdout.pipe(output); child.stderr.pipe(output);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (let attempt = 0; attempt < 300 && !fs.existsSync(readyPath); attempt += 1) { if (child.exitCode !== null) throw new Error(`Load server exited ${child.exitCode}; see ${output.path}.`); await delay(100); }
if (!fs.existsSync(readyPath)) throw new Error("Timed out waiting for isolated load server.");
const ready = JSON.parse(fs.readFileSync(readyPath, "utf8"));
const base = `http://127.0.0.1:${port}`;
const samples = [], raw = fs.createWriteStream(rawPath, { flags: "a" });

function signedCookie(sid) { const sig = crypto.createHmac("sha256", secret).update(sid).digest("base64").replace(/=+$/, ""); return `mwi.sid=${encodeURIComponent(`s:${sid}.${sig}`)}`; }
class Actor {
  constructor(name, cookie = "", csrf = "") { this.name = name; this.cookie = cookie; this.csrf = csrf; }
  async request(scenario, url, options = {}) {
    const started = performance.now(); const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), Number(args.timeout ?? 10_000));
    let status = 0, bytes = 0, error = null, body = null;
    try {
      const headers = { ...(options.body && !(options.body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...(this.cookie ? { cookie: this.cookie } : {}), ...(options.method && !["GET", "HEAD"].includes(options.method) && this.csrf ? { "x-csrf-token": this.csrf } : {}), ...options.headers };
      const response = await fetch(`${base}${url}`, { ...options, headers, body: options.body instanceof Uint8Array ? options.body : options.body ? JSON.stringify(options.body) : undefined, signal: options.signal ?? controller.signal });
      status = response.status; const setCookie = response.headers.get("set-cookie"); if (setCookie) this.cookie = setCookie.split(";")[0];
      const content = new Uint8Array(await response.arrayBuffer()); bytes = content.byteLength;
      if ((response.headers.get("content-type") ?? "").includes("json") && content.length) body = JSON.parse(Buffer.from(content).toString("utf8"));
    } catch (caught) { error = caught?.name === "AbortError" ? "timeout-or-abort" : String(caught); }
    finally { clearTimeout(timer); }
    const expected = (options.expectedStatuses ?? []).includes(status) || (!error && status >= 200 && status < 300) || Boolean(options.intentionalAbort && error === "timeout-or-abort");
    const row = { timestamp: new Date().toISOString(), scenario, actor: this.name, method: options.method ?? "GET", url, status, latencyMs: performance.now() - started, bytes, error, expected };
    samples.push(row); raw.write(`${JSON.stringify(row)}\n`); return { status, body, error };
  }
}
function privileged(role) { const item = ready.privileged[role]; return new Actor(role, signedCookie(item.sid), item.csrfToken); }
const production = privileged("production_manager"), admin = privileged("administrator"), engineer = privileged("engineer");
fs.rmSync(readyPath, { force: true });
const pins = { "Avery Tech":"1101", "Blake Tech":"1102", "Casey Tech":"1103", "Devon Tech":"1104", "Emery Tech":"1105", "Finley Tech":"1106", "Gray Core":"1107", "Harper Core":"1108", "Quinn QC":"3101", "Riley QC":"3102", "Sam IPQC":"3103" };

async function loginUsers() {
  const anonymous = new Actor("anonymous");
  const techList = (await anonymous.request("01-real-login", "/api/auth/technicians")).body.data;
  const qcList = (await anonymous.request("01-real-login", "/api/auth/qc-users")).body.data;
  const logins = [];
  for (const user of [...techList, ...qcList]) {
    const actor = new Actor(user.displayName); const qc = qcList.some((item) => item.id === user.id);
    const result = await actor.request("01-real-login", `/api/auth/${qc ? "qc" : "technician"}/login`, { method: "POST", body: { userId: user.id, pin: pins[user.displayName] } });
    if (result.status !== 200) throw new Error(`Real login failed for ${user.displayName}: ${result.status}`);
    actor.csrf = result.body.data.csrfToken; actor.user = result.body.data.user; logins.push(actor);
  }
  return { technicians: logins.filter((item) => !qcList.some((user) => user.id === item.user.id)), qc: logins.filter((item) => qcList.some((user) => user.id === item.user.id)), technicianOptions: techList };
}
try {
const actors = await loginUsers();
const virtualActors = Array.from({ length: vus }, (_, index) => {
  const identity = actors.technicians[index % actors.technicians.length];
  const sid = `load-vu-${runId}-${index}`;
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  const actor = new Actor(`virtual-user-${index + 1}`, signedCookie(sid), csrfToken);
  actor.sid = sid;
  actor.user = identity.user;
  return actor;
});
async function syncVirtualSessions(count) {
  const version = crypto.randomUUID();
  const expiresAt = Date.now() + 12 * 60 * 60 * 1000;
  const sessions = virtualActors.slice(0, count).map((actor) => ({
    sid: actor.sid,
    expiresAt,
    session: { cookie: { originalMaxAge: 43_200_000, expires: new Date(expiresAt).toISOString(), httpOnly: true, path: "/", sameSite: "lax", secure: false }, userId: actor.user.id, role: actor.user.role, authMethod: "technician_pin", mustChangePin: false, createdAt: Date.now(), csrfToken: actor.csrf }
  }));
  const temporary = `${sessionControlPath}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ version, sessions }));
  fs.renameSync(temporary, sessionControlPath);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (fs.existsSync(sessionAckPath)) {
      const acknowledgement = JSON.parse(fs.readFileSync(sessionAckPath, "utf8"));
      if (acknowledgement.version === version && acknowledgement.count === count) return;
    }
    await delay(25);
  }
  throw new Error(`Timed out activating ${count} isolated virtual-user sessions.`);
}
let tech = actors.technicians[0];
for (const candidate of actors.technicians) {
  const jobs = await candidate.request("05-one-two-active-jobs", "/api/technician/jobs");
  if ((jobs.body?.data ?? []).filter((job) => job.status === "active").length === 0) {
    tech = candidate;
    break;
  }
}
virtualActors[0].user = tech.user;
const { PDFDocument } = await import("pdf-lib");
const lifecyclePdf = await PDFDocument.create();
lifecyclePdf.addPage([612, 792]).drawText("Isolated accelerated lifecycle acknowledgement", { x: 72, y: 720, size: 14 });
const lifecyclePdfBytes = new Uint8Array(await lifecyclePdf.save());
const fixtureAssembly = `LOAD-${runId}`.slice(0, 120);
const trafficAssembly = `LOAD-TRAFFIC-${runId}`.slice(0, 120);
const secondAssembly = `LOAD-SECOND-${runId}`.slice(0, 120);
const pdfBytes = Buffer.alloc(2 * 1024 * 1024, 0x20); Buffer.from("%PDF-1.4\n").copy(pdfBytes);
const upload = await engineer.request("08-engineering-list-publication", `/api/instructions/upload-pdf?assemblyNumber=${encodeURIComponent(fixtureAssembly)}&name=Load%20Test%20Fixture&revision=A&originalFilename=load.pdf`, { method: "POST", headers: { "content-type": "application/pdf" }, body: pdfBytes });
const trafficUpload = await engineer.request("08-engineering-list-publication", `/api/instructions/upload-pdf?assemblyNumber=${encodeURIComponent(trafficAssembly)}&name=Load%20Traffic%20Fixture&revision=A&originalFilename=traffic.pdf`, { method: "POST", headers: { "content-type": "application/pdf" }, body: lifecyclePdfBytes });
const secondUpload = await engineer.request("08-engineering-list-publication", `/api/instructions/upload-pdf?assemblyNumber=${encodeURIComponent(secondAssembly)}&name=Load%20Second%20Fixture&revision=A&originalFilename=second.pdf`, { method: "POST", headers: { "content-type": "application/pdf" }, body: lifecyclePdfBytes });
if (upload.status !== 201 || trafficUpload.status !== 201 || secondUpload.status !== 201) throw new Error(`Controlled publication fixture failed: ${upload.status}/${trafficUpload.status}/${secondUpload.status}`);
const abortResolvedResponse = await tech.request("08-engineering-list-publication", `/api/technician/resolve?assemblyNumber=${encodeURIComponent(fixtureAssembly)}`);
const resolvedResponse = await tech.request("02-search-pdf-page-timing", `/api/technician/resolve?assemblyNumber=${encodeURIComponent(trafficAssembly)}`);
const secondResolvedResponse = await tech.request("05-one-two-active-jobs", `/api/technician/resolve?assemblyNumber=${encodeURIComponent(secondAssembly)}`);
if (abortResolvedResponse.status !== 200 || resolvedResponse.status !== 200 || secondResolvedResponse.status !== 200) throw new Error("Demo instruction resolution failed.");
const abortResolved = abortResolvedResponse.body.data;
const resolved = resolvedResponse.body.data, instructionId = resolved.instruction.id, publicationId = resolved.publication.id;
const secondResolved = secondResolvedResponse.body.data;
await tech.request("02-search-pdf-page-timing", "/api/technician/instructions/search?search=LOAD");
await tech.request("02-search-pdf-page-timing", `/api/instructions/${instructionId}/pdf`);
await tech.request("02-search-pdf-page-timing", "/api/technician/timing", { method: "POST", body: { sessionId: `load-${runId}`, instructionId, assemblyNumber: trafficAssembly, publicationId, pageNumber: 1, activeSeconds: 1, sessionStartedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString() } });

async function createJob(label, technician = tech) {
  const result = await production.request(label, "/api/production/jobs", { method: "POST", body: { instructionId, workOrderNumber: `LOAD-${runId}-${crypto.randomUUID().slice(0,8)}`, assignedTechnicianId: technician.user.id, assignedGroup: "floor", priority: "normal", notes: "Disposable isolated load fixture" } });
  if (result.status !== 201) throw new Error(`Fixture creation failed: ${result.status}`); return result.body.data;
}
const lifecycle = await createJob("03-start-pause-resume");
await tech.request("03-start-pause-resume", `/api/production/jobs/${lifecycle.id}/start`, { method: "POST" });
await tech.request("03-start-pause-resume", `/api/production/jobs/${lifecycle.id}/pause`, { method: "POST" });
await tech.request("03-start-pause-resume", `/api/production/jobs/${lifecycle.id}/resume`, { method: "POST" });

const secondActive = await createJob("05-one-two-active-jobs");
await tech.request("05-one-two-active-jobs", `/api/production/jobs/${secondActive.id}/start`, { method: "POST" });
await delay(50);
await tech.request("05-one-two-active-jobs", "/api/production/jobs?scope=my");
await tech.request("05-one-two-active-jobs", `/api/production/jobs/${lifecycle.id}/pause`, { method: "POST" });
await delay(50);
await tech.request("05-one-two-active-jobs", `/api/production/jobs/${secondActive.id}/pause`, { method: "POST" });

const firstViewingStart = await tech.request("05-one-two-active-jobs", "/api/technician/jobs/start", { method: "POST", body: { instructionId, assemblyNumber: trafficAssembly, publicationId } });
if (![200, 201].includes(firstViewingStart.status)) throw new Error(`First viewing job did not start: ${firstViewingStart.status}`);
const firstViewingJobId = firstViewingStart.body.data.job.id;
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/timing`, { method: "POST", body: { instructionId, publicationId, pageNumber: 1, clientTimingSessionId: `one-${runId}`, sequence: 1, cumulativeActiveSeconds: 10, viewedAt: new Date().toISOString() } });
const secondViewingStart = await tech.request("05-one-two-active-jobs", "/api/technician/jobs/start", { method: "POST", body: { instructionId: secondResolved.instruction.id, assemblyNumber: secondAssembly, publicationId: secondResolved.publication.id } });
if (secondViewingStart.status !== 201) throw new Error(`Second viewing job did not start: ${secondViewingStart.status}`);
const secondViewingJobId = secondViewingStart.body.data.job.id;
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/timing`, { method: "POST", body: { instructionId, publicationId, pageNumber: 1, clientTimingSessionId: `one-${runId}`, sequence: 2, cumulativeActiveSeconds: 20, viewedAt: new Date().toISOString() } });
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${secondViewingJobId}/timing`, { method: "POST", body: { instructionId: secondResolved.instruction.id, publicationId: secondResolved.publication.id, pageNumber: 1, clientTimingSessionId: `two-${runId}`, sequence: 1, cumulativeActiveSeconds: 10, viewedAt: new Date().toISOString() } });
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/heartbeat`, { method: "POST" });
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${secondViewingJobId}/heartbeat`, { method: "POST" });
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${secondViewingJobId}/pause`, { method: "POST" });
await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/pause`, { method: "POST" });

const claimFixture = await createJob("04-exactly-one-claim-race", actors.technicians[1]);
await actors.technicians[1].request("04-exactly-one-claim-race", `/api/production/jobs/${claimFixture.id}/start`, { method: "POST" });
await actors.technicians[1].request("04-exactly-one-claim-race", `/api/production/jobs/${claimFixture.id}/submit-qc`, { method: "POST", body: { reviewType: "QC" } });
const claims = await Promise.all(actors.qc.map((actor) => actor.request("04-exactly-one-claim-race", `/api/qc/jobs/${claimFixture.id}/claim`, { method: "POST", expectedStatuses: [200, 409] })));
if (claims.filter((item) => item.status === 200).length !== 1) throw new Error(`Claim race expected exactly one owner; statuses=${claims.map((item) => item.status)}`);

const disposable = await createJob("06-admin-assignment-deletion", actors.technicians[2]);
await production.request("06-admin-assignment-deletion", `/api/production/jobs/${disposable.id}/assign`, { method: "PATCH", body: { technicianId: actors.technicians[3].user.id, assignedGroup: "floor" } });
await admin.request("06-admin-assignment-deletion", `/api/production/jobs/${disposable.id}`, { method: "DELETE" });
const winner = claims.findIndex((item) => item.status === 200);
await actors.qc[winner].request("07-qc-ipqc-submission-review", `/api/qc/jobs/${claimFixture.id}/review`, { method: "POST", body: { result: "pass", notes: "Disposable load fixture" } });
const ipqcFixture = await createJob("07-qc-ipqc-submission-review", actors.technicians[2]);
await actors.technicians[2].request("07-qc-ipqc-submission-review", `/api/production/jobs/${ipqcFixture.id}/start`, { method: "POST" });
await actors.technicians[2].request("07-qc-ipqc-submission-review", `/api/production/jobs/${ipqcFixture.id}/submit-qc`, { method: "POST", body: { reviewType: "IPQC" } });
await actors.qc[0].request("07-qc-ipqc-submission-review", `/api/qc/jobs/${ipqcFixture.id}/claim`, { method: "POST" });
await actors.qc[0].request("07-qc-ipqc-submission-review", `/api/qc/jobs/${ipqcFixture.id}/review`, { method: "POST", body: { result: "fail", notes: "Intentional disposable return-path evidence" } });
await engineer.request("08-engineering-list-publication", "/api/instructions");
await engineer.request("08-engineering-list-publication", `/api/instructions/${abortResolved.instruction.id}/current-publication`);
await engineer.request("08-engineering-list-publication", `/api/instructions/${instructionId}/current-publication`);
const historyInstructionId = "demo-mwi-001";
const versions = await engineer.request("08-engineering-list-publication", `/api/instructions/${historyInstructionId}/versions`);
const historicalVersion = versions.body?.data?.find((item) => item.status === "superseded") ?? versions.body?.data?.at(-1);
await engineer.request("08-engineering-list-publication", `/api/instructions/${historyInstructionId}/pdf?download=1`);
if (historicalVersion) await engineer.request("08-engineering-list-publication", `/api/instructions/${historyInstructionId}/versions/${historicalVersion.id}/pdf?download=1`);
const qcDocs = await actors.qc[0].request("09-qc-documents-pdf", "/api/qc/documents");
if (qcDocs.body?.data?.[0]) await actors.qc[0].request("09-qc-documents-pdf", `/api/qc/documents/${qcDocs.body.data[0].id}/pdf`);
const signingTechnician = actors.technicians[3];
const acknowledgements = await signingTechnician.request("10-ack-view-sign-downloads", "/api/acknowledgement-documents/technician");
const ack = acknowledgements.body?.data?.find((item) => item.status !== "signed");
if (ack) {
  await signingTechnician.request("10-ack-view-sign-downloads", `/api/acknowledgement-documents/technician/assignments/${ack.id}/viewed`, { method: "POST" });
  await signingTechnician.request("10-ack-view-sign-downloads", `/api/acknowledgement-documents/technician/assignments/${ack.id}/sign`, { method: "POST", body: { contractVersion: 2, typedName: signingTechnician.user.displayName, pageIndex: 0, xRatio: .2, yRatio: .8, fontSize: 18 } });
  await signingTechnician.request("10-ack-view-sign-downloads", `/api/acknowledgement-documents/technician/assignments/${ack.id}/signed-pdf?download=1`);
}
for (let attempt = 0; attempt < 5; attempt += 1) {
  const abortController = new AbortController();
  const response = await fetch(`${base}/api/instructions/${abortResolved.instruction.id}/pdf`, { headers: { cookie: tech.cookie }, signal: abortController.signal });
  const reader = response.body.getReader(); await reader.read(); abortController.abort(); await reader.cancel().catch(() => {});
  const row = { timestamp: new Date().toISOString(), scenario: "11-aborted-streams-reconciliation", actor: tech.name, method: "GET", url: `/api/instructions/${abortResolved.instruction.id}/pdf`, status: response.status, latencyMs: 0, bytes: 0, error: "intentional-midstream-abort", expected: true };
  samples.push(row); raw.write(`${JSON.stringify(row)}\n`);
}

const measurementSampleStart = samples.length;
const measurementStartedAt = performance.now();
const measurementStartedEpoch = Date.now();
const stageRecords = [];
const lifecycleResourceGroups = [];
let completedWorkflowCycles = 0;
let expectedFirstViewingSeconds = 15;
const expectedSecondViewingSeconds = 5;

function latestServerResourceSnapshot() {
  if (!fs.existsSync(metricsPath)) return null;
  const lines = fs.readFileSync(metricsPath, "utf8").trim().split(/\r?\n/);
  if (!lines.at(-1)) return null;
  const metric = JSON.parse(lines.at(-1));
  return { timestamp: metric.timestamp, memory: metric.memory, activeHandles: metric.activeHandles, storage: metric.storage, resources: metric.resources };
}

async function abortDownload(actor) {
  const abortController = new AbortController();
  const response = await fetch(`${base}/api/instructions/${abortResolved.instruction.id}/pdf`, { headers: { cookie: actor.cookie }, signal: abortController.signal });
  const reader = response.body.getReader();
  await reader.read();
  abortController.abort();
  await reader.cancel().catch(() => {});
  const row = { timestamp: new Date().toISOString(), scenario: "11-aborted-streams-reconciliation", actor: actor.name, method: "GET", url: `/api/instructions/${abortResolved.instruction.id}/pdf`, status: response.status, latencyMs: 0, bytes: 0, error: "intentional-midstream-abort", expected: true };
  samples.push(row);
  raw.write(`${JSON.stringify(row)}\n`);
}

async function runLifecycleCycle(cycle) {
  const option = actors.technicianOptions[cycle % actors.technicianOptions.length];
  const cycleActor = new Actor(`lifecycle-${option.displayName}-${cycle}`);
  const login = await cycleActor.request("12-accelerated-session-lifecycle", "/api/auth/technician/login", { method: "POST", body: { userId: option.id, pin: pins[option.displayName] } });
  if (login.status !== 200) throw new Error(`Accelerated login failed: ${login.status}`);
  cycleActor.csrf = login.body.data.csrfToken;
  cycleActor.user = login.body.data.user;

  const job = await createJob("12-accelerated-job-qc-lifecycle", cycleActor);
  await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/start`, { method: "POST" });
  await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/pause`, { method: "POST" });
  await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/resume`, { method: "POST" });
  const reviewType = cycle % 2 === 0 ? "IPQC" : "QC";
  await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/submit-qc`, { method: "POST", body: { reviewType } });
  const reviewer = actors.qc[cycle % actors.qc.length];
  await reviewer.request("12-accelerated-job-qc-lifecycle", `/api/qc/jobs/${job.id}/claim`, { method: "POST" });
  if (reviewType === "IPQC") {
    await reviewer.request("12-accelerated-job-qc-lifecycle", `/api/qc/jobs/${job.id}/review`, { method: "POST", body: { result: "pass", notes: "Accelerated isolated IPQC cycle" } });
    await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/resume`, { method: "POST" });
    await cycleActor.request("12-accelerated-job-qc-lifecycle", `/api/production/jobs/${job.id}/submit-qc`, { method: "POST", body: { reviewType: "QC" } });
    await reviewer.request("12-accelerated-job-qc-lifecycle", `/api/qc/jobs/${job.id}/claim`, { method: "POST" });
    await reviewer.request("12-accelerated-job-qc-lifecycle", `/api/qc/jobs/${job.id}/review`, { method: "POST", body: { result: "pass", notes: "Accelerated isolated final QC cycle" } });
  } else {
    await reviewer.request("12-accelerated-job-qc-lifecycle", `/api/qc/jobs/${job.id}/review`, { method: "POST", body: { result: "fail", notes: "Accelerated isolated return cycle" } });
  }

  await engineer.request("13-accelerated-artifact-lifecycle", `/api/instructions/${historyInstructionId}/pdf?download=1`);
  if (historicalVersion) await engineer.request("13-accelerated-artifact-lifecycle", `/api/instructions/${historyInstructionId}/versions/${historicalVersion.id}/pdf?download=1`);
  await abortDownload(cycleActor);

  if (cycle % 3 === 0) {
    const uploadedAck = await engineer.request("14-accelerated-ack-signing", `/api/acknowledgement-documents/upload-pdf?name=${encodeURIComponent(`Lifecycle ${runId} ${cycle}`)}&assignmentMode=selected&technicianIds=${encodeURIComponent(cycleActor.user.id)}&originalFilename=lifecycle.pdf`, { method: "POST", headers: { "content-type": "application/pdf" }, body: lifecyclePdfBytes });
    if (uploadedAck.status !== 201) throw new Error(`Lifecycle acknowledgement upload failed: ${uploadedAck.status}`);
    const assignments = await cycleActor.request("14-accelerated-ack-signing", "/api/acknowledgement-documents/technician");
    const assignment = assignments.body?.data?.find((item) => item.documentId === uploadedAck.body.data.id && item.status !== "signed");
    if (!assignment) throw new Error("Lifecycle acknowledgement assignment was not created.");
    await cycleActor.request("14-accelerated-ack-signing", `/api/acknowledgement-documents/technician/assignments/${assignment.id}/viewed`, { method: "POST" });
    await cycleActor.request("14-accelerated-ack-signing", `/api/acknowledgement-documents/technician/assignments/${assignment.id}/sign`, { method: "POST", body: { contractVersion: 2, typedName: cycleActor.user.displayName, pageIndex: 0, xRatio: .2, yRatio: .8, fontSize: 18 } });
    await cycleActor.request("14-accelerated-ack-signing", `/api/acknowledgement-documents/technician/assignments/${assignment.id}/signed-pdf?download=1`);
  }
  await cycleActor.request("12-accelerated-session-lifecycle", "/api/auth/logout", { method: "POST" });
  completedWorkflowCycles += 1;
}

async function runLifecycleGroup(stopAt) {
  const intervalMs = Number(args["lifecycle-interval-ms"] ?? 20_000);
  let cycle = 0;
  while (Date.now() < stopAt) {
    const groupStarted = Date.now();
    const before = latestServerResourceSnapshot();
    await runLifecycleCycle(cycle);
    await delay(1_100);
    lifecycleResourceGroups.push({ cycle, startedAt: new Date(groupStarted).toISOString(), finishedAt: new Date().toISOString(), before, after: latestServerResourceSnapshot() });
    cycle += 1;
    const remaining = intervalMs - (Date.now() - groupStarted);
    if (remaining > 0) await delay(Math.min(remaining, Math.max(0, stopAt - Date.now())));
  }
}

async function vu(index, stopAt, thinkMs, stageName) {
  const actor = virtualActors[index];
  let iteration = 0;
  let jobTimingSequence = 0;
  let jobTimingCumulative = 0;
  const pageSessionStartedAt = new Date().toISOString();
  while (Date.now() < stopAt) {
    const bucket = (iteration * 37 + index * 11) % 100;
    if (bucket < 40) await actor.request("02-search-pdf-page-timing", "/api/technician/instructions/search?search=LOAD");
    else if (bucket < 65) await actor.request("05-one-two-active-jobs", "/api/technician/jobs");
    else if (bucket < 75) await actor.request("10-ack-view-sign-downloads", "/api/acknowledgement-documents/technician");
    else if (bucket < 85) await actor.request("02-search-pdf-page-timing", "/api/technician/timing", { method: "POST", body: { sessionId: `endurance-${runId}-${stageName}-${index}`, instructionId, assemblyNumber: trafficAssembly, publicationId, pageNumber: 1, activeSeconds: 1, sessionStartedAt: pageSessionStartedAt, lastActivityAt: new Date().toISOString() } });
    else if (bucket < 90 && index === 0) {
      jobTimingSequence += 1;
      jobTimingCumulative += 1;
      await actor.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/heartbeat`, { method: "POST" });
      const timingResult = await actor.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/timing`, { method: "POST", body: { instructionId, publicationId, pageNumber: 1, clientTimingSessionId: `endurance-job-${runId}-${stageName}-${index}`, sequence: jobTimingSequence, cumulativeActiveSeconds: jobTimingCumulative, viewedAt: new Date().toISOString() } });
      if (timingResult.status === 204) expectedFirstViewingSeconds += 1;
    } else if (bucket < 95) await production.request("06-admin-assignment-deletion", "/api/production/jobs?scope=all");
    else await actor.request("09-qc-documents-pdf", `/api/instructions/${instructionId}/pdf`);
    iteration += 1;
    await delay(thinkMs + ((iteration + index) % 5) * 25);
  }
}
async function runStage(name, stageVus, stageSeconds, thinkMs, options = {}) {
  await syncVirtualSessions(stageVus);
  const startedAt = Date.now();
  const stopAt = Date.now() + stageSeconds * 1000;
  fs.writeFileSync(stagePath, JSON.stringify({ profile, name, vus: stageVus, thinkMs, startedAt: new Date(startedAt).toISOString(), expectedEndAt: new Date(stopAt).toISOString() }, null, 2));
  const traffic = Promise.all(Array.from({ length: stageVus }, (_, index) => delay(Math.floor(index * 1000 / Math.max(1, stageVus))).then(() => vu(index, stopAt, thinkMs, name))));
  await (options.lifecycle ? Promise.all([traffic, runLifecycleGroup(stopAt)]) : traffic);
  const finishedAt = Date.now();
  stageRecords.push({ name, vus: stageVus, thinkMs, startedAt: new Date(startedAt).toISOString(), finishedAt: new Date(finishedAt).toISOString(), durationSeconds: (finishedAt - startedAt) / 1000 });
}
async function runCooldown(stageSeconds) {
  await syncVirtualSessions(0);
  const startedAt = Date.now();
  const stopAt = startedAt + stageSeconds * 1000;
  fs.writeFileSync(stagePath, JSON.stringify({ profile, name: "cooldown", vus: 0, thinkMs: null, startedAt: new Date(startedAt).toISOString(), expectedEndAt: new Date(stopAt).toISOString() }, null, 2));
  await delay(stageSeconds * 1000);
  stageRecords.push({ name: "cooldown", vus: 0, thinkMs: null, startedAt: new Date(startedAt).toISOString(), finishedAt: new Date().toISOString(), durationSeconds: stageSeconds });
}
const viewingResume = await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/resume`, { method: "POST" });
if (viewingResume.status !== 200) throw new Error(`Endurance timing job did not resume: ${viewingResume.status}`);
if (profile === "endurance") {
  const enduranceSeconds = (value) => Math.max(1, value * enduranceScale);
  await runStage("warm-up-1", 1, enduranceSeconds(120), 2_000);
  await runStage("warm-up-5", 5, enduranceSeconds(120), 2_000);
  await runStage("warm-up-10", 10, enduranceSeconds(120), 2_000);
  await runStage("warm-up-25", 25, enduranceSeconds(240), 2_000);
  await runStage("realistic-sustained", 100, enduranceSeconds(1_800), Number(args["think-ms"] ?? 2_000));
  await runStage("accelerated-lifecycle", 100, enduranceSeconds(1_800), Number(args["accelerated-think-ms"] ?? 500), { lifecycle: true });
  await runStage("stress-110", 110, enduranceSeconds(200), 1_000);
  await runStage("stress-125", 125, enduranceSeconds(200), 1_000);
  await runStage("stress-150", vus, enduranceSeconds(200), 1_000);
  await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/pause`, { method: "POST" });
  await runCooldown(enduranceSeconds(600));
} else if (profile === "full") {
  const stageSeconds = Number(args["stage-duration"] ?? Math.max(1, Math.floor(seconds / 5)));
  for (const stageVus of [1, 25, 50, 100, vus]) await runStage(`full-${stageVus}`, stageVus, stageSeconds, Number(args["think-ms"] ?? 1_000));
  if (rampDownSeconds) for (const stageVus of [100, 50, 25, 1]) await runStage(`ramp-down-${stageVus}`, stageVus, rampDownSeconds / 4, Number(args["think-ms"] ?? 1_000));
} else if (profile === "lifecycle-focus") {
  await runStage("accelerated-lifecycle-focus", vus, seconds, Number(args["accelerated-think-ms"] ?? 500), { lifecycle: true });
  await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/pause`, { method: "POST" });
  await runCooldown(Number(args["cooldown-seconds"] ?? 120));
} else if (profile === "soak") {
  const warmSeconds = Number(args["stage-duration"] ?? 30);
  for (const stageVus of [1, 25, 50, vus]) await runStage(`overnight-warm-${stageVus}`, stageVus, warmSeconds, Number(args["think-ms"] ?? 2_000));
  await runStage("overnight-sustain", vus, seconds, Number(args["think-ms"] ?? 2_000));
  if (rampDownSeconds) for (const stageVus of [50, 25, 1]) await runStage(`overnight-down-${stageVus}`, stageVus, rampDownSeconds / 3, Number(args["think-ms"] ?? 2_000));
} else {
  await runStage(`${profile}-sustain`, vus, seconds, Number(args["think-ms"] ?? (profile === "smoke" ? 50 : 1_000)));
  if (rampDownSeconds) for (const stageVus of [Math.max(1, Math.floor(vus / 2)), 1]) await runStage(`ramp-down-${stageVus}`, stageVus, rampDownSeconds / 2, Number(args["think-ms"] ?? 1_000));
}
if (profile !== "endurance" && profile !== "lifecycle-focus") await tech.request("05-one-two-active-jobs", `/api/technician/jobs/${firstViewingJobId}/pause`, { method: "POST" });
const measurementSeconds = (performance.now() - measurementStartedAt) / 1000;
await delay(1_100);
stopChild(); if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once("exit", resolve));
if (!output.writableFinished) await new Promise((resolve) => output.once("finish", resolve));
fs.rmSync(sessionControlPath, { force: true });
fs.rmSync(sessionAckPath, { force: true });

function percentile(values, fraction) { if (!values.length) return null; const sorted = [...values].sort((a,b) => a-b); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]; }
const finished = samples.at(-1)?.timestamp ?? new Date().toISOString();
const serverMetrics = fs.existsSync(metricsPath) ? fs.readFileSync(metricsPath, "utf8").trim().split(/\r?\n/).map(JSON.parse) : [];
const finalServerMetric = serverMetrics.at(-1) ?? null;
const warmupSecondsExcluded = Number(args["warmup-seconds"] ?? (profile === "endurance" ? 600 : 2));
const warmupCutoff = measurementStartedEpoch + warmupSecondsExcluded * 1000;
const steadyMetrics = serverMetrics.filter((item) => new Date(item.timestamp).getTime() >= warmupCutoff);
const metricSet = steadyMetrics.length ? steadyMetrics : serverMetrics;
const linearTrend = (items, selector) => {
  if (!items.length) return { start: null, end: null, min: null, peak: null, slopePerHour: null, rSquared: null, tStatistic: null };
  const origin = new Date(items[0].timestamp).getTime();
  const points = items.map((item) => ({ x: (new Date(item.timestamp).getTime() - origin) / 3_600_000, y: selector(item) }));
  const meanX = points.reduce((sum, item) => sum + item.x, 0) / points.length;
  const meanY = points.reduce((sum, item) => sum + item.y, 0) / points.length;
  const sxx = points.reduce((sum, item) => sum + (item.x - meanX) ** 2, 0);
  const sxy = points.reduce((sum, item) => sum + (item.x - meanX) * (item.y - meanY), 0);
  const slopePerHour = sxx > 0 ? sxy / sxx : 0;
  const fitted = points.map((item) => meanY + slopePerHour * (item.x - meanX));
  const residual = points.reduce((sum, item, index) => sum + (item.y - fitted[index]) ** 2, 0);
  const total = points.reduce((sum, item) => sum + (item.y - meanY) ** 2, 0);
  const standardError = points.length > 2 && sxx > 0 ? Math.sqrt((residual / (points.length - 2)) / sxx) : null;
  const values = points.map((item) => item.y);
  return { start: values[0], end: values.at(-1), min: Math.min(...values), peak: Math.max(...values), slopePerHour, rSquared: total > 0 ? 1 - residual / total : 0, tStatistic: standardError && standardError > 0 ? slopePerHour / standardError : null };
};
const totalHandles = (item) => Object.values(item.activeHandles).reduce((sum, value) => sum + value, 0);
const summarizeMetricSet = (items) => ({
  sampleCount: items.length,
  rss: linearTrend(items, (item) => item.memory.rss),
  heapUsed: linearTrend(items, (item) => item.memory.heapUsed),
  heapTotal: linearTrend(items, (item) => item.memory.heapTotal),
  eventLoopP99Ms: { p50: percentile(items.map((item) => item.eventLoopP99Ms), .5), p99: percentile(items.map((item) => item.eventLoopP99Ms), .99), max: items.length ? Math.max(...items.map((item) => item.eventLoopP99Ms)) : null },
  activeHandles: { start: items.length ? totalHandles(items[0]) : null, max: items.length ? Math.max(...items.map(totalHandles)) : null, end: items.length ? totalHandles(items.at(-1)) : null },
  activeArtifactStreams: { start: items[0]?.resources?.activeArtifactStreams ?? null, max: items.length ? Math.max(...items.map((item) => item.resources.activeArtifactStreams)) : null, end: items.at(-1)?.resources?.activeArtifactStreams ?? null },
  sessions: { start: items[0]?.resources?.appSessions ?? null, max: items.length ? Math.max(...items.map((item) => item.resources.appSessions)) : null, end: items.at(-1)?.resources?.appSessions ?? null },
  virtualSessions: { start: items[0]?.resources?.loadVirtualSessions ?? null, max: items.length ? Math.max(...items.map((item) => item.resources.loadVirtualSessions ?? 0)) : null, end: items.at(-1)?.resources?.loadVirtualSessions ?? null },
  storageAndResources: { start: items[0] ? { storage: items[0].storage, resources: items[0].resources } : null, end: items.at(-1) ? { storage: items.at(-1).storage, resources: items.at(-1).resources } : null }
});
const serverMetricTrends = { warmupSecondsExcluded, ...summarizeMetricSet(metricSet) };
const measuredSamples = samples.slice(measurementSampleStart);
const samplesInStage = (stage) => measuredSamples.filter((item) => { const at = new Date(item.timestamp).getTime(); return at >= new Date(stage.startedAt).getTime() && at <= new Date(stage.finishedAt).getTime(); });
const metricsInStage = (stage) => serverMetrics.filter((item) => { const at = new Date(item.timestamp).getTime(); return at >= new Date(stage.startedAt).getTime() && at <= new Date(stage.finishedAt).getTime(); });
const countsBy = (items, selector) => Object.fromEntries([...new Set(items.map(selector))].map((key) => [key, items.filter((item) => selector(item) === key).length]));
const stageAnalysis = stageRecords.map((stage) => {
  const requests = samplesInStage(stage);
  const metrics = metricsInStage(stage);
  const unexpected = requests.filter((item) => !item.expected && (item.error || item.status >= 400));
  return { ...stage, requestCount: requests.length, throughputPerSecond: requests.length / Math.max(.001, stage.durationSeconds), latencyMs: { p50: percentile(requests.map((item) => item.latencyMs), .5), p95: percentile(requests.map((item) => item.latencyMs), .95), p99: percentile(requests.map((item) => item.latencyMs), .99) }, statuses: countsBy(requests, (item) => String(item.status)), unexpectedCount: unexpected.length, metrics: summarizeMetricSet(metrics) };
});
const cooldownStage = stageAnalysis.find((stage) => stage.name === "cooldown");
const preCooldownMetrics = serverMetrics.filter((item) => cooldownStage && new Date(item.timestamp).getTime() < new Date(cooldownStage.startedAt).getTime());
const preCooldownRssPeak = preCooldownMetrics.length ? Math.max(...preCooldownMetrics.map((item) => item.memory.rss)) : null;
const preCooldownHeapPeak = preCooldownMetrics.length ? Math.max(...preCooldownMetrics.map((item) => item.memory.heapUsed)) : null;
const cooldownRecovery = cooldownStage ? {
  rssBytesRecoveredFromPeak: preCooldownRssPeak === null || cooldownStage.metrics.rss.end === null ? null : preCooldownRssPeak - cooldownStage.metrics.rss.end,
  heapBytesRecoveredFromPeak: preCooldownHeapPeak === null || cooldownStage.metrics.heapUsed.end === null ? null : preCooldownHeapPeak - cooldownStage.metrics.heapUsed.end,
  rssFractionRecoveredFromPeak: preCooldownRssPeak ? (preCooldownRssPeak - cooldownStage.metrics.rss.end) / preCooldownRssPeak : null,
  heapFractionRecoveredFromPeak: preCooldownHeapPeak ? (preCooldownHeapPeak - cooldownStage.metrics.heapUsed.end) / preCooldownHeapPeak : null
} : null;
const Database = (await import("better-sqlite3")).default;
const verificationDb = new Database(dbPath, { readonly: true });
const timingTotal = (jobId) => (verificationDb.prepare("SELECT coalesce(SUM(active_seconds), 0) total FROM job_page_timings WHERE job_session_id = ?").get(jobId)).total;
const timingReconciliation = { firstViewingJobId, expectedFirstViewingSeconds, actualFirstViewingSeconds: timingTotal(firstViewingJobId), secondViewingJobId, expectedSecondViewingSeconds, actualSecondViewingSeconds: timingTotal(secondViewingJobId) };
timingReconciliation.maximumAbsoluteErrorSeconds = Math.max(Math.abs(timingReconciliation.actualFirstViewingSeconds - expectedFirstViewingSeconds), Math.abs(timingReconciliation.actualSecondViewingSeconds - expectedSecondViewingSeconds));
const integrityCheck = verificationDb.pragma("integrity_check", { simple: true });
const foreignKeyViolations = verificationDb.pragma("foreign_key_check");
verificationDb.close();
const lifecyclePath = path.join(reportDir, "lifecycle-resource-groups.json");
fs.writeFileSync(lifecyclePath, JSON.stringify(lifecycleResourceGroups, null, 2));
const lifecycleResourceSummary = { groupCount: lifecycleResourceGroups.length, completedWorkflowCycles, firstBefore: lifecycleResourceGroups[0]?.before ?? null, finalAfter: lifecycleResourceGroups.at(-1)?.after ?? null };
const serverLog = fs.existsSync(path.join(reportDir, "server.log")) ? fs.readFileSync(path.join(reportDir, "server.log"), "utf8") : "";
const sqliteBusyOrLockedErrors = (serverLog.match(/SQLITE_(?:BUSY|LOCKED)/gi) ?? []).length;
const unexpected = samples.filter((item) => !item.expected && (item.error || item.status >= 400));
const unexpectedErrorRate = unexpected.length / Math.max(1, samples.length);
const unexplained5xx = samples.filter((item) => item.status >= 500).length;
const expectedScenarios = ["01-real-login", "02-search-pdf-page-timing", "03-start-pause-resume", "04-exactly-one-claim-race", "05-one-two-active-jobs", "06-admin-assignment-deletion", "07-qc-ipqc-submission-review", "08-engineering-list-publication", "09-qc-documents-pdf", "10-ack-view-sign-downloads", "11-aborted-streams-reconciliation"];
const scenarioCounts = countsBy(samples, (item) => item.scenario);
const realisticStage = stageAnalysis.find((stage) => stage.name === "realistic-sustained");
const stressStage = stageAnalysis.find((stage) => stage.name === "stress-150");
const virtualSessionCoverage = profile !== "endurance" || (
  (realisticStage?.metrics.virtualSessions.max ?? 0) >= 100
  && (stressStage?.metrics.virtualSessions.max ?? 0) >= vus
  && (cooldownStage?.metrics.virtualSessions.end ?? 0) === 0
);
const observedCooldownRecoveredOrPlateaued = !cooldownStage || ((cooldownRecovery?.rssBytesRecoveredFromPeak ?? 0) > 0 && (cooldownRecovery?.heapBytesRecoveredFromPeak ?? 0) > 0) || ((cooldownStage.metrics.rss.slopePerHour ?? 0) <= 0 && (cooldownStage.metrics.heapUsed.slopePerHour ?? 0) <= 0);
const gates = {
  noUnexplained5xx: unexplained5xx === 0,
  noSqliteBusyOrLocked: sqliteBusyOrLockedErrors === 0,
  unexpectedErrorRateBelowPointOnePercent: unexpectedErrorRate < .001,
  noHungArtifactStreams: finalServerMetric?.resources?.activeArtifactStreams === 0,
  timingWithinOneHeartbeat: timingReconciliation.maximumAbsoluteErrorSeconds <= 1,
  openProductionIntervalsReturnedToBaseline: finalServerMetric?.resources?.openProductionIntervals === serverMetrics[0]?.resources?.openProductionIntervals,
  noOpenViewingIntervals: finalServerMetric?.resources?.openJobIntervals === 0,
  realisticEventLoopP99Below50Ms: !realisticStage || realisticStage.metrics.eventLoopP99Ms.p99 < 50,
  allRequiredScenariosExercised: expectedScenarios.every((name) => (scenarioCounts[name] ?? 0) > 0),
  virtualSessionCoverage,
  cooldownRecoveredOrPlateaued: profile !== "endurance" || enduranceScale < 1 || observedCooldownRecoveredOrPlateaued,
  databaseIntegrityOk: integrityCheck === "ok" && foreignKeyViolations.length === 0
};
const summary = { runId, profile, enduranceScale, vus, durationSeconds: seconds, rampDownSeconds, measurementSeconds, reportDir, requestCount: samples.length, measuredRequestCount: measuredSamples.length, completedWorkflowCycles, throughputPerSecond: measuredSamples.length / Math.max(.001, measurementSeconds), latencyMs: { p50: percentile(measuredSamples.map((item) => item.latencyMs), .50), p95: percentile(measuredSamples.map((item) => item.latencyMs), .95), p99: percentile(measuredSamples.map((item) => item.latencyMs), .99) }, statuses: countsBy(samples, (item) => String(item.status)), expectedStatuses: countsBy(samples.filter((item) => item.expected), (item) => String(item.status)), unexpectedStatuses: countsBy(unexpected, (item) => String(item.status)), unexpectedExceptions: unexpected.length, unexpectedErrorRate, unexplained5xx, errors: samples.filter((item) => item.error && !item.expected).length, timeouts: samples.filter((item) => item.error === "timeout-or-abort" && !item.expected).length, sqliteBusyOrLockedErrors, errorsPerCompletedWorkflow: unexpected.length / Math.max(1, completedWorkflowCycles), scenarios: scenarioCounts, stageAnalysis, serverMetricTrends, cooldownRecovery: { ...cooldownRecovery, observedRecoveredOrPlateaued: observedCooldownRecoveredOrPlateaued }, lifecycleResourceSummary, timingReconciliation, databaseChecks: { integrityCheck, foreignKeyViolationCount: foreignKeyViolations.length }, gates, reconciliation: { exactlyOneClaimOwner: true, activeArtifactStreamsReturnedToZero: finalServerMetric?.resources?.activeArtifactStreams === 0, initialServerMetric: serverMetrics[0] ?? null, finalServerMetric }, finished };
fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(args.quiet === "true" ? { summaryPath, requestCount: summary.requestCount, completedWorkflowCycles, latencyMs: summary.latencyMs, unexpectedErrorRate, sqliteBusyOrLockedErrors, gates } : summary, null, 2));
if (Object.values(gates).some((passed) => !passed)) throw new Error(`Load-test gates failed; inspect ${summaryPath}.`);
} finally {
  stopChild();
  if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once("exit", resolve));
  await Promise.all([raw, output].map((stream) => new Promise((resolve) => { if (stream.closed) return resolve(); stream.end(resolve); })));
}
