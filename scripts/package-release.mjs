import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { assertPlaceholderEnvironment } from "./release-env-template.mjs";

export { assertPlaceholderEnvironment } from "./release-env-template.mjs";

const defaultRoot = path.resolve(import.meta.dirname, "..");
const fixedTime = new Date("2000-01-01T00:00:00.000Z");
const forbiddenDirectoryNames = new Set([
  ".demo-data", ".git", ".pm2", "artifacts", "backups", "cache", "caches", "data", "documents",
  "dist", "dist-release", "logs", "node_modules", "runtime", "sessions", "storage", "temp", "tmp",
  "tokens", "uploads"
]);
const forbiddenExtension = /\.(?:bak|db|db-shm|db-wal|key|log|p12|pdf|pem|sqlite|sqlite3|tar|tgz|tmp|tsbuildinfo|zip)$/i;
const forbiddenBasename = /^(?:\.env(?:\..+)?|credentials\.json|client_secret.*\.json|oauth.*\.json|deployment-configuration\.txt|npm-audit\.json|production-check\.log|web\.dev\.err\.log)$/i;
const storedFixtureMarker = new RegExp(
  `(?:${["demo", "user"].join("-")}-|${["demo", "session"].join("-")}-|${["DEMO", "1001"].join("-")}|Deterministic ${["demo", "fixture"].join(" ")} generated)`,
  "i"
);
const workspaceRuntimeRoots = [".demo-data", "apps/api/storage", "apps/storage", "storage"];

function normalized(relative) {
  return relative.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function forbiddenReleaseReason(relative) {
  const candidate = normalized(relative);
  if (candidate === ".env") return null;
  const segments = candidate.split("/");
  if (segments.some((segment) => forbiddenDirectoryNames.has(segment.toLowerCase()))) return "runtime-data directory";
  if (forbiddenBasename.test(path.posix.basename(candidate))) return "secret or machine-specific file";
  if (forbiddenExtension.test(candidate)) return "runtime/generated file extension";
  return null;
}

export function isApprovedReleasePath(relative) {
  const candidate = normalized(relative);
  if (candidate === ".env.example") return true;
  return !forbiddenReleaseReason(candidate);
}

export function assertSafeFileContent(absolute, relative) {
  const bytes = fs.readFileSync(absolute);
  const prefix = bytes.subarray(0, 64).toString("latin1");
  if (prefix.startsWith("SQLite format 3\0")) throw new Error(`Release refuses SQLite content: ${relative}`);
  if (prefix.startsWith("%PDF-")) throw new Error(`Release refuses PDF content: ${relative}`);
  const textPrefix = bytes.subarray(0, 4096).toString("utf8");
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(textPrefix)) {
    throw new Error(`Release refuses private-key content: ${relative}`);
  }
  const text = bytes.toString("utf8");
  if (storedFixtureMarker.test(text) && !/\.[cm]?[jt]sx?$/i.test(relative)) {
    throw new Error(`Release refuses stored demo user/time fixture content: ${relative}`);
  }
}

export function assertReleaseEntries(entries) {
  const failures = [];
  for (const entry of entries) {
    const relative = normalized(entry).split("/").slice(1).join("/");
    const reason = forbiddenReleaseReason(relative);
    if (reason) failures.push(`${relative} (${reason})`);
  }
  if (failures.length) throw new Error(`Release ZIP contains forbidden entries:\n${failures.join("\n")}`);
}

export function workspaceRuntimeFindings(root) {
  const findings = [];
  for (const relativeRoot of workspaceRuntimeRoots) {
    const absoluteRoot = path.join(root, relativeRoot);
    if (!fs.existsSync(absoluteRoot)) continue;
    const stack = [absoluteRoot];
    while (stack.length) {
      const current = stack.pop();
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        const absolute = path.join(current, entry.name);
        const relative = normalized(path.relative(root, absolute));
        if (entry.isSymbolicLink()) findings.push(`${relative} (symbolic link)`);
        else if (entry.isDirectory()) stack.push(absolute);
        else if (entry.name !== ".gitkeep") findings.push(relative);
        if (findings.length >= 25) return findings;
      }
    }
  }
  return findings;
}

export function assertWorkspaceRuntimeEmpty(root) {
  const findings = workspaceRuntimeFindings(root);
  if (findings.length) throw new Error(`Release refuses a workspace containing local runtime state:\n${findings.join("\n")}`);
}

function trackedFiles(root) {
  return execFileSync("git", ["ls-files", "--cached", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0").filter(Boolean).map(normalized);
}

export async function packageRelease({ root = defaultRoot, validateBuild = true } = {}) {
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const version = packageJson.version;
  const tag = process.env.GITHUB_REF_NAME;
  if (tag?.startsWith("v") && tag !== `v${version}`) throw new Error(`Release tag ${tag} does not match package version v${version}.`);
  assertWorkspaceRuntimeEmpty(root);

  const files = trackedFiles(root)
    .filter((relative) => isApprovedReleasePath(relative))
    .map((relative) => ({ relative, archiveRelative: relative === ".env.example" ? ".env" : relative, absolute: path.join(root, relative) }))
    .sort((left, right) => left.relative.localeCompare(right.relative));
  const environmentTemplate = files.find((file) => file.relative === ".env.example");
  if (!environmentTemplate) throw new Error("Release is missing the approved environment template.");
  assertPlaceholderEnvironment(fs.readFileSync(environmentTemplate.absolute, "utf8"));
  for (const file of files) {
    const stat = fs.lstatSync(file.absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Release refuses non-regular file: ${file.relative}`);
    assertSafeFileContent(file.absolute, file.relative);
  }

  const outputDir = path.join(root, "dist-release");
  const archiveName = `mwi-v${version}.zip`;
  const archivePath = path.join(outputDir, archiveName);
  const checksumPath = path.join(outputDir, "SHA256SUMS.txt");
  fs.mkdirSync(outputDir, { recursive: true });
  fs.rmSync(archivePath, { force: true });
  fs.rmSync(checksumPath, { force: true });
  const zip = new ZipFile();
  const archiveRoot = `mwi-v${version}`;
  for (const file of files) zip.addFile(file.absolute, `${archiveRoot}/${file.archiveRelative}`, { mtime: fixedTime, mode: fs.statSync(file.absolute).mode });
  zip.end({ forceZip64Format: false });
  await pipeline(zip.outputStream, fs.createWriteStream(archivePath, { mode: 0o600 }));

  const { default: yauzl } = await import("yauzl");
  const entries = await new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true }, (error, archive) => {
      if (error || !archive) return reject(error ?? new Error("Unable to inspect release ZIP."));
      const names = [];
      archive.on("entry", (entry) => { if (!entry.fileName.endsWith("/")) names.push(entry.fileName); archive.readEntry(); });
      archive.on("end", () => resolve(names));
      archive.on("error", reject);
      archive.readEntry();
    });
  });
  assertReleaseEntries(entries);
  if (validateBuild) {
    try {
      const { validateReleaseArchive } = await import("./validate-release-archive.mjs");
      await validateReleaseArchive(archivePath);
    } catch (error) {
      fs.rmSync(archivePath, { force: true });
      throw error;
    }
  }
  const checksum = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
  fs.writeFileSync(checksumPath, `${checksum}  ${archiveName}\n`, { mode: 0o600 });
  console.log(`Created dist-release/${archiveName} (${entries.length} files)`);
  console.log("Verified one cross-platform application release ZIP");
  console.log("Verified forbidden release entries: 0");
  console.log("Created dist-release/SHA256SUMS.txt");
  return { archivePath, archiveName, checksumPath, entries, checksum };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await packageRelease();
