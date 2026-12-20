import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let client;
let importError;
try {
    client = await import("../src/database/client.js");
} catch (error) {
    importError = error;
}

let activeDatabase = false;
let temporaryDirectories = [];

function getClient() {
    assert.equal(
        importError,
        undefined,
        "src/database/client.js must exist and export the asynchronous SQLite client"
    );
    assert.equal(typeof client.openDatabase, "function");
    assert.equal(typeof client.requestDatabase, "function");
    assert.equal(typeof client.closeDatabase, "function");
    return client;
}

async function temporaryDatabasePath() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-database-worker-"));
    temporaryDirectories.push(directory);
    return path.join(directory, "chiru.sqlite");
}

afterEach(async () => {
    if (activeDatabase && client?.closeDatabase) {
        await client.closeDatabase();
        activeDatabase = false;
    }

    await Promise.all(
        temporaryDirectories.map(directory =>
            fs.rm(directory, { recursive: true, force: true })
        )
    );
    temporaryDirectories = [];
});

test("opens a worker-owned SQLite database and answers a ping", async () => {
    const api = getClient();
    await api.openDatabase({ path: await temporaryDatabasePath() });
    activeDatabase = true;

    const result = await api.requestDatabase("database.ping", { nonce: "first-open" });

    assert.deepEqual(result, {
        ok: true,
        nonce: "first-open",
        sequence: 1
    });
});

test("matches concurrent responses to their request IDs and processes them in order", async () => {
    const api = getClient();
    await api.openDatabase({ path: await temporaryDatabasePath() });
    activeDatabase = true;

    const nonces = Array.from({ length: 40 }, (_, index) => `request-${index}`);
    const results = await Promise.all(
        nonces.map(nonce => api.requestDatabase("database.ping", { nonce }))
    );

    assert.deepEqual(results.map(result => result.nonce), nonces);
    assert.deepEqual(
        results.map(result => result.sequence),
        Array.from({ length: 40 }, (_, index) => index + 1)
    );
});

test("rejects unknown database operations instead of accepting arbitrary SQL", async () => {
    const api = getClient();
    await api.openDatabase({ path: await temporaryDatabasePath() });
    activeDatabase = true;

    await assert.rejects(
        api.requestDatabase("database.executeRawSql", { sql: "SELECT 1" }),
        /unknown database operation|operação de banco desconhecida/i
    );
});

test("rejects startup when the configured database path is a directory", async () => {
    const api = getClient();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-database-invalid-"));
    temporaryDirectories.push(directory);

    await assert.rejects(
        api.openDatabase({ path: directory }),
        /sqlite|database|unable to open|cannot open|não foi possível/i
    );
});

test("drains requests on close and can reopen the same database file", async () => {
    const api = getClient();
    const databasePath = await temporaryDatabasePath();
    await api.openDatabase({ path: databasePath });
    activeDatabase = true;

    const migrationSnapshot = await api.requestDatabase("database.migrations.list");
    assert.deepEqual(
        migrationSnapshot.map(row => ({ version: row.version, name: row.name })),
        [
            { version: 1, name: "core" },
            { version: 2, name: "gacha" },
            { version: 3, name: "multirpg" },
            { version: 4, name: "relationships" },
            { version: 5, name: "group-ranking" },
            { version: 6, name: "command-limits" },
            { version: 7, name: "group-settings-cache" },
            { version: 8, name: "ai-preferences-short-memory" },
            { version: 9, name: "character-long-term-memory-and-leases" }
        ]
    );

    const pending = Array.from({ length: 12 }, (_, index) =>
        api.requestDatabase("database.ping", { nonce: `before-close-${index}` })
    );
    const closing = api.closeDatabase();
    const results = await Promise.all(pending);
    assert.equal(results.length, 12);

    await closing;
    activeDatabase = false;

    await api.openDatabase({ path: databasePath });
    activeDatabase = true;
    const afterReopen = await api.requestDatabase("database.ping", { nonce: "after-reopen" });
    const migrationsAfterReopen = await api.requestDatabase("database.migrations.list");
    assert.deepEqual(migrationsAfterReopen, migrationSnapshot);

    assert.deepEqual(afterReopen, {
        ok: true,
        nonce: "after-reopen",
        sequence: 1
    });
});
