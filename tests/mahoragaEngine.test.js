import assert from "node:assert/strict";
import test from "node:test";
import { createMahoragaEngine } from "../src/services/mahoragaEngine.js";

function createStore() {
    const records = new Map();
    let writeCount = 0;
    return {
        records,
        get writeCount() {
            return writeCount;
        },
        read(key) {
            return records.get(key);
        },
        write(key, value) {
            writeCount++;
            records.set(key, structuredClone(value));
            return true;
        },
        isPersistent() {
            return true;
        }
    };
}

function createEngine(store, options = {}) {
    return createMahoragaEngine({
        minConcurrency: 1,
        maxConcurrency: 8,
        initialConcurrency: 2,
        targetCpuPercent: 85,
        softMemoryPercent: 0.78,
        hardMemoryPercent: 0.88,
        memoryLimitBytes: 100,
        environment: {
            platform: "test",
            arch: "test",
            cpuCount: 4,
            totalMemoryBytes: 1024
        },
        storage: store,
        onChange: () => {},
        ...options
    });
}

test("persiste o aprendizado e recupera a concorrência após recriar o engine", () => {
    const store = createStore();
    const first = createEngine(store);

    for (let index = 0; index < 4; index++) {
        first.observe("auto-sticker", {
            success: true,
            durationMs: 100,
            rssBytes: 40,
            cpuPercent: 20,
            activeAtStart: 2,
            memoryLimitBytes: 100
        });
    }

    assert.equal(first.getConcurrency("auto-sticker"), 3);
    assert.equal(first.getProfile("auto-sticker").recommendedIntervalMs, 500);
    assert.equal(store.records.size, 1);

    const restarted = createEngine(store);
    assert.equal(restarted.getConcurrency("auto-sticker"), 3);
    assert.equal(restarted.getProfile("auto-sticker").sampleCount, 4);
});

test("reduz a concorrência quando detecta pressão crítica de memória", () => {
    const engine = createEngine(createStore());

    engine.observe("video-convert", {
        success: true,
        durationMs: 100,
        rssBytes: 40,
        cpuPercent: 20,
        activeAtStart: 2,
        memoryLimitBytes: 100
    });
    engine.observe("video-convert", {
        success: true,
        durationMs: 100,
        rssBytes: 40,
        cpuPercent: 20,
        activeAtStart: 2,
        memoryLimitBytes: 100
    });

    const result = engine.observe("video-convert", {
        success: true,
        durationMs: 100,
        rssBytes: 92,
        cpuPercent: 20,
        activeAtStart: 2,
        memoryLimitBytes: 100
    });

    assert.equal(result.recommendedConcurrency, 1);
});

test("reduz a concorrência depois de uma falha de tarefa", () => {
    const engine = createEngine(createStore());

    const result = engine.observe("download", {
        success: false,
        durationMs: 200,
        rssBytes: 40,
        cpuPercent: 10,
        activeAtStart: 2,
        memoryLimitBytes: 100
    });

    assert.equal(result.recommendedConcurrency, 1);
    assert.equal(result.failureCount, 1);
});

test("isola perfis por tipo de tarefa e ambiente", () => {
    const store = createStore();
    const engine = createEngine(store);

    engine.observe("image-convert", {
        success: true,
        durationMs: 100,
        rssBytes: 30,
        cpuPercent: 10,
        activeAtStart: 2,
        memoryLimitBytes: 100
    });

    assert.equal(engine.getProfile("video-convert").sampleCount, 0);

    const otherEnvironment = createEngine(store, {
        environment: {
            platform: "test",
            arch: "other",
            cpuCount: 4,
            totalMemoryBytes: 1024
        }
    });
    assert.equal(otherEnvironment.getProfile("image-convert").sampleCount, 0);
});

test("measure registra sucesso e falha sem engolir a exceção original", async () => {
    const engine = createEngine(createStore());
    assert.equal(await engine.measure("download", async () => "ok"), "ok");
    assert.equal(engine.getProfile("download").successCount, 1);

    await assert.rejects(
        engine.measure("download", async () => {
            throw new Error("falha original");
        }),
        /falha original/
    );
    assert.equal(engine.getProfile("download").failureCount, 1);
});

test("rejeita nomes de tarefas inválidos e operações que não são funções", async () => {
    const engine = createEngine(createStore());

    assert.throws(() => engine.getConcurrency("../unsafe"), /inválido/);
    await assert.rejects(engine.measure("download", null), /espera uma função/);
});


test("learns a shorter send interval after four stable observations and persists it", () => {
    const store = createStore();
    const first = createEngine(store);

    assert.equal(first.getInterval("pinterest-send"), 500);

    for (let index = 0; index < 4; index++) {
        first.observe("pinterest-send", {
            success: true,
            durationMs: 100,
            rssBytes: 40,
            cpuPercent: 20,
            activeAtStart: 2,
            memoryLimitBytes: 100
        });
    }

    assert.equal(first.getInterval("pinterest-send"), 400);
    assert.equal(store.writeCount, 1, "persists only when the learned recommendation changes");

    const restarted = createEngine(store);
    assert.equal(restarted.getInterval("pinterest-send"), 400);
    assert.equal(restarted.getProfile("pinterest-send").intervalSuccessStreak, 0);
});

test("increases the send interval after a failed send", () => {
    const engine = createEngine(createStore());
    engine.getInterval("pinterest-send");

    engine.observe("pinterest-send", {
        success: false,
        durationMs: 100,
        rssBytes: 40,
        cpuPercent: 20,
        activeAtStart: 1,
        memoryLimitBytes: 100
    });

    assert.equal(engine.getInterval("pinterest-send"), 750);
});

test("loads legacy Mahoraga profiles without interval fields", () => {
    const store = createStore();
    const engine = createEngine(store);
    const profile = engine.getProfile("pinterest-send");
    delete profile.recommendedIntervalMs;
    delete profile.intervalSuccessStreak;
    store.write("mahoraga:v1:" + engine.getStatus().environmentKey + ":pinterest-send", profile);

    const restarted = createEngine(store);
    assert.equal(restarted.getInterval("pinterest-send"), 500);
});
