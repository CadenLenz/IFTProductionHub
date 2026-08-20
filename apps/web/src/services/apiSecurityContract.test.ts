import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve("src/services/api.ts"), "utf8");

test("unsafe JSON and binary API transports use the synchronizer CSRF wrapper", () => {
  assert.match(source, /async function csrfFetch/);
  assert.match(source, /headers\.set\("X-CSRF-Token", csrfToken\)/);
  assert.match(source, /const response = await csrfFetch\(`\$\{API_BASE_URL\}\$\{path\}`/);
  assert.match(source, /csrfFetch\(`\$\{API_BASE_URL\}\/instructions\/upload-pdf/);
  assert.match(source, /csrfFetch\(`\$\{API_BASE_URL\}\/qc\/documents\/upload-pdf/);
  assert.match(source, /csrfFetch\(`\$\{API_BASE_URL\}\/acknowledgement-documents\/upload-pdf/);
  assert.match(source, /return csrfFetch\(`\$\{API_BASE_URL\}\/technician\/jobs\/\$\{jobId\}\/timing/);
});

test("beacon fallback carries the synchronizer token without changing the JSON content type", () => {
  assert.match(source, /JSON\.stringify\(csrfToken \? \{ _csrf: csrfToken \} : \{\}\)/);
  assert.match(source, /new Blob\(\[requestBody\], \{ type: "application\/json" \}\)/);
  assert.match(source, /csrfToken && navigator\.sendBeacon/);
});

test("logout clears the in-memory synchronizer token before account-selection refresh", () => {
  assert.match(source, /"\/auth\/logout", \{ method: "POST" \}\);\s+csrfToken = null;/);
});
