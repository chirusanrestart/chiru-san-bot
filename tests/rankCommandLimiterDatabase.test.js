import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-rank-limits-db-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "rank-command-limits.json");
const groupA = "120363000000000001@g.us";
const groupB = "120363000000000002@g.us";
const userA = "559911223344@s.whatsapp.net";
const userB = "559955566677@s.whatsapp.net";

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    groups: {
        [groupA]: {
            limit: 2,
            usage: {
                [userA]: [1000, 2000]
            }
        },
        [groupB]: {
            limit: null,
            usage: {}
        }
    }
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.RANK_COMMAND_LIMITS_FILE = legacyPath;
const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const limiter = await import("../src/services/rankCommandLimiter.js");

after(async () => {
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports custom limits and usage events while retaining the legacy file", async () => {
    assert.deepEqual(await limiter.getRankLimitConfig(groupA), {
        limit: 2,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });
    assert.deepEqual(await limiter.getRankLimitConfig(groupB), {
        limit: null,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });

    const imports = await client.requestDatabase("database.legacy.imports.list");
    const record = imports.find(row => row.source === legacyPath);
    assert.ok(record);
    assert.equal(record.rowCount, 4);
    assert.ok(await fs.readFile(legacyPath, "utf8"));
});

test("uses rolling hour, exact expiry boundary, owner bypass and independent users", async () => {
    const start = 1_800_000_000_000;
    const originalNow = Date.now;
    let now = start;
    Date.now = () => now;
    try {
        assert.deepEqual(await limiter.getRankLimitConfig("120363000000000003@g.us"), {
            limit: 3,
            windowMs: 60 * 60 * 1000,
            isDefault: true
        });

        const group = "120363000000000003@g.us";
        const initial = await Promise.all([
            limiter.consumeRankUsage(group, userA, false),
            limiter.consumeRankUsage(group, userA, false),
            limiter.consumeRankUsage(group, userA, false)
        ]);
        assert.equal(initial.filter(result => result.allowed).length, 3);
        const blocked = await limiter.consumeRankUsage(group, userA, false);
        assert.equal(blocked.allowed, false);
        assert.equal(blocked.remaining, 0);
        assert.equal(blocked.resetAt, start + 60 * 60 * 1000);

        assert.equal((await limiter.consumeRankUsage(group, userB, false)).allowed, true);
        assert.equal((await limiter.consumeRankUsage(group, userA, true)).bypassed, true);

        now += 60 * 60 * 1000 - 1;
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, false);
        now += 1;
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, true);
    } finally {
        Date.now = originalNow;
    }
});

test("parallel requests cannot exceed a configured quota", async () => {
    const group = "120363000000000004@g.us";
    await limiter.setRankLimit(group, 3);
    const originalNow = Date.now;
    Date.now = () => 1_900_000_000_000;
    try {
        const results = await Promise.all(
            Array.from({ length: 20 }, () => limiter.consumeRankUsage(group, userA, false))
        );
        assert.equal(results.filter(result => result.allowed).length, 3);
        assert.equal(results.filter(result => !result.allowed).length, 17);
    } finally {
        Date.now = originalNow;
    }
});

test("unlimited groups never consume quota and settings survive worker restart", async () => {
    const group = "120363000000000005@g.us";
    await limiter.setRankLimit(group, null);
    for (let i = 0; i < 12; i++) {
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, true);
    }

    const before = await limiter.getRankLimitConfig(group);
    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });
    assert.deepEqual(await limiter.getRankLimitConfig(group), before);
});

test("malformed rank limits abort import without marking the source", async () => {
    const invalidDirectory = path.join(directory, "invalid");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabase = path.join(invalidDirectory, "chiru.sqlite");
    const invalidSource = path.join(invalidDirectory, "rank-limits.json");
    await fs.writeFile(invalidSource, "{ invalid JSON", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabase;
    process.env.RANK_COMMAND_LIMITS_FILE = invalidSource;
    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDatabase }),
            /JSON legado de limites do Rank inválido/
        );
        const database = new DatabaseSync(invalidDatabase);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_rank_limits"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM rank_usage_events"
            ).get().count, 0);
        } finally {
            database.close();
        }
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.RANK_COMMAND_LIMITS_FILE = legacyPath;
        await client.openDatabase({ path: databasePath });
    }
});
