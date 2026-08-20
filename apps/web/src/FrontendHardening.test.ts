import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const srcRoot = dirname(fileURLToPath(import.meta.url));
const appSource = readFileSync(resolve(srcRoot, "App.tsx"), "utf8");
const productionSource = readFileSync(resolve(srcRoot, "pages/ProductionWorkflow.tsx"), "utf8");
const qcSource = readFileSync(resolve(srcRoot, "pages/QCDashboard.tsx"), "utf8");
const engineerSource = readFileSync(resolve(srcRoot, "pages/EngineerDashboard.tsx"), "utf8");
const technicianSource = readFileSync(resolve(srcRoot, "pages/TechnicianStation.tsx"), "utf8");
const styles = readFileSync(resolve(srcRoot, "styles.css"), "utf8");
const apiSource = readFileSync(resolve(srcRoot, "services/api.ts"), "utf8");
const authPagesSource = readFileSync(resolve(srcRoot, "pages/AuthPages.tsx"), "utf8");
const roleAccessSource = readFileSync(resolve(srcRoot, "services/roleAccess.ts"), "utf8");

test("authenticated instruction destinations retain the navigation shell", () => {
  assert.doesNotMatch(appSource, /if \(hideNavigationForDocumentReading\) return appContent/);
  assert.doesNotMatch(appSource, /startsWith\("\/instructions\/"\) && !requestedDocumentViewer/);
  assert.match(appSource, /if \(\(protectedAssemblyPath \|\| protectedJobPath\) && session\.authenticated\)/);
  assert.match(appSource, /startup\.session\.authenticated && \(window\.location\.pathname\.startsWith\("\/instructions\/"\) \|\| technicianJobIdFromPath/);
  assert.match(appSource, /SidebarProvider[\s\S]*SidebarInset[\s\S]*appContent/);
  assert.match(productionSource, /\?from=production/);
});

test("technician sidebar navigation exits a resolved instruction viewer", () => {
  assert.match(appSource, /const nextUrl = technicianViewHref\(view\);[\s\S]*window\.history\.pushState\(null, "", nextUrl\);/);
  assert.match(appSource, /key=\{protectedAssemblyPath \|\| protectedJobPath \? path : `technician-\$\{technicianView\}`\}/);
});

test("direct refresh preserves authorized production, QC, engineering, and administration destinations", () => {
  assert.match(appSource, /requestedPath === "\/production" && startupRoleAccess\.productionDashboard/);
  assert.match(appSource, /requestedPath === "\/qc" \|\| requestedPath === "\/qc\/documents"/);
  assert.match(appSource, /\(requestedPath === "\/engineering" \|\| timeAssemblyIdFromPath\(requestedPath\)\) && startupRoleAccess\.engineeringPages/);
  assert.match(appSource, /setEngineerView\(timeAssemblyIdFromPath\(requestedPath\) \? "time" : engineerViewFromUrl\(\)\)/);
  assert.match(appSource, /requestedPath === "\/admin" && startupRoleAccess\.administration/);
});

test("Cloudflare authentication never renders the legacy PIN flow and canonicalizes legacy auth routes", () => {
  assert.match(appSource, /startup\.health\.cloudflareAccessEnabled && isLegacyAuthenticationPath\(requestedPath\)/);
  assert.match(appSource, /defaultLandingPath\(startup\.session\.user\?\.role/);
  assert.match(appSource, /<CloudflareSignIn error=\{configurationError\} onContinue=\{continueWithCloudflare\}/);
  assert.match(authPagesSource, /Continue with Cloudflare/);
  assert.doesNotMatch(authPagesSource, /password|PIN|Technician Login|QC Login/i);
  assert.match(roleAccessSource, /role === "administrator"\) return "\/admin"/);
  assert.match(roleAccessSource, /role === "engineer"\) return "\/engineering"/);
  assert.match(roleAccessSource, /return "\/technician"/);
});

test("production jobs bind and display required work-order numbers", () => {
  assert.match(productionSource, /Work Order Number/);
  assert.match(productionSource, /workOrderNumber/);
  assert.match(productionSource, /<TableCell>Job Type<\/TableCell>/);
  assert.match(productionSource, /job\.jobType/);
  assert.match(productionSource, /Search by assembly, technician, or work order/);
  assert.match(productionSource, /Delete Production Job/);
  assert.match(productionSource, /api\.deleteProductionJob/);
});

test("production start and resume actions use distinct state-transition endpoints", () => {
  assert.match(apiSource, /resumeProductionJob[\s\S]*\/production\/jobs\/\$\{jobId\}\/resume/);
  assert.match(productionSource, /\["AVAILABLE", "ASSIGNED"\][\s\S]*label: "Start"[\s\S]*startProductionJob/);
  assert.match(productionSource, /\["PAUSED", "QC_FAILED"\][\s\S]*label: "Resume"[\s\S]*resumeProductionJob/);
});

test("document tables use scoped deliberate columns and responsive rows", () => {
  assert.match(qcSource, /qc-documents-table/);
  assert.match(qcSource, /qc-col-documents-name/);
  assert.match(qcSource, /data-label="Updated"/);
  assert.match(engineerSource, /engineer-instructions-table/);
  assert.match(styles, /@container document-table/);
  assert.match(styles, /\.document-table-name/);
  assert.match(styles, /-webkit-line-clamp:\s*2/);
});

test("engineering exposes acknowledgments as a dedicated tab without the duplicate create action", () => {
  assert.match(engineerSource, /<Tab value="acknowledgements" label="Acknowledgments" \/>/);
  assert.doesNotMatch(engineerSource, /label="Create MWI"/);
});

test("technician dashboard keeps acknowledgement access without the redundant overview panel", () => {
  assert.match(technicianSource, /TechnicianResourceShortcut[^\n]+tab=acknowledgements[^\n]+title="Acknowledgements"/);
  assert.match(technicianSource, /view === "acknowledgements"[\s\S]*<AcknowledgementsPanel/);
  assert.doesNotMatch(technicianSource, /technician-acknowledgements-title/);
});

test("version history actions share aligned, consistent controls without changing their links", () => {
  assert.equal((engineerSource.match(/className="version-history-actions"/g) ?? []).length, 2);
  assert.equal((engineerSource.match(/<TableCell align="right">PDF<\/TableCell>/g) ?? []).length, 2);
  assert.match(engineerSource, /artifactUrl[^\n]+>View<\/Button>/);
  assert.match(engineerSource, /downloadUrl[^\n]+>Download<\/Button>/);
  assert.match(styles, /\.version-history-actions \{[\s\S]*display: inline-grid;[\s\S]*grid-auto-flow: column;[\s\S]*grid-auto-columns: 6\.5rem;/);
  assert.match(styles, /\.version-history-actions \.MuiButton-root[\s\S]*inline-size: 100%;[\s\S]*min-height: var\(--mwi-control-height\)/);
});
