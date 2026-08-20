import test from "node:test";
import assert from "node:assert/strict";
import { splitTechnicianAcknowledgements, technicianAcknowledgementHref, technicianAcknowledgementStatusLabel } from "./technicianAcknowledgements";
import { technicianJobGroups, technicianJobTabLabels } from "./technicianJobs";
import type { AcknowledgementAssignment, JobSession, JobSessionStatus } from "../types/domain";

function job(id: string, status: JobSessionStatus): JobSession {
  return {
    id,
    userId: "tech-1",
    technicianName: "Test Technician",
    instructionId: `instruction-${id}`,
    instructionName: `Instruction ${id}`,
    assemblyNumber: `ASM-${id}`,
    publicationId: `publication-${id}`,
    pdfGenerationId: `publication-${id}`,
    pdfPublishedAt: "2026-07-27T00:00:00.000Z",
    startedAt: "2026-07-27T00:00:00.000Z",
    activeStartedAt: status === "active" ? "2026-07-27T00:00:00.000Z" : null,
    accumulatedActiveSeconds: 60,
    pausedAt: status === "paused" ? "2026-07-27T00:01:00.000Z" : null,
    completedAt: status === "completed" ? "2026-07-27T00:01:00.000Z" : null,
    endedAt: status === "completed" || status === "superseded" ? "2026-07-27T00:01:00.000Z" : null,
    totalElapsedSeconds: 60,
    activeViewingSeconds: 30,
    status,
    viewingStatus: status,
    abandonmentReason: null,
    lastActivityAt: "2026-07-27T00:01:00.000Z",
    createdAt: "2026-07-27T00:00:00.000Z",
    updatedAt: "2026-07-27T00:01:00.000Z"
  };
}

function acknowledgement(id: string, status: AcknowledgementAssignment["status"], assignedAt: string, signedAt: string | null = null): AcknowledgementAssignment {
  return {
    id,
    documentId: `document-${id}`,
    name: `Document ${id}`,
    description: null,
    assignedAt,
    firstViewedAt: status === "not_viewed" ? null : assignedAt,
    signedAt,
    status,
    originalPdfUrl: `/api/acknowledgements/${id}/pdf`
  };
}

test("technician job tab labels do not include numeric counts", () => {
  assert.deepEqual(technicianJobTabLabels(), ["In Progress", "Paused", "Completed"]);
  for (const label of technicianJobTabLabels()) {
    assert.equal(/\d/.test(label), false);
  }
});

test("technician job groups preserve status filtering without header counts", () => {
  const groups = technicianJobGroups([
    job("active", "active"),
    job("paused", "paused"),
    job("completed", "completed"),
    job("superseded", "superseded")
  ]);
  assert.deepEqual(groups.map((group) => group.title), ["In Progress", "Paused", "Completed"]);
  assert.deepEqual(groups.map((group) => group.jobs.map((item) => item.status)), [["active"], ["paused"], ["completed"]]);
});

test("technician acknowledgements split unread work from read history", () => {
  const split = splitTechnicianAcknowledgements([
    acknowledgement("signed-old", "signed", "2026-07-25T00:00:00.000Z", "2026-07-26T00:00:00.000Z"),
    acknowledgement("viewed", "viewed", "2026-07-24T00:00:00.000Z"),
    acknowledgement("signed-new", "signed", "2026-07-25T00:00:00.000Z", "2026-07-27T00:00:00.000Z"),
    acknowledgement("not-viewed", "not_viewed", "2026-07-23T00:00:00.000Z")
  ]);

  assert.deepEqual(split.pending.map((item) => item.id), ["not-viewed", "viewed"]);
  assert.deepEqual(split.acknowledged.map((item) => item.id), ["signed-new", "signed-old"]);
});

test("technician acknowledgement status labels are clear for each section", () => {
  assert.equal(technicianAcknowledgementStatusLabel("not_viewed"), "Not viewed");
  assert.equal(technicianAcknowledgementStatusLabel("viewed"), "Ready to confirm");
  assert.equal(technicianAcknowledgementStatusLabel("signed"), "Read");
});

test("assigned acknowledgements have a direct technician dashboard link", () => {
  assert.equal(technicianAcknowledgementHref("assignment / 42"), "/technician?tab=acknowledgements&assignment=assignment%20%2F%2042");
});
