import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-production-test-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "production.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_PROJECT_ID = "project";
process.env.GOOGLE_CLIENT_ID = `${"123456789012"}-${"productionabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
process.env.GOOGLE_CLIENT_SECRET = ["GOC", "SPX-", "productionSecret_123-ABCdef"].join("");
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { createApp } = await import("../app.js");
const { InstructionRepository, ProductionWorkflowRepository, UserRepository } = await import("../db/repository.js");
const { getDb } = await import("../db/database.js");
const { hashPin } = await import("../services/authService.js");
const { setDocumentProviderOverrideForTests } = await import("../services/documentProvider.js");

setDocumentProviderOverrideForTests(() => ({
  name: "google",
  async validateDocument() {
    return undefined;
  },
  getEditUrl(documentId: string) {
    return `https://docs.google.com/document/d/${documentId}/edit`;
  },
  async exportAsPdf() {
    return Buffer.from("%PDF-1.4\n% qc google document\n");
  }
}));

const app = createApp();
const users = new UserRepository();
const instructions = new InstructionRepository();
const production = new ProductionWorkflowRepository();

async function request(pathname: string, init?: RequestInit) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) }
    });
    const text = await response.text();
    let body: any;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    return { response, body };
  } finally {
    server.close();
  }
}

function createInstruction(assemblyNumber: string, jobType = "Mechanical") {
  return instructions.createInstruction({
    title: `Instruction ${assemblyNumber}`,
    partNumber: assemblyNumber,
    jobType,
    workOrderPattern: "",
    formalRevision: "A",
    sourceProvider: "google",
    sourceDocumentId: `doc-${assemblyNumber}`,
    sourceDocumentUrl: `https://docs.google.com/document/d/doc-${assemblyNumber}/edit`
  });
}

function createMechanicalTechnician(input: { displayName: string; pinHash: string; mustChangePin: boolean; role?: "technician" | "core_technician" | "qc"; email?: string }) {
  const user = users.createTechnician(input);
  const mechanical = users.listTeams().find((team) => team.jobType === "Mechanical")!;
  users.setUserTeams(user.id, [mechanical.id]);
  return users.getUser(user.id)!;
}

function setLatestProductionIntervalSeconds(jobId: string, seconds: number) {
  getDb().prepare(
    `UPDATE production_job_timing_intervals
     SET started_at = datetime(ended_at, ?)
     WHERE id = (
       SELECT id FROM production_job_timing_intervals
       WHERE production_job_id = ? AND ended_at IS NOT NULL
       ORDER BY rowid DESC LIMIT 1
     )`
  ).run(`-${seconds} seconds`, jobId);
}

function productionSeconds(jobId: string) {
  return Number((getDb().prepare(
    `SELECT coalesce(SUM(strftime('%s', ended_at) - strftime('%s', started_at)), 0) AS seconds
     FROM production_job_timing_intervals
     WHERE production_job_id = ? AND ended_at IS NOT NULL`
  ).get(jobId) as { seconds: number }).seconds);
}

test("technician teams filter production jobs by overlap while unassigned legacy jobs stay hidden", async () => {
  const seededTeams = users.listTeams();
  const mechanical = seededTeams.find((team) => team.name === "Mechanical")!;
  const electrical = seededTeams.find((team) => team.name === "Electrical")!;
  assert.ok(mechanical);
  assert.ok(electrical);

  const mechanicalTech = users.createTechnician({ displayName: "Mechanical Team Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const electricalTech = users.createTechnician({ displayName: "Electrical Team Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const multiTeamTech = users.createTechnician({ displayName: "Multi Team Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const noTeamTech = users.createTechnician({ displayName: "No Team Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  users.setUserTeams(mechanicalTech.id, [mechanical.id]);
  users.setUserTeams(electricalTech.id, [electrical.id]);

  const assigned = await request(`/api/users/${multiTeamTech.id}/teams`, {
    method: "PUT",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({ teamIds: [mechanical.id, electrical.id] })
  });
  assert.equal(assigned.response.status, 200);
  assert.deepEqual(assigned.body.data.teams.map((team: { name: string }) => team.name).sort(), ["Electrical", "Mechanical"]);

  const createTeamJob = (assembly: string, teamIds: string[], jobType = "Mechanical") => {
    const instruction = createInstruction(assembly, jobType);
    return production.createJob({
      instructionId: instruction.id,
      workOrderNumber: `WO-${assembly}`,
      assignedGroup: "floor",
      priority: "normal",
      requiredTeamIds: teamIds
    });
  };
  const mechanicalJob = createTeamJob("TEAM-MECHANICAL", [mechanical.id]);
  const electricalJob = createTeamJob("TEAM-ELECTRICAL", [electrical.id], "Electrical");
  const multiTeamJob = createTeamJob("TEAM-MULTI", [mechanical.id, electrical.id]);
  const legacyJob = createTeamJob("TEAM-LEGACY", [], "General");

  const idsFor = (userId: string) => new Set(production.listJobs({ user: users.getUser(userId)!, scope: "all" }).map((job) => job!.id));
  const mechanicalIds = idsFor(mechanicalTech.id);
  assert.equal(mechanicalIds.has(mechanicalJob.id), true);
  assert.equal(mechanicalIds.has(multiTeamJob.id), true);
  assert.equal(mechanicalIds.has(electricalJob.id), false);
  assert.equal(mechanicalIds.has(legacyJob.id), false);

  const multiIds = idsFor(multiTeamTech.id);
  assert.equal(multiIds.has(mechanicalJob.id), true);
  assert.equal(multiIds.has(electricalJob.id), true);
  assert.equal(multiIds.has(multiTeamJob.id), true);

  const noTeamIds = idsFor(noTeamTech.id);
  assert.equal(noTeamIds.has(legacyJob.id), false);
  assert.equal(noTeamIds.has(mechanicalJob.id), false);
  assert.equal(noTeamIds.has(electricalJob.id), false);

  const manager = users.createGoogleAccount({ displayName: "Team Production Manager", email: "team-production-manager@example.com", role: "production_manager" });
  const managerIds = new Set(production.listJobs({ user: manager, scope: "all" }).map((job) => job!.id));
  assert.equal(managerIds.has(mechanicalJob.id), true);
  assert.equal(managerIds.has(electricalJob.id), true);
  assert.deepEqual(multiTeamJob.teams.map((team) => team.name).sort(), ["Electrical", "Mechanical"]);

  assert.throws(() => production.startJob(electricalJob.id, users.getUser(mechanicalTech.id)!), (error: unknown) => (error as { code?: string }).code === "PRODUCTION_JOB_NOT_ELIGIBLE");
});

test("production job creation accepts stable legacy instruction IDs used by seeded and migrated MWIs", async () => {
  const instruction = createInstruction("LEGACY-ID-100");
  const legacyInstructionId = "legacy-mwi-production-100";
  getDb().prepare("UPDATE instructions SET id = ? WHERE id = ?").run(legacyInstructionId, instruction.id);

  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: legacyInstructionId, workOrderNumber: "WO-LEGACY-100", assignedGroup: "floor", priority: "normal" })
  });

  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.instructionId, legacyInstructionId);
  assert.equal(created.body.data.jobType, "Mechanical");
  assert.equal(created.body.data.workOrderNumber, "WO-LEGACY-100");
  assert.deepEqual(created.body.data.teams.map((team: { name: string }) => team.name), ["Mechanical"]);
});

