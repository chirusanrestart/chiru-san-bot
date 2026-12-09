import test from "node:test";
import assert from "node:assert/strict";
import {
  enqueueDownload,
  getDownloadQueueStatus
} from "../src/services/downloadQueue.js";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("runs download tasks in FIFO order with one active download", async () => {
  const gate = deferred();
  const order = [];
  let active = 0;
  let maximumActive = 0;

  const first = enqueueDownload(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:first");
    await gate.promise;
    order.push("finish:first");
    active--;
    return "first";
  });
  const second = enqueueDownload(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:second");
    active--;
    return "second";
  });
  const third = enqueueDownload(async () => {
    active++;
    maximumActive = Math.max(maximumActive, active);
    order.push("start:third");
    active--;
    return "third";
  });

  assert.deepEqual(getDownloadQueueStatus(), { pending: 2, running: 1 });
  gate.resolve();

  assert.deepEqual(await Promise.all([first, second, third]), ["first", "second", "third"]);
  assert.deepEqual(order, [
    "start:first",
    "finish:first",
    "start:second",
    "start:third"
  ]);
  assert.equal(maximumActive, 1);
  assert.deepEqual(getDownloadQueueStatus(), { pending: 0, running: 0 });
});

test("a failed download does not block the next queued download", async () => {
  const failed = enqueueDownload(async () => {
    throw new Error("expected failure");
  });
  const next = enqueueDownload(async () => "next completed");

  await assert.rejects(failed, /expected failure/);
  assert.equal(await next, "next completed");
  assert.deepEqual(getDownloadQueueStatus(), { pending: 0, running: 0 });
});

test("the waiting capacity is enforced without counting the active download", async () => {
  const gate = deferred();
  const active = enqueueDownload(() => gate.promise);
  const waiting = enqueueDownload(async () => "waiting");

  assert.deepEqual(getDownloadQueueStatus(), { pending: 1, running: 1 });
  await assert.rejects(
    enqueueDownload(async () => "must not run"),
    error => error.code === "DOWNLOAD_QUEUE_FULL"
  );

  gate.resolve("active");
  assert.equal(await active, "active");
  assert.equal(await waiting, "waiting");
  assert.deepEqual(getDownloadQueueStatus(), { pending: 0, running: 0 });
});
