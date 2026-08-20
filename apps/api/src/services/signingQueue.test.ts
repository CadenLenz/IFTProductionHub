import test from "node:test";
import assert from "node:assert/strict";

import { BoundedTaskQueue } from "./signingQueue.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => { resolve = next; });
  return { promise, resolve };
}

test("signing queue bounds active and waiting work and releases capacity", async () => {
  const queue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 1 });
  const firstGate = deferred<void>();
  let active = 0;
  let peak = 0;
  const run = (gate: Promise<void>, value: string) => queue.run(async () => {
    active += 1;
    peak = Math.max(peak, active);
    await gate;
    active -= 1;
    return value;
  });

  const first = run(firstGate.promise, "first");
  const secondGate = deferred<void>();
  const second = run(secondGate.promise, "second");
  await assert.rejects(run(Promise.resolve(), "overflow"), (error: Error & { status?: number; code?: string }) => {
    assert.equal(error.status, 503);
    assert.equal(error.code, "SIGNING_QUEUE_FULL");
    return true;
  });

  firstGate.resolve();
  assert.equal(await first, "first");
  secondGate.resolve();
  assert.equal(await second, "second");
  assert.equal(peak, 1);
  assert.deepEqual(queue.status, { active: 0, queued: 0 });
});

test("an aborted queued signing job is removed before it starts", async () => {
  const queue = new BoundedTaskQueue({ concurrency: 1, maxQueued: 2 });
  const gate = deferred<void>();
  const first = queue.run(async () => gate.promise);
  const controller = new AbortController();
  let started = false;
  const queued = queue.run(async () => { started = true; }, controller.signal);

  controller.abort();
  await assert.rejects(queued, (error: Error) => error.name === "AbortError");
  assert.equal(started, false);
  assert.deepEqual(queue.status, { active: 1, queued: 0 });
  gate.resolve();
  await first;
});
