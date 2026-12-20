import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-sqlite-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "gacha-legacy.json");

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    updatedAt: 1234,
    users: {
        "9001@s.whatsapp.net": {
            coins: 777,
            shards: 12,
            pulls: 8,
            wins: 2,
            losses: 1,
            dailyClaimAt: 1000,
            equippedId: "froggit",
            characters: {
                froggit: { count: 2, level: 3, xp: 25 }
            }
        }
    },
    battles: {}
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.GACHA_DATA_FILE = legacyPath;

const { openDatabase, closeDatabase, requestDatabase } =
    await import("../src/database/client.js");

await openDatabase({ path: databasePath });

const { GACHA_CHARACTERS } = await import("../src/services/gachaCatalog.js");
const character = GACHA_CHARACTERS.find(item => item.id === "froggit");

after(async () => {
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports legacy Gacha profiles and characters exactly once without deleting JSON", async () => {
    const profile = await requestDatabase("gacha.profile.get", {
        userJid: "9001@s.whatsapp.net"
    });

    assert.deepEqual(profile, {
        coins: 777,
        shards: 12,
        pulls: 8,
        wins: 2,
        losses: 1,
        dailyClaimAt: 1000,
        equippedId: "froggit",
        characters: {
            froggit: { count: 2, level: 3, xp: 25 }
        }
    });

    const imports = await requestDatabase("database.legacy.imports.list");
    const gachaImport = imports.find(row => row.source === legacyPath);
    assert.ok(gachaImport);
    assert.equal(gachaImport.rowCount, 1);
    assert.ok(await fs.readFile(legacyPath, "utf8").then(Boolean));
});

test("creates new profiles with the existing 300-coin defaults", async () => {
    const profile = await requestDatabase("gacha.profile.get", {
        userJid: "1001@s.whatsapp.net"
    });

    assert.deepEqual(profile, {
        coins: 300,
        shards: 0,
        pulls: 0,
        wins: 0,
        losses: 0,
        dailyClaimAt: null,
        equippedId: null,
        characters: {}
    });
});

test("summons debit coins and update duplicate counts and shards atomically", async () => {
    const userJid = "1002@s.whatsapp.net";
    const first = await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });
    const second = await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });
    const third = await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });

    assert.equal(first.ok, true);
    assert.deepEqual(first.pulls, [
        { ...character, duplicate: false, shardsAwarded: 0, count: 1 }
    ]);
    assert.equal(second.pulls[0].duplicate, true);
    assert.equal(second.pulls[0].shardsAwarded, 5);
    assert.equal(third.pulls[0].count, 3);
    assert.equal(third.profile.coins, 0);
    assert.equal(third.profile.shards, 10);
    assert.equal(third.profile.characters.froggit.count, 3);
});

test("parallel summons cannot spend the same balance more than once", async () => {
    const userJid = "1003@s.whatsapp.net";
    const results = await Promise.all(
        Array.from({ length: 4 }, () => requestDatabase("gacha.summon", {
            userJid,
            cost: 100,
            count: 1,
            characters: [character]
        }))
    );

    assert.equal(results.filter(result => result.ok).length, 3);
    assert.equal(results.filter(result => result.reason === "insufficient_coins").length, 1);
    const profile = await requestDatabase("gacha.profile.get", { userJid });
    assert.equal(profile.coins, 0);
    assert.equal(profile.pulls, 3);
    assert.equal(profile.characters.froggit.count, 3);
});

test("daily claim keeps the rolling 24-hour cooldown and supports timestamp zero", async () => {
    const userJid = "1004@s.whatsapp.net";
    const first = await requestDatabase("gacha.daily.claim", {
        userJid,
        now: 0,
        reward: 250,
        cooldownMs: 86400000
    });
    const early = await requestDatabase("gacha.daily.claim", {
        userJid,
        now: 1,
        reward: 250,
        cooldownMs: 86400000
    });
    const reset = await requestDatabase("gacha.daily.claim", {
        userJid,
        now: 86400000,
        reward: 250,
        cooldownMs: 86400000
    });

    assert.equal(first.ok, true);
    assert.equal(early.ok, false);
    assert.equal(early.reason, "cooldown");
    assert.equal(early.resetAt, 86400000);
    assert.equal(reset.ok, true);
    assert.equal(reset.profile.coins, 800);
});

