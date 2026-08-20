import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-time-analytics-"));
process.env.NODE_ENV = "test";
process.env.DATABASE_URL = path.join(root, "analytics.sqlite");
process.env.PUBLIC_BASE_URL = "http://localhost:4000";
process.env.GOOGLE_PROJECT_ID = "project";
process.env.GOOGLE_CLIENT_ID = `${"123456789012"}-${"analyticsabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
process.env.GOOGLE_CLIENT_SECRET = ["GOC", "SPX-", "analyticsSecret_123-ABCdef"].join("");
process.env.GOOGLE_REDIRECT_URI = "http://localhost:4000/api/auth/google/callback";

const { getDb } = await import("../db/database.js");
const { InstructionRepository, ProductionWorkflowRepository, UserRepository } = await import("../db/repository.js");
const { TimeAnalyticsService } = await import("./timeAnalyticsService.js");
const { createApp } = await import("../app.js");

const db = getDb();
const instructions = new InstructionRepository();
const production = new ProductionWorkflowRepository();
const users = new UserRepository();
const analytics = new TimeAnalyticsService();
const now = new Date("2026-08-10T12:00:00.000Z");

const technician = users.createTechnician({ displayName: "Analytics Technician", pinHash: "test", mustChangePin: false });
const otherTechnician = users.createTechnician({ displayName: "Other Technician", pinHash: "test", mustChangePin: false });
const qc = users.createTechnician({ displayName: "Analytics QC", pinHash: "test", mustChangePin: false, role: "qc" });
const mechanical = users.listTeams().find((team) => team.name === "Mechanical")!;
const electrical = users.listTeams().find((team) => team.name === "Electrical")!;
users.setUserTeams(technician.id, [mechanical.id, electrical.id]);

function createInstruction(assemblyNumber: string, jobType = "Mechanical") {
  return instructions.createInstruction({
    title: `${assemblyNumber} Instruction`,
    partNumber: assemblyNumber,
    jobType,
    workOrderPattern: "",
    formalRevision: "A",
    sourceProvider: "google",
    sourceDocumentId: `doc-${assemblyNumber}`,
    sourceDocumentUrl: `https://docs.google.com/document/d/doc-${assemblyNumber}/edit`
  });
}

const assemblyA = createInstruction("ANALYTICS-A");
const assemblyB = createInstruction("ANALYTICS-B", "Electrical");

function addInterval(table: "production_job_timing_intervals" | "qc_timing_intervals", jobId: string, userId: string, start: string, seconds: number, reviewType?: "IPQC" | "QC", endReason: "pass" | "fail" = "pass") {
  const end = new Date(new Date(start).getTime() + seconds * 1000).toISOString();
  if (table === "production_job_timing_intervals") {
    db.prepare("INSERT INTO production_job_timing_intervals (id, production_job_id, technician_user_id, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?, ?, 'submit_qc')").run(crypto.randomUUID(), jobId, userId, start, end);
  } else {
    db.prepare("INSERT INTO qc_timing_intervals (id, production_job_id, qc_user_id, review_type, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?, ?, ?, ?)").run(crypto.randomUUID(), jobId, userId, reviewType, start, end, endReason);
  }
}

function completedJob(input: { instructionId: string; workOrder: string; completedAt: string; teamId: string; tech: number; ipqc: number; finalQc: number; technicianId?: string }) {
  const job = production.createJob({ instructionId: input.instructionId, workOrderNumber: input.workOrder, assignedGroup: "floor", priority: "normal", requiredTeamIds: [input.teamId] });
  const ownerId = input.technicianId ?? technician.id;
  db.prepare("UPDATE production_jobs SET status = 'COMPLETE', completed_at = ?, submitted_to_qc_at = datetime(?, '-8 hours'), started_by_technician_id = ? WHERE id = ?").run(input.completedAt, input.completedAt, ownerId, job.id);
  const timingStart = new Date(new Date(input.completedAt).getTime() - 3_600_000).toISOString();
  addInterval("production_job_timing_intervals", job.id, ownerId, timingStart, input.tech);
  if (input.ipqc) addInterval("qc_timing_intervals", job.id, qc.id, timingStart, input.ipqc, "IPQC");
  if (input.finalQc) addInterval("qc_timing_intervals", job.id, qc.id, timingStart, input.finalQc, "QC");
  return job;
}

