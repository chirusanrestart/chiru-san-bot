import test from "node:test";
import assert from "node:assert/strict";
import {
    createAkinatorService,
    normalizeAkinatorInput,
    parseAkinatorAnswer
} from "../src/services/akinator.js";

function fakeFactory() {
    const clients = [];
    return {
        clients,
        create() {
            const client = {
                question: "O personagem existe?",
                step: 0,
                progression: 0,
                won: false,
                ko: false,
                status: 200,
                retryAfter: undefined,
                _got: async function () {
                    return {
                        statusCode: this.status,
                        headers: this.retryAfter ? { "retry-after": this.retryAfter } : {}
                    };
                },
                async _init() {},
                async start() {
                    await this._init();
                    await this._got({ url: "/" });
                    await this._got({ url: "/game", method: "POST" });
                    return { question: this.question, step: this.step, progression: this.progression, won: false, ko: false };
                },
                async answer(value) {
                    await this._init();
                    const response = await this._got({ url: "/answer", method: "POST" });
                    if (response.statusCode === 429) {
                        const error = new Error("Rate limited");
                        error.statusCode = 429;
                        throw error;
                    }
                    this.lastAnswer = value;
                    this.step += 1;
                    return { question: this.question, step: this.step, progression: this.progression, won: false, ko: false };
                },
                async back() {
                    await this._init();
                    await this._got({ url: "/cancel_answer", method: "POST" });
                    this.step = Math.max(0, this.step - 1);
                    return { question: this.question, step: this.step, progression: this.progression, won: false, ko: false };
                },
                async continue() {
                    await this._init();
                    await this._got({ url: "/exclude", method: "POST" });
                    this.won = false;
                    return { question: "Novo palpite recusado. O personagem é humano?", step: this.step, progression: this.progression, won: false, ko: false };
                },
                async submitWin() {
                    await this._init();
                    await this._got({ url: "/choice", method: "POST" });
                    this.won = false;
                }
            };
            clients.push(client);
            return client;
        }
    };
}

test("normaliza as cinco respostas em português", () => {
    assert.equal(normalizeAkinatorInput(" NÃO   SEI "), "nao sei");
    assert.equal(parseAkinatorAnswer("sim"), 0);
    assert.equal(parseAkinatorAnswer("não"), 1);
    assert.equal(parseAkinatorAnswer("não sei"), 2);
    assert.equal(parseAkinatorAnswer("provavelmente sim"), 3);
    assert.equal(parseAkinatorAnswer("provavelmente não"), 4);
    assert.equal(parseAkinatorAnswer("inválida"), null);
});

test("isola partidas de pessoas diferentes no mesmo grupo", async () => {
    const factory = fakeFactory();
    const service = createAkinatorService({ clientFactory: () => factory.create(), minimumIntervalMs: 0 });
    const a = await service.start("group@g.us", "alice@s.whatsapp.net");
    const b = await service.start("group@g.us", "bob@s.whatsapp.net");
    assert.equal(a.status, "ok");
    assert.equal(b.status, "ok");
    assert.notEqual(a.session.client, b.session.client);
    await service.answer("group@g.us", "alice@s.whatsapp.net", 0);
    assert.equal(a.session.client.step, 1);
    assert.equal(b.session.client.step, 0);
});

test("aplica 500 ms entre cada requisição HTTP global", async () => {
    const factory = fakeFactory();
    let clock = 1000;
    const waits = [];
    const service = createAkinatorService({
        clientFactory: () => factory.create(),
        now: () => clock,
        sleep: async ms => { waits.push(ms); clock += ms; }
    });
    await service.start("group@g.us", "alice@s.whatsapp.net");
    await service.start("group@g.us", "bob@s.whatsapp.net");
    await service.answer("group@g.us", "alice@s.whatsapp.net", 1);
    assert.deepEqual(waits, [500, 500, 500, 500]);
});

test("preserva a sessão e respeita Retry-After após HTTP 429", async () => {
    const factory = fakeFactory();
    let clock = 0;
    const waits = [];
    const service = createAkinatorService({
        clientFactory: () => factory.create(),
        now: () => clock,
        sleep: async ms => { waits.push(ms); clock += ms; }
    });
    await service.start("group@g.us", "alice@s.whatsapp.net");
    factory.clients[0].status = 429;
    factory.clients[0].retryAfter = "2";
    const failed = await service.answer("group@g.us", "alice@s.whatsapp.net", 0);
    assert.equal(failed.status, "error");
    assert.equal(service.getActiveCount(), 1);
    factory.clients[0].status = 200;
    await service.start("group@g.us", "bob@s.whatsapp.net");
    assert.ok(waits.includes(2000));
});

test("remove sessões inativas e permite cancelar uma partida", async () => {
    const factory = fakeFactory();
    let clock = 0;
    const service = createAkinatorService({
        clientFactory: () => factory.create(),
        minimumIntervalMs: 0,
        sessionTtlMs: 100,
        now: () => clock
    });
    await service.start("group@g.us", "alice@s.whatsapp.net");
    clock = 101;
    assert.equal(service.getSession("group@g.us", "alice@s.whatsapp.net"), null);
    await service.start("group@g.us", "bob@s.whatsappapp.net");
    assert.equal(service.cancel("group@g.us", "bob@s.whatsappapp.net").status, "cancelled");
});
