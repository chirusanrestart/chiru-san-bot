import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-temporary-"));
process.env.GROUP_TEMPORARY_FILE = path.join(directory, "temporary.json");

const {
    initializeGroupTemporary,
    recordGroupParticipantUpdate,
    getGroupTemporary,
    flushGroupTemporary
} = await import("../src/services/groupTemporary.js");

const groupJid = "120363000000000001@g.us";
const first = "559911111111@s.whatsapp.net";
const second = "559922222222@s.whatsapp.net";
const base = 1_800_000_000_000;

test("starts counters for current participants and calculates elapsed time", async () => {
    const sock = {
        groupFetchAllParticipating: async () => ({
            [groupJid]: {
                participants: [{ id: first, notify: "Pessoa 1" }, { id: second, notify: "Pessoa 2" }]
            }
        })
    };

    await initializeGroupTemporary(sock, base);
    const result = await getGroupTemporary(groupJid, base + 60_000);

    assert.equal(result.length, 2);
    assert.equal(result.find(member => member.id === first).durationMs, 60_000);
});

test("pauses on removal and resumes the previous duration on rejoin", async () => {
    await recordGroupParticipantUpdate({
        id: groupJid,
        action: "remove",
        participants: [first]
    }, base + 60_000);

    let result = await getGroupTemporary(groupJid, base + 120_000);
    assert.equal(result.some(member => member.id === first), false);

    await recordGroupParticipantUpdate({
        id: groupJid,
        action: "add",
        participants: [first]
    }, base + 120_000);

    result = await getGroupTemporary(groupJid, base + 180_000);
    assert.equal(result.find(member => member.id === first).durationMs, 120_000);
});

test("restores elapsed wall-clock time for members still present after restart", async () => {
    await flushGroupTemporary(base + 180_000);

    const restartedSocket = {
        groupFetchAllParticipating: async () => ({
            [groupJid]: {
                participants: [{ id: first, notify: "Pessoa 1" }, { id: second, notify: "Pessoa 2" }]
            }
        })
    };

    await initializeGroupTemporary(restartedSocket, base + 240_000);
    const result = await getGroupTemporary(groupJid, base + 300_000);

    assert.equal(result.find(member => member.id === first).durationMs, 240_000);
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
});
