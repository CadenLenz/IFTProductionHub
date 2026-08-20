import fs from "node:fs";
import path from "node:path";

export type EnvInitResult =
  | { created: true; envPath: string; examplePath: string }
  | { created: false; envPath: string; examplePath: string; reason: "exists" };

export function initializeEnvFile(envPath: string, examplePath: string): EnvInitResult {
  const resolvedEnvPath = path.resolve(envPath);
  const resolvedExamplePath = path.resolve(examplePath);

  if (fs.existsSync(resolvedEnvPath)) {
    return { created: false, reason: "exists", envPath: resolvedEnvPath, examplePath: resolvedExamplePath };
  }

  const example = fs.readFileSync(resolvedExamplePath);
  const handle = fs.openSync(resolvedEnvPath, "wx");
  try {
    fs.writeFileSync(handle, example);
  } finally {
    fs.closeSync(handle);
  }
  return { created: true, envPath: resolvedEnvPath, examplePath: resolvedExamplePath };
}
