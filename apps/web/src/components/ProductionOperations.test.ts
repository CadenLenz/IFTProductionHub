import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { Instruction } from "../types/domain";
import { eligiblePublishAllInstructions } from "./ProductionOperations";

const root = dirname(fileURLToPath(import.meta.url));
const operationsSource = readFileSync(resolve(root, "ProductionOperations.tsx"), "utf8");
const productionSource = readFileSync(resolve(root, "../pages/ProductionWorkflow.tsx"), "utf8");

function instruction(id: string, status: Instruction["status"], sourceDocumentId: string | null, archivedAt: string | null = null): Instruction {
  return {
    id,
    partNumber: id,
    assemblyNumber: id,
    title: id,
    jobType: "Assembly",
    requiresIpqc: false,
    workOrderPattern: "",
    description: null,
    sourceProvider: "google",
    sourceDocumentId,
    sourceDocumentUrl: sourceDocumentId ? `https://docs.google.com/document/d/${sourceDocumentId}/edit` : null,
    formalRevision: "A",
    currentPublicationId: status === "published" ? "publication" : null,
    lastPublishedAt: null,
    publishedPdfUrl: null,
    status,
    createdAt: "2026-08-05T00:00:00.000Z",
    updatedAt: "2026-08-05T00:00:00.000Z",
    archivedAt,
  };
}

test("Publish All eligibility excludes published, archived, and unlinked instructions", () => {
  const records = [
    instruction("READY", "never_published", "google-ready"),
    instruction("PUBLISHED", "published", "google-published"),
    instruction("ARCHIVED", "archived", "google-archived", "2026-08-05T00:00:00.000Z"),
    instruction("UNLINKED", "never_published", null)
  ];
  assert.deepEqual(eligiblePublishAllInstructions(records).map((record) => record.id), ["READY"]);
});

test("Production layout is limited to assignment, filters, and production jobs", () => {
  const assignment = productionSource.indexOf("production-assignment-form");
  const jobs = productionSource.indexOf("<ProductionJobsTable");
  assert.ok(assignment >= 0 && assignment < jobs);
  assert.doesNotMatch(productionSource, /<ProductionOperations/);
});

test("operational cards use real checks and preserve existing document workflows", () => {
  assert.match(operationsSource, /Database Connection/);
  assert.match(operationsSource, /File Storage/);
  assert.match(operationsSource, /api\.health\(\)/);
  assert.match(operationsSource, /view=qc-documents&action=add/);
  assert.match(operationsSource, /api\.publishAll\(\)/);
  assert.match(operationsSource, /slice\(safePage \* PAGE_SIZE/);
  assert.match(operationsSource, /Malware scanning is not configured/);
  assert.doesNotMatch(operationsSource, /Malware Scanning Enabled|Email Service|Backup Status/);
});

test("assignment form keeps required and disabled validation with searchable long lists", () => {
  assert.match(productionSource, /label="Work Instruction"[\s\S]*required/);
  assert.match(productionSource, /label="Work Order Number"[\s\S]*required/);
  assert.match(productionSource, /<SearchableRecordSelect[\s\S]*label="Technician"/);
  assert.match(productionSource, /disabled=\{!instructionId \|\| !workOrderNumber\.trim\(\)\}/);
});
