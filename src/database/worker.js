import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { createOperationRegistry, executeDatabaseOperation } from "./operations/index.js";
import { applyMigrations } from "./migrations/index.js";
import { runLegacyImports } from "./importers/index.js";

function serializeError(error) {
    return {
        name: error?.name || "Error",
        message: error?.message || String(error),
        code: error?.code,
        stack: error?.stack
    };
}

let database;
try {
    if (workerData.path !== ":memory:") {
        mkdirSync(dirname(workerData.path), { recursive: true });
    }

    database = new DatabaseSync(workerData.path);
    database.exec(`PRAGMA journal_mode=WAL;`);
    database.exec(`PRAGMA foreign_keys=ON;`);
    database.exec(`PRAGMA busy_timeout=${workerData.busyTimeoutMs};`);
    database.exec(`PRAGMA synchronous=FULL;`);

    applyMigrations(database);
    runLegacyImports(database);

    const foreignKeys = database.prepare("PRAGMA foreign_keys").get();
    if (Number(foreignKeys?.foreign_keys) !== 1) {
        throw new Error("SQLite foreign key enforcement could not be enabled.");
    }
} catch (error) {
    try {
        database?.close();
    } catch (closeError) {
        error.closeError = closeError;
    }
    database = null;
    parentPort.postMessage({ type: "fatal", error: serializeError(error) });
    parentPort.close();
}

if (database) {
    const registry = createOperationRegistry();
    let messageQueue = Promise.resolve();

    parentPort.postMessage({ type: "ready" });

    parentPort.on("message", message => {
        messageQueue = messageQueue.then(async () => {
            if (message?.type === "close") {
                database.close();
                parentPort.postMessage({ type: "closed" });
                parentPort.close();
                return;
            }

            if (message?.type !== "request") return;

            try {
                const result = await executeDatabaseOperation(
                    database,
                    message.operation,
                    message.payload,
                    registry
                );
                parentPort.postMessage({
                    type: "response",
                    id: message.id,
                    ok: true,
                    result
                });
            } catch (error) {
                parentPort.postMessage({
                    type: "response",
                    id: message.id,
                    ok: false,
                    error: serializeError(error)
                });
            }
        });
    });
}
