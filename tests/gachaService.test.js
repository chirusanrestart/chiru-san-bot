import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-service-"));
process.env.GACHA_DATA_FILE = path.join(temporaryDirectory, "gacha.json");
const catalog = await import("../src/services/gachaCatalog.js");
const service = await import("../src/services/gachaService.js");

test("rarity roll honors every exact probability boundary", () => {
    const cases = [[0, "Common"], [.549999, "Common"], [.55, "Rare"], [.799999, "Rare"],
        [.8, "Epic"], [.929999, "Epic"], [.93, "Legendary"], [.989999, "Legendary"], [.99, "Mythic"], [.999999, "Mythic"]];
    for (const [roll, expected] of cases) assert.equal(catalog.rollGachaRarity(() => roll), expected);
});

test("new account receives 300 coins and duplicate summons award rarity shards", async () => {
    const user = "1001@s.whatsapp.net";
    assert.equal((await service.getGachaProfile(user)).coins, 300);
    const first = await service.summonGacha(user, 1, { random: () => 0 });
    const second = await service.summonGacha(user, 1, { random: () => 0 });
    const third = await service.summonGacha(user, 1, { random: () => 0 });
    assert.equal(first.ok, true);
    assert.equal(second.pulls[0].duplicate, true);
    assert.equal(third.pulls[0].duplicate, true);
    assert.equal(third.pulls[0].shardsAwarded, 5);
    assert.equal(third.profile.coins, 0);
    assert.equal(third.profile.shards, 10);
    assert.equal(third.profile.characters.froggit.count, 3);
});

test("daily reward uses a rolling 24-hour window and ten summons cost 900 coins", async () => {
    const user = "1002@s.whatsapp.net", day = 24 * 60 * 60 * 1000;
    const first = await service.claimGachaDaily(user, 1000);
    assert.equal(first.ok, true);
    assert.equal(first.reward, 250);
    const early = await service.claimGachaDaily(user, 1000 + day - 1);
    assert.equal(early.ok, false);
    assert.equal(early.reason, "cooldown");
    await service.claimGachaDaily(user, 1000 + day);
    await service.claimGachaDaily(user, 1000 + day * 2);
    const ten = await service.summonGacha(user, 10, { random: () => 0 });
    assert.equal(ten.ok, true);
    assert.equal(ten.pulls.length, 10);
    assert.equal(ten.spentCoins, 900);
    assert.equal(ten.profile.coins, 150);
});

test("concurrent summons cannot spend the same coins twice", async () => {
    const user = "1003@s.whatsapp.net";
    const results = await Promise.all(Array.from({ length: 4 }, () => service.summonGacha(user, 1, { random: () => 0 })));
    assert.equal(results.filter(result => result.ok).length, 3);
    assert.equal(results.filter(result => result.reason === "insufficient_coins").length, 1);
    const profile = await service.getGachaProfile(user);
    assert.equal(profile.coins, 0);
    assert.equal(profile.pulls, 3);
});

test("collection pages stay bounded and equipment must be owned", async () => {
    const user = "1004@s.whatsapp.net", sequence = [0, 0, .55, 0];
    const random = () => sequence.shift() ?? 0;
    await service.summonGacha(user, 1, { random });
    await service.summonGacha(user, 1, { random });
    const collection = await service.getGachaCollection(user, 1);
    assert.equal(collection.totalOwned, 2);
    assert.equal(collection.entries.length, 2);
    assert.equal(collection.page, 1);
    const equipped = await service.equipGachaCharacter(user, "napstablook");
    assert.equal(equipped.ok, true);
    assert.equal(equipped.profile.equippedId, "napstablook");
    const missing = await service.equipGachaCharacter(user, "sans");
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "not_owned");
});

test("training consumes 50 coins and 10 shards and levels the character", async () => {
    const user = "1005@s.whatsapp.net";
    for (let i = 0; i < 3; i++) await service.summonGacha(user, 1, { random: () => 0 });
    await service.claimGachaDaily(user, 5000);
    const trained = await service.trainGachaCharacter(user, "froggit");
    assert.equal(trained.ok, true);
    assert.equal(trained.spentCoins, 50);
    assert.equal(trained.spentShards, 10);
    assert.equal(trained.character.level, 2);
    assert.equal(trained.profile.coins, 200);
    assert.equal(trained.profile.shards, 0);
});

