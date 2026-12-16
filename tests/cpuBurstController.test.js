import test from "node:test";
import assert from "node:assert/strict";
import {
    createCpuBurstController,
    isMediaSendPayload,
    wrapMediaSendWithCpuBurst
} from "../src/services/cpuBurstController.js";

test("media payload detection only matches supported media fields", () => {
    assert.equal(isMediaSendPayload({ video: { url: "video.mp4" } }), true);
    assert.equal(isMediaSendPayload({ text: "hello" }), false);
    assert.equal(isMediaSendPayload(null), false);
});

test("CPU Burst serializes media tasks and inserts a pause", async () => {
    let cpuTotal = 0;
    const pauses = [];
    const order = [];
    const controller = createCpuBurstController({
        readConfig: async () => ({
            enabled: true,
            cpuLimitPercent: 50,
            minPauseMs: 25
        }),
        cpuUsage: previous => previous
            ? { user: cpuTotal - previous.user, system: 0 }
            : { user: cpuTotal, system: 0 },
        sleepFn: async ms => { pauses.push(ms); },
        log: () => {}
    });

    const task = label => controller.run(async () => {
        order.push("start-" + label);
        cpuTotal += 10_000;
        await Promise.resolve();
        order.push("end-" + label);
        return label;
    });

    const results = await Promise.all([task("a"), task("b")]);

    assert.deepEqual(results, ["a", "b"]);
    assert.deepEqual(order, ["start-a", "end-a", "start-b", "end-b"]);
    assert.deepEqual(pauses, [25, 25]);
});

test("wrapped socket queues media but leaves text messages untouched", async () => {
    const calls = [];
    const sock = {
        async sendMessage(jid, content) {
            calls.push({ jid, content });
            return "sent";
        }
    };
    const controller = {
        run: async task => {
            calls.push({ queued: true });
            return task();
        }
    };

    assert.equal(wrapMediaSendWithCpuBurst(sock, controller), true);
    assert.equal(wrapMediaSendWithCpuBurst(sock, controller), false);

    assert.equal(await sock.sendMessage("chat", { text: "hello" }), "sent");
    assert.equal(await sock.sendMessage("chat", { video: Buffer.from("x") }), "sent");

    assert.equal(calls.filter(call => call.queued).length, 1);
    assert.equal(calls.length, 3);
});

test("disabled controller does not serialize media tasks", async () => {
    let releaseFirst;
    const gate = new Promise(resolve => { releaseFirst = resolve; });
    const started = [];
    const controller = createCpuBurstController({
        readConfig: async () => ({
            enabled: false,
            cpuLimitPercent: 30,
            minPauseMs: 500
        }),
        log: () => {}
    });

    const first = controller.run(async () => {
        started.push("first");
        await gate;
    });
    const second = controller.run(async () => {
        started.push("second");
    });

    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(started, ["first", "second"]);
    releaseFirst();
    await Promise.all([first, second]);
});