const jobA = completedJob({ instructionId: assemblyA.id, workOrder: "WO-A", completedAt: "2026-08-09T12:00:00.000Z", teamId: mechanical.id, tech: 600, ipqc: 120, finalQc: 180 });
const jobB = completedJob({ instructionId: assemblyB.id, workOrder: "WO-B", completedAt: "2026-08-08T12:00:00.000Z", teamId: electrical.id, tech: 1200, ipqc: 60, finalQc: 240, technicianId: otherTechnician.id });
db.prepare("INSERT INTO production_job_teams (production_job_id, team_id) VALUES (?, ?)").run(jobB.id, mechanical.id);
completedJob({ instructionId: assemblyA.id, workOrder: "WO-PREVIOUS", completedAt: "2026-07-01T12:00:00.000Z", teamId: mechanical.id, tech: 400, ipqc: 100, finalQc: 100 });
completedJob({ instructionId: assemblyA.id, workOrder: "WO-OLD", completedAt: "2025-01-01T12:00:00.000Z", teamId: mechanical.id, tech: 999, ipqc: 0, finalQc: 0 });
const incomplete = production.createJob({ instructionId: assemblyA.id, workOrderNumber: "WO-INCOMPLETE", assignedGroup: "floor", priority: "normal", requiredTeamIds: [mechanical.id] });
addInterval("production_job_timing_intervals", incomplete.id, technician.id, "2026-08-09T10:00:00.000Z", 3600);

test("time analytics use active technician and QC intervals while excluding pause, queue, and incomplete jobs", () => {
  const result = analytics.dashboard({ range: "30d", laborType: "all" }, now);
  assert.equal(result.summary.sampleCount, 2);
  assert.equal(result.summary.averageTechnicianSeconds, 900);
  assert.equal(result.summary.averageQcSeconds, 300);
  assert.equal(result.summary.averageTotalSeconds, 1200);
  assert.equal(result.summary.activeTechnicianSeconds, 5400);
  assert.equal(result.summary.activeQcSeconds, 600);
  assert.equal(result.summary.activeLaborSeconds, 6000);
  assert.equal(result.qcPerformance.averageIpqcSeconds, 90);
  assert.equal(result.qcPerformance.averageFinalQcSeconds, 210);
  assert.equal(result.qcPerformance.reviewsCompleted, 4);
  assert.equal(result.recentCompletedJobs.some((job) => job.jobId === incomplete.id), false);
  assert.equal(result.recentCompletedJobs.map((job) => job.jobId).includes(jobA.id), true);
  assert.equal(result.recentCompletedJobs.map((job) => job.jobId).includes(jobB.id), true);
  assert.equal(result.distribution.reduce((sum, bucket) => sum + bucket.count, 0), 2);
  assert.equal(result.trend.reduce((sum, point) => sum + point.sampleCount, 0), 2);
  assert.equal(result.summary.completedJobsChangePercent, 100);
  assert.deepEqual(result.teamPerformance.map((team) => [team.teamName, team.sampleCount]), [["Electrical", 1], ["Mechanical", 1]]);
  assert.equal(result.teamPerformance.reduce((sum, team) => sum + team.totalLaborSeconds, 0), 2400);
});

test("team labor uses stored job teams and is unaffected by current user memberships", () => {
  const before = analytics.dashboard({ range: "30d", laborType: "all" }, now).teamPerformance;
  users.setUserTeams(technician.id, [electrical.id]);
  const after = analytics.dashboard({ range: "30d", laborType: "all" }, now).teamPerformance;
  assert.deepEqual(after, before);
  assert.equal(after.some((team) => team.teamName === "Electrical" && team.totalLaborSeconds === 900), false);
  users.setUserTeams(technician.id, [mechanical.id, electrical.id]);
});

test("time analytics combine assembly, team, employee, labor-type, and date filters", () => {
  const filtered = analytics.dashboard({ range: "30d", laborType: "technician", assemblyId: assemblyA.id, teamId: mechanical.id, employeeId: technician.id }, now);
  assert.equal(filtered.summary.sampleCount, 1);
  assert.equal(filtered.summary.averageTechnicianSeconds, 600);
  assert.equal(filtered.summary.averageQcSeconds, 0);
  assert.equal(filtered.assemblyPerformance[0].instructionId, assemblyA.id);
  assert.equal(filtered.employeeSummary.length, 1);
  assert.equal(filtered.employeeSummary[0].employeeId, technician.id);

  const qcOnly = analytics.dashboard({ range: "30d", laborType: "final_qc", assemblyId: assemblyB.id }, now);
  assert.equal(qcOnly.summary.sampleCount, 1);
  assert.equal(qcOnly.summary.averageTechnicianSeconds, 0);
  assert.equal(qcOnly.summary.averageQcSeconds, 240);

  const noData = analytics.dashboard({ range: "7d", laborType: "all", assemblyId: crypto.randomUUID() }, now);
  assert.equal(noData.summary.sampleCount, 0);
  assert.equal(noData.summary.averageTotalSeconds, null);
  assert.equal(noData.assemblyPerformance.length, 0);

  const allTime = analytics.dashboard({ range: "all", laborType: "all" }, now);
  assert.equal(allTime.range.comparisonAvailable, false);
  assert.equal(allTime.summary.completedJobsChangePercent, null);
  assert.equal(allTime.summary.sampleCount, 4);
});

