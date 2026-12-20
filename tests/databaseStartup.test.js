import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
    closeDatabase,
    openDatabase,
    requestDatabase
} from "../src/database/client.js";

let startupModule;
let startupImportError;
try {
    startupModule = await import("../src/database/startup.js");
} catch (error) {
    startupImportError = error;
}

let temporaryDirectories = [];

function getStartupModule() {
    assert.equal(
        startupImportError,
        undefined,
        "src/database/startup.js must expose the application startup and shutdown helpers"
    );
    assert.equal(typeof startupModule.startWithDatabase, "function");
    assert.equal(typeof startupModule.createDatabaseShutdownHandler, "function");
    return startupModule;
}

async function temporaryDatabasePath() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-database-startup-"));
    temporaryDirectories.push(directory);
    return path.join(directory, "chiru.sqlite");
}

afterEach(async () => {
    await closeDatabase();
    await Promise.all(
        temporaryDirectories.map(directory =>
            fs.rm(directory, { recursive: true, force: true })
        )
    );
    temporaryDirectories = [];
});

test("runs the application startup callback only after SQLite is ready", async () => {
    const { startWithDatabase } = getStartupModule();
    let startupReached = false;

    const result = await startWithDatabase(async () => {
        startupReached = true;
        return requestDatabase("database.ping", { nonce: "startup-ready" });
    }, { path: await temporaryDatabasePath() });

    assert.equal(startupReached, true);
    assert.deepEqual(result, {
        ok: true,
        nonce: "startup-ready",
        sequence: 1
    });
});

test("does not continue application startup when SQLite cannot be opened", async () => {
    const { startWithDatabase } = getStartupModule();
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-database-startup-invalid-"));
    temporaryDirectories.push(directory);
    let startupReached = false;

    await assert.rejects(
        startWithDatabase(async () => {
            startupReached = true;
        }, { path: directory }),
        /sqlite|database|unable to open|cannot open|não foi possível/i
    );

    assert.equal(startupReached, false);
});

test("closes the database worker before reporting process shutdown", async () => {
    const { createDatabaseShutdownHandler } = getStartupModule();
    await openDatabase({ path: await temporaryDatabasePath() });
    const exitCodes = [];
    const shutdown = createDatabaseShutdownHandler({
        exit: code => exitCodes.push(code)
    });

    await shutdown("SIGTERM");

    assert.deepEqual(exitCodes, [143]);
    await assert.rejects(
        requestDatabase("database.ping", { nonce: "after-shutdown" }),
        /database is not open/i
    );
});

test("only the first shutdown signal initiates database closure", async () => {
    const { createDatabaseShutdownHandler } = getStartupModule();
    await openDatabase({ path: await temporaryDatabasePath() });
    const exitCodes = [];
    const shutdown = createDatabaseShutdownHandler({
        exit: code => exitCodes.push(code)
    });

    await Promise.all([shutdown("SIGINT"), shutdown("SIGTERM")]);

    assert.deepEqual(exitCodes, [130]);
    await assert.rejects(
        requestDatabase("database.ping", { nonce: "after-double-signal" }),
        /database is not open/i
    );
});

test("closes the database and exits with failure status after startup fails", async () => {
    const { createDatabaseShutdownHandler } = getStartupModule();
    await openDatabase({ path: await temporaryDatabasePath() });
    const exitCodes = [];
    const shutdown = createDatabaseShutdownHandler({
        exit: code => exitCodes.push(code)
    });

    await shutdown("STARTUP_FAILURE");

    assert.deepEqual(exitCodes, [1]);
    await assert.rejects(
        requestDatabase("database.ping", { nonce: "after-startup-failure" }),
        /database is not open/i
    );
});
