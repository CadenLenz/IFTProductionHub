import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const temporaryRoot = path.resolve(os.tmpdir());
const prefix = "mwi-api-test-suite-";

for (const entry of fs.readdirSync(temporaryRoot, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
  const candidate = path.resolve(temporaryRoot, entry.name);
  if (path.dirname(candidate) !== temporaryRoot) throw new Error(`Refusing to clean unexpected test path: ${candidate}`);
  fs.rmSync(candidate, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
