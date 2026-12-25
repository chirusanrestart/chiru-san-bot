import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "chiru-command-limiter-")
);

const limitsFile = path.join(temporaryDirectory, "command-limits.json");
process.env.COMMAND_LIMITS_FILE = limitsFile;
const databasePath = path.join(temporaryDirectory, "chiru.sqlite");
process.env.GACHA_DB_FILE = databasePath;

const {
    getGroupCommandLimits,
    isCommandEnabled,
    setCommandEnabled
} = await import("../src/services/commandLimiter.js");

const groupA = "120363000000000001@g.us";
const groupB = "120363000000000002@g.us";

test("commands default to enabled, including in private chats", async () => {
    assert.equal(await isCommandEnabled(groupA, "play"), true);
    assert.equal(await isCommandEnabled("559999999999@s.whatsapp.net", "play"), true);
});

test("settings persist independently for each group and serialize concurrent writes", async () => {
    await Promise.all([
        setCommandEnabled(groupA, ".PLAY", false),
        setCommandEnabled(groupB, "sticker", false)
    ]);

    assert.equal(await isCommandEnabled(groupA, "play"), false);
    assert.equal(await isCommandEnabled(groupA, "sticker"), true);
    assert.equal(await isCommandEnabled(groupB, "play"), true);
    assert.equal(await isCommandEnabled(groupB, "sticker"), false);

    const database = new DatabaseSync(databasePath);
    try {
        const savedA = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("command-limits", groupA);
        const savedB = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("command-limits", groupB);
        assert.deepEqual(JSON.parse(savedA.data_json), { play: false });
        assert.deepEqual(JSON.parse(savedB.data_json), { sticker: false });
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }

    await setCommandEnabled(groupA, "play", true);
    assert.equal(await isCommandEnabled(groupA, "play"), true);

    const updated = await getGroupCommandLimits(groupA);
    assert.deepEqual(updated, { play: true });
});

test("rejects values that are not group JIDs", async () => {
    await assert.rejects(
        setCommandEnabled("559999999999@s.whatsapp.net", "play", false),
        /identificador.*grupo/i
    );
});

test("sees command-limit changes made through another SQLite connection", async () => {
    const groupC = "120363000000000003@g.us";
    await setCommandEnabled(groupC, "external", true);
    assert.equal(await isCommandEnabled(groupC, "external"), true);

    const database = new DatabaseSync(databasePath);
    try {
        database.prepare(
            "UPDATE gacha_records SET data_json = ? WHERE namespace = ? AND record_key = ?"
        ).run(JSON.stringify({ external: false }), "command-limits", groupC);
    } finally {
        database.close();
    }

    assert.equal(await isCommandEnabled(groupC, "external"), false);
});

test.after(async () => {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
