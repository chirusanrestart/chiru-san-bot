import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-sqlite-state-"));
const databasePath = path.join(directory, "chiru.sqlite");
const file = name => path.join(directory, name);
const group = "120363000000000001@g.us";
const user = "559911223344@s.whatsapp.net";
const partner = "559922334455@s.whatsapp.net";
const lover = "559933334455@s.whatsapp.net";
const now = Date.now();

process.env.GACHA_DB_FILE = databasePath;
process.env.GROUP_STATES_FILE = file("group-states.json");
process.env.WELCOME_SETTINGS_FILE = file("group-welcome.json");
process.env.MENU_SETTINGS_FILE = file("menu-settings.json");
process.env.AUTOSTICKER_SETTINGS_FILE = file("autosticker.json");
process.env.USER_MEMORY_FILE = file("memory.json");
process.env.CHARACTER_CHAT_FILE = file("character-chat.json");
process.env.CHARACTER_DATA_DIR = directory;
process.env.CHARACTER_LONG_TERM_MEMORY_FILE = file("character-long-term-memory.json");
process.env.RELATIONSHIP_DATA_FILE = file("relationships.json");
process.env.COMMAND_LIMITS_FILE = file("command-limits.json");
process.env.RANK_COMMAND_LIMITS_FILE = file("rank-command-limits.json");
process.env.GROUP_RANKINGS_FILE = file("group-rankings.json");
process.env.MEGAPACK_DATA_DIR = file("megapack-data");

const pairKey = JSON.stringify(["user-a", "chat-a"]);
const activeKey = JSON.stringify(["user-a", "chat-a", "furina"]);
const sessionKey = JSON.stringify(["user-a", "chat-a", "furina", "legacy-session"]);
const longMemoryKey = JSON.stringify(["user-a", "chat-a", "furina"]);

const legacyFiles = {
    "group-states.json": { [group]: false },
    "group-welcome.json": { [group]: true },
    "menu-settings.json": { name: "MENU ANTIGO" },
    "autosticker.json": { [group]: true },
    "memory.json": { "user-memory": { history: [{ user: "antigo", ai: "resposta", date: 1 }] } },
    "character-chat.json": {
        version: 1,
        selections: { [pairKey]: "furina" },
        activeSessions: { [activeKey]: "legacy-session" },
        sessions: {
            [sessionKey]: {
                history: [
                    { role: "user", content: "conversa antiga" },
                    { role: "assistant", content: "resposta antiga" }
                ],
                updatedAt: now - 1000
            }
        }
    },
    "character-long-term-memory.json": {
        version: 1,
        entries: {
            [longMemoryKey]: {
                memories: ["Gosta de personagens de anime."],
                turnCount: 4,
                lastExtractedTurn: 4
            }
        }
    },
    "relationships.json": {
        version: 1,
        groups: {
            [group]: {
                marriages: {
                    [user]: { partner, createdAt: now - 1000 },
                    [partner]: { partner: user, createdAt: now - 1000 }
                },
                lovers: {}
            }
        }
    },
    "command-limits.json": { [group]: { pack: false } },
    "rank-command-limits.json": {
        version: 1,
        updatedAt: new Date(now).toISOString(),
        groups: { [group]: { limit: 2, usage: { [user]: [now - 1000] } } }
    },
    "group-rankings.json": {
        version: 1,
        updatedAt: new Date(now).toISOString(),
        groups: {
            [group]: {
                id: group,
                totalMessages: 5,
                firstMessageAt: new Date(now - 5000).toISOString(),
                lastMessageAt: new Date(now).toISOString(),
                messageTypes: { text: 5 },
                members: {
                    [user]: {
                        id: user,
                        name: "Pessoa antiga",
                        messages: 5,
                        commands: 2,
                        firstMessageAt: new Date(now - 5000).toISOString(),
                        lastMessageAt: new Date(now).toISOString(),
                        messageTypes: { text: 5 },
                        isBot: false
                    }
                }
            }
        }
    }
};

for (const [name, value] of Object.entries(legacyFiles)) {
    await fs.writeFile(file(name), JSON.stringify(value));
}