test("selling characters pays more at higher levels and protects the equipped final copy", async () => {
    const user = "1008@s.whatsapp.net";
    const lowUser = "1009@s.whatsapp.net";

    await service.summonGacha(lowUser, 1, { random: () => 0 });
    const lowSale = await service.sellGachaCharacter(lowUser, "Froggit");
    assert.equal(lowSale.ok, true);

    await service.summonGacha(user, 1, { random: () => 0 });
    await service.summonGacha(user, 1, { random: () => 0 });
    await service.awardGachaBattleXp(user, "froggit", 200);
    const sale = await service.sellGachaCharacter(user, "Froggit", 1);

    assert.equal(sale.ok, true);
    assert.equal(sale.character.level, 3);
    assert.equal(sale.quantity, 1);
    assert.ok(sale.pricePerUnit > lowSale.pricePerUnit);
    assert.equal(sale.remainingCount, 1);
    assert.equal(sale.profile.characters.froggit.count, 1);

    await service.equipGachaCharacter(user, "Froggit");
    const blocked = await service.sellGachaCharacter(user, "Froggit", 1);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "equipped");
    assert.equal((await service.getGachaProfile(user)).characters.froggit.count, 1);
  });

test("progression changes calculated stats", async () => {
    const stats = await service.getGachaCharacterStats("1005@s.whatsapp.net", "froggit");
    assert.equal(stats.level, 2);
    assert.equal(stats.hp, 98);
    assert.equal(stats.atk, 14);
    assert.equal(stats.def, 9);
});

test("state is persisted in SQLite with player balances and collection", async () => {
    await service.flushGachaState();
    const databasePath = path.join(temporaryDirectory, "gacha.sqlite");
    const database = new DatabaseSync(databasePath);
    try {
        const row = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("classic:user", "1001@s.whatsapp.net");
        assert.ok(row);
        const saved = JSON.parse(row.data_json);
        assert.equal(saved.coins, 0);
        assert.equal(saved.characters.froggit.count, 3);
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }
});

test("invalid random output does not partially spend coins or add a character", async () => {
    const user = "1006@s.whatsapp.net", initial = await service.getGachaProfile(user);
    let call = 0;
    await assert.rejects(service.summonGacha(user, 10, { random: () => (++call === 1 ? 0 : 2) }), /entre 0 e 1/);
    const after = await service.getGachaProfile(user);
    assert.equal(after.coins, initial.coins);
    assert.equal(after.pulls, 0);
    assert.deepEqual(after.characters, {});
});

test("daily reward enforces cooldown when first timestamp is zero", async () => {
    const user = "1007@s.whatsapp.net";
    assert.equal((await service.claimGachaDaily(user, 0)).ok, true);
    const second = await service.claimGachaDaily(user, 1);
    assert.equal(second.ok, false);
    assert.equal(second.reason, "cooldown");
});

test("character XP stops at level 50", () => {
    const profile = { characters: { froggit: { count: 1, level: 49, xp: 90 } } };
    const result = service.awardCharacterXp(profile, "froggit", 5000);
    assert.equal(result.level, 50);
    assert.ok(result.xp <= 99);
});

test("Gacha leaderboard keeps ranking order, stable ties, and bounded limits", async () => {
    const { mutateGachaState } = await import("../src/services/gachaStore.js");
    await mutateGachaState(state => {
        state.users["leader-top@s.whatsapp.net"] = {
            coins: 10, shards: 2, wins: 1000001, losses: 0, pulls: 1,
            characters: { froggit: { level: 1 } }
        };
        state.users["leader-tie-first@s.whatsapp.net"] = {
            coins: 20, shards: 3, wins: 1000000, losses: 2, pulls: 7,
            characters: { froggit: { level: 4 }, whimsun: { level: 5 } }
        };
        state.users["leader-tie-second@s.whatsapp.net"] = {
            coins: 30, shards: 4, wins: 1000000, losses: 1, pulls: 7,
            characters: { froggit: { level: 4 }, whimsun: { level: 5 } }
        };
        for (let index = 0; index < 30; index++) {
            state.users[`leader-fill-${index}@s.whatsapp.net`] = {
                wins: 0, pulls: 0, characters: {}
            };
        }
    });

    const topThree = await service.getGachaLeaderboard(3);
    assert.deepEqual(topThree.map(entry => entry.id), [
        "leader-top@s.whatsapp.net",
        "leader-tie-first@s.whatsapp.net",
        "leader-tie-second@s.whatsapp.net"
    ]);
    assert.deepEqual(topThree[1], {
        id: "leader-tie-first@s.whatsapp.net",
        coins: 20, shards: 3, wins: 1000000, losses: 2, pulls: 7,
        collection: 2, levels: 9
    });
    assert.equal((await service.getGachaLeaderboard(0)).length, 10);
    assert.equal((await service.getGachaLeaderboard(100)).length, 30);
});

test.after(async () => {
    await service.flushGachaState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});