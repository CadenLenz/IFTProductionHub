import test from "node:test";
import assert from "node:assert/strict";
import { canControlProductionJob, displayProductionStatus, filterProductionJobs, instructionHref as productionInstructionHref, productionJobHref, productionStatusLabel, productionSubmissionReviewTypes, productionViewHref, searchProductionJobs, sortProductionJobs } from "./ProductionWorkflow";
import { filterQcJobs, qcJobActionAccess, searchQcDocuments, sortQcJobs } from "./QCDashboard";
import { instructionHref as timeInstructionHref } from "./TimeDashboard";
import type { ProductionJob, QcDocumentLink, QcJob } from "../types/domain";

test("production dashboard status links route to useful filtered views", () => {
  assert.equal(productionViewHref("available"), "/production?view=available");
  assert.equal(productionViewHref("my"), "/production?view=my");
  assert.equal(productionViewHref("qc"), "/qc");
  assert.equal(productionViewHref("priority"), "/production?view=priority");
  assert.equal(productionViewHref("history"), "/production?view=history");
  assert.equal(productionViewHref("dashboard"), "/production");
});

test("dashboard assembly links preserve exact assembly identifiers", () => {
  assert.equal(productionInstructionHref("ASM 100/A"), "/instructions/ASM%20100%2FA?from=production");
  assert.equal(productionJobHref("job / 42"), "/technician/jobs/job%20%2F%2042/instructions?from=production");
  assert.equal(timeInstructionHref("CORE-0047"), "/instructions/CORE-0047");
});

test("production jobs use concise operational status labels", () => {
  assert.equal(displayProductionStatus("IN_PROGRESS"), "In Progress");
  assert.equal(displayProductionStatus("PAUSED"), "In Progress");
  assert.equal(displayProductionStatus("AWAITING_QC"), "QC");
  assert.equal(displayProductionStatus("QC_FAILED"), "Returned to Production");
  assert.equal(displayProductionStatus("COMPLETE"), "Complete");
  assert.equal(displayProductionStatus("AVAILABLE"), "Picked");
  assert.equal(displayProductionStatus("ASSIGNED"), "Picked");
  assert.equal(productionStatusLabel(productionJob({ status: "AWAITING_QC", submittedReviewType: "IPQC" })), "IPQC");
  assert.equal(productionStatusLabel(productionJob({ status: "QC_FAILED", statusLabel: "Returned to Production" })), "Returned to Production");
});

test("production search binds work order, assembly, instruction name, and technician", () => {
  const jobs = [
    productionJob({ id: "wing", assemblyNumber: "ASM-100", instructionName: "Forward Wing", workOrderNumber: "WO-2048", assignedTechnicianName: "Morgan Lee" }),
    productionJob({ id: "tail", assemblyNumber: "ASM-200", instructionName: "Tail Boom", workOrderNumber: "WO-4096" })
  ];
  assert.deepEqual(searchProductionJobs(jobs, "wo-2048").map((job) => job.id), ["wing"]);
  assert.deepEqual(searchProductionJobs(jobs, "asm-200").map((job) => job.id), ["tail"]);
  assert.deepEqual(searchProductionJobs(jobs, "forward").map((job) => job.id), ["wing"]);
  assert.deepEqual(searchProductionJobs(jobs, "morgan").map((job) => job.id), ["wing"]);
});

test("active production controls follow execution ownership", () => {
  assert.equal(canControlProductionJob(productionJob({ status: "AVAILABLE" }), "tech-a"), true);
  assert.equal(canControlProductionJob(productionJob({ status: "ASSIGNED", assignedTechnicianId: "tech-b" }), "tech-a"), false);
  assert.equal(canControlProductionJob(productionJob({ status: "ASSIGNED", assignedTechnicianId: "tech-a" }), "tech-a"), true);
  assert.equal(canControlProductionJob(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-a" }), "tech-a"), true);
  assert.equal(canControlProductionJob(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-b" }), "tech-a"), false);
});

test("QC and IPQC submission actions require a running execution owner and retain review stage", () => {
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "AVAILABLE" }), "tech-a"), []);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "PAUSED", startedByTechnicianId: "tech-a" }), "tech-a"), []);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-b" }), "tech-a"), []);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-a", submittedReviewType: null }), "tech-a"), ["QC"]);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-a", submittedReviewType: null, requiresIpqc: true }), "tech-a"), ["IPQC"]);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-a", submittedReviewType: "IPQC" }), "tech-a"), ["IPQC"]);
  assert.deepEqual(productionSubmissionReviewTypes(productionJob({ status: "IN_PROGRESS", startedByTechnicianId: "tech-a", submittedReviewType: "QC" }), "tech-a"), ["QC"]);
});