test("training and selling modify balance and inventory in the same transaction", async () => {
    const userJid = "1005@s.whatsapp.net";
    await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });
    await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });
    await requestDatabase("gacha.summon", {
        userJid,
        cost: 100,
        count: 1,
        characters: [character]
    });
    const claimed = await requestDatabase("gacha.daily.claim", {
        userJid,
        now: 5000,
        reward: 250,
        cooldownMs: 86400000
    });
    assert.equal(claimed.ok, true);

    const trained = await requestDatabase("gacha.character.train", {
        userJid,
        character,
        coinsCost: 50,
        shardsCost: 10,
        xpGain: 100,
        maxLevel: 50
    });
    assert.equal(trained.ok, true);
    assert.equal(trained.character.level, 2);
    assert.equal(trained.profile.coins, 200);
    assert.equal(trained.profile.shards, 0);

    const equipped = await requestDatabase("gacha.character.equip", {
        userJid,
        character
    });
    assert.equal(equipped.ok, true);

    const blocked = await requestDatabase("gacha.character.sell", {
        userJid,
        character,
        quantity: 3
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "equipped");

    const sale = await requestDatabase("gacha.character.sell", {
        userJid,
        character,
        quantity: 1
    });
    assert.equal(sale.ok, true);
    assert.equal(sale.remainingCount, 2);
    assert.equal(sale.profile.characters.froggit.count, 2);
});

test("leaderboard reads indexed profile and collection totals", async () => {
    const leaderboard = await requestDatabase("gacha.leaderboard.get", { limit: 10 });
    assert.ok(Array.isArray(leaderboard));
    const player = leaderboard.find(row => row.id === "1003@s.whatsapp.net");
    assert.ok(player);
    assert.equal(player.coins, 0);
    assert.equal(player.pulls, 3);
    assert.equal(player.collection, 1);
});

test("reopening the database does not import the same legacy Gacha file twice", async () => {
    const before = await requestDatabase("gacha.profile.get", {
        userJid: "9001@s.whatsapp.net"
    });
    const beforeImports = await requestDatabase("database.legacy.imports.list");

    await closeDatabase();
    await openDatabase({ path: databasePath });

    const after = await requestDatabase("gacha.profile.get", {
        userJid: "9001@s.whatsapp.net"
    });
    const afterImports = await requestDatabase("database.legacy.imports.list");

    assert.deepEqual(after, before);
    assert.equal(
        afterImports.filter(row => row.source === legacyPath).length,
        1
    );
    assert.deepEqual(afterImports, beforeImports);
});

test("malformed legacy JSON aborts startup without marking the import or adding rows", async () => {
    const invalidDirectory = path.join(directory, "invalid-import");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabasePath = path.join(invalidDirectory, "chiru.sqlite");
    const invalidLegacyPath = path.join(invalidDirectory, "gacha.json");
    await fs.writeFile(invalidLegacyPath, "{ this is not valid JSON", "utf8");

    const previousDatabasePath = process.env.CHIRU_DB_PATH;
    const previousLegacyPath = process.env.GACHA_DATA_FILE;

    await closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabasePath;
    process.env.GACHA_DATA_FILE = invalidLegacyPath;

    try {
        await assert.rejects(
            openDatabase({ path: invalidDatabasePath }),
            /JSON legado do Gacha inválido/
        );

        const database = new DatabaseSync(invalidDatabasePath);
        try {
            const importCount = database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count;
            const profileCount = database.prepare(
                "SELECT COUNT(*) AS count FROM gacha_profiles"
            ).get().count;
            const migrationCount = database.prepare(
                "SELECT COUNT(*) AS count FROM schema_migrations"
            ).get().count;

            assert.equal(importCount, 0);
            assert.equal(profileCount, 0);
            assert.equal(migrationCount, 7);
        } finally {
            database.close();
        }
        assert.equal(await fs.readFile(invalidLegacyPath, "utf8"), "{ this is not valid JSON");
    } finally {
        process.env.CHIRU_DB_PATH = previousDatabasePath;
        process.env.GACHA_DATA_FILE = previousLegacyPath;
        await openDatabase({ path: databasePath });
    }
});
