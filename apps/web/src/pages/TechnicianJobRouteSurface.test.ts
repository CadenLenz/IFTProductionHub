import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const appSource = fs.readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
const stationSource = fs.readFileSync(new URL("./TechnicianStation.tsx", import.meta.url), "utf8");
const productionSource = fs.readFileSync(new URL("./ProductionWorkflow.tsx", import.meta.url), "utf8");
const qcSource = fs.readFileSync(new URL("./QCDashboard.tsx", import.meta.url), "utf8");
const stylesSource = fs.readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("canonical job route restores the authenticated shell and navigation trigger on direct refresh", () => {
  assert.match(appSource, /technicianJobIdFromPath\(path\)/);
  assert.match(appSource, /protectedAssemblyPath \|\| protectedJobPath/);
  assert.match(appSource, /<SidebarTrigger className="mwiSidebarTrigger"/);
  assert.match(appSource, /<SidebarProvider/);
});

test("home, My Jobs, production, and QC job links use the shared job route", () => {
  assert.match(stationSource, /technicianJobHref\(job\.id, "home"\)/);
  assert.match(stationSource, /technicianJobHref\(job\.id, "jobs"\)/);
  assert.match(productionSource, /productionJobHref\(job\.id\)/);
  assert.match(qcSource, /reviewJobHref\(job\.id\)/);
});

test("generic browsing remains assembly-scoped while matching search results expose Open Job", () => {
  assert.match(stationSource, />Open Instruction</);
  assert.match(stationSource, /result\.jobId && <Button[^>]+href=\{technicianJobHref\(result\.jobId, "jobs"\)\}>Open Job<\/Button>/);
  assert.doesNotMatch(stationSource, /selectedProductionJob \? technicianJobActionState[^:]+: technicianJobActionState/);
});

test("successful pickup and QC claim actions open the canonical job viewer", () => {
  assert.match(stationSource, /const updated = await api\.startProductionJob\(job\.id\);[\s\S]*if \(openViewer\) \{[\s\S]*technicianJobHref\(updated\.id, "home"\)/);
  assert.match(productionSource, /const result = await action\(\);\s*window\.location\.assign\(productionJobHref\(jobId\)\)/);
  assert.match(qcSource, /const result = await api\.claimQcReview\(jobId\);\s*openReview\(jobId\)/);
  assert.match(qcSource, /canReview \? \{ label: "Start Review", run: async \(\) => openReview\(job\.id\) \}/);
  assert.match(qcSource, /api\.reviewNextQcJob\(orderedQueueJobIds\)[\s\S]*openReview\(job\.id\)/);
});

test("QC viewer exposes timing controls without read-only helper captions", () => {
  assert.match(stationSource, /api\.pauseQcReview\(job\.id\)/);
  assert.match(stationSource, /api\.resumeQcReview\(job\.id\)/);
  assert.match(stationSource, /api\.stopQcReview\(job\.id\)/);
  assert.match(stationSource, /jobActionState\.message && jobReturnOrigin !== "qc"/);
});

test("technician work cards remain separate without a spanning tab divider", () => {
  assert.match(stylesSource, /\.technician-work-panel \{[\s\S]*border: 1px solid var\(--mwi-border\)/);
  assert.match(stylesSource, /\.technician-section-tabs \{\s*border-bottom: 0;/);
  const tabs = stylesSource.match(/\.technician-work-tabs \{([\s\S]*?)\n\}/)?.[1] ?? "";
  assert.doesNotMatch(tabs, /border-bottom/);
});

test("technician resources fill the column below the content-sized My Work card", () => {
  assert.match(stationSource, /<section className="technician-home-column">[\s\S]*technician-my-work[\s\S]*technician-resources[\s\S]*<section className="technician-home-side-column">/);
  assert.match(stylesSource, /\.technician-home-column,\s*\.technician-home-side-column \{[\s\S]*align-content: start;/);
  assert.match(stylesSource, /\.technician-my-work \{\s*align-self: start;/);
  assert.doesNotMatch(stylesSource, /\.technician-resources \{\s*grid-column: 1 \/ -1;/);
});

test("technician home omits Due while production headers remain unclipped", () => {
  assert.doesNotMatch(stationSource, /showDue/);
  assert.doesNotMatch(stationSource, /<TableCell>Due<\/TableCell>/);
  assert.match(stylesSource, /\.production-jobs-table \.MuiTableCell-head \{[\s\S]*overflow: visible;[\s\S]*line-height: 1\.35;/);
  assert.match(stylesSource, /\.technician-job-action \.MuiButton-root \{[\s\S]*min-inline-size: 5\.75rem;[\s\S]*flex-shrink: 0;/);
});
