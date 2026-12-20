import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-group-ranking-"));
const databasePath = path.join(temporaryDirectory, "chiru.sqlite");
process.env.CHIRU_DB_PATH = databasePath;
process.env.GROUP_RANKINGS_FILE = path.join(temporaryDirectory, "no-legacy-rankings.json");

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const ranking = await import("../src/services/groupRanking.js");

const groupJid = "120363000000000001@g.us";
const memberJid = "559911223344@s.whatsapp.net";
const otherMemberJid = "559922334455@s.whatsapp.net";

function message({
    remoteJid = groupJid,
    participant = memberJid,
    fromMe = false,
    pushName = "Mel",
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
    await closeDatabase();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
    delete process.env.CHIRU_DB_PATH;
    delete process.env.GROUP_RANKINGS_FILE;
});

test("counts each group participant and classifies wrapped messages", async () => {
    assert.equal(await ranking.recordGroupMessage(message({
        message: { conversation: ".menu" }
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        message: {
            ephemeralMessage: {
                message: { imageMessage: { caption: "uma foto" } }
            }
        },
        pushName: "Melissa",
        timestamp: 1735689660
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        participant: otherMemberJid,
        pushName: "Outro membro",
        message: { audioMessage: { ptt: true } }
    })), true);

    const result = await ranking.getGroupRanking(groupJid);
    assert.equal(result.totalMessages, 3);
    assert.equal(result.membersTracked, 2);

    const mel = result.members.find(member => member.id === memberJid);
    assert.equal(mel.name, "Melissa");
    assert.equal(mel.messages, 2);
    assert.equal(mel.commands, 1);
    assert.deepEqual(mel.messageTypes, { text: 1, image: 1 });
    assert.equal(typeof mel.firstMessageAt, "string");
    assert.equal(typeof mel.lastMessageAt, "string");
});

test("counts bot messages separately and ignores private or unidentified member messages", async () => {
    const isolatedGroup = "120363000000000099@g.us";
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: "559900000000@s.whatsapp.net"
    })), false);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: isolatedGroup,
        participant: null,
        fromMe: true,
        pushName: "Conta compartilhada",
        message: { conversation: "resposta do bot" }
    })), true);
    assert.equal(await ranking.recordGroupMessage(message({
        remoteJid: isolatedGroup,
        participant: null
    })), false);

    const result = await ranking.getGroupRanking(isolatedGroup);
    assert.equal(result.totalMessages, 1);
    assert.equal(result.membersTracked, 1);
    assert.equal(result.members[0].id, "chiru-san-bot@bot");
    assert.equal(result.members[0].name, "Chiru-san Bot");
    assert.equal(result.members[0].isBot, true);
    assert.equal(result.members[0].messages, 1);
});

test("keeps message totals isolated between groups", async () => {
    const groupOne = "120363000000000066@g.us";
    const groupTwo = "120363000000000067@g.us";
    await ranking.recordGroupMessage(message({ remoteJid: groupOne }));
    await ranking.recordGroupMessage(message({ remoteJid: groupOne }));
    await ranking.recordGroupMessage(message({ remoteJid: groupTwo }));
    assert.equal((await ranking.getGroupRanking(groupOne)).totalMessages, 2);
    assert.equal((await ranking.getGroupRanking(groupTwo)).totalMessages, 1);
    assert.equal((await ranking.getGroupRanking(groupTwo)).members[0].messages, 1);
});

test("returns ten members by default and never more than thirty", async () => {
    const isolatedGroup = "120363000000000077@g.us";
    for (let index = 0; index < 32; index++) {
        await ranking.recordGroupMessage(message({
            remoteJid: isolatedGroup,
            participant: "55990000" + String(index).padStart(4, "0") + "@s.whatsapp.net",
            pushName: "Pessoa " + index,
            message: { conversation: "mensagem " + index }
        }));
    }

    assert.equal((await ranking.getGroupRanking(isolatedGroup)).members.length, 10);
    assert.equal((await ranking.getGroupRanking(isolatedGroup, 30)).members.length, 30);
    assert.equal((await ranking.getGroupRanking(isolatedGroup, 100)).members.length, 30);
});

test("keeps all ranking tables free of message-body columns", async () => {
    const database = new DatabaseSync(databasePath);
    try {
        const columns = database.prepare("PRAGMA table_info(group_ranking_members)")
            .all().map(row => row.name);
        assert.equal(columns.includes("message_text"), false);
        const result = database.prepare(
            "SELECT COUNT(*) AS count FROM group_ranking_members"
        ).get();
        assert.ok(result.count > 0);
    } finally {
        database.close();
    }
});
