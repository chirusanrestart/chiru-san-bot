import test from "node:test";
import assert from "node:assert/strict";
import { createCpuLoadController } from "../src/services/cpuLoadController.js";

function createFixture() {
    let time = 0n;
    let cpu = { user: 0, system: 0 };
    const changes = [];
    const controller = createCpuLoadController({
        minConcurrency: 1,
        maxConcurrency: 8,
        initialConcurrency: 4,
        targetCpuPercent: 70,
        cpuUsage: () => ({ ...cpu }),
        now: () => time,
        onChange: change => changes.push(change)
    });

    return {
        controller,
        changes,
        advance({ milliseconds = 1000, cpuMicroseconds = 0 } = {}) {
            time += BigInt(milliseconds) * 1_000_000n;
            cpu = { user: cpu.user + cpuMicroseconds, system: cpu.system };
            return controller.sample();
        }
    };
}

test("reduz a concorrência rapidamente quando a CPU passa do alvo", () => {
    const fixture = createFixture();
    const result = fixture.advance({ cpuMicroseconds: 1000000 });

    assert.equal(result.cpuPercent, 100);
    assert.equal(result.concurrencyLimit, 3);
    assert.equal(fixture.changes.length, 1);
});

test("aumenta a concorrência gradualmente quando a CPU está folgada", () => {
    const fixture = createFixture();
    const result = fixture.advance({ cpuMicroseconds: 100000 });

    assert.equal(result.cpuPercent, 10);
    assert.equal(result.concurrencyLimit, 5);
});

test("respeita os limites mínimo e máximo", () => {
    const fixture = createFixture();

    for (let index = 0; index < 20; index++) {
        fixture.advance({ cpuMicroseconds: 2000000 });
    }
    assert.equal(fixture.controller.getConcurrencyLimit(), 1);

    for (let index = 0; index < 20; index++) {
        fixture.advance({ cpuMicroseconds: 0 });
    }
    assert.equal(fixture.controller.getConcurrencyLimit(), 8);
});