test("job type automatically requires its team while preserving additional selected teams", () => {
  const teams = users.listTeams();
  const electrical = teams.find((team) => team.jobType === "Electrical")!;
  const batteries = teams.find((team) => team.jobType === "Batteries")!;
  const instruction = createInstruction("JOB-TYPE-TEAM-100", "Electrical");
  const job = production.createJob({
    instructionId: instruction.id,
    workOrderNumber: "WO-JOB-TYPE-TEAM-100",
    assignedGroup: "floor",
    priority: "normal",
    requiredTeamIds: [batteries.id]
  });
  assert.deepEqual(job.teams.map((team) => team.id).sort(), [batteries.id, electrical.id].sort());
  assert.equal(job.originTeamId, electrical.id);
  assert.equal(job.originTeamName, "Electrical");
  instructions.updateInstruction(instruction.id, { jobType: "Batteries" });
  const historicalJob = production.getJob(job.id)!;
  assert.equal(historicalJob.jobType, "Electrical");
  assert.equal(historicalJob.originTeamId, electrical.id);
  assert.deepEqual(historicalJob.teams.map((team) => team.id).sort(), [batteries.id, electrical.id].sort());
});

test("new team names become job types and automatically target their production team", () => {
  const composites = users.createTeam("Composites");
  assert.equal(composites.jobType, "Composites");
  const instruction = createInstruction("DYNAMIC-JOB-TYPE-100", "Composites");
  const job = production.createJob({
    instructionId: instruction.id,
    workOrderNumber: "WO-DYNAMIC-JOB-TYPE-100",
    assignedGroup: "floor",
    priority: "normal"
  });
  assert.deepEqual(job.teams.map((team) => team.id), [composites.id]);
  assert.throws(() => users.deleteTeam(composites.id), (error: unknown) => (error as { code?: string }).code === "TEAM_HAS_ACTIVE_JOBS");
  getDb().prepare("UPDATE production_jobs SET status = 'COMPLETE', completed_at = CURRENT_TIMESTAMP WHERE id = ?").run(job.id);
  users.deleteTeam(composites.id);
  assert.equal(users.listTeams().some((team) => team.id === composites.id), false);
  assert.equal(instructions.getInstruction(instruction.id)?.jobType, "General");
});

test("team Delete is authorized, transactional, and preserves completed-job history", async () => {
  const team = users.createTeam(`Delete Team ${Date.now()}`);
  const member = users.createTechnician({ displayName: `Delete Team Member ${Date.now()}`, pinHash: await hashPin("1234"), mustChangePin: false });
  users.setUserTeams(member.id, [team.id]);
  const instruction = createInstruction(`DELETE-TEAM-${Date.now()}`, team.name);
  const job = production.createJob({ instructionId: instruction.id, workOrderNumber: `WO-${Date.now()}`, assignedGroup: "floor", priority: "normal" });

  const denied = await request(`/api/users/teams/${team.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "technician" } });
  assert.equal(denied.response.status, 403);
  const blocked = await request(`/api/users/teams/${team.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(blocked.response.status, 409);
  assert.equal(blocked.body.code, "TEAM_HAS_ACTIVE_JOBS");

  getDb().prepare("UPDATE production_jobs SET status = 'COMPLETE', completed_at = CURRENT_TIMESTAMP WHERE id = ?").run(job.id);
  const deleted = await request(`/api/users/teams/${team.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(deleted.response.status, 204);
  assert.ok(users.getUser(member.id));
  assert.deepEqual(users.getUser(member.id)?.teams, []);
  assert.equal(users.listTeams().some((item) => item.id === team.id), false);
  assert.equal((getDb().prepare("SELECT COUNT(*) AS count FROM production_job_teams WHERE production_job_id = ? AND team_id = ?").get(job.id, team.id) as { count: number }).count, 1);
  assert.deepEqual(getDb().pragma("foreign_key_check"), []);
});

test("production job is claimed atomically and submitted to QC before QC completion", async () => {
  const instruction = createInstruction("PROD-100");
  const technician = createMechanicalTechnician({ displayName: "Floor Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const other = createMechanicalTechnician({ displayName: "Other Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "QC Reviewer", email: "qc-reviewer-prod-100@example.com", role: "qc" });

  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "wo-prod-100", assignedGroup: "floor", priority: "high" })
  });
  assert.equal(created.response.status, 201);
  const jobId = created.body.data.id as string;

  const started = await request(`/api/production/jobs/${jobId}/start`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id }
  });
  assert.equal(started.response.status, 200);
  assert.equal(started.body.data.status, "IN_PROGRESS");
  assert.equal(started.body.data.startedByTechnicianId, technician.id);
  assert.equal(started.body.data.startedByTechnicianName, "Floor Tech");
  assert.equal(typeof started.body.data.accumulatedExecutionSeconds, "number");
  assert.equal(typeof started.body.data.activeExecutionStartedAt, "string");

  const stolen = await request(`/api/production/jobs/${jobId}/start`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": other.id }
  });
  assert.equal(stolen.response.status, 409);

  const submitted = await request(`/api/production/jobs/${jobId}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id }
  });
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.body.data.status, "AWAITING_QC");

  const passed = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(passed.response.status, 200);
  assert.equal(passed.body.data.status, "COMPLETE");
  assert.equal(passed.body.data.qcResult, "pass");
});

