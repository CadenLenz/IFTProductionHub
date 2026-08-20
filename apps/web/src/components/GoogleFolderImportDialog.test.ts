import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const dialog = readFileSync(resolve(directory, "GoogleFolderImportDialog.tsx"), "utf8");
const engineering = readFileSync(resolve(directory, "../pages/EngineerDashboard.tsx"), "utf8");

test("Engineering exposes folder import as an in-dashboard dialog action", () => {
  assert.match(engineering, />Import Folder<\/Button>/);
  assert.match(engineering, /<GoogleFolderImportDialog/);
  assert.match(engineering, /jobTypes=\{jobTypes\}/);
  assert.doesNotMatch(dialog, /\["Electrical", "Mechanical", "Batteries", "Adhesives"\]/);
  assert.doesNotMatch(engineering, /href=.*import/i);
});

test("folder import dialog contains Configure, Review, explicit confirmation, and Results states", () => {
  assert.match(dialog, /"Import Results" : plan \? "Review" : "Configure"/);
  assert.match(dialog, /"Scan Folder"/);
  assert.match(dialog, />Confirm Import<\/Button>/);
  assert.match(dialog, /confirmationOpen/);
  assert.match(dialog, /Import Complete/);
  assert.match(dialog, /onImported/);
});
