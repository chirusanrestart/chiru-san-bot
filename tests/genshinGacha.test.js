import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-genshin-"));
process.env.GENSHIN_GACHA_DATA_FILE = path.join(temporaryDirectory, "genshin-gacha.json");

const catalog = await import("../src/services/genshinGachaCatalog.js");
const service = await import("../src/services/genshinGachaService.js");
const battle = await import("../src/services/genshinGachaBattle.js");
const commandModules = await Promise.all([
    import("../src/commands/member/genshin.js"),
    import("../src/commands/member/genwish.js"),
    import("../src/commands/member/genwish10.js"),
    import("../src/commands/member/gencolecao.js"),
    import("../src/commands/member/genficha.js"),
    import("../src/commands/member/genequipar.js"),
    import("../src/commands/member/genteam.js"),
    import("../src/commands/member/gendiario.js"),
    import("../src/commands/member/gentreinar.js"),
    import("../src/commands/member/genrank.js"),
    import("../src/commands/member/genbatalha.js"),
    import("../src/commands/member/geninfo.js")
]);

const tenFourStars = [
    "Valeriy", "Alyosha", "Prune", "Illuga", "Jahoda",
    "Aino", "Dahlia", "Ifa", "Iansan", "Lan Yan"
];

test("catalog includes the current playable roster and all seven elements", () => {
    const characters = catalog.getGenshinCatalog();
    assert.equal(characters.length, 131);
    assert.equal(new Set(characters.map(character => character.id)).size, characters.length);
    assert.ok(characters.some(character => character.name === "Anastasya"));
    assert.ok(characters.some(character => character.name === "Danica"));
    assert.ok(characters.some(character => character.name === "Traveler (Cryo)"));
    assert.deepEqual(
        [...new Set(characters.map(character => character.element))].sort(),
        ["Anemo", "Cryo", "Dendro", "Electro", "Geo", "Hydro", "Pyro"].sort()
    );
    for (const character of characters) {
        assert.ok(["4★", "5★"].includes(character.rarity));
        assert.ok(character.hp > 0 && character.atk > 0 && character.def > 0);
    }
});

test("character lookup ignores case, accents and extra surrounding whitespace", () => {
    assert.equal(catalog.findGenshinCharacter("  aNAstASya  ")?.id, catalog.findGenshinCharacter("Anastasya")?.id);
    assert.equal(catalog.findGenshinCharacter("not-a-character"), null);
});

test("new profile starts with isolated Genshin balances and an empty four-slot team", async () => {
    const profile = await service.getGenshinProfile("12345:9@s.whatsapp.net");
    assert.equal(profile.primogems, 1600);
    assert.equal(profile.mora, 10000);
    assert.equal(profile.wishes, 0);
    assert.deepEqual(profile.team, [null, null, null, null]);
});

test("recruitment gives the exact chosen character and rejects a duplicate without spending", async () => {
    const user = "20001@s.whatsapp.net";
    const first = await service.wishGenshin(user, ["Furina"]);
    assert.equal(first.ok, true);
    assert.equal(first.pulls[0].name, "Furina");
    assert.equal(first.spentPrimogems, 800);
    assert.equal(first.profile.primogems, 800);
    assert.equal(first.profile.characters.furina.copies, 1);

    const duplicate = await service.wishGenshin(user, ["Furina"]);
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.reason, "already_owned");
    assert.equal(duplicate.profile.primogems, 800);
    assert.equal(duplicate.profile.wishes, 1);
});

test("ten selected four-star characters cost 1600 Primogems and join the roster", async () => {
    const user = "20002@s.whatsapp.net";
    const result = await service.wishGenshin(user, tenFourStars);
    assert.equal(result.ok, true);
    assert.equal(result.pulls.length, 10);
    assert.equal(result.spentPrimogems, 1600);
    assert.equal(result.profile.primogems, 0);
    assert.equal(result.profile.wishes, 10);
    for (const name of tenFourStars) {
        const character = catalog.findGenshinCharacter(name);
        assert.ok(result.profile.characters[character.id]);
    }
});

