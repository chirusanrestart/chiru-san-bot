import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-rank-limiter-"));
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHIRU_DB_PATH = databasePath;
process.env.RANK_COMMAND_LIMITS_FILE = path.join(directory, "no-legacy-rank-limits.json");

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const limiter = await import("../src/services/rankCommandLimiter.js");

const group = "120363000000000001@g.us";
const otherGroup = "120363000000000002@g.us";
const userA = "559911223344@s.whatsapp.net";
const userB = "559955566677@s.whatsapp.net";
const WINDOW = 60 * 60 * 1000;

after(async () => {
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("uses a default limit of three requests per rolling hour", async () => {
    const originalNow = Date.now;
    Date.now = () => 1_800_000_000_000;
    try {
        assert.deepEqual(await limiter.getRankLimitConfig(group), {
            limit: 3,
            windowMs: WINDOW,
            isDefault: true
        });
        const results = [];
        for (let i = 0; i < 3; i++) results.push(await limiter.consumeRankUsage(group, userA));
        assert.equal(results.every(result => result.allowed), true);
        const blocked = await limiter.consumeRankUsage(group, userA);
        assert.equal(blocked.allowed, false);
        assert.equal(blocked.limit, 3);
        assert.equal(blocked.remaining, 0);
        assert.equal(blocked.resetAt, 1_800_000_000_000 + WINDOW);
    } finally {
        Date.now = originalNow;
    }
});

test("tracks users and groups independently", async () => {
    const originalNow = Date.now;
    Date.now = () => 1_810_000_000_000;
    try {
        await limiter.setRankLimit(group, 1);
        await limiter.setRankLimit(otherGroup, 1);
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, true);
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, false);
        assert.equal((await limiter.consumeRankUsage(group, userB)).allowed, true);
        assert.equal((await limiter.consumeRankUsage(otherGroup, userA)).allowed, true);
    } finally {
        Date.now = originalNow;
    }
});

test("persists a custom limit and unlimited mode independently per group", async () => {
    await limiter.setRankLimit(group, 5);
    await limiter.setRankLimit(otherGroup, null);

    assert.deepEqual(await limiter.getRankLimitConfig(group), {
        limit: 5,
        windowMs: WINDOW,
        isDefault: false
    });
    assert.deepEqual(await limiter.getRankLimitConfig(otherGroup), {
        limit: null,
        windowMs: WINDOW,
        isDefault: false
    });

    await closeDatabase();
    await openDatabase({ path: databasePath });
    assert.deepEqual(await limiter.getRankLimitConfig(group), {
        limit: 5,
        windowMs: WINDOW,
        isDefault: false
    });
    assert.deepEqual(await limiter.getRankLimitConfig(otherGroup), {
        limit: null,
        windowMs: WINDOW,
        isDefault: false
    });
});

test("unlimited mode does not block repeated requests", async () => {
    await limiter.setRankLimit(group, null);
    const results = await Promise.all(
        Array.from({ length: 20 }, () => limiter.consumeRankUsage(group, userA))
    );
    assert.equal(results.every(result => result.allowed), true);
    assert.equal(results.every(result => result.limit === null), true);
});

test("expires old uses at the exact rolling one-hour boundary", async () => {
    const originalNow = Date.now;
    let now = 1_820_000_000_000;
    Date.now = () => now;
    try {
        await limiter.setRankLimit(group, 1);
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, true);
        now += WINDOW - 1;
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, false);
        now += 1;
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, true);
    } finally {
        Date.now = originalNow;
    }
});

test("does not consume quota for the owner", async () => {
    const originalNow = Date.now;
    Date.now = () => 1_830_000_000_000;
    try {
        await limiter.setRankLimit(group, 1);
        const owner = await limiter.consumeRankUsage(group, userA, true);
        assert.equal(owner.allowed, true);
        assert.equal(owner.bypassed, true);
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, true);
        assert.equal((await limiter.consumeRankUsage(group, userA)).allowed, false);
    } finally {
        Date.now = originalNow;
    }
});

test("serializes concurrent requests so the quota cannot be exceeded", async () => {
    const originalNow = Date.now;
    Date.now = () => 1_840_000_000_000;
    try {
        await limiter.setRankLimit(group, 3);
        const results = await Promise.all(
            Array.from({ length: 20 }, () => limiter.consumeRankUsage(group, userB))
        );
        assert.equal(results.filter(result => result.allowed).length, 3);
        assert.equal(results.filter(result => !result.allowed).length, 17);
    } finally {
        Date.now = originalNow;
    }
});

test("rejects invalid group JIDs, users and limits", async () => {
    await assert.rejects(limiter.getRankLimitConfig("not-a-group"), /JID de grupo/);
    await assert.rejects(limiter.setRankLimit(group, 0), /limite do Rank/);
    await assert.rejects(limiter.setRankLimit(group, 101), /limite do Rank/);
    await assert.rejects(limiter.consumeRankUsage(group, "not-a-user"), /JID de usuário/);
});
