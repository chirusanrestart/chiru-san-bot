import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-character-memory-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "character-long-term-memory.json");
const user = "559911223344@s.whatsapp.net";
const chat = "120363000000000001@g.us";
const character = "furina";
const key = JSON.stringify([user, chat, character]);

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    entries: {
        [key]: {
            memories: ["Ela gosta de chá", "Ela gosta de chá", "Mantém um diário"],
            turnCount: 7,
            lastExtractedTurn: 4
        }
    }
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.CHARACTER_LONG_TERM_MEMORY_FILE = legacyPath;

const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const memory = await import("../src/ai/characterLongTermMemory.js");

after(async () => {
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports long-term memory and keeps normalized memories and counters", async () => {
    assert.deepEqual(await memory.getCharacterLongTermMemory(user, chat, character), {
        memories: ["Ela gosta de chá", "Mantém um diário"],
        turnCount: 7,
        lastExtractedTurn: 4
    });
    const imports = await client.requestDatabase("database.legacy.imports.list");
    assert.equal(imports.filter(row => row.source === legacyPath).length, 1);
    assert.ok(await fs.readFile(legacyPath, "utf8"));
});

test("counts turns and requests extraction every four turns", async () => {
    const freshUser = "559922334455@s.whatsapp.net";
    const first = await memory.registerCharacterTurn(freshUser, chat, character);
    assert.deepEqual(first, { turnCount: 1, shouldExtract: false });
    await memory.registerCharacterTurn(freshUser, chat, character);
    await memory.registerCharacterTurn(freshUser, chat, character);
    const fourth = await memory.registerCharacterTurn(freshUser, chat, character);
    assert.deepEqual(fourth, { turnCount: 4, shouldExtract: true });
});

test("merges memories case-insensitively, normalizes whitespace and respects limits", async () => {
    const values = [
        "Ela gosta de chá",
        "ELA   GOSTA DE CHÁ",
        "Uma nova lembrança",
        ...Array.from({ length: 25 }, (_, index) => "Memória número " + index)
    ];
    const merged = await memory.mergeCharacterLongTermMemory(
        user, chat, character, values, 8
    );
    assert.equal(merged.memories.length, 20);
    assert.equal(
        merged.memories.filter(item => item.toLocaleLowerCase("pt-BR") === "ela gosta de chá").length,
        1
    );
    assert.equal(merged.lastExtractedTurn, 8);
    assert.ok(merged.memories.every(item => item.length <= 240));
});

test("clears one character or all memories belonging to a user", async () => {
    await memory.registerCharacterTurn(user, chat, "navia");
    assert.equal(await memory.clearCharacterLongTermMemory(user, chat, "navia"), true);
    assert.deepEqual(await memory.getCharacterLongTermMemory(user, chat, "navia"), {
        memories: [],
        turnCount: 0,
        lastExtractedTurn: 0
    });

    const secondUser = "559933445566@s.whatsapp.net";
    await memory.registerCharacterTurn(secondUser, chat, character);
    assert.equal(await memory.clearUserLongTermMemory(secondUser), true);
    assert.deepEqual(await memory.getCharacterLongTermMemory(secondUser, chat, character), {
        memories: [],
        turnCount: 0,
        lastExtractedTurn: 0
    });
});

test("memory survives a worker restart", async () => {
    const before = await memory.getCharacterLongTermMemory(user, chat, character);
    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });
    assert.deepEqual(
        await memory.getCharacterLongTermMemory(user, chat, character),
        before
    );
});

test("leases are exclusive, recover after expiry and release only for their owner", async () => {
    const now = 1_900_000_000_000;
    const key = "test-memory-lease";
    assert.equal(await client.requestDatabase("lease.acquire", {
        leaseKey: key, ownerToken: "owner-a", now, expiresAt: now + 1000
    }), true);
    assert.equal(await client.requestDatabase("lease.acquire", {
        leaseKey: key, ownerToken: "owner-b", now: now + 100, expiresAt: now + 1100
    }), false);
    assert.equal(await client.requestDatabase("lease.release", {
        leaseKey: key, ownerToken: "owner-b"
    }), false);
    assert.equal(await client.requestDatabase("lease.acquire", {
        leaseKey: key, ownerToken: "owner-b", now: now + 1000, expiresAt: now + 2000
    }), true);
    assert.equal(await client.requestDatabase("lease.renew", {
        leaseKey: key, ownerToken: "owner-a", now: now + 1100, expiresAt: now + 3000
    }), false);
    assert.equal(await client.requestDatabase("lease.release", {
        leaseKey: key, ownerToken: "owner-b"
    }), true);
});

test("malformed legacy memory aborts import without recording success", async () => {
    const invalidDirectory = path.join(directory, "invalid");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabase = path.join(invalidDirectory, "chiru.sqlite");
    const invalidSource = path.join(invalidDirectory, "memory.json");
    await fs.writeFile(invalidSource, "{ invalid", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabase;
    process.env.CHARACTER_LONG_TERM_MEMORY_FILE = invalidSource;
    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDatabase }),
            /JSON legado da memória duradoura inválido/
        );
        const database = new DatabaseSync(invalidDatabase);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM character_long_term_memory"
            ).get().count, 0);
        } finally {
            database.close();
        }
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.CHARACTER_LONG_TERM_MEMORY_FILE = legacyPath;
        await client.openDatabase({ path: databasePath });
    }
});
