import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const engineerSource = readFileSync(resolve(root, "EngineerDashboard.tsx"), "utf8");
const qcSource = readFileSync(resolve(root, "QCDashboard.tsx"), "utf8");
const productionSource = readFileSync(resolve(root, "ProductionWorkflow.tsx"), "utf8");
const searchableSource = readFileSync(resolve(root, "../components/SearchableRecordSelect.tsx"), "utf8");

test("Publish All has eligible-count disabling, confirmation, loading, and partial-result feedback", () => {
  assert.match(engineerSource, /disabled=\{publishAllEligible\.length === 0 \|\| busy\}/);
  assert.match(engineerSource, /setPublishAllOpen\(true\)/);
  assert.match(engineerSource, /Confirm Publish All/);
  assert.match(engineerSource, /Publishing\.\.\./);
  assert.match(engineerSource, /publishAllResult\.failed\.length === 0[\s\S]*"warning"[\s\S]*"error"/);
});

test("document-management menus use Astryx DropdownMenu sections and preserve destructive confirmations", () => {
  assert.match(engineerSource, /<DocumentActionMenu/);
  assert.match(qcSource, /<DocumentActionMenu/);
  assert.match(engineerSource, /setArchiveTarget\(instruction\)/);
  assert.match(qcSource, /setDeleteTarget\(document\)/);
  assert.doesNotMatch(engineerSource, /<MoreMenu/);
});

test("shared QC documents publish new Google or uploaded PDF versions through one history", () => {
  assert.match(qcSource, /label: "Publish New Version"/);
  assert.match(qcSource, /label: "Publish New PDF Version"/);
  assert.match(qcSource, /api\.publishQcDocument\(publishTarget\.id/);
  assert.match(qcSource, /api\.uploadQcDocumentRevision\(uploadTarget\.id/);
  assert.match(qcSource, /Version History/);
  assert.doesNotMatch(qcSource, /ipqcDocumentUrl/);
});

test("acknowledgement assignment can add a team into the editable technician selection", () => {
  assert.match(engineerSource, /Add team:/);
  assert.match(engineerSource, /addAcknowledgementTeamRecipients\(current, technicians, team\.id\)/);
  assert.match(engineerSource, /<Autocomplete[\s\S]*Select technicians required to sign/);
});

test("shared searchable selector exposes loading, empty, error, capped results, and accessible keyboard semantics", () => {
  assert.match(qcSource, /<InstructionAutocomplete[\s\S]*loading=\{instructionsLoading\}/);
  assert.match(productionSource, /<SearchableRecordSelect[\s\S]*label="Technician"/);
  assert.match(searchableSource, /loadingText=/);
  assert.match(searchableSource, /noOptionsText=\{error \|\| emptyText\}/);
  assert.match(searchableSource, /slice\(0, limit\)/);
  assert.match(searchableSource, /aria-label/);
  assert.match(searchableSource, /<Autocomplete/);
});
