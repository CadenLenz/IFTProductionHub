import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { attachmentContentDisposition, pipeArtifactStream, writeArtifactAndPersist, writeArtifactAtomically } from "./artifactStorage.js";

test("durable artifact persistence removes both temporary and final files when database persistence fails", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-artifact-rollback-"));
  const destination = path.join(root, "nested", "artifact.pdf");

  assert.throws(
    () => writeArtifactAndPersist(destination, Buffer.from("%PDF-test\n"), () => {
      throw new Error("database failed");
    }),
    /database failed/
  );

  assert.equal(fs.existsSync(destination), false);
  assert.deepEqual(fs.readdirSync(path.dirname(destination)), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test("atomic artifact writes leave only the complete destination", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mwi-artifact-atomic-"));
  const destination = path.join(root, "artifact.pdf");
  const bytes = Buffer.from("%PDF-complete\n");

  writeArtifactAtomically(destination, bytes);

  assert.deepEqual(fs.readFileSync(destination), bytes);
  assert.deepEqual(fs.readdirSync(root), ["artifact.pdf"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("aborting an artifact response destroys its source and removes lifecycle listeners", async () => {
  const source = new PassThrough();
  const response = new EventEmitter() as EventEmitter & { headersSent: boolean; writableEnded: boolean; destroy(error?: Error): void };
  response.headersSent = true;
  response.writableEnded = false;
  response.destroy = () => undefined;

  pipeArtifactStream(source, response as never);
  assert.equal(response.listenerCount("close") >= 1, true);
  response.emit("close");
  await new Promise<void>((resolve) => source.once("close", resolve));

  assert.equal(source.destroyed, true);
  assert.equal(response.listenerCount("close"), 0);
  assert.equal(response.listenerCount("finish"), 0);
});

test("an artifact stream error destroys the source and releases response listeners", async () => {
  const source = new PassThrough();
  const response = new EventEmitter() as EventEmitter & {
    headersSent: boolean;
    writableEnded: boolean;
    destroy(error?: Error): void;
    removeHeader(name: string): void;
    status(code: number): typeof response;
    json(body: unknown): void;
  };
  response.headersSent = false;
  response.writableEnded = false;
  response.destroy = () => undefined;
  response.removeHeader = () => undefined;
  response.status = () => response;
  response.json = () => undefined;

  pipeArtifactStream(source, response as never);
  source.emit("error", new Error("read failure"));
  await new Promise<void>((resolve) => source.once("close", resolve));
  response.emit("close");

  assert.equal(source.destroyed, true);
  assert.equal(response.listenerCount("close"), 0);
  assert.equal(response.listenerCount("finish"), 0);
});

test("attachment filenames cannot inject headers or filesystem paths and retain RFC-compatible Unicode", () => {
  const header = attachmentContentDisposition("../line\\break\"\r\nX-Injected: yes–測試.pdf");

  assert.equal(/[\r\n]/.test(header), false);
  assert.equal(header.includes("../"), false);
  assert.equal(header.includes("\\"), false);
  assert.match(header, /^attachment; filename="[^"]+"; filename\*=UTF-8''/);
  assert.match(header, /%E6%B8%AC%E8%A9%A6\.pdf$/);
});