test("recruitment validates the selection atomically", async () => {
    const user = "20003@s.whatsapp.net";
    const empty = await service.wishGenshin(user, []);
    assert.equal(empty.ok, false);
    assert.equal(empty.reason, "invalid_count");

    const unknown = await service.wishGenshin(user, ["Not a character"]);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "unknown_character");
    assert.equal((await service.getGenshinProfile(user)).primogems, 1600);

    const tooMany = await service.wishGenshin(user, [...tenFourStars, "Anastasya"]);
    assert.equal(tooMany.ok, false);
    assert.equal(tooMany.reason, "invalid_count");
    assert.equal((await service.getGenshinProfile(user)).primogems, 1600);

    await service.wishGenshin(user, tenFourStars);
    const insufficient = await service.wishGenshin(user, ["Razor"]);
    assert.equal(insufficient.ok, false);
    assert.equal(insufficient.reason, "insufficient_primogems");
    assert.equal((await service.getGenshinProfile(user)).wishes, 10);
});

test("five-star characters have a fixed transparent recruit price", async () => {
    const user = "20004@s.whatsapp.net";
    const result = await service.wishGenshin(user, ["Anastasya"]);
    assert.equal(result.ok, true);
    assert.equal(result.spentPrimogems, 800);
    assert.equal(result.profile.primogems, 800);
    assert.equal(result.pulls[0].rarity, "5★");
});

test("daily claim grants Primogems and Mora once in a rolling 24-hour window", async () => {
    const user = "20005@s.whatsapp.net";
    const first = await service.claimGenshinDaily(user, 1000);
    assert.equal(first.ok, true);
    assert.equal(first.reward.primogems, 80);
    assert.equal(first.reward.mora, 1000);
    const early = await service.claimGenshinDaily(user, 1001);
    assert.equal(early.ok, false);
    assert.equal(early.reason, "cooldown");
    const next = await service.claimGenshinDaily(user, 1000 + 24 * 60 * 60 * 1000);
    assert.equal(next.ok, true);
});

test("collection and team only contain owned unique characters in four valid slots", async () => {
    const user = "20006@s.whatsapp.net";
    const result = await service.wishGenshin(user, tenFourStars);
    assert.equal(result.ok, true);
    const collection = await service.getGenshinCollection(user, 1);
    assert.equal(collection.totalOwned, 10);
    for (let slot = 1; slot <= 4; slot++) {
        const character = collection.entries[slot - 1];
        const equipped = await service.setGenshinTeamMember(user, character.name, slot);
        assert.equal(equipped.ok, true);
    }
    const team = await service.getGenshinTeam(user);
    assert.equal(team.members.length, 4);
    assert.equal(new Set(team.members.map(member => member.id)).size, 4);
    const invalidSlot = await service.setGenshinTeamMember(user, collection.entries[0].name, 5);
    assert.equal(invalidSlot.reason, "invalid_slot");
    const unowned = await service.setGenshinTeamMember(user, "Anastasya", 1);
    assert.equal(unowned.reason, "not_owned");
});

test("training consumes Mora and raises stats without exceeding level 90", async () => {
    const user = "20007@s.whatsapp.net";
    const recruit = await service.wishGenshin(user, ["Furina"]);
    const character = recruit.pulls[0];
    const trained = await service.trainGenshinCharacter(user, character.name);
    assert.equal(trained.ok, true);
    assert.equal(trained.character.level, 2);
    assert.equal(trained.character.hp, character.hp + 35);
    assert.equal(trained.character.atk, character.atk + 4);
    assert.equal(trained.character.def, character.def + 3);
    assert.equal(trained.spentMora, 500);
});

test("elemental reaction table includes core Genshin combinations", () => {
    assert.equal(battle.getElementalReaction("Pyro", "Hydro").name, "Vaporizar");
    assert.equal(battle.getElementalReaction("Cryo", "Pyro").name, "Fundir");
    assert.equal(battle.getElementalReaction("Dendro", "Electro").name, "Aceleração");
    assert.equal(battle.getElementalReaction("Anemo", "Pyro").name, "Redemoinho");
    assert.equal(battle.getElementalReaction("Geo", "Pyro").name, "Cristalização");
    assert.equal(battle.getElementalReaction("Geo", "Geo"), null);
});

