import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-production-static-test-"));
process.env.NODE_ENV = "production";
process.env.PORT = "0";
process.env.MWI_DATA_DIR = root;
process.env.PUBLIC_BASE_URL = "https://mwi.example.com";
process.env.GOOGLE_PROJECT_ID = "project";
const fakeGoogleClientId = `${"123456789012"}-${"testonlyclientabcdefghijklmnopqrstuvwxyz"}.${"apps"}.${"googleusercontent"}.${"com"}`;
const fakeGoogleClientSecret = ["GOC", "SPX-", "testOnlySecret_123-ABCdef"].join("");
process.env.GOOGLE_CLIENT_ID = fakeGoogleClientId;
process.env.GOOGLE_CLIENT_SECRET = fakeGoogleClientSecret;
process.env.GOOGLE_REDIRECT_URI = "https://mwi.example.com/api/auth/google/callback";
process.env.VITE_GOOGLE_CLIENT_ID = fakeGoogleClientId;
process.env.SESSION_SECRET = "abcdefghijklmnopqrstuvwxyz1234567890ABCDEFGHIJKL";
process.env.OWNER_EMAIL = "owner.admin@example.com";
process.env.CLOUDFLARE_ACCESS_ENABLED = "true";
process.env.CLOUDFLARE_ACCESS_TEAM_DOMAIN = "https://example.cloudflareaccess.com";
process.env.CLOUDFLARE_ACCESS_AUD = "production-static-test-audience";

const cwd = process.cwd();
const projectRoot = cwd.endsWith(path.join("apps", "api")) ? path.resolve(cwd, "../..") : cwd;
const webDist = path.resolve(projectRoot, "apps/web/dist");
const indexPath = path.join(webDist, "index.html");
if (!fs.existsSync(indexPath)) {
  throw new Error(`Production static tests require apps/web/dist/index.html. Run npm run build before npm run test.`);
}

const { createApp } = await import("../src/app.js");
const app = createApp();

async function request(pathname: string) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.equal(typeof address, "object");
  const port = (address as { port: number }).port;
  try {
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`);
    const text = await response.text();
    return { response, text };
  } finally {
    server.close();
  }
}

test("production serves React index at root", async () => {
  const result = await request("/");
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get("content-type") ?? "", /text\/html/);
  assert.match(result.text, /<div id="root"><\/div>/);
});

test("production frontend route refresh returns React index", async () => {
  for (const route of ["/technician", "/engineering/assembly-instructions", "/engineering/time/assemblies/11111111-1111-4111-8111-111111111111?range=30d", "/qc", "/instructions/ASM-100"]) {
    const result = await request(route);
    assert.equal(result.response.status, 200, route);
    assert.match(result.response.headers.get("content-type") ?? "", /text\/html/, route);
    assert.match(result.text, /<div id="root"><\/div>/, route);
  }
});

test("production serves built static assets", async () => {
  const index = fs.readFileSync(indexPath, "utf8");
  const assetPath = index.match(/(?:src|href)="([^"]*\/assets\/[^"]+)"/)?.[1];
  assert.ok(assetPath, "index.html should reference at least one built asset");
  const result = await request(assetPath);
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get("content-type") ?? "", /(javascript|text\/css)/);
  assert.equal(result.text.length > 0, true);
});

test("production API health still returns JSON", async () => {
  const result = await request("/api/health");
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get("content-type") ?? "", /application\/json/);
  const body = JSON.parse(result.text);
  assert.equal(body.status, "ok");
  assert.deepEqual(body.checks, { database: true, fileStorage: true });
  assert.deepEqual(Object.keys(body).sort(), ["checks", "cloudflareAccess", "cloudflareAccessEnabled", "status"]);
  assert.equal(typeof body.cloudflareAccessEnabled, "boolean");
  assert.equal(body.cloudflareAccess === null || (typeof body.cloudflareAccess.teamDomain === "string" && typeof body.cloudflareAccess.audience === "string"), true);
  assert.equal("googleAuth" in body, false);
  assert.equal("connectedEmail" in body, false);
});

test("production unknown API routes remain behind Cloudflare Access and never return React", async () => {
  const result = await request("/api/not-a-real-route");
  assert.equal(result.response.status, 403);
  assert.match(result.response.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(JSON.parse(result.text).code, "CLOUDFLARE_ACCESS_REQUIRED");
});
