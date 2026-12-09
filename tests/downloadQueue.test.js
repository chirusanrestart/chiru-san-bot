import test from "node:test";
import assert from "node:assert/strict";
import {
  createDownloadQueue,
  enqueueDownload,
  getDownloadQueueStatus
} from "../src/services/downloadQueue.js";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("runs download tasks in FIFO order with one active download", async () => {
  const queue = createDownloadQueue({ maxPending: 10 });
  const gate = deferred();
  const order = [];
  let active = 0;
  let maximumActive = 0;

  const first = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:first");
    await gate.promise;
    order.push("finish:first");
    active--;
    return "first";
  });
  const second = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:second");
    active--;
    return "second";
  });
  const third = queue.enqueue(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:third");
    active--;
    return "third";
  });

  assert.deepEqual(queue.getStatus(), { pending: 2, running: 1 });
  gate.resolve();

  assert.deepEqual(await Promise.all([first, second, third]), ["first", "second", "third"]);
  assert.deepEqual(order, [
    "start:first",
    "finish:first",
    "start:second",
    "start:third"
  ]);
  assert.equal(maximumActive, 1);
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("a failed download does not block the next queued download", async () => {
  const queue = createDownloadQueue({ maxPending: 10 });
  const failed = queue.enqueue(async () => {
    throw new Error("expected failure");
  });
  const next = queue.enqueue(async () => "next completed");

  await assert.rejects(failed, /expected failure/);
  assert.equal(await next, "next completed");
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("the waiting capacity is enforced without counting the active download", async () => {
  const queue = createDownloadQueue({ maxPending: 1 });
  const gate = deferred();
  const active = queue.enqueue(() => gate.promise);
  const waiting = queue.enqueue(async () => "waiting");

  assert.deepEqual(queue.getStatus(), { pending: 1, running: 1 });
  await assert.rejects(
    queue.enqueue(async () => "must not run"),
    error => error.code === "DOWNLOAD_QUEUE_FULL"
  );

  gate.resolve("active");
  assert.equal(await active, "active");
  assert.equal(await waiting, "waiting");
  assert.deepEqual(queue.getStatus(), { pending: 0, running: 0 });
});

test("Downloader callers share one module-level FIFO queue", async () => {
  const gate = deferred();
  const order = [];

  const first = enqueueDownload(async () => {
    order.push("first");
    await gate.promise;
  });
  const second = enqueueDownload(async () => {
    order.push("second");
  });

  assert.deepEqual(getDownloadQueueStatus(), { pending: 1, running: 1 });
  gate.resolve();
  await Promise.all([first, second]);

  assert.deepEqual(order, ["first", "second"]);
  assert.deepEqual(getDownloadQueueStatus(), { pending: 0, running: 0 });
});

test("rejects invalid tasks and invalid queue capacities", () => {
  assert.throws(() => createDownloadQueue({ maxPending: 0 }), /maxPending/);
  const queue = createDownloadQueue({ maxPending: 1 });
  assert.throws(() => queue.enqueue(null), /função/);
});