test("production assignment is untimed, concurrent Start has one owner, and only that owner can mutate", async () => {
  const instruction = createInstruction("OWNERSHIP-100");
  const first = createMechanicalTechnician({ displayName: "Owner Candidate One", pinHash: await hashPin("1234"), mustChangePin: false });
  const second = createMechanicalTechnician({ displayName: "Owner Candidate Two", pinHash: await hashPin("1234"), mustChangePin: false });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "  wo   ownership-100  ", assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.status, "AVAILABLE");
  assert.equal(created.body.data.statusLabel, "Picked");
  assert.equal(created.body.data.workOrderNumber, "WO OWNERSHIP-100");
  const jobId = created.body.data.id as string;
  assert.equal((production as any).countOpenTimingIntervals(jobId), 0);

  const [firstStart, secondStart] = await Promise.all([
    request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": first.id } }),
    request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": second.id } })
  ]);
  assert.deepEqual([firstStart.response.status, secondStart.response.status].sort(), [200, 409]);
  const winner = firstStart.response.status === 200 ? first : second;
  const loser = winner.id === first.id ? second : first;
  assert.equal((production as any).countOpenTimingIntervals(jobId), 1);

  const deniedPause = await request(`/api/production/jobs/${jobId}/pause`, { method: "POST", headers: { "x-mwi-test-user-id": loser.id } });
  assert.equal(deniedPause.response.status, 403);
  assert.equal(deniedPause.body.code, "PRODUCTION_JOB_OWNER_REQUIRED");
  const paused = await request(`/api/production/jobs/${jobId}/pause`, { method: "POST", headers: { "x-mwi-test-user-id": winner.id } });
  assert.equal(paused.response.status, 200);
  assert.equal((production as any).countOpenTimingIntervals(jobId), 0);

  const deniedResume = await request(`/api/production/jobs/${jobId}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": loser.id } });
  assert.equal(deniedResume.response.status, 403);
  const resumed = await request(`/api/production/jobs/${jobId}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": winner.id } });
  assert.equal(resumed.response.status, 200);
  assert.equal((production as any).countOpenTimingIntervals(jobId), 1);

  const deniedSubmit = await request(`/api/production/jobs/${jobId}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": loser.id } });
  assert.equal(deniedSubmit.response.status, 403);
  assert.equal(deniedSubmit.body.code, "PRODUCTION_JOB_OWNER_REQUIRED");

  getDb().prepare("DELETE FROM production_job_timing_intervals WHERE production_job_id = ? AND ended_at IS NULL").run(jobId);
  assert.equal((production as any).countOpenTimingIntervals(jobId), 0);
  const repaired = await request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": winner.id } });
  assert.equal(repaired.response.status, 200);
  assert.equal(typeof repaired.body.data.activeExecutionStartedAt, "string");
  assert.equal((production as any).countOpenTimingIntervals(jobId), 1);
});

test("new jobs require a normalized work order, bind same-instruction orders, reject reassignment, and search all fields", async () => {
  const firstInstruction = createInstruction("WORK-ORDER-ASM");
  const secondInstruction = createInstruction("WORK-ORDER-OTHER");
  const missing = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: firstInstruction.id, assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(missing.response.status, 400);

  const first = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: firstInstruction.id, workOrderNumber: "  wo-550  ", assignedGroup: "floor", priority: "normal" })
  });
  const sameInstruction = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: firstInstruction.id, workOrderNumber: "WO-550", assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(first.response.status, 201);
  assert.equal(sameInstruction.response.status, 201);
  assert.equal(sameInstruction.body.data.workOrderId, first.body.data.workOrderId);
  const secondOrder = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: firstInstruction.id, workOrderNumber: "WO-551", assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(secondOrder.response.status, 201);

  const conflict = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: secondInstruction.id, workOrderNumber: "wo-550", assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.body.code, "WORK_ORDER_INSTRUCTION_CONFLICT");

  for (const search of ["WORK-ORDER-ASM", "Instruction WORK-ORDER-ASM", "wo-550"]) {
    const result = await request(`/api/production/jobs?search=${encodeURIComponent(search)}`, { headers: { "x-mwi-test-role": "production_manager" } });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.data.some((job: { id: string }) => job.id === first.body.data.id), true);
  }
  const library = await request("/api/technician/instructions/search?search=wo-550", { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(library.response.status, 200);
  const workOrderMatch = library.body.data.find((row: { assemblyNumber: string }) => row.assemblyNumber === "WORK-ORDER-ASM");
  assert.deepEqual({ ...workOrderMatch, jobId: undefined }, {
    assemblyNumber: "WORK-ORDER-ASM",
    title: "Instruction WORK-ORDER-ASM",
    workOrderNumber: "WO-550",
    jobId: undefined
  });
  assert.equal([first.body.data.id, sameInstruction.body.data.id].includes(workOrderMatch.jobId), true);
  for (const search of ["WORK-ORDER-ASM", "Instruction WORK-ORDER-ASM"]) {
    const instructionLibrary = await request(`/api/technician/instructions/search?search=${encodeURIComponent(search)}`, { headers: { "x-mwi-test-role": "production_manager" } });
    const matches = instructionLibrary.body.data.filter((row: { assemblyNumber: string }) => row.assemblyNumber === "WORK-ORDER-ASM");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].workOrderNumber, null);
  }

  const wildcardInstruction = createInstruction("LITERAL_UNDERSCORE");
  await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: wildcardInstruction.id, workOrderNumber: "WO_LITERAL%VALUE", assignedGroup: "floor", priority: "normal" })
  });
  const literal = await request(`/api/technician/instructions/search?search=${encodeURIComponent("LITERAL_")}`, { headers: { "x-mwi-test-role": "production_manager" } });
  assert.deepEqual(literal.body.data.map((row: { assemblyNumber: string }) => row.assemblyNumber), ["LITERAL_UNDERSCORE"]);
});

test("administrators can manage but cannot execute technician or QC workflow", async () => {
  const instruction = createInstruction("ADMIN-NO-WORKFLOW");
  const technician = createMechanicalTechnician({ displayName: "Admin Boundary Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-ADMIN-NO-WORKFLOW", assignedGroup: "floor", priority: "normal" })
  });
  assert.equal((await request(`/api/production/jobs/${created.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-role": "administrator" } })).response.status, 403);
  await request(`/api/production/jobs/${created.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${created.body.data.id}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal((await request(`/api/qc/jobs/${created.body.data.id}/claim`, { method: "POST", headers: { "x-mwi-test-role": "administrator" } })).response.status, 403);
  assert.equal((await request(`/api/qc/jobs/${created.body.data.id}/review`, { method: "POST", headers: { "x-mwi-test-role": "administrator" }, body: JSON.stringify({ result: "pass" }) })).response.status, 403);
  assert.equal((await request("/api/technician/timing", { method: "POST", headers: { "x-mwi-test-role": "administrator" }, body: JSON.stringify({}) })).response.status, 403);
  assert.equal((await request("/api/technician/jobs/start", { method: "POST", headers: { "x-mwi-test-role": "administrator" }, body: JSON.stringify({}) })).response.status, 403);
});

test("production managers have read-only current instruction access without technician job access", async () => {
  const instruction = createInstruction("MANAGER-READ-100");
  const resolved = await request(`/api/technician/resolve?assemblyNumber=${instruction.assemblyNumber}`, { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(resolved.response.status, 200);
  const currentPdf = await request(`/api/instructions/${instruction.id}/pdf`, { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(currentPdf.response.status, 404);
  assert.notEqual(currentPdf.body?.error, "Access denied.");
  const jobs = await request("/api/technician/jobs", { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(jobs.response.status, 403);
});

test("engineering managers archive production jobs and archived jobs retain an audit snapshot", async () => {
  const instruction = createInstruction("DELETE-JOB-100");
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-DELETE-JOB-100", assignedGroup: "floor", priority: "normal" })
  });
  const denied = await request(`/api/production/jobs/${created.body.data.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(denied.response.status, 403);
  const archived = await request(`/api/production/jobs/${created.body.data.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(archived.response.status, 204);
  assert.equal((await request(`/api/production/jobs/${created.body.data.id}`, { method: "DELETE", headers: { "x-mwi-test-role": "engineer" } })).response.status, 204);
  assert.equal(production.countJobDeletionAudits(created.body.data.id), 1);
  const active = await request("/api/production/jobs", { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal(active.body.data.some((job: { id: string }) => job.id === created.body.data.id), false);
  const audit = (production as any).getJobDeletionAudit(created.body.data.id);
  assert.equal(audit.workOrderNumberSnapshot, "WO-DELETE-JOB-100");
  assert.equal(audit.assemblyNumberSnapshot, "DELETE-JOB-100");
});

test("engineers can assign production jobs", async () => {
  const instruction = createInstruction("ADMIN-PROD-100");
  const technician = createMechanicalTechnician({ displayName: "Assigned Admin Tech", pinHash: await hashPin("1234"), mustChangePin: false });

  const engineerCreated = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({
      instructionId: instruction.id,
      workOrderNumber: " wo-admin-prod-100 ",
      assignedTechnicianId: technician.id,
      assignedGroup: "floor",
      priority: "high",
      dueDate: "2026-08-15",
      notes: "Admin assignment note"
    })
  });
  assert.equal(engineerCreated.response.status, 201);
  assert.equal(engineerCreated.body.data.status, "ASSIGNED");
  assert.equal(engineerCreated.body.data.statusLabel, "Picked");
  assert.equal(engineerCreated.body.data.workOrderNumber, "WO-ADMIN-PROD-100");
  assert.equal(typeof engineerCreated.body.data.workOrderId, "string");
  assert.equal(engineerCreated.body.data.assignedTechnicianId, technician.id);
  assert.equal(engineerCreated.body.data.priority, "high");
  assert.equal(engineerCreated.body.data.dueDate, "2026-08-15");
  assert.equal(engineerCreated.body.data.notes, "Admin assignment note");
  assert.equal(Boolean(engineerCreated.body.data.assignedAt), true);
});

test("explicit QC and IPQC submissions are idempotent and drive review outcomes", async () => {
  const qcInstruction = createInstruction("REVIEW-QC-100");
  const ipqcInstruction = createInstruction("REVIEW-IPQC-100");
  instructions.setRequiresIpqc(ipqcInstruction.id, true);
  const technician = createMechanicalTechnician({ displayName: "Review Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "Review QC", email: "review-qc@example.com", role: "qc" });

  const qcJob = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: qcInstruction.id, workOrderNumber: "WO-REVIEW-QC-100", assignedGroup: "floor", priority: "normal" })
  });
  await request(`/api/production/jobs/${qcJob.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const qcSubmitted = await request(`/api/production/jobs/${qcJob.body.data.id}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "QC" })
  });
  const qcRepeated = await request(`/api/production/jobs/${qcJob.body.data.id}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "QC" })
  });
  assert.equal(qcSubmitted.response.status, 200);
  assert.equal(qcRepeated.response.status, 200);
  assert.equal(qcSubmitted.body.data.submittedReviewType, "QC");
  assert.equal(qcSubmitted.body.data.status, "AWAITING_QC");
  assert.equal(qcSubmitted.body.data.completedAt, null);
  assert.equal(production.countOpenTimingIntervals(qcJob.body.data.id), 0);
  const qcPassed = await request(`/api/qc/jobs/${qcJob.body.data.id}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(qcPassed.body.data.status, "COMPLETE");

  const ipqcJob = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: ipqcInstruction.id, workOrderNumber: "WO-REVIEW-IPQC-100", assignedGroup: "floor", priority: "normal" })
  });
  await request(`/api/production/jobs/${ipqcJob.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const ipqcSubmitted = await request(`/api/production/jobs/${ipqcJob.body.data.id}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "IPQC" })
  });
  assert.equal(ipqcSubmitted.response.status, 200);
  assert.equal(ipqcSubmitted.body.data.submittedReviewType, "IPQC");
  assert.equal(ipqcSubmitted.body.data.status, "AWAITING_QC");
  assert.equal(ipqcSubmitted.body.data.completedAt, null);
  assert.equal(production.countOpenTimingIntervals(ipqcJob.body.data.id), 0);
  const ipqcPassed = await request(`/api/qc/jobs/${ipqcJob.body.data.id}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(ipqcPassed.body.data.status, "PAUSED");
  assert.equal(ipqcPassed.body.data.completedAt, null);
  assert.equal(ipqcPassed.body.data.submittedReviewType, "QC");
  assert.equal(production.countOpenTimingIntervals(ipqcJob.body.data.id), 0);
  await request(`/api/production/jobs/${ipqcJob.body.data.id}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const cannotRegress = await request(`/api/production/jobs/${ipqcJob.body.data.id}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "IPQC" })
  });
  assert.equal(cannotRegress.body.data.submittedReviewType, "QC");
});

test("QC and IPQC submission require an explicitly running owner job", async () => {
  const instruction = createInstruction("REVIEW-RUNNING-ONLY-100");
  const technician = createMechanicalTechnician({ displayName: "Running Review Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-REVIEW-RUNNING-ONLY-100", assignedGroup: "floor", priority: "normal" })
  });
  const jobId = created.body.data.id as string;

  const pickedSubmit = await request(`/api/production/jobs/${jobId}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "QC" })
  });
  assert.equal(pickedSubmit.response.status, 403);

  await request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${jobId}/pause`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const pausedSubmit = await request(`/api/production/jobs/${jobId}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "IPQC" })
  });
  assert.equal(pausedSubmit.response.status, 409);
  assert.equal(pausedSubmit.body.code, "PRODUCTION_JOB_NOT_SUBMITTABLE");
  assert.equal(production.getJob(jobId)?.status, "PAUSED");
  assert.equal(production.countOpenTimingIntervals(jobId), 0);
});

test("QC timing opens on claim, preserves ownership, survives reload, and separates IPQC from final QC", async () => {
  const instruction = createInstruction("QC-TIMING-100");
  instructions.setRequiresIpqc(instruction.id, true);
  const technician = createMechanicalTechnician({ displayName: "QC Timing Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const ipqcReviewer = users.createGoogleAccount({ displayName: "IPQC Timer", email: "ipqc-timer@example.com", role: "qc" });
  const finalReviewer = users.createGoogleAccount({ displayName: "Final QC Timer", email: "final-qc-timer@example.com", role: "qc" });
  const job = production.createJob({
    instructionId: instruction.id,
    workOrderNumber: "WO-QC-TIMING-100",
    assignedGroup: "floor",
    priority: "normal"
  });

  production.startJob(job.id, technician);
  const queued = production.submitToQc(job.id, technician, "IPQC")!;
  assert.deepEqual(queued.qcTiming, {
    ipqcCompletedSeconds: 0,
    finalQcCompletedSeconds: 0,
    activeReviewType: null,
    activeStartedAt: null
  });

  const claimed = production.claimQcReview(job.id, ipqcReviewer)!;
  assert.equal(claimed.qcTiming.activeReviewType, "IPQC");
  assert.equal(typeof claimed.qcTiming.activeStartedAt, "string");
  assert.equal(production.countOpenQcTimingIntervals(job.id), 1);
  assert.equal(production.claimQcReview(job.id, ipqcReviewer)?.qcTiming.activeStartedAt, claimed.qcTiming.activeStartedAt);
  assert.equal(production.countOpenQcTimingIntervals(job.id), 1);
  assert.equal(production.getJob(job.id)?.qcTiming.activeStartedAt, claimed.qcTiming.activeStartedAt);
  assert.throws(() => production.claimQcReview(job.id, finalReviewer), (error: unknown) => (error as { code?: string }).code === "QC_REVIEW_CLAIM_CONFLICT");
  assert.throws(() => production.qcReview(job.id, finalReviewer, { result: "pass" }), (error: unknown) => (error as { code?: string }).code === "QC_REVIEW_OWNER_REQUIRED");

  getDb().prepare("UPDATE qc_timing_intervals SET started_at = datetime('now', '-120 seconds') WHERE production_job_id = ? AND ended_at IS NULL").run(job.id);
  const ipqcPassed = production.qcReview(job.id, ipqcReviewer, { result: "pass" })!;
  assert.equal(ipqcPassed.status, "PAUSED");
  assert.equal(ipqcPassed.qcTiming.activeStartedAt, null);
  assert.ok(ipqcPassed.qcTiming.ipqcCompletedSeconds >= 119);
  assert.equal(ipqcPassed.qcTiming.finalQcCompletedSeconds, 0);
  assert.equal(production.countOpenQcTimingIntervals(job.id), 0);

  production.resumeJob(job.id, technician);
  production.submitToQc(job.id, technician, "QC");
  production.claimQcReview(job.id, finalReviewer);
  getDb().prepare("UPDATE qc_timing_intervals SET started_at = datetime('now', '-180 seconds') WHERE production_job_id = ? AND ended_at IS NULL").run(job.id);
  const completed = production.qcReview(job.id, finalReviewer, { result: "pass" })!;
  assert.equal(completed.status, "COMPLETE");
  assert.equal(completed.qcTiming.activeStartedAt, null);
  assert.ok(completed.qcTiming.ipqcCompletedSeconds >= 119);
  assert.ok(completed.qcTiming.finalQcCompletedSeconds >= 179);
  assert.equal(production.countOpenQcTimingIntervals(job.id), 0);

  const failedJob = production.createJob({
    instructionId: instruction.id,
    workOrderNumber: "WO-QC-TIMING-FAIL",
    assignedGroup: "floor",
    priority: "normal"
  });
  production.startJob(failedJob.id, technician);
  production.submitToQc(failedJob.id, technician, "QC");
  production.claimQcReview(failedJob.id, finalReviewer);
  const failed = production.qcReview(failedJob.id, finalReviewer, { result: "fail", notes: "Dimension out of tolerance" })!;
  assert.equal(failed.status, "QC_FAILED");
  assert.equal(failed.qcTiming.activeStartedAt, null);
  assert.equal(production.countOpenQcTimingIntervals(failedJob.id), 0);
});

test("QC reviewers pause, resume, stop, and atomically review their claimed job before the next queued job", async () => {
  const technician = createMechanicalTechnician({ displayName: "QC Controls Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "QC Controls Reviewer", email: `qc-controls-${crypto.randomUUID()}@example.com`, role: "qc" });
  const otherReviewer = users.createGoogleAccount({ displayName: "QC Controls Other", email: `qc-controls-other-${crypto.randomUUID()}@example.com`, role: "qc" });
  const queue = (assembly: string, priority: "normal" | "high") => {
    const instruction = createInstruction(assembly);
    const job = production.createJob({ instructionId: instruction.id, workOrderNumber: `WO-${assembly}`, assignedGroup: "floor", priority });
    production.startJob(job.id, technician);
    return production.submitToQc(job.id, technician, "QC")!;
  };
  const owned = queue(`QC-CONTROLS-${crypto.randomUUID()}`, "normal");
  const queued = queue(`QC-NEXT-${crypto.randomUUID()}`, "high");

  assert.equal((await request(`/api/qc/jobs/${owned.id}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": reviewer.id } })).response.status, 200);
  const paused = await request(`/api/qc/jobs/${owned.id}/pause`, { method: "POST", headers: { "x-mwi-test-user-id": reviewer.id } });
  assert.equal(paused.response.status, 200);
  assert.equal(paused.body.data.qcTiming.activeStartedAt, null);
  assert.equal(production.countOpenQcTimingIntervals(owned.id), 0);

  const prior = await request("/api/qc/jobs/review-next", {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ orderedJobIds: [queued.id] })
  });
  assert.equal(prior.response.status, 200);
  assert.equal(prior.body.data.id, owned.id);
  assert.equal(prior.body.data.qcTiming.activeStartedAt, null);

  const resumed = await request(`/api/qc/jobs/${owned.id}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": reviewer.id } });
  assert.equal(resumed.response.status, 200);
  assert.equal(typeof resumed.body.data.qcTiming.activeStartedAt, "string");
  assert.equal(production.countOpenQcTimingIntervals(owned.id), 1);

  const stopped = await request(`/api/qc/jobs/${owned.id}/stop`, { method: "POST", headers: { "x-mwi-test-user-id": reviewer.id } });
  assert.equal(stopped.response.status, 200);
  assert.equal(stopped.body.data.qcReviewerId, null);
  assert.equal(stopped.body.data.qcTiming.activeStartedAt, null);
  assert.equal(production.countOpenQcTimingIntervals(owned.id), 0);

  const next = await request("/api/qc/jobs/review-next", {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ orderedJobIds: [queued.id, owned.id] })
  });
  assert.equal(next.response.status, 200);
  assert.equal(next.body.data.id, queued.id);
  assert.equal(next.body.data.qcReviewerId, reviewer.id);

  const conflict = await request(`/api/qc/jobs/${queued.id}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": otherReviewer.id } });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.body.code, "QC_REVIEW_CLAIM_CONFLICT");
});

test("IPQC failure, IPQC pass, final-QC failure, and final pass preserve one job and accumulate only explicit technician work", async () => {
  const instruction = createInstruction("REWORK-SEQUENCE-100");
  instructions.setRequiresIpqc(instruction.id, true);
  const technician = createMechanicalTechnician({ displayName: "Rework Sequence Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "Rework Sequence QC", email: "rework-sequence-qc@example.com", role: "qc" });
  const job = production.createJob({ instructionId: instruction.id, workOrderNumber: "WO-REWORK-SEQUENCE-100", assignedGroup: "floor", priority: "normal" });

  production.startJob(job.id, technician);
  production.submitToQc(job.id, technician, "IPQC");
  setLatestProductionIntervalSeconds(job.id, 2400);
  assert.equal(production.countOpenTimingIntervals(job.id), 0);
  assert.equal(production.qcReview(job.id, reviewer, { result: "fail", notes: "IPQC dimension correction" })?.status, "QC_FAILED");
  assert.equal(production.countOpenTimingIntervals(job.id), 0);

  production.resumeJob(job.id, technician);
  assert.equal(production.countOpenTimingIntervals(job.id), 1);
  production.submitToQc(job.id, technician, "IPQC");
  setLatestProductionIntervalSeconds(job.id, 480);
  const ipqcPassed = production.qcReview(job.id, reviewer, { result: "pass" })!;
  assert.equal(ipqcPassed.status, "PAUSED");
  assert.equal(ipqcPassed.submittedReviewType, "QC");
  assert.equal(ipqcPassed.completedAt, null);
  assert.equal(production.countOpenTimingIntervals(job.id), 0);

  production.resumeJob(job.id, technician);
  production.submitToQc(job.id, technician, "QC");
  setLatestProductionIntervalSeconds(job.id, 360);
  const finalFailed = production.qcReview(job.id, reviewer, { result: "fail", notes: "Final inspection correction" })!;
  assert.equal(finalFailed.status, "QC_FAILED");
  assert.equal(finalFailed.reworkCount, 2);
  assert.equal(finalFailed.completedAt, null);
  assert.equal(production.countOpenTimingIntervals(job.id), 0);

  production.resumeJob(job.id, technician);
  production.submitToQc(job.id, technician, "QC");
  setLatestProductionIntervalSeconds(job.id, 240);
  const complete = production.qcReview(job.id, reviewer, { result: "pass" })!;
  assert.equal(complete.status, "COMPLETE");
  assert.equal(complete.startedByTechnicianId, technician.id);
  assert.equal(production.countOpenTimingIntervals(job.id), 0);
  assert.equal(productionSeconds(job.id), 3480);

  const decisions = getDb().prepare(
    `SELECT review_type AS reviewType, end_reason AS result, decision_notes AS notes
     FROM qc_timing_intervals WHERE production_job_id = ? AND end_reason IN ('pass', 'fail') ORDER BY rowid`
  ).all(job.id) as Array<{ reviewType: string; result: string; notes: string | null }>;
  assert.deepEqual(decisions, [
    { reviewType: "IPQC", result: "fail", notes: "IPQC dimension correction" },
    { reviewType: "IPQC", result: "pass", notes: null },
    { reviewType: "QC", result: "fail", notes: "Final inspection correction" },
    { reviewType: "QC", result: "pass", notes: null }
  ]);
  assert.equal(decisions.filter((decision) => decision.result === "fail").length, 2);
  assert.equal((getDb().prepare("SELECT COUNT(*) AS count FROM production_jobs WHERE id = ? AND status = 'COMPLETE'").get(job.id) as { count: number }).count, 1);
});

test("repeated final-QC failures retain all correction intervals and decision events on one completed job", async () => {
  const instruction = createInstruction("REPEATED-FINAL-FAIL-100");
  const technician = createMechanicalTechnician({ displayName: "Repeated Final Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "Repeated Final QC", email: "repeated-final-qc@example.com", role: "qc" });
  const job = production.createJob({ instructionId: instruction.id, workOrderNumber: "WO-REPEATED-FINAL-FAIL-100", assignedGroup: "floor", priority: "normal" });
  for (const [index, seconds] of [600, 300, 180].entries()) {
    if (index === 0) production.startJob(job.id, technician);
    else production.resumeJob(job.id, technician);
    production.submitToQc(job.id, technician, "QC");
    setLatestProductionIntervalSeconds(job.id, seconds);
    const result = index < 2 ? "fail" : "pass";
    const reviewed = production.qcReview(job.id, reviewer, { result, notes: result === "fail" ? `Correction ${index + 1}` : undefined })!;
    assert.equal(production.countOpenTimingIntervals(job.id), 0);
    assert.equal(reviewed.status, result === "pass" ? "COMPLETE" : "QC_FAILED");
  }
  assert.equal(productionSeconds(job.id), 1080);
  assert.equal(production.getJob(job.id)?.reworkCount, 2);
  const counts = getDb().prepare(
    `SELECT SUM(end_reason = 'fail') AS fails, SUM(end_reason = 'pass') AS passes
     FROM qc_timing_intervals WHERE production_job_id = ?`
  ).get(job.id) as { fails: number; passes: number };
  assert.deepEqual({ fails: Number(counts.fails), passes: Number(counts.passes) }, { fails: 2, passes: 1 });
});

test("QC dashboard only lists submitted QC jobs and links instructions", async () => {
  const waitingInstruction = createInstruction("QC-100");
  const ordinaryInstruction = createInstruction("QC-101");
  const technician = createMechanicalTechnician({ displayName: "QC Floor", pinHash: await hashPin("1234"), mustChangePin: false });
  production.upsertQcDocument({
    instructionId: waitingInstruction.id,
    reviewType: "QC",
    title: "QC for QC-100",
    sourceProvider: "pdf",
    currentVersion: "QC-A",
    publishedPdfUrl: "/published/qc/QC-100-final.pdf"
  });

  const waiting = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: waitingInstruction.id, workOrderNumber: "WO-QC-100", assignedGroup: "floor", priority: "high" })
  });
  const ordinary = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: ordinaryInstruction.id, workOrderNumber: "WO-QC-101", assignedGroup: "floor", priority: "normal" })
  });

  await request(`/api/production/jobs/${waiting.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${waiting.body.data.id}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });

  const dashboard = await request("/api/qc/jobs", { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(dashboard.response.status, 200);
  assert.equal(dashboard.body.data.some((job: { id: string }) => job.id === waiting.body.data.id), true);
  assert.equal(dashboard.body.data.some((job: { id: string }) => job.id === ordinary.body.data.id), false);
  const row = dashboard.body.data.find((job: { id: string }) => job.id === waiting.body.data.id);
  assert.equal(row.reviewType, "QC");
  assert.equal(row.qcStatusLabel, "Submitted for QC");
  assert.equal(row.qcDocument.documentUrl, "/published/qc/QC-100-final.pdf");
  assert.equal(row.qcDocument.currentVersion, "QC-A");
});

test("QC review transitions require authorization and failure reason", async () => {
  const instruction = createInstruction("QC-200");
  const technician = createMechanicalTechnician({ displayName: "QC Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "QC Reviewer", email: "qc-reviewer-qc-200@example.com", role: "qc" });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-QC-200", assignedGroup: "floor", priority: "normal" })
  });
  const jobId = created.body.data.id as string;
  await request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${jobId}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });

  const technicianMutation = await request(`/api/qc/jobs/${jobId}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(technicianMutation.response.status, 403);

  const missingReason = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "fail" })
  });
  assert.equal(missingReason.response.status, 400);

  const claimed = await request(`/api/qc/jobs/${jobId}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": reviewer.id } });
  assert.equal(claimed.response.status, 200);
  assert.equal(Boolean(claimed.body.data.qcStartedAt), true);

  const failed = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "fail", notes: "Dimension out of tolerance." })
  });
  assert.equal(failed.response.status, 200);
  assert.equal(failed.body.data.status, "QC_FAILED");
  assert.equal(failed.body.data.submittedReviewType, "QC");
  assert.equal(failed.body.data.failureReason, "Dimension out of tolerance.");
  const resumed = await request(`/api/production/jobs/${jobId}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(resumed.body.data.status, "IN_PROGRESS");
  const retry = await request(`/api/production/jobs/${jobId}/submit-qc`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({ reviewType: "QC" })
  });
  assert.equal(retry.body.data.submittedReviewType, "QC");
});