test("production job filters and sorting support the unified dashboard", () => {
  const jobs = [
    productionJob({ id: "normal", assemblyNumber: "ASM-20", status: "IN_PROGRESS", priority: "normal", updatedAt: "2026-07-20T12:00:00.000Z" }),
    productionJob({ id: "qc", assemblyNumber: "ASM-10", status: "AWAITING_QC", submittedReviewType: "QC", priority: "high", updatedAt: "2026-07-22T12:00:00.000Z" }),
    productionJob({ id: "done", assemblyNumber: "ASM-30", status: "COMPLETE", priority: "high", updatedAt: "2026-07-21T12:00:00.000Z" })
  ];

  assert.deepEqual(filterProductionJobs(jobs, "operational").map((job) => job.id), ["normal", "qc"]);
  assert.deepEqual(filterProductionJobs(jobs, "all").map((job) => job.id), ["normal", "qc"]);
  assert.deepEqual(filterProductionJobs(jobs, "qc").map((job) => job.id), ["qc"]);
  assert.deepEqual(sortProductionJobs(jobs, "priority").map((job) => job.id), ["qc", "done", "normal"]);
  assert.deepEqual(sortProductionJobs(jobs, "assembly").map((job) => job.id), ["qc", "normal", "done"]);
});

test("QC dashboard filters out ordinary production jobs", () => {
  const jobs = [
    qcJob({ id: "ordinary", status: "IN_PROGRESS", submittedToQcAt: null }),
    qcJob({ id: "submitted", status: "AWAITING_QC", submittedToQcAt: "2026-07-22T12:00:00.000Z", reviewType: "QC" }),
    qcJob({ id: "ipqc", status: "AWAITING_QC", submittedReviewType: "IPQC", submittedToQcAt: "2026-07-21T12:00:00.000Z", reviewType: "IPQC" })
  ];
  assert.deepEqual(filterQcJobs(jobs, "needs_review").map((job) => job.id), ["submitted", "ipqc"]);
  assert.deepEqual(filterQcJobs(jobs, "qc").map((job) => job.id), ["submitted"]);
  assert.deepEqual(sortQcJobs(jobs.slice(1), "oldest").map((job) => job.id), ["ipqc", "submitted"]);
});

test("QC review actions are visible only to the claim owner", () => {
  assert.deepEqual(qcJobActionAccess(qcJob({ status: "AWAITING_QC" }), "qc-a"), { canClaim: true, canReview: false });
  assert.deepEqual(qcJobActionAccess(qcJob({ status: "AWAITING_QC", qcReviewerId: "qc-a", qcStartedAt: "2026-07-22T12:00:00.000Z" }), "qc-a"), { canClaim: false, canReview: true });
  assert.deepEqual(qcJobActionAccess(qcJob({ status: "AWAITING_QC", qcReviewerId: "qc-b", qcStartedAt: "2026-07-22T12:00:00.000Z" }), "qc-a"), { canClaim: false, canReview: false });
});

test("QC document search works by assembly number and title", () => {
  const documents = [
    qcDocument({ assemblyNumber: "ASM-10", assemblyName: "Wing", title: "Wing QC", reviewType: "QC" }),
    qcDocument({ assemblyNumber: "ASM-20", assemblyName: "Tail", title: "Tail IPQC", reviewType: "IPQC" })
  ];
  assert.deepEqual(searchQcDocuments(documents, "asm-10").map((document) => document.assemblyNumber), ["ASM-10"]);
  assert.deepEqual(searchQcDocuments(documents, "ipqc").map((document) => document.assemblyNumber), ["ASM-20"]);
});

function productionJob(overrides: Partial<ProductionJob>): ProductionJob {
  return {
    id: "job",
    instructionId: "instruction",
    mwiPublicationId: null,
    workOrderId: null,
    instructionName: "Instruction",
    requiresIpqc: false,
    assemblyNumber: "ASM-1",
    workOrderNumber: null,
    status: "AVAILABLE",
    priority: "normal",
    assignedTechnicianId: null,
    assignedTechnicianName: null,
    assignedGroup: "floor",
    startedByTechnicianId: null,
    startedByTechnicianName: null,
    startedAt: null,
    accumulatedExecutionSeconds: 0,
    activeExecutionStartedAt: null,
    pausedAt: null,
    submittedToQcAt: null,
    submittedReviewType: null,
    qcStartedAt: null,
    qcCompletedAt: null,
    qcResult: null,
    qcReviewerId: null,
    qcReviewerName: null,
    qcTiming: {
      ipqcCompletedSeconds: 0,
      finalQcCompletedSeconds: 0,
      activeReviewType: null,
      activeStartedAt: null
    },
    completedAt: null,
    failureReason: null,
    reworkCount: 0,
    notes: null,
    createdByUserId: null,
    assignedByUserId: null,
    assignedAt: null,
    dueDate: null,
    createdAt: "2026-07-20T12:00:00.000Z",
    updatedAt: "2026-07-20T12:00:00.000Z",
    ...overrides,
    teams: overrides.teams ?? []
  };
}

function qcJob(overrides: Partial<QcJob>): QcJob {
  return {
    ...productionJob({}),
    reviewType: "QC",
    qcStatusLabel: "Submitted for QC",
    productionTechnicianName: null,
    qcReviewerId: null,
    qcReviewerName: null,
    qcDocument: null,
    ...overrides
  };
}

function qcDocument(overrides: Partial<QcDocumentLink>): QcDocumentLink {
  return {
    id: "document",
    instructionId: "instruction",
    assemblyNumber: "ASM-1",
    assemblyName: "Instruction",
    requiresIpqc: false,
    title: "QC Instructions",
    reviewType: "QC",
    sourceType: "pdf",
    currentVersion: "A",
    updatedAt: "2026-07-20T12:00:00.000Z",
    documentUrl: "/published/qc.pdf",
    sourceDocumentUrl: null,
    ...overrides
  };
}
