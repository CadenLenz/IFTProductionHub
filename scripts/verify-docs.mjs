import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const errors = [];
const requiredDocs = [
  "00-HANDOFF.md",
  "01-SYSTEM-OVERVIEW.md",
  "02-ARCHITECTURE.md",
  "03-LOCAL-DEVELOPMENT.md",
  "04-PRODUCTION-DEPLOYMENT.md",
  "05-CONFIGURATION.md",
  "06-AUTHENTICATION-AND-ROLES.md",
  "07-DOCUMENT-WORKFLOWS.md",
  "08-PRODUCTION-JOB-WORKFLOW.md",
  "09-QC-AND-IPQC.md",
  "10-TIME-TRACKING.md",
  "11-DATABASE-AND-MIGRATIONS.md",
  "12-FILE-STORAGE.md",
  "13-BACKUP-AND-RESTORE.md",
  "14-GOOGLE-CLOUD-SETUP.md",
  "15-CLOUDFLARE-SETUP.md",
  "16-TROUBLESHOOTING.md",
  "17-TESTING.md",
  "18-RELEASE-PROCESS.md",
  "22-KNOWN-LIMITATIONS.md"
];

for (const relative of requiredDocs) {
  const target = path.join(root, "docs", relative);
  if (!fs.existsSync(target)) errors.push(`Missing required documentation: docs/${relative}`);
}

const markdownFiles = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(absolute);
    else if (entry.name.endsWith(".md")) markdownFiles.push(absolute);
  }
}
for (const entry of [path.join(root, "README.md"), path.join(root, "CHANGELOG.md")]) if (fs.existsSync(entry)) markdownFiles.push(entry);
walk(path.join(root, "docs"));

const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const scriptNames = new Set(Object.keys(packageJson.scripts ?? {}));
const runPattern = /npm run ([a-zA-Z0-9:_-]+)/g;
const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g;

for (const file of markdownFiles) {
  const content = fs.readFileSync(file, "utf8");
  for (const match of content.matchAll(runPattern)) {
    if (!scriptNames.has(match[1])) errors.push(`${path.relative(root, file)} references missing npm script ${match[1]}`);
  }
  for (const match of content.matchAll(linkPattern)) {
    const href = match[1].trim().replace(/^<|>$/g, "");
    if (!href || href.startsWith("#") || /^[a-z]+:/i.test(href)) continue;
    const clean = decodeURIComponent(href.split("#")[0]);
    if (!clean) continue;
    const target = path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(target)) errors.push(`${path.relative(root, file)} has broken link ${href}`);
  }
}

const envSource = fs.readFileSync(path.join(root, "apps/api/src/config/env.ts"), "utf8");
const envDoc = fs.readFileSync(path.join(root, "docs/05-CONFIGURATION.md"), "utf8");
const schemaBlock = envSource.match(/const schema = z\.object\(\{([\s\S]*?)\n\}\);/)?.[1] ?? "";
const envNames = [...schemaBlock.matchAll(/^\s{2}([A-Z][A-Z0-9_]+):/gm)].map((match) => match[1]);
for (const name of envNames) if (!envDoc.includes(`\`${name}\``)) errors.push(`Configuration guide omits ${name}`);

const domainSource = fs.readFileSync(path.join(root, "apps/api/src/types/domain.ts"), "utf8");
function unionValues(typeName) {
  const union = domainSource.match(new RegExp(`export type ${typeName} = ([^;]+);`))?.[1] ?? "";
  return [...union.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}
const roleDoc = fs.readFileSync(path.join(root, "docs/06-AUTHENTICATION-AND-ROLES.md"), "utf8");
for (const role of unionValues("Role")) if (!roleDoc.includes(`\`${role}\``)) errors.push(`Role guide omits ${role}`);
const stateDoc = fs.readFileSync(path.join(root, "docs/08-PRODUCTION-JOB-WORKFLOW.md"), "utf8");
for (const state of unionValues("ProductionJobStatus")) if (!stateDoc.includes(`\`${state}\``)) errors.push(`Production state guide omits ${state}`);

if (!fs.readFileSync(path.join(root, "README.md"), "utf8").includes("docs/00-HANDOFF.md")) errors.push("README does not link docs/00-HANDOFF.md");
const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
for (const relative of [
  "scripts/setup-production-macos.sh",
  "scripts/update-production-macos.sh",
  "scripts/diagnose-production-macos.sh"
]) {
  if (!readme.includes(relative)) errors.push(`README omits production command path ${relative}`);
  if (!fs.existsSync(path.join(root, relative))) errors.push(`README production command does not exist: ${relative}`);
}
for (const command of [
  "bash scripts/setup-production-macos.sh",
  "bash scripts/update-production-macos.sh"
]) if (!readme.includes(command)) errors.push(`README omits required macOS operation: ${command}`);
if (/curl[^\n]*127\.0\.0\.1:3000\/api\/health/.test(readme)) errors.push("README still documents port 3000 as the primary macOS health endpoint");
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`Documentation verification passed (${markdownFiles.length} Markdown files checked).`);
