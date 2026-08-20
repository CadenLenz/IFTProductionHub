import test from "node:test";
import assert from "node:assert/strict";
import type { ProductionJob, Role } from "../types/domain";
import { formatJobTime, productionJobElapsedSeconds, qcJobElapsedSeconds, technicianJobActionState, technicianJobHref, technicianJobIdFromPath, technicianJobReturn } from "./technicianJobExecution";

const base = {
  status: "AVAILABLE",
  startedByTechnicianId: null,
  startedByTechnicianName: null,
  assignedTechnicianId: null,
  submittedReviewType: null,
  requiresIpqc: false
} as Pick<ProductionJob, "status" | "startedByTechnicianId" | "startedByTechnicianName" | "assignedTechnicianId" | "submittedReviewType" | "requiresIpqc">;

function state(status: ProductionJob["status"], owner: string | null = null, role: Role = "technician") {
  return technicianJobActionState({ ...base, status, startedByTechnicianId: owner, startedByTechnicianName: owner ? "Alex Builder" : null }, "user-1", role);
}

test("canonical technician job route round trips encoded job IDs and preserves return context", () => {
  const href = technicianJobHref("job / 42", "production");
  assert.equal(href, "/technician/jobs/job%20%2F%2042/instructions?from=production");
  assert.equal(technicianJobIdFromPath(new URL(`https://mwi.test${href}`).pathname), "job / 42");
  assert.deepEqual(technicianJobReturn("jobs"), { href: "/technician?tab=jobs", label: "Return to My Jobs" });
  assert.deepEqual(technicianJobReturn("home"), { href: "/technician", label: "Return to Technician Home" });
});

test("shared action state follows picked, owner, paused, review, and terminal contracts", () => {
  assert.equal(state("AVAILABLE").canStart, true);
  assert.deepEqual(state("IN_PROGRESS", "user-1").reviewTypes, ["QC"]);
  assert.deepEqual(technicianJobActionState({ ...base, status: "IN_PROGRESS", startedByTechnicianId: "user-1", requiresIpqc: true }, "user-1", "technician").reviewTypes, ["IPQC"]);
  assert.equal(state("IN_PROGRESS", "user-1").canPause, true);
  assert.equal(state("IN_PROGRESS", "user-2").kind, "other-in-progress");
  assert.equal(state("PAUSED", "user-1").canResume, true);
  assert.equal(state("AWAITING_QC", "user-1").kind, "review");
  assert.equal(state("COMPLETE", "user-1").kind, "terminal");
});

test("higher roles receive read access without execution-owner impersonation", () => {
  for (const role of ["qc", "engineer", "administrator"] satisfies Role[]) {
    const access = state("IN_PROGRESS", "user-1", role);
    assert.equal(access.kind, "read-only");
    assert.equal(access.canPause, false);
    assert.equal(access.reviewTypes.length, 0);
  }
});

test("production execution clock combines closed intervals with only the active interval", () => {
  assert.equal(formatJobTime(3661), "01:01:01");
  assert.equal(formatJobTime(undefined), "00:00:00");
  assert.equal(formatJobTime(Number.NaN), "00:00:00");
  assert.equal(formatJobTime(Number.POSITIVE_INFINITY), "00:00:00");
  assert.equal(formatJobTime(-12), "00:00:00");
  assert.equal(productionJobElapsedSeconds({ status: "IN_PROGRESS" }, Date.parse("2026-08-10T12:01:00Z")), 0);
  assert.equal(productionJobElapsedSeconds({ status: "PAUSED", accumulatedExecutionSeconds: 75, activeExecutionStartedAt: null }, Date.parse("2026-08-10T12:01:00Z")), 75);
  assert.equal(productionJobElapsedSeconds({ status: "IN_PROGRESS", accumulatedExecutionSeconds: 75, activeExecutionStartedAt: "2026-08-10 12:00:00" }, Date.parse("2026-08-10T12:01:00Z")), 135);
});

test("QC clock combines persisted IPQC and final-QC time with an active interval", () => {
  assert.equal(qcJobElapsedSeconds({
    ipqcCompletedSeconds: 90,
    finalQcCompletedSeconds: 30,
    activeReviewType: "QC",
    activeStartedAt: "2026-08-10 12:00:00"
  }, Date.parse("2026-08-10T12:01:00Z")), 180);
  assert.equal(qcJobElapsedSeconds({
    ipqcCompletedSeconds: 90,
    finalQcCompletedSeconds: 30,
    activeReviewType: null,
    activeStartedAt: null
  }), 120);
});