const megapackDir = file("megapack-data");
const pendingDir = path.join(megapackDir, "megapack-history-pending");
await fs.mkdir(pendingDir, { recursive: true });
const megaHistory = {
    packs: [{
        name: "pacote legado",
        firstRequestedAt: new Date(now - 5000).toISOString(),
        lastRequestedAt: new Date(now - 1000).toISOString(),
        requestCount: 3
    }]
};
const megaScan = { batches: 2, messagesScanned: 20, commandsFound: 4, uniqueNamesAdded: 3 };
await fs.writeFile(path.join(megapackDir, "megapack-history.json"), JSON.stringify(megaHistory));
await fs.writeFile(path.join(megapackDir, "megapack-history-scan.json"), JSON.stringify(megaScan));
const pendingName = "legacy-pending.json";
const legacyPending = { isLatest: true, messages: [".pack achado antigo", "mensagem comum"] };
await fs.writeFile(path.join(pendingDir, pendingName), JSON.stringify(legacyPending));

const [
    groupState,
    groupWelcome,
    menuSettings,
    autoSticker,
    userMemory,
    characterStore,
    longTermMemory,
    relationshipStore,
    commandLimiter,
    rankLimiter,
    groupRanking,
    megapack
] = await Promise.all([
    import("../src/services/groupState.js"),
    import("../src/services/groupWelcome.js"),
    import("../src/services/menuSettings.js"),
    import("../src/services/autoSticker.js"),
    import("../src/ai/memory.js"),
    import("../src/ai/characterStore.js"),
    import("../src/ai/characterLongTermMemory.js"),
    import("../src/services/relationshipStore.js"),
    import("../src/services/commandLimiter.js"),
    import("../src/services/rankCommandLimiter.js"),
    import("../src/services/groupRanking.js"),
    import("../src/services/megapackHistory.js")
]);

test("imports group settings, command limits and auto-sticker configuration", async () => {
    assert.equal(await groupState.isGroupEnabled(group), false);
    assert.equal(await groupWelcome.isWelcomeEnabled(group), true);
    assert.equal(await commandLimiter.isCommandEnabled(group, "pack"), false);
    assert.equal(await autoSticker.isEnabled(group), true);

    await groupState.setGroupEnabled(group, true);
    await groupWelcome.setWelcomeEnabled(group, false);
    await commandLimiter.setCommandEnabled(group, "pack", true);
    await autoSticker.disable(group);
    assert.equal(await groupState.isGroupEnabled(group), true);
    assert.equal(await groupWelcome.isWelcomeEnabled(group), false);
    assert.equal(await commandLimiter.isCommandEnabled(group, "pack"), true);
    assert.equal(await autoSticker.isEnabled(group), false);
});

test("imports menu preference and preserves existing unknown settings", async () => {
    assert.equal(await menuSettings.getMenuName(), "MENU ANTIGO");
    await menuSettings.setMenuName("CHIRU SQLITE");
    assert.equal(await menuSettings.getMenuName(), "CHIRU SQLITE");
});

test("imports AI short memory and character conversations without changing backups", async () => {
    assert.deepEqual((await userMemory.getUserMemory("user-memory")).history.map(item => item.user), ["antigo"]);
    await userMemory.saveUserMessage("user-memory", "novo", "resposta nova");
    assert.equal((await userMemory.getUserMemory("user-memory")).history.length, 2);

    const emptyUserId = "user-without-memory";
    assert.deepEqual(await userMemory.getUserMemory(emptyUserId), { history: [] });
    const database = new DatabaseSync(databasePath);
    try {
        const emptyRecord = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("user-memory", emptyUserId);
        assert.equal(emptyRecord, undefined);
    } finally {
        database.close();
    }

    assert.equal(await characterStore.getSelectedCharacter("user-a", "chat-a"), "furina");
    const conversation = await characterStore.getConversation("user-a", "chat-a", "furina");
    assert.equal(conversation.conversationId, "legacy-session");
    assert.deepEqual(conversation.history.map(item => item.content), ["conversa antiga", "resposta antiga"]);
    await characterStore.appendTurn("user-a", "chat-a", "furina", "legacy-session", "mais uma", "resposta");

    const longMemory = await longTermMemory.getCharacterLongTermMemory("user-a", "chat-a", "furina");
    assert.deepEqual(longMemory.memories, ["Gosta de personagens de anime."]);
    const turn = await longTermMemory.registerCharacterTurn("user-a", "chat-a", "furina");
    assert.equal(turn.turnCount, 5);

    assert.equal(await fs.readFile(file("character-chat.json"), "utf8"), JSON.stringify(legacyFiles["character-chat.json"]));
    assert.equal(await fs.readFile(file("character-long-term-memory.json"), "utf8"), JSON.stringify(legacyFiles["character-long-term-memory.json"]));
    assert.equal(await fs.readFile(file("memory.json"), "utf8"), JSON.stringify(legacyFiles["memory.json"]));
});

