import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { googleFolderImportRouter } from "./googleFolderImport.js";

process.env.NODE_ENV = "test";

function startServer() {
  const calls: string[] = [];
  const service = {
    async scan() { calls.push("scan"); return { id: "plan" }; },
    async confirm() { calls.push("confirm"); return { planId: "plan", summary: {}, items: [] }; }
  };
  const app = express();
  app.use(express.json());
  app.use("/api/import/google-folder", googleFolderImportRouter(service as never));
  const server = app.listen(0);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not start.");
  return { server, calls, base: `http://127.0.0.1:${address.port}` };
}

test("unauthorized roles cannot scan or confirm folder imports", async () => {
  const { server, calls, base } = startServer();
  try {
    const scan = await fetch(`${base}/api/import/google-folder/scan`, { method: "POST", headers: { "content-type": "application/json", "x-mwi-test-role": "technician" }, body: JSON.stringify({ folderUrl: "https://drive.google.com/drive/folders/folder", convention: "number-dash-name", includeSubfolders: false, jobType: "Mechanical" }) });
    const confirm = await fetch(`${base}/api/import/google-folder/00000000-0000-4000-8000-000000000000/confirm`, { method: "POST", headers: { "content-type": "application/json", "x-mwi-test-role": "qc" }, body: "{}" });
    assert.equal(scan.status, 403);
    assert.equal(confirm.status, 403);
    assert.deepEqual(calls, []);
  } finally {
    server.close();
  }
});
