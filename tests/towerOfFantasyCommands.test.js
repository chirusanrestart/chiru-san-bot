import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-tof-commands-"));
process.env.TOF_DATA_FILE = path.join(temporaryDirectory, "tower-of-fantasy.json");

const service = await import("../src/services/towerOfFantasyService.js");
const modules = await Promise.all([
    import("../src/commands/member/tof.js"),
    import("../src/commands/member/tofinfo.js"),
    import("../src/commands/member/tofcatalogo.js"),
    import("../src/commands/member/tofdetalhe.js"),
    import("../src/commands/member/tofcontratar.js"),
    import("../src/commands/member/tofequipar.js"),
    import("../src/commands/member/tofinventario.js"),
    import("../src/commands/member/tofdiario.js"),
    import("../src/commands/member/tofbatalha.js")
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

function message({ participant = "5555:17@s.whatsapp.net", remoteJid = "120363000000000001@g.us", text = ".tof", mentions = [] } = {}) {
    return {
        key: { remoteJid, participant },
        message: { extendedTextMessage: { text, contextInfo: { mentionedJid: mentions } } }
    };
}

test("all Tower of Fantasy commands have unique auto-discovered names", () => {
    const names = modules.map(item => item.default?.name);
    assert.deepEqual(names, ["tof", "tofinfo", "tofcatalogo", "tofdetalhe", "tofcontratar", "tofequipar", "tofinventario", "tofdiario", "tofbatalha"]);
    assert.equal(new Set(names).size, names.length);
    assert.ok(names.every(name => name.startsWith("tof")));
});

test("menu, information and catalog expose the ToF mode and deterministic recruitment", async () => {
    const sock = socket(), msg = message();
    await modules[0].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /TOWER OF FANTASY/i);
    assert.match(sock.sent.at(-1).content.text, /\.tofcontratar/);

    await modules[1].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /SR/);
    assert.match(sock.sent.at(-1).content.text, /SSR/);
    assert.match(sock.sent.at(-1).content.text, /sem sorteio/i);

    await modules[2].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /Fenrir/);
    await modules[2].default.execute(sock, msg, ["2"]);
    assert.match(sock.sent.at(-1).content.text, /Nan Yin/);
});

test("detail, direct recruitment, equipment, inventory and daily rewards work together", async () => {
    const sock = socket(), user = "6666@s.whatsapp.net";
    const msg = message({ participant: user });

    await modules[4].default.execute(sock, msg, ["Nan", "Yin"]);
    assert.match(sock.sent.at(-1).content.text, /Nan Yin/);
    assert.match(sock.sent.at(-1).content.text, /1\.000/);

    const profile = await service.getTofProfile(user);
    assert.equal(profile.credits, 500);
    assert.equal(profile.simulacra["nan-yin"].level, 1);

    await modules[3].default.execute(sock, msg, ["Nan", "Yin"]);
    assert.match(sock.sent.at(-1).content.text, /HP:/);

    await modules[5].default.execute(sock, msg, ["Nan", "Yin"]);
    assert.equal((await service.getTofProfile(user)).equippedId, "nan-yin");

    await modules[6].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /Nan Yin/);
    assert.match(sock.sent.at(-1).content.text, /500/);

    await modules[7].default.execute(sock, msg, []);
    assert.match(sock.sent.at(-1).content.text, /500 créditos/);
    assert.equal((await service.getTofProfile(user)).credits, 1000);
});

test("recruitment command reports duplicate and insufficient-credit cases", async () => {
    const sock = socket(), user = "7777@s.whatsapp.net";
    const msg = message({ participant: user });

    await modules[4].default.execute(sock, msg, ["Fenrir"]);
    await modules[4].default.execute(sock, msg, ["Fenrir"]);
    assert.match(sock.sent.at(-1).content.text, /já possui|já está/i);
    assert.equal((await service.getTofProfile(user)).credits, 500);

    await modules[4].default.execute(sock, msg, ["Alyss"]);
    assert.equal((await service.getTofProfile(user)).credits, 500);
    await modules[4].default.execute(sock, msg, ["Nan", "Yin"]);
    assert.match(sock.sent.at(-1).content.text, /créditos insuficientes|créditos suficientes/i);
});

test("battle command resolves a mentioned LID to a phone JID and starts the duel", async () => {
    const sock = socket();
    const challenger = "8888@s.whatsapp.net";
    const target = "9999@s.whatsapp.net";
    const group = "120363000000000002@g.us";
    sock.signalRepository.lidMapping.getPNForLID = async () => "9999:2@s.whatsapp.net";

    for (const [user, character] of [[challenger, "Fenrir"], [target, "Alyss"]]) {
        await service.recruitTofSimulacrum(user, character);
        await service.equipTofSimulacrum(user, character);
    }

    const challengeMessage = message({
        participant: challenger,
        remoteJid: group,
        text: ".tofbatalha @9999",
        mentions: ["9999@lid"]
    });
    await modules[8].default.execute(sock, challengeMessage, ["@9999"]);
    assert.match(sock.sent.at(-1).content.text, /desafiou/i);
    assert.deepEqual(sock.sent.at(-1).content.mentions, [challenger, target]);

    await modules[8].default.execute(sock, message({
        participant: target,
        remoteJid: group,
        text: ".tofbatalha aceitar"
    }), ["aceitar"]);
    assert.match(sock.sent.at(-1).content.text, /turno/i);

    await modules[8].default.execute(sock, message({
        participant: challenger,
        remoteJid: group,
        text: ".tofbatalha atacar"
    }), ["atacar"]);
    assert.match(sock.sent.at(-1).content.text, /23 de dano/i);
});

test("sender LID resolves to a phone account before inventory is created", async () => {
    const sock = socket();
    sock.signalRepository.lidMapping.getPNForLID = async () => "4444:3@s.whatsapp.net";
    await modules[6].default.execute(sock, message({ participant: "7777@lid" }), []);
    assert.match(sock.sent.at(-1).content.text, /INVENTÁRIO/i);
    assert.equal((await service.getTofProfile("4444@s.whatsapp.net")).credits, 1500);
    assert.equal((await service.getTofProfile("7777@lid")).credits, 1500);
    assert.equal((await service.getTofProfile("7777@lid")).wins, 0);
});

test.after(async () => {
    await service.flushTofState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
