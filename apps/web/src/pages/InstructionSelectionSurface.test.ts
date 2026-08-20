import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const productionSource = fs.readFileSync(path.join(root, "ProductionWorkflow.tsx"), "utf8");
const qcSource = fs.readFileSync(path.join(root, "QCDashboard.tsx"), "utf8");

test("production dashboard exposes the authorized assignment form with shared searchable MWI selection", () => {
  assert.match(productionSource, /canManage\s*&&\s*\(view === "assignment" \|\| view === "dashboard"\)/);
  assert.match(productionSource, /<InstructionAutocomplete[\s\S]*label="Work Instruction"/);
  assert.doesNotMatch(productionSource, /<Select label="Work Instruction"/);
});

test("QC document creation uses the shared searchable MWI selection", () => {
  assert.match(qcSource, /<InstructionAutocomplete[\s\S]*label="Assembly Instruction"/);
  assert.doesNotMatch(qcSource, /<TextField select label="Assembly Instruction"/);
});
