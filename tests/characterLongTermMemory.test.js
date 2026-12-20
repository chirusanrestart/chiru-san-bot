import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-long-term-memory-"));
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHIRU_DB_PATH = databasePath;
process.env.CHARACTER_LONG_TERM_MEMORY_FILE = path.join(directory, "no-legacy-memory.json");

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const memory = await import("../src/ai/characterLongTermMemory.js");

after(async () => {
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("returns an empty memory for a new character context", async () => {
    assert.deepEqual(await memory.getCharacterLongTermMemory(
        "559911223344@s.whatsapp.net",
        "120363000000000001@g.us",
        "furina"
    ), {
        memories: [],
        turnCount: 0,
        lastExtractedTurn: 0
    });
});

test("serializes concurrent turn registration and merges distinct memories", async () => {
    const user = "559922334455@s.whatsapp.net";
    const chat = "120363000000000002@g.us";
    const character = "nahida";

    const turns = await Promise.all(
        Array.from({ length: 12 }, () =>
            memory.registerCharacterTurn(user, chat, character)
        )
    );
    assert.equal(turns.at(-1).turnCount, 12);
    assert.equal(turns.filter(result => result.shouldExtract).length, 3);

    const merged = await memory.mergeCharacterLongTermMemory(
        user, chat, character,
        ["Gosta de livros", "Gosta de livros", "Lembra das flores"],
        12
    );
    assert.deepEqual(merged.memories, ["Gosta de livros", "Lembra das flores"]);
    assert.equal(merged.lastExtractedTurn, 12);
});
