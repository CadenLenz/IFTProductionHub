import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dialogSource = readFileSync(fileURLToPath(new URL("./QcFolderUploadDialog.tsx", import.meta.url)), "utf8");
const dashboardSource = readFileSync(fileURLToPath(new URL("../pages/QCDashboard.tsx", import.meta.url)), "utf8");
const apiSource = readFileSync(fileURLToPath(new URL("../services/api.ts", import.meta.url)), "utf8");

test("Engineering QC documents expose a shared-document folder action, preview, and explicit import", () => {
  assert.match(dashboardSource, /Upload Folder/);
  assert.match(dashboardSource, /QcFolderUploadDialog/);
  assert.match(dialogSource, /webkitdirectory/);
  assert.match(dialogSource, /Local Folder/);
  assert.match(dialogSource, /Google Drive Folder Link/);
  assert.match(dialogSource, /Google Drive Folder URL/);
  assert.match(dialogSource, /Include subfolders/);
  assert.doesNotMatch(dialogSource, /Document Type/);
  assert.match(dialogSource, /reviewType: "QC"/);
  assert.match(dialogSource, /Naming Convention/);
  assert.match(dialogSource, /\{assemblyNumber\}_\{name\}/);
  assert.match(dialogSource, /\{name\} - \{assemblyNumber\}/);
  assert.match(dialogSource, /Custom Template/);
  assert.match(dialogSource, /\{ignore\}/);
  assert.match(dialogSource, /Assembly Match/);
  assert.match(dialogSource, /Preview Documents/);
  assert.match(dialogSource, /Import \$\{readyCount\} Document/);
  assert.match(dialogSource, /Matched Assembly/);
});

test("folder upload uses read-only preview and bounded existing PDF upload calls", () => {
  assert.match(apiSource, /\/qc\/documents\/bulk-preview/);
  assert.match(apiSource, /\/qc\/documents\/bulk-upload-pdf/);
  assert.match(apiSource, /\/qc\/documents\/drive-folder\/scan/);
  assert.match(apiSource, /confirmQcDriveFolder/);
  assert.match(dialogSource, /mapWithConcurrency\(ready, 3/);
  assert.match(dialogSource, /await api\.previewQcDocumentFolder/);
  assert.match(dialogSource, /await api\.uploadQcDocumentFromFolder/);
  assert.match(dialogSource, /customTemplate: convention === "custom"/);
  assert.match(apiSource, /convention: input\.convention/);
});
