import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-command-limits-db-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "command-limits.json");
const groupA = "120363000000000001@g.us";
const groupB = "120363000000000002@g.us";

await fs.writeFile(legacyPath, JSON.stringify({
    [groupA]: { play: false, sticker: true },
    [groupB]: { download: false }
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.COMMAND_LIMITS_FILE = legacyPath;
const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const limiter = await import("../src/services/commandLimiter.js");

after(async () => {
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports group command settings and keeps the source JSON intact", async () => {
    assert.equal(await limiter.isCommandEnabled(groupA, "play"), false);
    assert.equal(await limiter.isCommandEnabled(groupA, "sticker"), true);
    assert.equal(await limiter.isCommandEnabled(groupB, "download"), false);
    assert.equal(await limiter.isCommandEnabled(groupB, "play"), true);

    const imports = await client.requestDatabase("database.legacy.imports.list");
    assert.equal(imports.filter(row => row.source === legacyPath).length, 1);
    assert.ok(await fs.readFile(legacyPath, "utf8"));
});

test("command settings are normalized, group-specific and durable after restart", async () => {
    await Promise.all([
        limiter.setCommandEnabled(groupA, ".PLAY", false),
        limiter.setCommandEnabled(groupB, "sticker", false)
    ]);

    assert.equal(await limiter.isCommandEnabled(groupA, "play"), false);
    assert.equal(await limiter.isCommandEnabled(groupA, "sticker"), true);
    assert.equal(await limiter.isCommandEnabled(groupB, "play"), true);
    assert.equal(await limiter.isCommandEnabled(groupB, "sticker"), false);
    assert.deepEqual(await limiter.getGroupCommandLimits(groupB), {
        download: false,
        sticker: false
    });

    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });

    assert.equal(await limiter.isCommandEnabled(groupA, "play"), false);
    assert.equal(await limiter.isCommandEnabled(groupB, "sticker"), false);
});

test("malformed command limits abort import without marking the source", async () => {
    const invalidDirectory = path.join(directory, "invalid");
    await fs.mkdir(invalidDirectory, { recursive: true });
    const invalidDatabase = path.join(invalidDirectory, "chiru.sqlite");
    const invalidSource = path.join(invalidDirectory, "command-limits.json");
    await fs.writeFile(invalidSource, "{ invalid JSON", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDatabase;
    process.env.COMMAND_LIMITS_FILE = invalidSource;
    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDatabase }),
            /JSON legado de limites de comandos inválido/
        );
        const database = new DatabaseSync(invalidDatabase);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_command_settings"
            ).get().count, 0);
        } finally {
            database.close();
        }
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.COMMAND_LIMITS_FILE = legacyPath;
        await client.openDatabase({ path: databasePath });
    }
});
