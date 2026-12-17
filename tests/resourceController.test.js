import test from "node:test";
import assert from "node:assert/strict";
import { createResourceController } from "../src/services/resourceController.js";

function fixture() {
    let rss = 50;
    const limits = [];
    const changes = [];
    const controller = {
        setMaxConcurrency(value) {
            limits.push(value);
        }
    };
    const resource = createResourceController({
        cpuController: controller,
        baseMaxConcurrency: 8,
        minConcurrency: 1,
        memoryLimitBytes: 100,
        memoryUsage: () => ({ rss }),
        onChange: change => changes.push(change)
    });

    return {
        resource,
        limits,
        changes,
        setRss(value) {
            rss = value;
            return resource.sample();
        }
    };
}

test("reduz a concorrência quando a memória entra em pressão moderada", () => {
    const state = fixture();
    const result = state.setRss(80);

    assert.equal(result.mode, "constrained");
    assert.equal(result.maxConcurrency, 4);
    assert.deepEqual(state.limits, [4]);
});

test("usa o limite mínimo quando a memória entra em estado crítico", () => {
    const state = fixture();
    state.setRss(80);
    const result = state.setRss(90);

    assert.equal(result.mode, "critical");
    assert.equal(result.maxConcurrency, 1);
    assert.deepEqual(state.limits, [4, 1]);
});

test("só recupera a concorrência depois de a memória cair abaixo da margem de recuperação", () => {
    const state = fixture();
    state.setRss(90);

    const stillCritical = state.setRss(70);
    assert.equal(stillCritical.mode, "critical");

    const recovered = state.setRss(65);
    assert.equal(recovered.mode, "normal");
    assert.equal(recovered.maxConcurrency, 8);
    assert.deepEqual(state.limits, [1, 8]);
});
