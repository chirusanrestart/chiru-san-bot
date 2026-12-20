import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-commands-"));
process.env.CHIRU_DB_PATH = path.join(temp, "chiru.sqlite");
process.env.GACHA_DATA_FILE = path.join(temp, "no-legacy-gacha.json");
const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: process.env.CHIRU_DB_PATH });
const service = await import("../src/services/gachaService.js");
const modules = await Promise.all([
    import("../src/commands/member/gacha.js"),
    import("../src/commands/member/invocar.js"),
    import("../src/commands/member/invocar10.js"),
    import("../src/commands/member/colecao.js"),
    import("../src/commands/member/ficha.js"),
    import("../src/commands/member/equipar.js"),
    import("../src/commands/member/inventario.js"),
    import("../src/commands/member/diario.js"),
    import("../src/commands/member/treinar.js"),
    import("../src/commands/member/rankgacha.js"),
    import("../src/commands/member/gachainfo.js"),
    import("../src/commands/member/batalha.js"),
    import("../src/commands/member/vender.js")
]);

function socket() {
    const sent = [];
    return {
        sent,
        signalRepository: { lidMapping: { async getPNForLID() { return null; } } },
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: String(sent.length) } };
        }
    };
}

function message({ participant = "5555:17@s.whatsapp.net", text = ".gacha", mentions = [] } = {}) {
    return {
        key: { remoteJid: "120363000000000001@g.us", participant },
        message: { extendedTextMessage: { text, contextInfo: { mentionedJid: mentions } } }
    };
}

test("all Gacha commands export distinct auto-discovered names", () => {
    const names = modules.map(item => item.default?.name);
    assert.deepEqual(names, ["gacha", "invocar", "invocar10", "colecao", "ficha", "equipar", "inventario", "diario", "treinar", "rankgacha", "gachainfo", "batalha", "vender"]);
    assert.equal(new Set(names).size, names.length);
});

test("menu and summon work with a device-suffixed participant JID", async () => {
    const sock = socket(), msg = message();
    await modules[0].default.execute(sock, msg, []);
    assert.match(sock.sent[0].content.text, /GACHA/i);
    assert.match(sock.sent[0].content.text, /300/);
    await modules[1].default.execute(sock, msg, []);
    const profile = await service.getGachaProfile("5555@s.whatsapp.net");
    assert.equal(profile.pulls, 1);
    assert.equal(profile.coins, 200);
});

test("collection, sheet and equipment use the owned roster", async () => {
    const sock = socket(), user = "6666@s.whatsapp.net";
    await service.summonGacha(user, 1, { random: () => 0 });
    const msg = message({ participant: user });
    await modules[3].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /Froggit/);
    await modules[4].default.execute(sock, msg, ["Froggit"]);
    assert.match(sock.sent.at(-1).content.text, /HP: 95/);
    await modules[5].default.execute(sock, msg, ["Froggit"]);
    assert.equal((await service.getGachaProfile(user)).equippedId, "froggit");
});

test("vender command credits coins and sells the requested duplicate quantity", async () => {
    const sock = socket(), user = "1010@s.whatsapp.net";
    await service.summonGacha(user, 1, { random: () => 0 });
    await service.summonGacha(user, 1, { random: () => 0 });
    const before = await service.getGachaProfile(user);

    await modules[12].default.execute(sock, message({ participant: user, text: ".vender Froggit 2" }), ["Froggit", "2"]);
    assert.match(sock.sent.at(-1).content.text, /CONFIRMAR VENDA/);
    assert.equal((await service.getGachaCollection(user)).totalOwned, 1);

    await modules[12].default.execute(sock, message({ participant: user, text: ".vender confirmar" }), ["confirmar"]);

    const after = await service.getGachaProfile(user);
    const collection = await service.getGachaCollection(user);
    assert.match(sock.sent.at(-1).content.text, /Froggit vendido/);
    assert.match(sock.sent.at(-1).content.text, /Quantidade: 2/);
    assert.equal(collection.totalOwned, 0);
    assert.ok(after.coins > before.coins);
  });

test("battle command resolves a mentioned LID to a phone JID and accepts challenge", async () => {
    const sock = socket(), challenger = "7777@s.whatsapp.net", target = "8888@s.whatsapp.net";
    sock.signalRepository.lidMapping.getPNForLID = async () => "8888:2@s.whatsapp.net";
    for (const user of [challenger, target]) {
        await service.summonGacha(user, 1, { random: () => 0 });
        await service.equipGachaCharacter(user, "froggit");
    }
    const msg = message({ participant: challenger, text: ".batalha @8888", mentions: ["8888@lid"] });
    await modules[11].default.execute(sock, msg, ["@8888"]);
    assert.match(sock.sent.at(-1).content.text, /desafiou/i);
    assert.deepEqual(sock.sent.at(-1).content.mentions, [challenger, target]);
    await modules[11].default.execute(sock, message({ participant: target, text: ".batalha aceitar" }), ["aceitar"]);
    assert.match(sock.sent.at(-1).content.text, /turno/i);
});

test("resolves sender LID to phone JID before creating the profile", async () => {
    const sock = socket();
    sock.signalRepository.lidMapping.getPNForLID = async () => "4444:3@s.whatsapp.net";
    await modules[1].default.execute(sock, message({ participant: "7777@lid" }), []);
    assert.equal((await service.getGachaProfile("4444@s.whatsapp.net")).pulls, 1);
    assert.equal((await service.getGachaProfile("7777@lid")).pulls, 0);
});

test("ten-pull command uses 900 coins after three daily rewards", async () => {
    const sock = socket(), user = "9090@s.whatsapp.net", now = Date.now();
    await service.claimGachaDaily(user, now - 48 * 60 * 60 * 1000);
    await service.claimGachaDaily(user, now - 24 * 60 * 60 * 1000);
    await service.claimGachaDaily(user, now);
    await modules[2].default.execute(sock, message({ participant: user }), []);
    const profile = await service.getGachaProfile(user);
    assert.equal(profile.pulls, 10);
    assert.equal(profile.coins, 150);
    assert.match(sock.sent.at(-1).content.text, /900/);
});

test.after(async () => {
    await service.flushGachaState();
    await closeDatabase();
    await fs.rm(temp, { recursive: true, force: true });
});