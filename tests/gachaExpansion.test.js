import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-expansion-"));
process.env.GACHA_DATA_FILE = path.join(temp, "gacha.json");
const service = await import("../src/services/gachaService.js");
const battle = await import("../src/services/gachaBattle.js");
const catalog = await import("../src/services/gachaCatalog.js");
const shop = await import("../src/services/sansShop.js");

const HOUR = 60 * 60 * 1000;

async function equip(user, character = "Froggit") {
    const summoned = await service.summonGacha(user, 1, { random: () => 0 });
    assert.equal(summoned.ok, true);
    const result = await service.equipGachaCharacter(user, character);
    assert.equal(result.ok, true);
}

test("action quotas enforce their limits and reset after the configured window", async () => {
    const user = "3001@s.whatsapp.net";
    for (let index = 0; index < 20; index++) {
        assert.equal((await service.consumeGachaActionLimit(user, "ship", 20, 4 * HOUR, 1000 + index)).ok, true);
    }
    const blocked = await service.consumeGachaActionLimit(user, "ship", 20, 4 * HOUR, 2000);
    assert.equal(blocked.reason, "action_limit");
    assert.equal(blocked.resetAt, 1000 + 4 * HOUR);
    assert.equal((await service.consumeGachaActionLimit(user, "ship", 20, 4 * HOUR, 1000 + 4 * HOUR)).ok, true);
});

test("successful character sales stop at twenty within two hours", async () => {
    const user = "3002@s.whatsapp.net";
    await service.creditGachaProfile(user, { coins: 3000 });
    for (let index = 0; index < 21; index++) {
        assert.equal((await service.summonGacha(user, 1, { random: () => 0 })).ok, true);
    }
    for (let index = 0; index < 20; index++) {
        assert.equal((await service.sellGachaCharacter(user, "Froggit")).ok, true);
    }
    const blocked = await service.sellGachaCharacter(user, "Froggit");
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "action_limit");
    assert.equal(blocked.limit, 20);
    assert.equal((await service.getGachaProfile(user)).characters.froggit.count, 1);
});

test("battle challenges enforce ten starts per player every four hours", async () => {
    const challenger = "3003@s.whatsapp.net";
    const target = "3004@s.whatsapp.net";
    await equip(challenger);
    await equip(target);
    for (let index = 0; index < 10; index++) {
        const group = `1203631000000000${index}@g.us`;
        assert.equal((await battle.createGachaChallenge(group, challenger, target, 1000 + index)).ok, true);
    }
    const blocked = await battle.createGachaChallenge("120363100000000099@g.us", challenger, target, 2000);
    assert.equal(blocked.reason, "action_limit");
    const afterReset = await battle.createGachaChallenge(
        "120363100000000099@g.us", challenger, target, 1000 + 4 * HOUR
    );
    assert.equal(afterReset.ok, true);
});

test("each battle grants two free heals and blocks the third", async () => {
    const challenger = "3005@s.whatsapp.net";
    const target = "3006@s.whatsapp.net";
    const group = "120363100000000201@g.us";
    await equip(challenger);
    await equip(target);
    assert.equal((await battle.createGachaChallenge(group, challenger, target, 1000)).ok, true);
    assert.equal((await battle.respondGachaChallenge(group, target, true, 1100)).ok, true);

    await battle.performGachaBattleAction(group, challenger, "atacar", 1200);
    await battle.performGachaBattleAction(group, target, "atacar", 1300);
    const firstHeal = await battle.performGachaBattleAction(group, challenger, "curar", 1400);
    assert.equal(firstHeal.ok, true);
    assert.equal(firstHeal.freeHealsLeft, 1);

    await battle.performGachaBattleAction(group, target, "atacar", 1500);
    const secondHeal = await battle.performGachaBattleAction(group, challenger, "curar", 1600);
    assert.equal(secondHeal.ok, true);
    assert.equal(secondHeal.freeHealsLeft, 0);

    await battle.performGachaBattleAction(group, target, "atacar", 1700);
    const thirdHeal = await battle.performGachaBattleAction(group, challenger, "curar", 1800);
    assert.equal(thirdHeal.ok, false);
    assert.equal(thirdHeal.reason, "free_heals_exhausted");
});

test("Sans shop rotates every four hours and purchases persist in the player inventory", async () => {
    const user = "3007@s.whatsapp.net";
    const first = shop.getSansShop(0);
    const next = shop.getSansShop(4 * HOUR);
    assert.notDeepEqual(first.items.map(item => item.id), next.items.map(item => item.id));
    assert.ok(first.items.some(item => item.rarity === "Common"));
    const purchase = await shop.buySansItem(user, "pocao-pequena", 2, 0);
    assert.equal(purchase.ok, true);
    assert.equal(purchase.profile.inventory["pocao-pequena"], 2);
    assert.equal(purchase.profile.coins, 180);
});

test("purchased healing items can be used during a battle", async () => {
    const challenger = "3008@s.whatsapp.net";
    const target = "3009@s.whatsapp.net";
    const group = "120363100000000202@g.us";
    await equip(challenger);
    await equip(target);
    assert.equal((await shop.buySansItem(challenger, "pocao-pequena", 1, 0)).ok, true);
    await battle.createGachaChallenge(group, challenger, target, 1000);
    await battle.respondGachaChallenge(group, target, true, 1100);
    await battle.performGachaBattleAction(group, challenger, "atacar", 1200);
    await battle.performGachaBattleAction(group, target, "atacar", 1300);
    const before = await service.getGachaProfile(challenger);
    const used = await battle.performGachaBattleAction(group, challenger, "usar", 1400, "pocao-pequena");
    assert.equal(used.ok, true);
    assert.ok(used.healed > 0);
    assert.equal((await service.getGachaProfile(challenger)).inventory["pocao-pequena"], undefined);
    assert.ok(used.battle.challengerHp > 87);
    assert.ok(before.inventory["pocao-pequena"] === 1);
});

test("Deltarune roster is present and Asriel's special skill is a critical meteor attack", async () => {
    for (const name of ["Kris", "Susie", "Ralsei", "Noelle", "Berdly", "Lancer", "Queen", "King", "Jevil", "Spamton NEO"]) {
        assert.ok(catalog.findGachaCharacter(name), name);
    }
    assert.equal(catalog.findGachaCharacter("Asriel").skill, "Chuva de Meteoro");

    const asriel = "3010@s.whatsapp.net";
    const target = "3011@s.whatsapp.net";
    const group = "120363100000000203@g.us";
    const summoned = await service.summonGacha(asriel, 1, {
        random: (() => { const values = [0.99, 0.4]; return () => values.shift() ?? 0; })()
    });
    assert.equal(summoned.pulls[0].id, "asriel");
    await service.equipGachaCharacter(asriel, "Asriel");
    await equip(target);
    await battle.createGachaChallenge(group, asriel, target, 1000);
    await battle.respondGachaChallenge(group, target, true, 1100);
    const result = await battle.performGachaBattleAction(group, asriel, "habilidade", 1200);
    assert.equal(result.critical, true);
    assert.match(result.dialogue, /Asriel usou Chuva de Meteoro.*dano crítico/);
});

test.after(async () => {
    await service.flushGachaState();
    await fs.rm(temp, { recursive: true, force: true });
});