test("quality statistics attribute repeated QC decisions without changing labor-type results", () => {
  addInterval("qc_timing_intervals", jobA.id, qc.id, "2026-08-09T09:00:00.000Z", 30, "IPQC", "fail");
  addInterval("qc_timing_intervals", jobA.id, qc.id, "2026-08-09T09:10:00.000Z", 20, "IPQC", "fail");
  addInterval("qc_timing_intervals", jobB.id, qc.id, "2026-08-08T09:00:00.000Z", 25, "QC", "fail");
  db.prepare("INSERT INTO qc_timing_intervals (id, production_job_id, qc_user_id, review_type, started_at) VALUES (?, ?, ?, 'QC', ?)").run(crypto.randomUUID(), jobA.id, qc.id, "2026-08-09T11:00:00.000Z");
  addInterval("qc_timing_intervals", jobA.id, qc.id, "2026-06-01T09:00:00.000Z", 15, "QC", "fail");

  const result = analytics.dashboard({ range: "30d", laborType: "technician" }, now);
  const technicianResult = result.technicianQuality.find((row) => row.userId === technician.id)!;
  const otherResult = result.technicianQuality.find((row) => row.userId === otherTechnician.id)!;
  assert.deepEqual({ jobs: technicianResult.jobs, failedJobs: technicianResult.failedJobs, failures: technicianResult.totalFailures, ipqc: technicianResult.ipqcFailures, finalQc: technicianResult.finalQcFailures, rate: technicianResult.failRate, perJob: technicianResult.failuresPerJob, trackedSeconds: technicianResult.trackedSeconds, perHour: technicianResult.failsPerTrackedHour }, { jobs: 1, failedJobs: 1, failures: 2, ipqc: 2, finalQc: 0, rate: 100, perJob: 2, trackedSeconds: 600, perHour: 12 });
  assert.deepEqual({ jobs: otherResult.jobs, failedJobs: otherResult.failedJobs, failures: otherResult.totalFailures }, { jobs: 1, failedJobs: 1, failures: 1 });
  assert.equal(technicianResult.teams.includes("Mechanical"), true);

  const reviewer = result.qcOutcomes.find((row) => row.userId === qc.id)!;
  assert.deepEqual({ reviews: reviewer.reviews, passes: reviewer.passes, fails: reviewer.fails, ipqcFails: reviewer.ipqcFails, finalQcFails: reviewer.finalQcFails, passRate: reviewer.passRate, failRate: reviewer.failRate }, { reviews: 7, passes: 4, fails: 3, ipqcFails: 2, finalQcFails: 1, passRate: 57.1, failRate: 42.9 });
  assert.equal(reviewer.failsPerTrackedHour, 16);
  assert.equal(result.qcPerformance.reviewsCompleted, 7);

  const assemblyQuality = result.assemblyPerformance.find((row) => row.instructionId === assemblyA.id)!.quality;
  assert.deepEqual(assemblyQuality, {
    passes: 2,
    fails: 2,
    totalReviews: 4,
    passRate: 50,
    passFailRatio: { passes: 2, fails: 2 },
    ipqc: { passes: 1, fails: 2 },
    finalQc: { passes: 1, fails: 0 }
  });
  assert.deepEqual(analytics.qualityForAssembly(assemblyA.id, "2026-07-15T00:00:00.000Z", "2026-08-15T00:00:00.000Z"), assemblyQuality);
  assert.deepEqual(analytics.qualityForAssembly(crypto.randomUUID(), "2026-07-15T00:00:00.000Z", "2026-08-15T00:00:00.000Z"), {
    passes: 0,
    fails: 0,
    totalReviews: 0,
    passRate: null,
    passFailRatio: { passes: 0, fails: 0 },
    ipqc: { passes: 0, fails: 0 },
    finalQc: { passes: 0, fails: 0 }
  });

  const assemblyFilter = analytics.dashboard({ range: "30d", laborType: "final_qc", assemblyId: assemblyA.id }, now);
  assert.equal(assemblyFilter.technicianQuality.length, 1);
  assert.equal(assemblyFilter.technicianQuality[0].totalFailures, 2);
  assert.equal(assemblyFilter.qcOutcomes[0].fails, 2);
  assert.deepEqual(assemblyFilter.assemblyPerformance[0].quality, {
    passes: 1,
    fails: 0,
    totalReviews: 1,
    passRate: 100,
    passFailRatio: { passes: 1, fails: 0 },
    ipqc: { passes: 0, fails: 0 },
    finalQc: { passes: 1, fails: 0 }
  });

  const employeeFilter = analytics.dashboard({ range: "30d", laborType: "all", employeeId: qc.id }, now);
  assert.equal(employeeFilter.technicianQuality.length, 0);
  assert.equal(employeeFilter.qcOutcomes.length, 1);
});

