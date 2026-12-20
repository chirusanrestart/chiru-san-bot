import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-character-store-"));
const legacyFile = path.join(directory, "character-chat.json");
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHARACTER_CHAT_FILE = legacyFile;
process.env.CHARACTER_DATA_DIR = directory;
process.env.GACHA_DB_FILE = databasePath;

const pair = JSON.stringify(["user-A", "chat-1"]);
const active = JSON.stringify(["user-A", "chat-1", "furina"]);
const session = JSON.stringify(["user-A", "chat-1", "furina", "legacy-conversation"]);
const legacy = {
    version: 1,
    selections: { [pair]: "furina" },
    activeSessions: { [active]: "legacy-conversation" },
    sessions: {
        [session]: {
            history: [
                { role: "user", content: "mensagem antiga" },
                { role: "assistant", content: "resposta antiga" }
            ],
            updatedAt: 1700000000000
        }
    }
};
await fs.writeFile(legacyFile, JSON.stringify(legacy));

const {
    setSelectedCharacter, getSelectedCharacter, getConversation,
    appendTurn, startNewConversation, clearUserHistory
} = await import("../src/ai/characterStore.js");

test("migrates existing character selections and sessions to SQLite", async () => {
    assert.equal(await getSelectedCharacter("user-A", "chat-1"), "furina");
    const conversation = await getConversation("user-A", "chat-1", "furina");
    assert.equal(conversation.conversationId, "legacy-conversation");
    assert.deepEqual(conversation.history.map(item => item.content), ["mensagem antiga", "resposta antiga"]);
    assert.equal(await fs.readFile(legacyFile, "utf8"), JSON.stringify(legacy));
});

test("isolates selection and history by user, chat and character", async () => {
    await setSelectedCharacter("user-B", "chat-1", "najimi");
    assert.equal(await getSelectedCharacter("user-B", "chat-1"), "najimi");
    assert.equal(await getSelectedCharacter("user-A", "chat-2"), null);

    const a = await getConversation("user-A", "chat-1", "furina");
    await appendTurn("user-A", "chat-1", "furina", a.conversationId, "segredo A", "resposta A");
    assert.deepEqual((await getConversation("user-A", "chat-1", "furina")).history.slice(-2).map(x => x.content), ["segredo A", "resposta A"]);
    assert.deepEqual((await getConversation("user-B", "chat-1", "najimi")).history, []);
    assert.deepEqual((await getConversation("user-A", "chat-1", "najimi")).history, []);
});

test("new conversation separates history and clearing removes only that user's history", async () => {
    const old = await getConversation("user-A", "chat-1", "furina");
    await startNewConversation("user-A", "chat-1", "furina");
    const fresh = await getConversation("user-A", "chat-1", "furina");
    assert.notEqual(fresh.conversationId, old.conversationId);
    assert.deepEqual(fresh.history, []);

    const b = await getConversation("user-B", "chat-1", "najimi");
    await appendTurn("user-B", "chat-1", "najimi", b.conversationId, "privado B", "resposta B");
    await clearUserHistory("user-A");
    assert.deepEqual((await getConversation("user-B", "chat-1", "najimi")).history.map(x => x.content), ["privado B", "resposta B"]);
    assert.equal(await getSelectedCharacter("user-B", "chat-1"), "najimi");
});

test("stores character sessions and passes SQLite integrity check", async () => {
    const database = new DatabaseSync(databasePath);
    try {
        assert.ok(database.prepare("SELECT 1 FROM gacha_records WHERE namespace = ?").get("character:sessions"));
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.CHARACTER_CHAT_FILE;
    delete process.env.CHARACTER_DATA_DIR;
    delete process.env.GACHA_DB_FILE;
});
