import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-command-limiter-"));
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHIRU_DB_PATH = databasePath;
process.env.COMMAND_LIMITS_FILE = path.join(directory, "no-legacy-command-limits.json");

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const limiter = await import("../src/services/commandLimiter.js");

after(async () => {
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("commands default to enabled, including in private chats", async () => {
    assert.equal(await limiter.isCommandEnabled("120363000000000001@g.us", "play"), true);
    assert.equal(await limiter.isCommandEnabled("559911223344@s.whatsapp.net", "play"), true);
});

test("settings persist independently for each group", async () => {
    const firstGroup = "120363000000000001@g.us";
    const secondGroup = "120363000000000002@g.us";

    await limiter.setCommandEnabled(firstGroup, "play", false);
    await limiter.setCommandEnabled(secondGroup, "play", true);
    await limiter.setCommandEnabled(secondGroup, "sticker", false);

    assert.equal(await limiter.isCommandEnabled(firstGroup, "play"), false);
    assert.equal(await limiter.isCommandEnabled(firstGroup, "sticker"), true);
    assert.equal(await limiter.isCommandEnabled(secondGroup, "play"), true);
    assert.equal(await limiter.isCommandEnabled(secondGroup, "sticker"), false);
    assert.deepEqual(await limiter.getGroupCommandLimits(secondGroup), {
        play: true,
        sticker: false
    });

    await closeDatabase();
    await openDatabase({ path: databasePath });
    assert.equal(await limiter.isCommandEnabled(firstGroup, "play"), false);
    assert.equal(await limiter.isCommandEnabled(secondGroup, "sticker"), false);
});

test("concurrent setting writes do not lose command keys", async () => {
    const group = "120363000000000003@g.us";
    const commands = ["play", "sticker", "menu", "rank", "gacha", "download"];
    await Promise.all(commands.map((name, index) =>
        limiter.setCommandEnabled(group, name, index % 2 === 0)
    ));

    assert.deepEqual(await limiter.getGroupCommandLimits(group), {
        download: false,
        gacha: true,
        menu: true,
        play: true,
        rank: false,
        sticker: false
    });
});

test("rejects values that are not group JIDs", async () => {
    await assert.rejects(
        limiter.setCommandEnabled("559911223344@s.whatsapp.net", "play", false),
        /JID de grupo/
    );
    assert.deepEqual(await limiter.getGroupCommandLimits("private@s.whatsapp.net"), {});
});
