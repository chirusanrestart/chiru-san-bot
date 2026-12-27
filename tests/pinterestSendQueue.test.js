import assert from "node:assert/strict";
import test from "node:test";
import { createPinterestSendQueue } from "../src/services/pinterestSendQueue.js";

function createEngine(interval = 100) {
    const observations = [];
    return {
        observations,
        getInterval(taskType, fallback) {
            assert.equal(taskType, "pinterest-send");
            return interval || fallback;
        },
        async measure(taskType, operation) {
            assert.equal(taskType, "pinterest-send");
            try {
                const result = await operation();
                observations.push({ success: true });
                return result;
            } catch (error) {
                observations.push({ success: false });
                throw error;
            }
        }
    };
}

test("serializes jobs from concurrent Pinterest requests in FIFO order", async () => {
    const engine = createEngine();
    const queue = createPinterestSendQueue({
        engine,
        now: () => 0,
        sleep: async () => {}
    });
    const events = [];
    let releaseFirst;
    let markFirstStarted;
    const firstGate = new Promise(resolve => { releaseFirst = resolve; });
    const firstStarted = new Promise(resolve => { markFirstStarted = resolve; });

    const first = queue.enqueue(async () => {
        events.push("first-start");
        markFirstStarted();
        await firstGate;
        events.push("first-end");
    });
    const second = queue.enqueue(async () => {
        events.push("second-start");
        events.push("second-end");
    });

    await firstStarted;
    assert.deepEqual(events, ["first-start"]);

    releaseFirst();
    await Promise.all([first, second]);
    assert.deepEqual(events, ["first-start", "first-end", "second-start", "second-end"]);
});

test("waits only for the remaining learned cooldown without blocking", async () => {
    const engine = createEngine(100);
    let clock = 0;
    const waits = [];
    const queue = createPinterestSendQueue({
        engine,
        now: () => clock,
        sleep: async milliseconds => {
            waits.push(milliseconds);
            clock += milliseconds;
        }
    });

    await queue.enqueue(({ send }) => send(async () => {
        clock += 30;
        return "first";
    }));
    await queue.enqueue(({ send }) => send(async () => {
        return "second";
    }));

    assert.deepEqual(waits, [70]);
    assert.equal(engine.observations.length, 2);
    assert.ok(engine.observations.every(item => item.success));
});

test("continues the queue after a send rejection and records the failure", async () => {
    const engine = createEngine();
    const queue = createPinterestSendQueue({
        engine,
        now: () => 0,
        sleep: async () => {}
    });

    const failed = queue.enqueue(({ send }) => send(async () => {
        throw new Error("WhatsApp send failed");
    }));
    const succeeded = queue.enqueue(({ send }) => send(async () => "ok"));

    await assert.rejects(failed, /WhatsApp send failed/);
    assert.equal(await succeeded, "ok");
    assert.deepEqual(engine.observations, [{ success: false }, { success: true }]);
});

test("keeps the event loop responsive during the default cooldown", async () => {
    const engine = createEngine(20);
    const queue = createPinterestSendQueue({ engine, now: () => Date.now() });

    await queue.enqueue(({ send }) => send(async () => "first"));

    let heartbeatRan = false;
    const second = queue.enqueue(({ send }) => send(async () => "second"));
    await new Promise(resolve => setImmediate(() => {
        heartbeatRan = true;
        resolve();
    }));
    await second;

    assert.equal(heartbeatRan, true);
});