test("per-MWI quality counts every historical decision while completed jobs remain unique", () => {
  const repeatedAssembly = createInstruction("ANALYTICS-REPEATED-QUALITY");
  const repeatedJob = completedJob({ instructionId: repeatedAssembly.id, workOrder: "WO-REPEATED-QUALITY", completedAt: "2026-08-07T12:00:00.000Z", teamId: mechanical.id, tech: 300, ipqc: 10, finalQc: 10 });
  addInterval("qc_timing_intervals", repeatedJob.id, qc.id, "2026-08-07T09:00:00.000Z", 5, "IPQC", "fail");
  addInterval("qc_timing_intervals", repeatedJob.id, qc.id, "2026-08-07T09:10:00.000Z", 5, "QC", "fail");
  addInterval("qc_timing_intervals", repeatedJob.id, qc.id, "2026-08-07T09:20:00.000Z", 5, "QC", "fail");
  const repeated = analytics.dashboard({ range: "30d", laborType: "all", assemblyId: repeatedAssembly.id }, now);
  assert.equal(repeated.summary.completedJobs, 1);
  assert.deepEqual(repeated.assemblyPerformance[0].quality, {
    passes: 2,
    fails: 3,
    totalReviews: 5,
    passRate: 40,
    passFailRatio: { passes: 2, fails: 3 },
    ipqc: { passes: 1, fails: 1 },
    finalQc: { passes: 1, fails: 2 }
  });

  const aggregateAssembly = createInstruction("ANALYTICS-MULTI-JOB-QUALITY");
  const aggregateJobs = [0, 1, 2].map((index) => completedJob({
    instructionId: aggregateAssembly.id,
    workOrder: `WO-MULTI-QUALITY-${index + 1}`,
    completedAt: `2026-08-0${index + 4}T12:00:00.000Z`,
    teamId: mechanical.id,
    tech: 300,
    ipqc: 10,
    finalQc: 10
  }));
  addInterval("qc_timing_intervals", aggregateJobs[0].id, qc.id, "2026-08-04T09:00:00.000Z", 5, "IPQC", "fail");
  addInterval("qc_timing_intervals", aggregateJobs[1].id, qc.id, "2026-08-05T09:00:00.000Z", 5, "QC", "fail");
  addInterval("qc_timing_intervals", aggregateJobs[2].id, qc.id, "2026-08-06T09:00:00.000Z", 5, "QC", "fail");
  addInterval("qc_timing_intervals", aggregateJobs[0].id, qc.id, "2026-06-01T09:00:00.000Z", 5, "QC", "fail");
  const aggregate = analytics.dashboard({ range: "30d", laborType: "technician", assemblyId: aggregateAssembly.id, teamId: mechanical.id, employeeId: technician.id }, now);
  const quality = aggregate.assemblyPerformance[0].quality;
  assert.equal(aggregate.summary.completedJobs, 3);
  assert.deepEqual({ passes: quality.passes, fails: quality.fails, reviews: quality.totalReviews, rate: quality.passRate }, { passes: 6, fails: 3, reviews: 9, rate: 66.7 });
  assert.equal(quality.totalReviews, quality.passes + quality.fails);

  const wrongTechnician = analytics.dashboard({ range: "30d", laborType: "technician", assemblyId: aggregateAssembly.id, employeeId: otherTechnician.id }, now);
  assert.equal(wrongTechnician.summary.completedJobs, 0);
  assert.equal(wrongTechnician.assemblyPerformance.length, 0);
});

test("time analytics endpoint permits Engineering only", async () => {
  const app = createApp();
  async function status(role: string) {
    const server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address() as { port: number };
    try {
      return (await fetch(`http://127.0.0.1:${address.port}/api/time/analytics?range=30d`, { headers: { "x-mwi-test-role": role } })).status;
    } finally {
      server.close();
    }
  }
  assert.equal(await status("engineer"), 200);
  assert.equal(await status("administrator"), 200);
  assert.equal(await status("production_manager"), 403);
  assert.equal(await status("technician"), 403);
});