test("imports relationship, rank limit, and aggregate ranking", async () => {
    assert.deepEqual(await relationshipStore.getRelationship(group, user), { spouse: partner, lover: null });
    const divorce = await relationshipStore.divorce(group, user);
    assert.equal(divorce.ok, true);

    assert.deepEqual(await rankLimiter.getRankLimitConfig(group), {
        limit: 2,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });
    const usage = await rankLimiter.consumeRankUsage(group, user, false);
    assert.equal(usage.allowed, true);
    assert.equal(usage.remaining, 0);

    const ranking = await groupRanking.getGroupRanking(group);
    assert.equal(ranking.totalMessages, 5);
    assert.equal(ranking.members[0].name, "Pessoa antiga");
    await groupRanking.recordGroupMessage({
        key: { remoteJid: group, participant: user },
        pushName: "Pessoa antiga",
        messageTimestamp: Math.floor(Date.now() / 1000),
        message: { conversation: ".pack novo" }
    });
    await groupRanking.flushGroupRankings();
    assert.equal((await groupRanking.getGroupRanking(group)).totalMessages, 6);
});

test("migrates Megapack history, scan state and pending scan batches into SQLite", async () => {
    const before = await megapack.getMegapackHistory();
    assert.equal(before.some(pack => pack.name === "pacote legado"), true);
    await megapack.resumeHistoricalScan();
    await megapack.rememberMegapack({ query: "pacote novo" });
    await megapack.scanHistoricalMessages([
        { message: { conversation: ".pack varredura nova" } },
        { message: { conversation: "mensagem comum" } }
    ]);

    const after = await megapack.getMegapackHistory();
    assert.equal(after.some(pack => pack.name === "achado antigo"), true);
    assert.equal(after.some(pack => pack.name === "pacote novo"), true);
    assert.equal(after.some(pack => pack.name === "varredura nova"), true);
    const scan = await megapack.getMegapackScanStatus();
    assert.equal(scan.batches, 4);
    assert.ok(scan.messagesScanned >= 23);
    assert.equal(await fs.readFile(path.join(megapackDir, "megapack-history.json"), "utf8"), JSON.stringify(megaHistory));
    assert.equal(await fs.readFile(path.join(megapackDir, "megapack-history-scan.json"), "utf8"), JSON.stringify(megaScan));
    assert.equal(await fs.readFile(path.join(pendingDir, pendingName), "utf8"), JSON.stringify(legacyPending));
});

test("stores all migrated namespaces in one healthy SQLite database", async () => {
    await groupRanking.flushGroupRankings();
    const database = new DatabaseSync(databasePath);
    try {
        const integrity = database.prepare("PRAGMA integrity_check").get().integrity_check;
        assert.equal(integrity, "ok");
        const namespaces = database.prepare(
            "SELECT DISTINCT namespace FROM gacha_records ORDER BY namespace"
        ).all().map(row => row.namespace);
        for (const namespace of [
            "group-enabled", "group-welcome", "menu-settings", "auto-sticker",
            "user-memory", "character:selections", "character:sessions",
            "character:long-term-memory", "relationships:group", "command-limits",
            "rank-command-limits", "group-ranking", "megapack:history",
            "megapack:scan-state"
        ]) {
            assert.ok(namespaces.includes(namespace), "namespace ausente: " + namespace);
        }
    } finally {
        database.close();
    }
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
    for (const key of [
        "GACHA_DB_FILE", "GROUP_STATES_FILE", "WELCOME_SETTINGS_FILE", "MENU_SETTINGS_FILE",
        "AUTOSTICKER_SETTINGS_FILE", "USER_MEMORY_FILE", "CHARACTER_CHAT_FILE",
        "CHARACTER_DATA_DIR", "CHARACTER_LONG_TERM_MEMORY_FILE", "RELATIONSHIP_DATA_FILE",
        "COMMAND_LIMITS_FILE", "RANK_COMMAND_LIMITS_FILE", "GROUP_RANKINGS_FILE",
        "MEGAPACK_DATA_DIR"
    ]) delete process.env[key];
});
