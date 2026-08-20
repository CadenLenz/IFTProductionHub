import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const repoRoot = path.resolve(process.cwd(), "../..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function envWithout(names: string[], extra: Record<string, string> = {}) {
  const childEnv = { ...process.env, ...extra };
  for (const name of names) delete childEnv[name];
  return childEnv;
}

test("Vite loads intended root VITE variables without exposing server secrets", () => {
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-vite-env-test-"));
  fs.writeFileSync(
    path.join(envDir, ".env"),
    [
      "VITE_GOOGLE_CLIENT_ID=vite-client-from-root",
      "VITE_API_BASE_URL=http://localhost:4400/api",
      "GOOGLE_CLIENT_SECRET=server-secret-never-exposed",
      "SESSION_SECRET=session-secret-never-exposed"
    ].join("\n")
  );
  const script = `
    import config from './vite.config.ts';
    console.log(JSON.stringify({ envDir: config.envDir, define: config.define, proxy: config.server?.proxy?.['/api'] }));
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: envWithout(["VITE_GOOGLE_CLIENT_ID", "VITE_API_BASE_URL"], { MWI_VITE_ENV_DIR: envDir }),
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim()) as { envDir: string; define: Record<string, string>; proxy: string };
  assert.equal(output.envDir, process.cwd());
  assert.equal(JSON.parse(output.define["import.meta.env.VITE_GOOGLE_CLIENT_ID"]), "vite-client-from-root");
  assert.equal(JSON.parse(output.define["import.meta.env.VITE_API_BASE_URL"]), "http://localhost:4400/api");
  assert.equal(output.proxy, "http://localhost:4400");
  assert.equal("import.meta.env.GOOGLE_CLIENT_SECRET" in output.define, false);
  assert.equal("import.meta.env.SESSION_SECRET" in output.define, false);
  assert.equal(JSON.stringify(output.define).includes("server-secret-never-exposed"), false);
  fs.rmSync(envDir, { recursive: true, force: true });
});

test("relative API URLs proxy to the local API host and port from the root env", () => {
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-vite-relative-api-test-"));
  fs.writeFileSync(
    path.join(envDir, ".env"),
    ["MWI_HOST=127.0.0.1", "PORT=4321", "VITE_API_BASE_URL=/api"].join("\n")
  );
  const script = `
    import config from './vite.config.ts';
    console.log(JSON.stringify({ define: config.define, proxy: config.server?.proxy?.['/api'] }));
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    env: envWithout(["MWI_HOST", "PORT", "VITE_API_BASE_URL"], { MWI_VITE_ENV_DIR: envDir }),
    encoding: "utf8"
  });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout.trim()) as { define: Record<string, string>; proxy: string };
  assert.equal(JSON.parse(output.define["import.meta.env.VITE_API_BASE_URL"]), "/api");
  assert.equal(output.proxy, "http://127.0.0.1:4321");
  assert.equal("import.meta.env.HOST" in output.define, false);
  assert.equal("import.meta.env.MWI_HOST" in output.define, false);
  assert.equal("import.meta.env.PORT" in output.define, false);
  fs.rmSync(envDir, { recursive: true, force: true });
});

test("npm run build succeeds without Vite NODE_ENV warnings from root env files", () => {
  const envDir = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-vite-build-env-test-"));
  fs.writeFileSync(
    path.join(envDir, ".env"),
    [
      "NODE_ENV=production",
      "VITE_GOOGLE_CLIENT_ID=vite-build-client",
      "VITE_API_BASE_URL=http://localhost:4000/api"
    ].join("\n")
  );
  const buildArgs = ["run", "build"];
  const buildCommand = [npmCommand, ...buildArgs].join(" ");
  const result = spawnSync(process.platform === "win32" ? buildCommand : npmCommand, process.platform === "win32" ? [] : buildArgs, {
    cwd: repoRoot,
    env: { ...process.env, MWI_VITE_ENV_DIR: envDir },
    encoding: "utf8",
    shell: process.platform === "win32"
  });
  const combinedOutput = `${result.stdout}\n${result.stderr}`;
  assert.equal(result.status, 0, combinedOutput);
  assert.equal(combinedOutput.includes("NODE_ENV=production is not supported"), false);
  assert.equal(combinedOutput.includes("Vite rejects NODE_ENV"), false);
  fs.rmSync(envDir, { recursive: true, force: true });
});
