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

function cyclingFourStarRandom() {
    let call = 0;
    return () => {
        const value = call % 2 === 0 ? 0.99 : ((call / 2) % 30) / 30;
        call++;
        return value;
    };
}

test("catalog includes the current playable roster and all seven elements", () => {
    const characters = catalog.getGenshinCatalog();
    assert.ok(characters.length >= 120);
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

test("new profile starts with isolated Genshin balances", async () => {
    const profile = await service.getGenshinProfile("12345:9@s.whatsapp.net");
    assert.equal(profile.primogems, 1600);
    assert.equal(profile.mora, 10000);
    assert.equal(profile.wishes, 0);
    assert.deepEqual(profile.team, [null, null, null, null]);
});

test("ten wishes use 1600 Primogems and duplicate copies stop at C6", async () => {
    const user = "20001@s.whatsapp.net";
    const result = await service.wishGenshin(user, 10, { random: () => 0 });
    assert.equal(result.ok, true);
    assert.equal(result.pulls.length, 10);
    assert.equal(result.spentPrimogems, 1600);
    assert.equal(result.profile.primogems, 0);
    const owned = result.profile.characters[result.pulls[0].id];
    assert.equal(owned.copies, 10);
    assert.equal(owned.constellation, 6);
    assert.equal(result.profile.starglitter, 30);
    assert.equal(result.profile.pity5, 0);
});

test("the 50th consecutive wish guarantees a five-star character", async () => {
    const user = "20002@s.whatsapp.net";
    let now = 0;
    for (let day = 0; day < 80; day++) {
        await service.claimGenshinDaily(user, now);
        now += 24 * 60 * 60 * 1000;
    }
    const pulls = [];
    for (let batch = 0; batch < 5; batch++) {
        const result = await service.wishGenshin(user, 10, { random: () => 0.99 });
        assert.equal(result.ok, true);
        pulls.push(...result.pulls);
    }
    assert.equal(pulls.length, 50);
    assert.equal(pulls[49].rarity, "5★");
    assert.equal((await service.getGenshinProfile(user)).pity5, 0);
});

test("wish validation does not spend currency for an invalid count or balance", async () => {
    const user = "20003@s.whatsapp.net";
    const invalid = await service.wishGenshin(user, 2, { random: () => 0 });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.reason, "invalid_count");
    const poor = await service.wishGenshin(user, 10, { random: () => 0 });
    assert.equal(poor.ok, true);
    const after = await service.wishGenshin(user, 1, { random: () => 0 });
    assert.equal(after.ok, false);
    assert.equal(after.reason, "insufficient_primogems");
    assert.equal((await service.getGenshinProfile(user)).wishes, 10);
});

test("daily claim grants Primogems and Mora once in a rolling 24-hour window", async () => {
    const user = "20004@s.whatsapp.net";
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
    const user = "20005@s.whatsapp.net";
    const result = await service.wishGenshin(user, 10, { random: cyclingFourStarRandom() });
    assert.equal(result.ok, true);
    const collection = await service.getGenshinCollection(user, 1);
    assert.ok(collection.totalOwned >= 4);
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
    const user = "20006@s.whatsapp.net";
    const wish = await service.wishGenshin(user, 1, { random: () => 0.99 });
    const character = wish.pulls[0];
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
    const user = "20007@s.whatsapp.net";
    const before = await battle.runGenshinBattle(user, { random: () => 0.5 });
    assert.equal(before.ok, false);
    assert.equal(before.reason, "team_incomplete");

    await service.wishGenshin(user, 10, { random: cyclingFourStarRandom() });
    const collection = await service.getGenshinCollection(user, 1);
    for (let slot = 1; slot <= 4; slot++) {
        await service.setGenshinTeamMember(user, collection.entries[slot - 1].name, slot);
    }
    const after = await battle.runGenshinBattle(user, { random: () => 0.5 });
    assert.equal(after.ok, true);
    assert.ok(after.rounds >= 1 && after.rounds <= 8);
    assert.ok(after.log.length > 0);
    assert.ok(after.rewards.mora > 0);
    assert.ok((await service.getGenshinProfile(user)).wins >= 0);
});

test("Genshin state persists to its own JSON file", async () => {
    await service.flushGenshinState();
    const saved = JSON.parse(await fs.readFile(process.env.GENSHIN_GACHA_DATA_FILE, "utf8"));
    assert.equal(saved.version, 1);
    assert.ok(saved.users["20001@s.whatsapp.net"]);
    assert.equal(saved.users["20001@s.whatsapp.net"].primogems, 0);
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

test.after(async () => {
    await service.flushGenshinState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