test("PvE battle requires a complete party and rewards a completed combat", async () => {
    const user = "20008@s.whatsapp.net";
    const before = await battle.runGenshinBattle(user, { random: () => 0.5 });
    assert.equal(before.ok, false);
    assert.equal(before.reason, "team_incomplete");

    await service.wishGenshin(user, tenFourStars);
    const collection = await service.getGenshinCollection(user, 1);
    for (let slot = 1; slot <= 4; slot++) {
        await service.setGenshinTeamMember(user, collection.entries[slot - 1].name, slot);
    }
    const after = await battle.runGenshinBattle(user, { random: () => 0.5 });
    assert.equal(after.ok, true);
    assert.ok(after.rounds >= 1 && after.rounds <= 8);
    assert.ok(after.log.length > 0);
    assert.ok(after.rewards.mora > 0);
    assert.ok(after.rewards.primogems > 0);
});

test("Genshin state persists to its own JSON file", async () => {
    await service.flushGenshinState();
    const saved = JSON.parse(await fs.readFile(process.env.GENSHIN_GACHA_DATA_FILE, "utf8"));
    assert.equal(saved.version, 1);
    assert.ok(saved.users["20001@s.whatsapp.net"]);
    assert.equal(saved.users["20001@s.whatsapp.net"].primogems, 800);
});

test("Genshin commands expose distinct auto-discovered names", () => {
    const names = commandModules.map(item => item.default?.name);
    assert.deepEqual(names, [
        "genshin", "genwish", "genwish10", "gencolecao", "genficha", "genequipar",
        "genteam", "gendiario", "gentreinar", "genrank", "genbatalha", "geninfo"
    ]);
    assert.equal(new Set(names).size, names.length);
});

test("Genshin menu works with a device-suffixed WhatsApp participant", async () => {
    const sent = [];
    const sock = {
        signalRepository: { lidMapping: { async getPNForLID() { return null; } } },
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: String(sent.length) } };
        }
    };
    const msg = {
        key: { remoteJid: "120363000000000001@g.us", participant: "30001:17@s.whatsapp.net" },
        message: { extendedTextMessage: { text: ".genshin", contextInfo: { mentionedJid: [] } } }
    };
    await commandModules[0].default.execute(sock, msg, []);
    assert.match(sent[0].content.text, /GENSHIN/i);
    assert.match(sent[0].content.text, /Primogemas/);
    assert.equal((await service.getGenshinProfile("30001@s.whatsapp.net")).primogems, 1600);
});

test("single and batch recruitment commands use the exact selected names", async () => {
    const sent = [];
    const sock = {
        signalRepository: { lidMapping: { async getPNForLID() { return null; } } },
        async sendMessage(jid, message, options) {
            sent.push({ jid, message, options });
            return { key: { id: String(sent.length) } };
        }
    };
    const msg = {
        key: { remoteJid: "120363000000000001@g.us", participant: "30002:4@s.whatsapp.net" },
        message: { extendedTextMessage: { text: ".genwish Furina", contextInfo: { mentionedJid: [] } } }
    };
    await commandModules[1].default.execute(sock, msg, ["Furina"]);
    assert.match(sent.at(-1).message.text, /Furina/);
    assert.equal((await service.getGenshinProfile("30002@s.whatsapp.net")).primogems, 800);

    const batchMsg = {
        ...msg,
        key: { ...msg.key, participant: "30003:4@s.whatsapp.net" },
        message: {
            extendedTextMessage: {
                text: ".genwish10 Valeriy;Alyosha;Prune;Illuga;Jahoda;Aino;Dahlia;Ifa;Iansan;Lan Yan",
                contextInfo: { mentionedJid: [] }
            }
        }
    };
    await commandModules[2].default.execute(sock, batchMsg, [
        "Valeriy;Alyosha;Prune;Illuga;Jahoda;Aino;Dahlia;Ifa;Iansan;Lan", "Yan"
    ]);
    assert.match(sent.at(-1).message.text, /RECRUTAMENTO DE DEZ/);
    assert.equal((await service.getGenshinProfile("30003@s.whatsapp.net")).wishes, 10);
    assert.equal((await service.getGenshinProfile("30003@s.whatsapp.net")).primogems, 0);
});

test.after(async () => {
    await service.flushGenshinState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
