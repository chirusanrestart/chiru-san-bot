import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-ranking-sqlite-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "rankings-legacy.json");
const groupA = "120363000000000001@g.us";
const memberA = "559911223344@s.whatsapp.net";
const memberB = "559922334455@s.whatsapp.net";

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
    groups: {
        [groupA]: {
            id: groupA,
            totalMessages: 9,
            firstMessageAt: "2026-01-01T00:00:00.000Z",
            lastMessageAt: "2026-01-01T00:09:00.000Z",
            messageTypes: { text: 5, image: 4 },
            members: {
                [memberA]: {
                    id: memberA,
                    name: "Pessoa A",
                    messages: 5,
                    commands: 2,
                    firstMessageAt: "2026-01-01T00:00:00.000Z",
                    lastMessageAt: "2026-01-01T00:05:00.000Z",
                    messageTypes: { text: 3, image: 2 },
                    isBot: false
                },
                [memberB]: {
                    id: memberB,
                    name: "Pessoa B",
                    messages: 4,
                    commands: 0,
                    firstMessageAt: "2026-01-01T00:02:00.000Z",
                    lastMessageAt: "2026-01-01T00:09:00.000Z",
                    messageTypes: { text: 2, image: 2 },
                    isBot: false
                }
            }
        }
    }
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.GROUP_RANKINGS_FILE = legacyPath;
const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const ranking = await import("../src/services/groupRanking.js");

function message({
    remoteJid = groupA,
    participant = memberA,
    fromMe = false,
    pushName = "Pessoa",
    message: body = { conversation: "oi" },
    timestamp = 1735689600
} = {}) {
    return {
        key: { remoteJid, participant, fromMe },
        pushName,
        messageTimestamp: timestamp,
        message: body
    };
}

after(async () => {
    await ranking.flushGroupRankings();
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports existing aggregates and preserves totals and display fields", async () => {
    const result = await ranking.getGroupRanking(groupA);
    assert.equal(result.totalMessages, 9);
    assert.equal(result.membersTracked, 2);
    assert.equal(result.members.find(member => member.id === memberA).messages, 5);
    assert.equal(result.members.find(member => member.id === memberA).commands, 2);
    assert.deepEqual(result.messageTypes, { image: 4, text: 5 });

    const imports = await client.requestDatabase("database.legacy.imports.list");
    assert.equal(imports.filter(item => item.source === legacyPath).length, 1);
    assert.ok(await fs.readFile(legacyPath, "utf8"));
});

test("classifies wrapped messages, commands, bot messages and ignores invalid inputs", async () => {
    const group = "120363000000000002@g.us";
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: group,
        message: { conversation: ".menu" }
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: group,
        message: {
            ephemeralMessage: {
                message: { imageMessage: { caption: "private caption not saved" } }
            }
        }
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: group,
        participant: null,
        fromMe: true,
        message: { conversation: "bot response" }
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: "559900000000@s.whatsapp.net"
    })), false);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: group,
        participant: null
    })), false);

    const result = await ranking.getGroupRanking(group);
    assert.equal(result.totalMessages, 3);
    assert.deepEqual(result.messageTypes, { image: 1, text: 2 });
    assert.equal(result.members.find(member => member.id === memberA).commands, 1);
    assert.equal(result.members.find(member => member.id === "chiru-san-bot@bot").isBot, true);
});

test("concurrent records update aggregate counters without losing increments", async () => {
    const group = "120363000000000003@g.us";
    const results = await Promise.all(
        Array.from({ length: 40 }, (_, index) => ranking.recordGroupMessage(message({
            remoteJid: group,
            participant: memberA,
            message: index % 4 === 0
                ? { conversation: ".menu" }
                : { extendedTextMessage: { text: "do not persist this body " + index } }
        })))
    );

    assert.equal(results.filter(Boolean).length, 40);
    const result = await ranking.getGroupRanking(group);
    assert.equal(result.totalMessages, 40);
    assert.equal(result.members[0].messages, 40);
    assert.equal(result.members[0].commands, 10);
    assert.deepEqual(result.messageTypes, { text: 40 });
});

test("stores no message content and persists counters across worker restart", async () => {
    const group = "120363000000000004@g.us";
    const secret = "body that must never be stored";
    await ranking.recordGroupMessage(message({
        remoteJid: group,
        message: { extendedTextMessage: { text: secret } }
    }));
    await ranking.flushGroupRankings();

    const before = await ranking.getGroupRanking(group);
    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });
    const afterRestart = await ranking.getGroupRanking(group);
    assert.deepEqual(afterRestart, before);

    const database = new DatabaseSync(databasePath);
    try {
        const tableNames = database.prepare(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).all().map(row => row.name);
        assert.ok(tableNames.includes("group_ranking_members"));
        const columns = database.prepare(
            "PRAGMA table_info(group_ranking_members)"
        ).all().map(row => row.name);
        assert.equal(columns.includes("message_text"), false);
        const dump = database.prepare(
            "SELECT name, sql FROM sqlite_master WHERE type='table'"
        ).all().map(row => row.name + " " + row.sql).join(" ");
        assert.equal(dump.includes(secret), false);
    } finally {
        database.close();
    }
});

test("keeps ranking isolated by group and limits result size to thirty", async () => {
    const group = "120363000000000005@g.us";
    for (let index = 0; index < 32; index++) {
        await ranking.recordGroupMessage(message({
            remoteJid: group,
            participant: `55990000${String(index).padStart(4, "0")}@s.whatsapp.net`,
            pushName: "Member " + index
        }));
    }
    const result = await ranking.getGroupRanking(group, 100);
    assert.equal(result.members.length, 30);
    assert.equal((await ranking.getGroupRanking("120363000000000006@g.us")).totalMessages, 0);
});

test("malformed ranking JSON aborts the import without writing import rows", async () => {
    const invalidDirectory = path.join(directory, "invalid");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidPath = path.join(invalidDirectory, "rankings.json");
    const invalidDatabase = path.join(invalidDirectory, "chiru.sqlite");
    await fs.writeFile(invalidPath, "{ broken", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabase;
    process.env.GROUP_RANKINGS_FILE = invalidPath;
    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDatabase }),
            /JSON legado do ranking inválido/
        );
        const database = new DatabaseSync(invalidDatabase);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_rankings"
            ).get().count, 0);
        } finally {
            database.close();
        }
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.GROUP_RANKINGS_FILE = legacyPath;
        await client.openDatabase({ path: databasePath });
    }
});
