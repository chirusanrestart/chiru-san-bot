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

test("controller regulates the next task without interrupting the current task", async () => {
    let cpuTotal = 0;
    let wallTime = 0;
    const delays = [];
    const order = [];
    const controller = createCpuBurstController({
        readConfig: async () => ({
            enabled: true,
            cpuLimitPercent: 50,
            minPauseMs: 0
        }),
        cpuUsage: previous => previous
            ? { user: cpuTotal - previous.user, system: 0 }
            : { user: cpuTotal, system: 0 },
        now: () => wallTime,
        sleepFn: async ms => {
            delays.push(ms);
            wallTime += ms;
        },
        log: () => {}
    });

    const task = label => controller.run(async () => {
        order.push("start-" + label);
        cpuTotal += 20_000;
        wallTime += 20;
        await Promise.resolve();
        order.push("end-" + label);
        return label;
    });

    const results = await Promise.all([task("a"), task("b")]);

    assert.deepEqual(results, ["a", "b"]);
    assert.deepEqual(order, ["start-a", "end-a", "start-b", "end-b"]);
    assert.deepEqual(delays, [20, 20]);
});

test("wrapped socket regulates media sends but leaves text messages untouched", async () => {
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
            minPauseMs: 0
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

test("minimum interval is respected even when CPU usage is low", async () => {
    let wallTime = 0;
    const delays = [];
    const controller = createCpuBurstController({
        readConfig: async () => ({
            enabled: true,
            cpuLimitPercent: 80,
            minPauseMs: 15
        }),
        cpuUsage: previous => previous
            ? { user: 1_000, system: 0 }
            : { user: 0, system: 0 },
        now: () => wallTime,
        sleepFn: async ms => {
            delays.push(ms);
            wallTime += ms;
        },
        log: () => {}
    });

    await controller.run(async () => {
        wallTime += 100;
    });

    assert.deepEqual(delays, [15]);
});

test("failed task does not block the next media task", async () => {
    let attempts = 0;
    const controller = createCpuBurstController({
        readConfig: async () => ({
            enabled: true,
            cpuLimitPercent: 50,
            minPauseMs: 0
        }),
        cpuUsage: () => ({ user: 0, system: 0 }),
        now: () => 0,
        sleepFn: async () => {},
        log: () => {}
    });

    await assert.rejects(controller.run(async () => {
        attempts++;
        throw new Error("expected failure");
    }), /expected failure/);

    await controller.run(async () => {
        attempts++;
    });

    assert.equal(attempts, 2);
});
