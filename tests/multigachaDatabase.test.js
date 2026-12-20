import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-multirpg-sqlite-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "multi-legacy.json");

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    users: {
        zzz: {
            "9001@s.whatsapp.net": {
                coins: 777,
                shards: 12,
                unlocks: 4,
                wins: 2,
                losses: 1,
                dailyAt: 1000,
                equipped: "anby-demara",
                characters: {
                    "anby-demara": { count: 2, level: 3, xp: 25 }
                }
            }
        },
        genshin: {
            "9001@s.whatsapp.net": {
                coins: 555,
                shards: 4,
                unlocks: 1,
                wins: 0,
                losses: 0,
                dailyAt: null,
                equipped: null,
                characters: {}
            }
        }
    },
    battles: {}
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.MULTIGACHA_DATA_FILE = legacyPath;

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const catalog = await import("../src/services/multigachaCatalog.js");
const service = await import("../src/services/multigachaService.js");

after(async () => {
    await service.flush();
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports MultiRPG profiles and characters for each world without deleting the JSON", async () => {
    const zzz = (await service.getProfile("zzz", "9001@s.whatsapp.net")).profile;
    const genshin = (await service.getProfile("genshin", "9001@s.whatsapp.net")).profile;

    assert.deepEqual(zzz, {
        coins: 777,
        shards: 12,
        unlocks: 4,
        wins: 2,
        losses: 1,
        dailyAt: 1000,
        characters: {
            "anby-demara": { count: 2, level: 3, xp: 25 }
        },
        equipped: "anby-demara"
    });
    assert.equal(genshin.coins, 555);
    assert.equal(genshin.shards, 4);
    assert.deepEqual(genshin.characters, {});

    const imports = await (await import("../src/database/client.js"))
        .requestDatabase("database.legacy.imports.list");
    const record = imports.find(row => row.source === legacyPath);
    assert.ok(record);
    assert.equal(record.rowCount, 2);
    assert.ok(await fs.readFile(legacyPath, "utf8").then(Boolean));
});

test("new MultiRPG profiles keep the 300-coin defaults and stay isolated by world", async () => {
    const user = "1001@s.whatsapp.net";
    const zzz = (await service.getProfile("zzz", user)).profile;
    const genshin = (await service.getProfile("genshin", user)).profile;
    assert.equal(zzz.coins, 300);
    assert.equal(genshin.coins, 300);
    assert.deepEqual(zzz.characters, {});
    assert.deepEqual(genshin.characters, {});

    const unlock = await service.unlockCharacter("zzz", user, "Anby Demara");
    assert.equal(unlock.ok, true);
    assert.equal((await service.getProfile("zzz", user)).profile.coins, 100);
    assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
});

test("parallel unlocks cannot buy the same character twice", async () => {
    const user = "1002@s.whatsapp.net";
    const results = await Promise.all(
        Array.from({ length: 5 }, () =>
            service.unlockCharacter("genshin", user, "Amber")
        )
    );

    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(results.filter(result => result.reason === "owned").length, 4);
    const profile = (await service.getProfile("genshin", user)).profile;
    assert.equal(profile.coins, 100);
    assert.equal(profile.unlocks, 1);
    assert.equal(profile.characters.amber.count, 1);
});

test("daily rewards, equipment and training preserve the current MultiRPG values", async () => {
    const user = "1003@s.whatsapp.net";
    await service.unlockCharacter("tof", user, "Echo");
    const daily = await service.daily("tof", user, 1000);
    assert.equal(daily.ok, true);
    assert.equal(daily.reward, 250);
    assert.equal(daily.shards, 10);
    assert.equal((await service.equip("tof", user, "Echo")).ok, true);

    const trained = await service.train("tof", user, "Echo");
    assert.equal(trained.ok, true);
    assert.equal(trained.character.level, 2);
    assert.equal(trained.character.xp, 0);
    assert.equal(trained.profile.coins, 300);
    assert.equal(trained.profile.shards, 0);

    const cooldown = await service.daily("tof", user, 1001);
    assert.equal(cooldown.ok, false);
    assert.equal(cooldown.reason, "cooldown");
    assert.equal(cooldown.resetAt, 86401000);
});

test("selling preserves equipped-copy protection and updates the right world balance", async () => {
    const user = "1004@s.whatsapp.net";
    await service.daily("tof", user, 2000);
    await service.unlockCharacter("tof", user, "Echo");
    await service.unlockCharacter("tof", user, "Ene");
    await service.equip("tof", user, "Echo");

    const blocked = await service.sellCharacter("tof", user, "Echo");
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "equipped");

    const sale = await service.sellCharacter("tof", user, "Ene");
    assert.equal(sale.ok, true);
    assert.equal(sale.remainingCount, 0);
    assert.equal((await service.collection("tof", user)).length, 1);
    assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
});

test("MultiRPG battles retain world and turn isolation in SQLite", async () => {
    const a = "2001@s.whatsapp.net";
    const b = "2002@s.whatsapp.net";
    const group = "12345@g.us";

    for (const user of [a, b]) {
        await service.unlockCharacter("zzz", user, "Anby Demara");
        await service.equip("zzz", user, "Anby Demara");
    }

    assert.equal((await service.createChallenge("zzz", group, a, b)).ok, true);
    const started = await service.respondChallenge("zzz", group, b, true);
    assert.equal(started.ok, true);
    assert.equal(started.battle.status, "active");
    assert.equal((await service.battleAction("zzz", group, b, "atacar")).reason, "turn");

    const hit = await service.battleAction("zzz", group, a, "atacar");
    assert.equal(hit.ok, true);
    assert.equal(hit.battle.turn, b);

    const otherWorld = await service.createChallenge("genshin", group, a, b);
    assert.equal(otherWorld.ok, false);
    assert.equal(otherWorld.reason, "equip");
});

test("legacy MultiRPG import is idempotent after a worker restart", async () => {
    const before = (await service.getProfile("zzz", "9001@s.whatsapp.net")).profile;
    const client = await import("../src/database/client.js");
    const beforeImports = await client.requestDatabase("database.legacy.imports.list");

    await closeDatabase();
    await openDatabase({ path: databasePath });

    const afterProfile = (await service.getProfile("zzz", "9001@s.whatsapp.net")).profile;
    const afterImports = await client.requestDatabase("database.legacy.imports.list");
    assert.deepEqual(afterProfile, before);
    assert.deepEqual(afterImports, beforeImports);
    assert.equal(afterImports.filter(row => row.source === legacyPath).length, 1);
});

test("malformed MultiRPG legacy JSON aborts import without marking it complete", async () => {
    const invalidDirectory = path.join(directory, "invalid-import");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabasePath = path.join(invalidDirectory, "chiru.sqlite");
    const invalidLegacyPath = path.join(invalidDirectory, "multi.json");
    await fs.writeFile(invalidLegacyPath, "{ broken JSON", "utf8");

    const previousDatabasePath = process.env.CHIRU_DB_PATH;
    const previousLegacyPath = process.env.MULTIGACHA_DATA_FILE;

    await closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabasePath;
    process.env.MULTIGACHA_DATA_FILE = invalidLegacyPath;

    try {
        await assert.rejects(
            openDatabase({ path: invalidDatabasePath }),
            /JSON legado do MultiRPG inválido/
        );

        const database = new DatabaseSync(invalidDatabasePath);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM multirpg_profiles"
            ).get().count, 0);
        } finally {
            database.close();
        }
    } finally {
        process.env.CHIRU_DB_PATH = previousDatabasePath;
        process.env.MULTIGACHA_DATA_FILE = previousLegacyPath;
        await openDatabase({ path: databasePath });
    }
});
