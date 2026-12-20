import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "chiru-rank-command-limiter-")
);
const statePath = path.join(temporaryDirectory, "rank-command-limits.json");
process.env.RANK_COMMAND_LIMITS_FILE = statePath;
const databasePath = path.join(temporaryDirectory, "chiru.sqlite");
process.env.GACHA_DB_FILE = databasePath;

const limiter = await import("../src/services/rankCommandLimiter.js");

const groupA = "120363000000000001@g.us";
const groupB = "120363000000000002@g.us";
const userA = "559911223344@s.whatsapp.net";
const userB = "559955566677@s.whatsapp.net";

test("uses a default limit of three requests per rolling hour", async () => {
    assert.deepEqual(await limiter.getRankLimitConfig(groupA), {
        limit: 3,
        windowMs: 60 * 60 * 1000,
        isDefault: true
    });

    for (let index = 0; index < 3; index++) {
        const result = await limiter.consumeRankUsage(groupA, userA, false);
        assert.equal(result.allowed, true);
        assert.equal(result.remaining, 2 - index);
    }

    const blocked = await limiter.consumeRankUsage(groupA, userA, false);
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.limit, 3);
    assert.equal(blocked.remaining, 0);
    assert.ok(blocked.resetAt > Date.now());
});

test("tracks people and groups independently", async () => {
    const firstUser = await limiter.consumeRankUsage(groupA, userB, false);
    const otherGroup = await limiter.consumeRankUsage(groupB, userA, false);

    assert.equal(firstUser.allowed, true);
    assert.equal(otherGroup.allowed, true);
});

test("persists a custom limit and the unlimited setting per group", async () => {
    await limiter.setRankLimit(groupA, 2);
    assert.deepEqual(await limiter.getRankLimitConfig(groupA), {
        limit: 2,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });

    await limiter.setRankLimit(groupB, null);
    assert.deepEqual(await limiter.getRankLimitConfig(groupB), {
        limit: null,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });

    const database = new DatabaseSync(databasePath);
    try {
        const savedA = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("rank-command-limits", groupA);
        const savedB = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("rank-command-limits", groupB);
        assert.equal(JSON.parse(savedA.data_json).limit, 2);
        assert.equal(JSON.parse(savedB.data_json).limit, null);
    } finally {
        database.close();
    }
});

test("unlimited mode does not block repeated requests", async () => {
    const group = "120363000000000003@g.us";
    await limiter.setRankLimit(group, null);

    for (let index = 0; index < 8; index++) {
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, true);
    }
});

test("expires old uses at the rolling one-hour boundary", async () => {
    const group = "120363000000000004@g.us";
    const originalNow = Date.now;
    let now = 1_800_000_000_000;
    Date.now = () => now;

    try {
        for (let index = 0; index < 3; index++) {
            assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, true);
        }

        now += 60 * 60 * 1000 - 1;
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, false);

        now += 1;
        assert.equal((await limiter.consumeRankUsage(group, userA, false)).allowed, true);
    } finally {
        Date.now = originalNow;
    }
});

test("does not consume quota for the owner", async () => {
    const group = "120363000000000005@g.us";
    await limiter.setRankLimit(group, 1);

    const ownerResult = await limiter.consumeRankUsage(group, userA, true);
    assert.equal(ownerResult.allowed, true);
    assert.equal(ownerResult.bypassed, true);

    assert.equal((await limiter.consumeRankUsage(group, userB, false)).allowed, true);
    assert.equal((await limiter.consumeRankUsage(group, userB, false)).allowed, false);
});

test("serializes concurrent requests so the quota cannot be exceeded", async () => {
    const group = "120363000000000006@g.us";
    await limiter.setRankLimit(group, 3);

    const results = await Promise.all(
        Array.from({ length: 12 }, () => limiter.consumeRankUsage(group, userA, false))
    );

    assert.equal(results.filter(result => result.allowed).length, 3);
    assert.equal(results.filter(result => !result.allowed).length, 9);
});

test("rejects invalid group JIDs, users, and limits", async () => {
    await assert.rejects(limiter.getRankLimitConfig("not-a-group"), /grupo/i);
    await assert.rejects(limiter.setRankLimit(userA, 2), /grupo/i);
    await assert.rejects(limiter.setRankLimit(groupA, 0), /limite/i);
    await assert.rejects(limiter.setRankLimit(groupA, 101), /limite/i);
    await assert.rejects(limiter.setRankLimit(groupA, 1.5), /limite/i);
    await assert.rejects(limiter.consumeRankUsage(groupA, "invalid", false), /usuário/i);
});

test.after(async () => {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
