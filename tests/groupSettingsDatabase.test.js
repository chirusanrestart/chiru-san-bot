import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-group-settings-"));
const databasePath = path.join(directory, "chiru.sqlite");
const groupA = "120363000000000001@g.us";
const groupB = "120363000000000002@g.us";
const stateFile = path.join(directory, "group-state.json");
const welcomeFile = path.join(directory, "welcome.json");
const stickerFile = path.join(directory, "autosticker.json");
const menuFile = path.join(directory, "menu.json");

await Promise.all([
    fs.writeFile(stateFile, JSON.stringify({ version: 1, groups: { [groupA]: false } })),
    fs.writeFile(welcomeFile, JSON.stringify({ groups: { [groupA]: true, [groupB]: false } })),
    fs.writeFile(stickerFile, JSON.stringify({ enabledGroups: [groupB] })),
    fs.writeFile(menuFile, JSON.stringify({ groups: { [groupA]: "menu rosa" } }))
]);

process.env.CHIRU_DB_PATH = databasePath;
process.env.GROUP_STATE_FILE = stateFile;
process.env.WELCOME_SETTINGS_FILE = welcomeFile;
process.env.AUTOSTICKER_SETTINGS_FILE = stickerFile;
process.env.MENU_SETTINGS_FILE = menuFile;

const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const groupState = await import("../src/services/groupState.js");
const welcome = await import("../src/services/groupWelcome.js");
const autoSticker = await import("../src/services/autoSticker.js");
const menu = await import("../src/services/menuSettings.js");

after(async () => {
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports the existing group, welcome, auto-sticker and menu settings", async () => {
    assert.equal(await groupState.isGroupEnabled(groupA), false);
    assert.equal(await groupState.isGroupEnabled(groupB), true);
    assert.equal(await welcome.isWelcomeEnabled(groupA), true);
    assert.equal(await welcome.isWelcomeEnabled(groupB), false);
    assert.equal(await autoSticker.isEnabled(groupB), true);
    assert.equal(await autoSticker.isEnabled(groupA), false);
    assert.equal(await menu.getMenuName(groupA), "menu rosa");

    const imports = await client.requestDatabase("database.legacy.imports.list");
    for (const source of [stateFile, welcomeFile, stickerFile, menuFile]) {
        assert.equal(imports.filter(row => row.source === source).length, 1);
        assert.ok(await fs.readFile(source, "utf8"));
    }
});

test("group settings update independently and survive a worker restart", async () => {
    await Promise.all([
        groupState.setGroupEnabled(groupA, true),
        welcome.setWelcomeEnabled(groupA, false),
        autoSticker.enable(groupA),
        menu.setMenuName(groupB, "menu noturno")
    ]);

    assert.equal(await groupState.isGroupEnabled(groupA), true);
    assert.equal(await welcome.isWelcomeEnabled(groupA), false);
    assert.equal(await autoSticker.isEnabled(groupA), true);
    assert.equal(await menu.getMenuName(groupB), "menu noturno");

    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });

    assert.equal(await groupState.isGroupEnabled(groupA), true);
    assert.equal(await welcome.isWelcomeEnabled(groupA), false);
    assert.equal(await autoSticker.isEnabled(groupA), true);
    assert.equal(await menu.getMenuName(groupB), "menu noturno");
});

test("metadata cache persists JSON values until their TTL expires", async () => {
    const now = 1_900_000_000_000;
    const value = { id: groupA, subject: "Grupo de teste", participants: [] };
    assert.equal(await client.requestDatabase("groupMetadataCache.set", {
        key: groupA,
        value: JSON.stringify(value),
        expiresAt: now + 5000,
        now
    }), true);
    assert.deepEqual(await client.requestDatabase("groupMetadataCache.get", {
        key: groupA,
        now: now + 4999
    }), value);
    assert.equal(await client.requestDatabase("groupMetadataCache.get", {
        key: groupA,
        now: now + 5000
    }), null);
    assert.equal(await client.requestDatabase("groupMetadataCache.deleteExpired", {
        now: now + 5000
    }), 1);
});

test("malformed group state JSON aborts import and leaves the source recoverable", async () => {
    const invalidDirectory = path.join(directory, "invalid");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabase = path.join(invalidDirectory, "chiru.sqlite");
    const invalidStateFile = path.join(invalidDirectory, "group-state.json");
    await fs.writeFile(invalidStateFile, "{ invalid JSON", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabase;
    process.env.GROUP_STATE_FILE = invalidStateFile;
    process.env.WELCOME_SETTINGS_FILE = path.join(invalidDirectory, "missing-welcome.json");
    process.env.AUTOSTICKER_SETTINGS_FILE = path.join(invalidDirectory, "missing-auto.json");
    process.env.MENU_SETTINGS_FILE = path.join(invalidDirectory, "missing-menu.json");
    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDatabase }),
            /JSON legado de estado dos grupos inválido/
        );
        const database = new DatabaseSync(invalidDatabase);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_settings"
            ).get().count, 0);
        } finally {
            database.close();
        }
        assert.equal(await fs.readFile(invalidStateFile, "utf8"), "{ invalid JSON");
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.GROUP_STATE_FILE = stateFile;
        process.env.WELCOME_SETTINGS_FILE = welcomeFile;
        process.env.AUTOSTICKER_SETTINGS_FILE = stickerFile;
        process.env.MENU_SETTINGS_FILE = menuFile;
        await client.openDatabase({ path: databasePath });
    }
});
