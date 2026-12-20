import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-migration-"));
const databasePath = path.join(temporaryDirectory, "gacha.sqlite");
const classicJsonPath = path.join(temporaryDirectory, "gacha.json");
const multiJsonPath = path.join(temporaryDirectory, "multigacha.json");

process.env.GACHA_DB_FILE = databasePath;
process.env.GACHA_DATA_FILE = classicJsonPath;
process.env.MULTIGACHA_DATA_FILE = multiJsonPath;

const classicUser = "109900@s.whatsapp.net";
const multiUser = "109901@s.whatsapp.net";

const classicLegacy = {
    version: 1,
    updatedAt: 1700000000000,
    users: {
        [classicUser]: {
            coins: 777,
            shards: 12,
            pulls: 19,
            wins: 3,
            losses: 1,
            dailyClaimAt: null,
            characters: { froggit: { count: 2, level: 4, xp: 25 } },
            equippedId: "froggit"
        }
    },
    battles: {}
};

const multiLegacy = {
    version: 1,
    users: {
        genshin: {
            [multiUser]: {
                coins: 555,
                shards: 8,
                unlocks: 2,
                wins: 1,
                losses: 0,
                dailyAt: null,
                characters: { amber: { count: 1, level: 3, xp: 10 } },
                equipped: "amber"
            }
        },
        tof: {}
    },
    battles: {}
};

await fs.writeFile(classicJsonPath, JSON.stringify(classicLegacy), "utf8");
await fs.writeFile(multiJsonPath, JSON.stringify(multiLegacy), "utf8");

const classic = await import("../src/services/gachaService.js");
const multi = await import("../src/services/multigachaService.js");

test("imports the classic gacha JSON once and keeps the original backup", async () => {
    const profile = await classic.getGachaProfile(classicUser);
    assert.equal(profile.coins, 777);
    assert.equal(profile.shards, 12);
    assert.equal(profile.pulls, 19);
    assert.equal(profile.characters.froggit.level, 4);

    await classic.creditGachaProfile(classicUser, { coins: 25 });
    await classic.flushGachaState();

    const after = await classic.getGachaProfile(classicUser);
    assert.equal(after.coins, 802);
    assert.deepEqual(JSON.parse(await fs.readFile(classicJsonPath, "utf8")), classicLegacy);
});

test("imports the ZZZ/Genshin/ToF JSON store into the same SQLite file", async () => {
    const result = await multi.getProfile("genshin", multiUser);
    assert.equal(result.profile.coins, 555);
    assert.equal(result.profile.shards, 8);
    assert.equal(result.profile.characters.amber.level, 3);

    await multi.flush();
    assert.deepEqual(JSON.parse(await fs.readFile(multiJsonPath, "utf8")), multiLegacy);
});

test("both gacha systems use separate namespaces and the database passes integrity_check", async () => {
    await classic.flushGachaState();
    await multi.flush();

    const database = new DatabaseSync(databasePath);
    try {
        const classicRow = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("classic:user", classicUser);
        const multiRow = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("multi:user:genshin", multiUser);

        assert.ok(classicRow);
        assert.ok(multiRow);
        assert.equal(JSON.parse(classicRow.data_json).coins, 802);
        assert.equal(JSON.parse(multiRow.data_json).coins, 555);
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }
});

test.after(async () => {
    await classic.flushGachaState();
    await multi.flush();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
