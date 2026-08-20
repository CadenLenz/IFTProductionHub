import test from "node:test";
import assert from "node:assert/strict";

import { readBoundedPdfResponse } from "./pdfResponse";
import { installPdfViewerFlushListeners } from "./pdfViewerLifecycle";

test("PDF response reader rejects declared and streamed payloads above the memory limit", async () => {
  await assert.rejects(
    readBoundedPdfResponse(new Response("%PDF-test", { headers: { "content-type": "application/pdf", "content-length": "100" } }), 10),
    /exceeds the 10 byte viewer limit/i
  );

  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("%PDF-12345"));
      controller.enqueue(new TextEncoder().encode("67890"));
      controller.close();
    }
  }), { headers: { "content-type": "application/pdf" } });
  await assert.rejects(readBoundedPdfResponse(response, 12), /exceeds the 12 byte viewer limit/i);
});

test("PDF response reader cancels the body when the caller aborts", async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => undefined);
    },
    cancel() {
      cancelled = true;
    }
  }), { headers: { "content-type": "application/pdf" } });
  const controller = new AbortController();
  const pending = readBoundedPdfResponse(response, 1024, controller.signal);
  controller.abort();
  await assert.rejects(pending, (error: Error) => error.name === "AbortError");
  assert.equal(cancelled, true);
});

test("PDF viewer flush listeners use the correct targets and are all removed", () => {
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  let flushes = 0;
  let keepalives = 0;
  const cleanup = installPdfViewerFlushListeners({
    windowTarget,
    documentTarget,
    flush: () => { flushes += 1; },
    flushKeepalive: () => { keepalives += 1; }
  });

  windowTarget.dispatchEvent(new Event("visibilitychange"));
  documentTarget.dispatchEvent(new Event("visibilitychange"));
  windowTarget.dispatchEvent(new Event("blur"));
  windowTarget.dispatchEvent(new Event("beforeunload"));
  assert.deepEqual({ flushes, keepalives }, { flushes: 2, keepalives: 1 });

  cleanup();
  documentTarget.dispatchEvent(new Event("visibilitychange"));
  windowTarget.dispatchEvent(new Event("blur"));
  windowTarget.dispatchEvent(new Event("beforeunload"));
  assert.deepEqual({ flushes, keepalives }, { flushes: 2, keepalives: 1 });
});