test("an IPQC failure retains IPQC as the retry stage", async () => {
  const instruction = createInstruction("IPQC-RETRY-100");
  instructions.setRequiresIpqc(instruction.id, true);
  const technician = createMechanicalTechnician({ displayName: "IPQC Retry Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const reviewer = users.createGoogleAccount({ displayName: "IPQC Retry QC", email: "ipqc-retry@example.com", role: "qc" });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-IPQC-RETRY-100", assignedGroup: "floor", priority: "normal" })
  });
  const jobId = created.body.data.id;
  await request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${jobId}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id }, body: JSON.stringify({ reviewType: "IPQC" }) });
  const failed = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": reviewer.id },
    body: JSON.stringify({ result: "fail", notes: "IPQC retry required" })
  });
  assert.equal(failed.body.data.status, "QC_FAILED");
  assert.equal(failed.body.data.submittedReviewType, "IPQC");
  await request(`/api/production/jobs/${jobId}/resume`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const retry = await request(`/api/production/jobs/${jobId}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(retry.body.data.submittedReviewType, "IPQC");
});

test("QC claim has one winner, rejects reviewer takeover, and is idempotent for the owner", async () => {
  const instruction = createInstruction("QC-CLAIM-RACE");
  const technician = createMechanicalTechnician({ displayName: "Claim Race Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const firstReviewer = users.createGoogleAccount({ displayName: "Claim Reviewer One", email: "claim-one@example.com", role: "qc" });
  const secondReviewer = users.createGoogleAccount({ displayName: "Claim Reviewer Two", email: "claim-two@example.com", role: "qc" });
  const created = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-QC-CLAIM-RACE", assignedGroup: "floor", priority: "normal" })
  });
  const jobId = created.body.data.id;
  await request(`/api/production/jobs/${jobId}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  await request(`/api/production/jobs/${jobId}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const [firstClaim, secondClaim] = await Promise.all([
    request(`/api/qc/jobs/${jobId}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": firstReviewer.id } }),
    request(`/api/qc/jobs/${jobId}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": secondReviewer.id } })
  ]);
  assert.deepEqual([firstClaim.response.status, secondClaim.response.status].sort(), [200, 409]);
  const winner = firstClaim.response.status === 200 ? firstReviewer : secondReviewer;
  const loser = winner.id === firstReviewer.id ? secondReviewer : firstReviewer;
  assert.equal((await request(`/api/qc/jobs/${jobId}/claim`, { method: "POST", headers: { "x-mwi-test-user-id": winner.id } })).response.status, 200);
  const takeover = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": loser.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(takeover.response.status, 403);
  assert.equal(takeover.body.code, "QC_REVIEW_OWNER_REQUIRED");
  const reviewed = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": winner.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(reviewed.response.status, 200);
  const repeated = await request(`/api/qc/jobs/${jobId}/review`, {
    method: "POST",
    headers: { "x-mwi-test-user-id": winner.id },
    body: JSON.stringify({ result: "pass" })
  });
  assert.equal(repeated.response.status, 200);
  assert.equal(repeated.body.data.status, "COMPLETE");
});

test("QC documents are searchable source records for QC users", async () => {
  const instruction = createInstruction("QC-DOC-300");
  const empty = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(empty.response.status, 200);
  assert.equal(empty.body.data.some((document: { assemblyNumber: string }) => document.assemblyNumber === "QC-DOC-300"), false);

  production.upsertQcDocument({
    instructionId: instruction.id,
    reviewType: "IPQC",
    title: "IPQC QC-DOC-300",
    sourceProvider: "google",
    sourceDocumentId: "qc-doc-300-ipqc",
    sourceDocumentUrl: "https://docs.google.com/document/d/qc-doc-300-ipqc/edit",
    currentVersion: "IPQC-A",
    publishedPdfUrl: "/published/qc/QC-DOC-300-ipqc.pdf"
  });

  const docs = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(docs.response.status, 200);
  const document = docs.body.data.find((item: { assemblyNumber: string; reviewType: string }) => item.assemblyNumber === "QC-DOC-300" && item.reviewType === "QC");
  assert.equal(document.documentUrl, "/published/qc/QC-DOC-300-ipqc.pdf");
  assert.equal(document.sourceDocumentUrl, "https://docs.google.com/document/d/qc-doc-300-ipqc/edit");
});

test("POST /api/qc/documents is a registered engineering QC document creation route", async () => {
  const qcInstruction = createInstruction("QC-DOC-POST-QC");
  const ipqcInstruction = createInstruction("QC-DOC-POST-IPQC");

  const makePayload = (overrides: Record<string, unknown> = {}) => ({
    title: `POST Route QC Package ${crypto.randomUUID()}`,
    instructionId: qcInstruction.id,
    reviewType: "QC",
    googleDocUrl: "https://docs.google.com/document/d/post-route-qc-doc/edit",
    revision: "A",
    notes: "Initial release",
    ...overrides
  });

  const engineerCreated = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify(makePayload())
  });
  assert.equal(engineerCreated.response.status, 201);
  assert.notEqual(engineerCreated.body.error, "API endpoint not found.");
  assert.equal(engineerCreated.body.data.document.reviewType, "QC");
  assert.equal(engineerCreated.body.data.document.sourceType, "google");
  assert.equal(engineerCreated.body.data.document.sourceDocumentUrl, "https://docs.google.com/document/d/post-route-qc-doc/edit");
  assert.equal(engineerCreated.body.data.version.versionNumber, "A");

  const administratorCreated = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "administrator" },
    body: JSON.stringify(makePayload({
      instructionId: ipqcInstruction.id,
      reviewType: "IPQC",
      googleDocUrl: "https://docs.google.com/document/d/post-route-ipqc-doc/edit"
    }))
  });
  assert.equal(administratorCreated.response.status, 201);
  assert.equal(administratorCreated.body.data.document.reviewType, "QC");

  const qcDenied = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "qc" },
    body: JSON.stringify(makePayload())
  });
  assert.equal(qcDenied.response.status, 403);

  const technicianDenied = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "technician" },
    body: JSON.stringify(makePayload())
  });
  assert.equal(technicianDenied.response.status, 403);

  const missingAssembly = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify(makePayload({ instructionId: crypto.randomUUID() }))
  });
  assert.equal(missingAssembly.response.status, 404);
  assert.equal(missingAssembly.body.code, "INSTRUCTION_NOT_FOUND");

  const invalidReviewType = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify(makePayload({ reviewType: "FINAL_QC" }))
  });
  assert.equal(invalidReviewType.response.status, 400);
});

test("engineering QC documents publish immutable versions and QC reviews keep the submitted version", async () => {
  const instruction = createInstruction("QC-DOC-200");
  const technician = createMechanicalTechnician({ displayName: "Version Pin Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const firstPdf = Buffer.from("%PDF-1.4\n% first qc document\n");
  const secondPdf = Buffer.from("%PDF-1.4\n% second qc document\n");

  const created = await request(`/api/qc/documents/upload-pdf?${new URLSearchParams({
    title: "QC Package 200",
    instructionId: instruction.id,
    reviewType: "QC",
    revision: "A",
    originalFilename: "qc-a.pdf"
  })}`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: firstPdf
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.document.currentVersion, "A");
  assert.match(created.body.data.document.documentUrl, /\/api\/qc\/documents\/.+\/versions\/.+\/pdf$/);
  const documentId = created.body.data.document.id as string;
  const firstVersionId = created.body.data.version.id as string;

  const qcList = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(qcList.response.status, 200);
  assert.equal(qcList.body.data.some((document: { id: string }) => document.id === documentId), true);

  const qcMutationDenied = await request(`/api/qc/documents/${documentId}`, { method: "DELETE", headers: { "x-mwi-test-role": "qc" } });
  assert.equal(qcMutationDenied.response.status, 403);

  const technicianDenied = await request("/api/qc/documents", { headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(technicianDenied.response.status, 403);

  const sourceValidation = await request("/api/qc/documents/validate-source", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({ googleDocUrl: "https://docs.google.com/document/d/google-qc-doc-200/edit" })
  });
  assert.equal(sourceValidation.response.status, 200);
  assert.equal(sourceValidation.body.data.sourceDocumentId, "google-qc-doc-200");

  const googleCreated = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({
      title: "Google QC Package 200",
      instructionId: instruction.id,
      reviewType: "QC",
      googleDocUrl: "https://docs.google.com/document/d/google-qc-doc-200/edit",
      revision: "A"
    })
  });
  assert.equal(googleCreated.response.status, 409);
  assert.equal(production.getQcDocument(documentId)?.currentVersionId, firstVersionId);

  const legacyReviewType = ["FINAL", "QC"].join("_");
  const legacyReviewRejected = await request("/api/qc/documents", {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({
      title: "Legacy Review Package",
      instructionId: instruction.id,
      reviewType: legacyReviewType,
      googleDocUrl: "https://docs.google.com/document/d/google-qc-doc-legacy/edit",
      revision: "A"
    })
  });
  assert.equal(legacyReviewRejected.response.status, 400);

  const job = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-QC-VERSION-LOCK", assignedGroup: "floor", priority: "normal" })
  });
  await request(`/api/production/jobs/${job.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  const submitted = await request(`/api/production/jobs/${job.body.data.id}/submit-qc`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(submitted.response.status, 200);
  assert.equal(submitted.body.data.qcDocumentVersion, "A");
  assert.equal(submitted.body.data.qcDocumentVersionId, firstVersionId);

  const republished = await request(`/api/qc/documents/${documentId}/upload-pdf?${new URLSearchParams({
    revision: "B",
    originalFilename: "qc-b.pdf"
  })}`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer", "Content-Type": "application/pdf" },
    body: secondPdf
  });
  assert.equal(republished.response.status, 201);
  assert.equal(republished.body.data.document.currentVersion, "B");
  assert.notEqual(republished.body.data.version.id, firstVersionId);

  const currentPdf = await request(`/api/qc/documents/${documentId}/pdf`, { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(currentPdf.response.status, 200);
  assert.equal(currentPdf.response.headers.get("content-type"), "application/pdf");
  assert.equal((await request(`/api/qc/documents/${documentId}/pdf`)).response.status, 401);
  assert.equal((await request(`/api/qc/documents/${documentId}/versions/${firstVersionId}/pdf`)).response.status, 401);

  const dashboard = await request("/api/qc/jobs", { headers: { "x-mwi-test-role": "qc" } });
  const pinned = dashboard.body.data.find((candidate: { id: string }) => candidate.id === job.body.data.id);
  assert.equal(pinned.qcDocument.currentVersion, "A");
  assert.equal(pinned.qcDocument.currentVersionId, firstVersionId);
  assert.match(pinned.qcDocument.documentUrl, new RegExp(`/api/qc/documents/${documentId}/versions/${firstVersionId}/pdf$`));

  const versions = await request(`/api/qc/documents/${documentId}/versions`, { headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(versions.response.status, 200);
  assert.deepEqual(versions.body.data.map((version: { versionNumber: string }) => version.versionNumber), ["B", "A"]);
});

test("production manager is denied engineering MWI dashboard API", async () => {
  const denied = await request("/api/instructions", { headers: { "x-mwi-test-role": "production_manager" } });
  assert.equal([401, 403].includes(denied.response.status), true);
});

test("QC and engineering routes enforce the role hierarchy", async () => {
  const instruction = createInstruction("ROLE-400");
  const qcJobsDenied = await request("/api/qc/jobs", { headers: { "x-mwi-test-role": "technician" } });
  assert.equal(qcJobsDenied.response.status, 403);

  const qcCanReadMwi = await request(`/api/technician/resolve?assemblyNumber=${encodeURIComponent(instruction.assemblyNumber)}`, { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(qcCanReadMwi.response.status, 200);
  assert.equal((await request("/api/technician/jobs", { headers: { "x-mwi-test-role": "qc" } })).response.status, 200);
  assert.equal((await request("/api/acknowledgement-documents/technician", { headers: { "x-mwi-test-role": "qc" } })).response.status, 200);

  const qcCannotManageMwi = await request("/api/instructions", { headers: { "x-mwi-test-role": "qc" } });
  assert.equal(qcCannotManageMwi.response.status, 403);

  const engineerCanReadQcDocs = await request("/api/qc/documents", { headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(engineerCanReadQcDocs.response.status, 200);
  assert.equal((await request("/api/technician/jobs", { headers: { "x-mwi-test-role": "engineer" } })).response.status, 200);
  assert.equal((await request("/api/acknowledgement-documents/technician", { headers: { "x-mwi-test-role": "engineer" } })).response.status, 200);

  const engineerCanManageUsers = await request("/api/users", { headers: { "x-mwi-test-role": "engineer" } });
  assert.equal(engineerCanManageUsers.response.status, 200);

  const adminCanManageUsers = await request("/api/users", { headers: { "x-mwi-test-role": "administrator" } });
  assert.equal(adminCanManageUsers.response.status, 200);
  assert.equal((await request("/api/technician/jobs", { headers: { "x-mwi-test-role": "administrator" } })).response.status, 200);
  assert.equal((await request("/api/qc/documents", { headers: { "x-mwi-test-role": "administrator" } })).response.status, 200);
});

test("canonical production-job context preserves the pinned MWI version and cumulative read hierarchy", async () => {
  const instruction = createInstruction("JOB-CONTEXT-400");
  const technician = createMechanicalTechnician({ displayName: "Context Tech", pinHash: await hashPin("1234"), mustChangePin: false });
  const firstPublication = await request(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({ publishedBy: "Context Engineer", revision: "A" })
  });
  assert.equal(firstPublication.response.status, 201);
  const job = await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "administrator" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-JOB-CONTEXT-400", assignedTechnicianId: technician.id, assignedGroup: "floor", priority: "normal" })
  });
  assert.equal(job.response.status, 201);
  const pinnedPublicationId = job.body.data.mwiPublicationId;
  assert.equal(pinnedPublicationId, firstPublication.body.data.publication.id);

  const secondPublication = await request(`/api/instructions/${instruction.id}/publish`, {
    method: "POST",
    headers: { "x-mwi-test-role": "engineer" },
    body: JSON.stringify({ publishedBy: "Context Engineer", revision: "B" })
  });
  assert.equal(secondPublication.response.status, 201);
  assert.notEqual(secondPublication.body.data.publication.id, pinnedPublicationId);

  for (const headers of ([
    { "x-mwi-test-user-id": technician.id },
    { "x-mwi-test-role": "qc" },
    { "x-mwi-test-role": "engineer" },
    { "x-mwi-test-role": "administrator" }
  ] as Array<Record<string, string>>)) {
    const context = await request(`/api/production/jobs/${job.body.data.id}/context`, { headers });
    assert.equal(context.response.status, 200);
    assert.equal(context.body.data.job.id, job.body.data.id);
    assert.equal(context.body.data.publication.id, pinnedPublicationId);
    assert.equal(context.body.data.publication.snapshotUrl, `/api/production/jobs/${job.body.data.id}/pdf`);
  }

  const pdf = await request(`/api/production/jobs/${job.body.data.id}/pdf`, { headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(pdf.response.status, 200);
  assert.equal(pdf.response.headers.get("content-type"), "application/pdf");

  const started = await request(`/api/production/jobs/${job.body.data.id}/start`, { method: "POST", headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(started.response.status, 200);
  getDb().prepare("DELETE FROM production_job_timing_intervals WHERE production_job_id = ? AND ended_at IS NULL").run(job.body.data.id);
  const repairedContext = await request(`/api/production/jobs/${job.body.data.id}/context`, { headers: { "x-mwi-test-user-id": technician.id } });
  assert.equal(repairedContext.response.status, 200);
  assert.equal(typeof repairedContext.body.data.job.activeExecutionStartedAt, "string");
  assert.equal((production as any).countOpenTimingIntervals(job.body.data.id), 1);
  const viewing = await request("/api/technician/jobs/start", {
    method: "POST",
    headers: { "x-mwi-test-user-id": technician.id },
    body: JSON.stringify({
      instructionId: instruction.id,
      assemblyNumber: instruction.assemblyNumber,
      publicationId: pinnedPublicationId,
      productionJobId: job.body.data.id,
      startNew: true
    })
  });
  assert.equal(viewing.response.status, 201);
  assert.equal(viewing.body.data.job.publicationId, pinnedPublicationId);
});

test("technicians see jobs targeted to their production teams", async () => {
  const instruction = createInstruction("CORE-200");
  const core = users.createTechnician({ displayName: "Core Tech", pinHash: await hashPin("1234"), mustChangePin: false, role: "core_technician" });
  const floor = users.createTechnician({ displayName: "Floor Only", pinHash: await hashPin("1234"), mustChangePin: false });
  const mechanical = users.listTeams().find((team) => team.name === "Mechanical")!;
  const electrical = users.listTeams().find((team) => team.name === "Electrical")!;
  users.setUserTeams(core.id, [mechanical.id]);
  users.setUserTeams(floor.id, [electrical.id]);
  await request("/api/production/jobs", {
    method: "POST",
    headers: { "x-mwi-test-role": "production_manager" },
    body: JSON.stringify({ instructionId: instruction.id, workOrderNumber: "WO-CORE-100", assignedGroup: "core", priority: "normal", requiredTeamIds: [mechanical.id] })
  });

  const coreJobs = await request("/api/production/jobs?scope=available", { headers: { "x-mwi-test-user-id": core.id } });
  assert.equal(coreJobs.response.status, 200);
  assert.equal(coreJobs.body.data.some((job: { assemblyNumber: string }) => job.assemblyNumber === "CORE-200"), true);

  const floorJobs = await request("/api/production/jobs?scope=available", { headers: { "x-mwi-test-user-id": floor.id } });
  assert.equal(floorJobs.response.status, 200);
  assert.equal(floorJobs.body.data.some((job: { assemblyNumber: string }) => job.assemblyNumber === "CORE-200"), false);
});
