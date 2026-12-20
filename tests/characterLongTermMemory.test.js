import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-character-memory-"));
const legacyFile = path.join(directory, "character-long-term-memory.json");
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHARACTER_LONG_TERM_MEMORY_FILE = legacyFile;
process.env.GACHA_DB_FILE = databasePath;

const legacyKey = JSON.stringify(["user-a", "chat-a", "furina"]);
const legacy = {
    version: 1,
    entries: {
        [legacyKey]: {
            memories: ["Gosta de histórias dramáticas."],
            turnCount: 4,
            lastExtractedTurn: 4
        }
    }
};
await fs.writeFile(legacyFile, JSON.stringify(legacy));

const {
    getCharacterLongTermMemory,
    registerCharacterTurn,
    mergeCharacterLongTermMemory,
    clearCharacterLongTermMemory,
    clearUserLongTermMemory
} = await import("../src/ai/characterLongTermMemory.js");

test("imports and retains the existing long-term memory JSON", async () => {
    assert.deepEqual(
        (await getCharacterLongTermMemory("user-a", "chat-a", "furina")).memories,
        ["Gosta de histórias dramáticas."]
    );
    assert.equal(await fs.readFile(legacyFile, "utf8"), JSON.stringify(legacy));
});

test("isolates memories by user, chat and character", async () => {
    assert.deepEqual((await getCharacterLongTermMemory("user-b", "chat-a", "furina")).memories, []);
    assert.deepEqual((await getCharacterLongTermMemory("user-a", "chat-a", "najimi")).memories, []);
    assert.deepEqual((await getCharacterLongTermMemory("user-a", "chat-b", "furina")).memories, []);
});

test("requests extraction every four turns and persists turn counts", async () => {
    for (let turn = 5; turn <= 7; turn++) {
        const result = await registerCharacterTurn("user-a", "chat-a", "furina");
        assert.equal(result.turnCount, turn);
        assert.equal(result.shouldExtract, false);
    }
    const fourth = await registerCharacterTurn("user-a", "chat-a", "furina");
    assert.equal(fourth.turnCount, 8);
    assert.equal(fourth.shouldExtract, true);
    await mergeCharacterLongTermMemory("user-a", "chat-a", "furina", ["Gosta de histórias dramáticas."], fourth.turnCount);
    const next = await registerCharacterTurn("user-a", "chat-a", "furina");
    assert.equal(next.shouldExtract, false);
    assert.equal((await getCharacterLongTermMemory("user-a", "chat-a", "furina")).turnCount, 9);
});

test("deduplicates memories and supports clearing by character or user", async () => {
    await mergeCharacterLongTermMemory("user-a", "chat-a", "furina", ["Gosta de chá.", "Gosta de chá.", "  Gosta   de chá. "], 9);
    await mergeCharacterLongTermMemory("user-a", "chat-a", "najimi", ["Prefere conversas engraçadas."], 0);
    assert.equal((await getCharacterLongTermMemory("user-a", "chat-a", "furina")).memories.length, 2);
    await clearCharacterLongTermMemory("user-a", "chat-a", "furina");
    assert.deepEqual((await getCharacterLongTermMemory("user-a", "chat-a", "furina")).memories, []);
    await clearUserLongTermMemory("user-a");
    assert.deepEqual((await getCharacterLongTermMemory("user-a", "chat-a", "najimi")).memories, []);
    const database = new DatabaseSync(databasePath);
    try {
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.CHARACTER_LONG_TERM_MEMORY_FILE;
    delete process.env.GACHA_DB_FILE;
});
