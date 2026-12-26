import { chmodSync, mkdirSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
    deleteLegacyBaileysAuthRecords,
    getGachaDatabasePath,
    getGachaDatabaseStatus,
    readLegacyBaileysAuthRecords
} from "./gachaDatabase.js";

function resolveAuthDatabasePath() {
    const configured = process.env.AUTH_DB_FILE?.trim();
    return configured ? path.resolve(configured) : path.resolve("data/auth.sqlite");
}

const databasePath = resolveAuthDatabasePath();
let database = null;
let schemaReady = false;
let legacyMigrationDone = false;
let legacyMigrationWarningShown = false;

function warnLegacyMigration(error) {
    if (legacyMigrationWarningShown) return;
    legacyMigrationWarningShown = true;
    console.warn(
        "⚠️ As chaves antigas continuam no gacha.sqlite como cópia de segurança; a migração será tentada novamente.",
        error?.message || error || ""
    );
}

function assertSeparateDatabasePaths() {
    const gachaPath = getGachaDatabasePath();
    if (gachaPath !== ":memory:" && path.resolve(gachaPath) === databasePath) {
        throw new Error("AUTH_DB_FILE precisa apontar para um arquivo diferente de GACHA_DB_FILE.");
    }
}

function createSchema(target) {
    target.exec(
        "CREATE TABLE IF NOT EXISTS baileys_auth_records (" +
        "session_id TEXT NOT NULL, key_type TEXT NOT NULL, key_id TEXT NOT NULL, " +
        "value_blob BLOB NOT NULL, updated_at INTEGER NOT NULL, " +
        "PRIMARY KEY (session_id, key_type, key_id)) WITHOUT ROWID;"
    );
    schemaReady = true;
}

function migrateLegacyAuthRecords(target) {
    if (legacyMigrationDone) return;

    const sourceStatus = getGachaDatabaseStatus();
    if (!sourceStatus.persistent || sourceStatus.path === ":memory:") {
        legacyMigrationDone = true;
        return;
    }
    const legacyPath = path.resolve(sourceStatus.path);
    if (legacyPath === databasePath) {
        throw new Error("O banco de autenticação não pode ser o mesmo arquivo do gacha.");
    }

    const records = readLegacyBaileysAuthRecords();
    if (records.length === 0) {
        legacyMigrationDone = true;
        return;
    }

    const insert = target.prepare(
        "INSERT OR IGNORE INTO baileys_auth_records " +
        "(session_id, key_type, key_id, value_blob, updated_at) VALUES (?, ?, ?, ?, ?)"
    );

    target.exec("BEGIN IMMEDIATE;");
    try {
        for (const record of records) {
            insert.run(
                record.sessionId,
                record.type,
                record.id,
                record.valueBlob,
                record.updatedAt
            );
        }
        target.exec("COMMIT;");
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        legacyMigrationDone = false;
        throw error;
    }

    // Delete the old rows only after every record has been committed to auth.sqlite.
    if (sourceStatus.writable) {
        try {
            deleteLegacyBaileysAuthRecords();
        } catch (error) {
            warnLegacyMigration(error);
        }
    } else {
        warnLegacyMigration(new Error("gacha.sqlite está somente para leitura."));
    }
    legacyMigrationDone = true;
}

function openDatabase() {
    if (database) return database;
    assertSeparateDatabasePaths();

    let target;
    try {
        mkdirSync(path.dirname(databasePath), { recursive: true });
        target = new DatabaseSync(databasePath);
        target.exec("PRAGMA busy_timeout = 5000;");
        const mode = target.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
        if (String(mode).toLowerCase() !== "wal") {
            throw new Error("SQLite não ativou WAL para auth.sqlite.");
        }
        target.exec("PRAGMA synchronous = FULL;");
        createSchema(target);
        try { chmodSync(databasePath, 0o600); } catch {}
        database = target;
        migrateLegacyAuthRecords(target);
        return database;
    } catch (error) {
        try { target?.close(); } catch {}
        database = null;
        throw error;
    }
}

export function readBaileysAuthRecords(sessionId, keyType, ids) {
    if (!Array.isArray(ids) || ids.length === 0) return {};
    const uniqueIds = [...new Set(ids.filter(id => typeof id === "string"))];
    if (uniqueIds.length === 0) return {};

    const placeholders = uniqueIds.map(() => "?").join(", ");
    const rows = openDatabase().prepare(
        "SELECT key_id, value_blob FROM baileys_auth_records " +
        "WHERE session_id = ? AND key_type = ? AND key_id IN (" + placeholders + ")"
    ).all(sessionId, keyType, ...uniqueIds);

    const records = {};
    for (const row of rows) {
        records[row.key_id] = deserialize(Buffer.from(row.value_blob));
    }
    return records;
}

export function readBaileysAuthRecord(sessionId, keyType, keyId) {
    return readBaileysAuthRecords(sessionId, keyType, [keyId])[keyId];
}

export function writeBaileysAuthRecords(sessionId, changes) {
    if (!Array.isArray(changes)) throw new TypeError("As alterações de autenticação precisam ser uma lista.");
    if (changes.length === 0) return true;

    const target = openDatabase();
    const upsert = target.prepare(
        "INSERT INTO baileys_auth_records (session_id, key_type, key_id, value_blob, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id, key_type, key_id) DO UPDATE SET " +
        "value_blob = excluded.value_blob, updated_at = excluded.updated_at"
    );
    const remove = target.prepare(
        "DELETE FROM baileys_auth_records WHERE session_id = ? AND key_type = ? AND key_id = ?"
    );

    target.exec("BEGIN IMMEDIATE;");
    try {
        const now = Date.now();
        for (const change of changes) {
            if (!change || typeof change.type !== "string" || typeof change.id !== "string") {
                throw new TypeError("Registro de autenticação Baileys inválido.");
            }
            if (change.value === null || change.value === undefined) {
                remove.run(sessionId, change.type, change.id);
            } else {
                upsert.run(sessionId, change.type, change.id, serialize(change.value), now);
            }
        }
        target.exec("COMMIT;");
        return true;
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        throw error;
    }
}

export function clearBaileysAuthKeys(sessionId) {
    const target = openDatabase();
    target.exec("BEGIN IMMEDIATE;");
    try {
        target.prepare(
            "DELETE FROM baileys_auth_records WHERE session_id = ? AND key_type <> 'creds'"
        ).run(sessionId);
        target.exec("COMMIT;");
        return true;
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        throw error;
    }
}

// Explicit full logout reset. Unlike Baileys' keys.clear(), this also removes creds.
export function clearBaileysAuthSession(sessionId) {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
        throw new TypeError("Identificador da sessão Baileys inválido.");
    }
    const target = openDatabase();
    target.exec("BEGIN IMMEDIATE;");
    try {
        const result = target.prepare(
            "DELETE FROM baileys_auth_records WHERE session_id = ?"
        ).run(sessionId);
        target.exec("COMMIT;");
        return Number(result.changes || 0);
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        throw error;
    }
}

export function getAuthDatabaseStatus() {
    openDatabase();
    return {
        path: databasePath,
        persistent: true,
        writable: true,
        schemaReady,
        legacyMigrationDone
    };
}

export function checkpointAuthDatabase() {
    if (!database) return;
    try {
        database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    } catch (error) {
        console.warn("⚠️ Não foi possível concluir o checkpoint de auth.sqlite.", error?.message || error);
    }
}
