import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

function resolveDatabasePath() {
    const configured = process.env.GACHA_DB_FILE?.trim();
    if (configured) return configured === ":memory:" ? configured : path.resolve(configured);
    const legacyPath = process.env.GACHA_DATA_FILE?.trim()
        || process.env.MULTIGACHA_DATA_FILE?.trim();
    if (legacyPath) return path.resolve(legacyPath).replace(/\.json$/i, ".sqlite");
    return path.resolve("data/gacha.sqlite");
}

const databasePath = resolveDatabasePath();
let database = null;
let databaseWritable = true;
let databasePersistent = false;
let schemaReady = false;
let persistenceWarningShown = false;

function warnPersistence(message, error) {
    if (persistenceWarningShown) return;
    persistenceWarningShown = true;
    console.warn(message, error?.message || error || "");
}

function isStorageUnavailable(error) {
    const code = String(error?.code || "");
    const message = String(error?.message || "");
    return ["EACCES", "EPERM", "EROFS", "ENOSPC"].includes(code)
        || /SQLITE_(FULL|READONLY|CANTOPEN|IOERR|PERM)/i.test(message);
}

function createSchema(target) {
    target.exec(
        "CREATE TABLE IF NOT EXISTS gacha_records (" +
        "namespace TEXT NOT NULL, record_key TEXT NOT NULL, data_json TEXT NOT NULL, " +
        "PRIMARY KEY (namespace, record_key)) WITHOUT ROWID;" +
        "CREATE TABLE IF NOT EXISTS gacha_metadata (" +
        "meta_key TEXT PRIMARY KEY, meta_value TEXT NOT NULL) WITHOUT ROWID;" +
        "CREATE TABLE IF NOT EXISTS baileys_auth_records (" +
        "session_id TEXT NOT NULL, key_type TEXT NOT NULL, key_id TEXT NOT NULL, " +
        "value_blob BLOB NOT NULL, updated_at INTEGER NOT NULL, " +
        "PRIMARY KEY (session_id, key_type, key_id)) WITHOUT ROWID;"
    );
    schemaReady = true;
}

function openDatabase() {
    if (database) return database;
    try {
        if (databasePath !== ":memory:") mkdirSync(path.dirname(databasePath), { recursive: true });
        database = new DatabaseSync(databasePath);
        databasePersistent = databasePath !== ":memory:";
        if (databasePersistent) {
            try { chmodSync(databasePath, 0o600); } catch {}
        }
        database.exec("PRAGMA busy_timeout = 5000;");
        if (databasePersistent) {
            const mode = database.prepare("PRAGMA journal_mode = WAL").get()?.journal_mode;
            if (String(mode).toLowerCase() !== "wal") {
                throw new Error("SQLite não ativou WAL (modo retornado: " + (mode || "desconhecido") + ").");
            }
            database.exec("PRAGMA synchronous = FULL;");
        }
        createSchema(database);
        return database;
    } catch (error) {
        try { database?.close(); } catch {}
        database = null;
        if (databasePath !== ":memory:") {
            try {
                const readOnly = new DatabaseSync(databasePath, { readOnly: true });
                readOnly.exec("PRAGMA busy_timeout = 5000;");
                const hasRecords = readOnly.prepare(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gacha_records'"
                ).get();
                const hasMetadata = readOnly.prepare(
                    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'gacha_metadata'"
                ).get();
                if (hasRecords && hasMetadata) {
                    database = readOnly;
                    databasePersistent = true;
                    databaseWritable = false;
                    schemaReady = true;
                    warnPersistence("⚠️ Banco SQLite aberto somente para leitura; alterações não serão persistidas.");
                    return database;
                }
                readOnly.close();
            } catch {}
        }
        databasePersistent = false;
        databaseWritable = true;
        database = new DatabaseSync(":memory:");
        database.exec("PRAGMA busy_timeout = 5000;");
        createSchema(database);
        warnPersistence("⚠️ SQLite em disco indisponível; usando banco em memória neste processo.", error);
        return database;
    }
}

function getMetadata(target, key) {
    return target.prepare(
        "SELECT meta_value FROM gacha_metadata WHERE meta_key = ?"
    ).get(key)?.meta_value ?? null;
}

function writeChanges(target, changes, { ignoreExisting = false } = {}) {
    const insertSql = ignoreExisting
        ? "INSERT OR IGNORE INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?)"
        : "INSERT INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?) " +
          "ON CONFLICT(namespace, record_key) DO UPDATE SET data_json = excluded.data_json";
    const upsert = target.prepare(insertSql);
    const remove = target.prepare(
        "DELETE FROM gacha_records WHERE namespace = ? AND record_key = ?"
    );
    for (const change of changes) {
        if (!change || typeof change.namespace !== "string" || typeof change.key !== "string") {
            throw new TypeError("Registro SQLite inválido.");
        }
        if (change.value === undefined) {
            if (!ignoreExisting) remove.run(change.namespace, change.key);
            continue;
        }
        upsert.run(change.namespace, change.key, JSON.stringify(change.value));
    }
}

const readRecordStatements = new WeakMap();

export function readGachaRecord(namespace, key) {
    const target = openDatabase();
    let statement = readRecordStatements.get(target);
    if (!statement) {
        statement = target.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        );
        readRecordStatements.set(target, statement);
    }
    const row = statement.get(namespace, key);
    return row ? JSON.parse(row.data_json) : undefined;
}

export function readGachaRecords(namespace) {
    const rows = openDatabase().prepare(
        "SELECT record_key, data_json FROM gacha_records WHERE namespace = ?"
    ).all(namespace);
    const records = {};
    for (const row of rows) records[row.record_key] = JSON.parse(row.data_json);
    return records;
}

export function listGachaRecordNamespaces(prefix) {
    return openDatabase().prepare(
        "SELECT DISTINCT namespace FROM gacha_records WHERE namespace LIKE ? ORDER BY namespace"
    ).all(String(prefix) + "%").map(row => row.namespace);
}

// Callback síncrona dentro de BEGIN IMMEDIATE: read-modify-write e múltiplas chaves são atômicos.
export function transactGachaRecords(operation) {
    if (typeof operation !== "function") throw new TypeError("A transação SQLite precisa de uma função.");
    const target = openDatabase();
    if (!databaseWritable) {
        throw new Error("O banco SQLite está somente para leitura; não foi possível salvar a alteração.");
    }
    target.exec("BEGIN IMMEDIATE;");
    const selectOne = target.prepare(
        "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
    );
    const selectAll = target.prepare(
        "SELECT record_key, data_json FROM gacha_records WHERE namespace = ?"
    );
    const upsert = target.prepare(
        "INSERT INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?) " +
        "ON CONFLICT(namespace, record_key) DO UPDATE SET data_json = excluded.data_json"
    );
    const remove = target.prepare(
        "DELETE FROM gacha_records WHERE namespace = ? AND record_key = ?"
    );
    const clear = target.prepare("DELETE FROM gacha_records WHERE namespace = ?");
    const tx = {
        get(namespace, key) {
            const row = selectOne.get(namespace, key);
            return row ? JSON.parse(row.data_json) : undefined;
        },
        list(namespace) {
            const result = {};
            for (const row of selectAll.all(namespace)) result[row.record_key] = JSON.parse(row.data_json);
            return result;
        },
        set(namespace, key, value) {
            if (typeof namespace !== "string" || typeof key !== "string") {
                throw new TypeError("Namespace e chave SQLite precisam ser textos.");
            }
            if (value === undefined) remove.run(namespace, key);
            else upsert.run(namespace, key, JSON.stringify(value));
        },
        delete(namespace, key) {
            remove.run(namespace, key);
        },
        clear(namespace) {
            clear.run(namespace);
        }
    };
    try {
        const result = operation(tx);
        if (result && typeof result.then === "function") {
            throw new TypeError("A função de transação SQLite precisa ser síncrona.");
        }
        target.exec("COMMIT;");
        return result;
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ SQLite não conseguiu gravar; novas alterações não serão persistidas.", error);
        }
        throw error;
    }
}

export function importLegacyGachaRecordsOnce(marker, getRecords) {
    const target = openDatabase();
    if (getMetadata(target, marker) !== null) return [];
    const records = typeof getRecords === "function" ? getRecords() : getRecords;
    if (!Array.isArray(records)) throw new TypeError("A migração JSON precisa retornar uma lista de registros.");
    if (!databaseWritable) {
        warnPersistence("⚠️ Migração SQLite não gravada; os dados antigos foram mantidos.");
        return records;
    }
    target.exec("BEGIN IMMEDIATE;");
    try {
        writeChanges(target, records, { ignoreExisting: true });
        target.prepare(
            "INSERT INTO gacha_metadata (meta_key, meta_value) VALUES (?, ?)"
        ).run(marker, String(Date.now()));
        target.exec("COMMIT;");
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ Não foi possível concluir a migração no disco; os arquivos JSON foram mantidos.", error);
            return records;
        }
        throw error;
    }
    return records;
}

export function importLegacyGachaJsonOnce(marker, filePath, transform) {
    return importLegacyGachaRecordsOnce(marker, () => {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(path.resolve(filePath), "utf8"));
        } catch (error) {
            if (error?.code === "ENOENT") return [];
            throw error;
        }
        const records = typeof transform === "function" ? transform(parsed) : [];
        if (!Array.isArray(records)) throw new TypeError("A migração JSON precisa retornar uma lista de registros.");
        return records;
    });
}

export function persistGachaRecordChanges(changes) {
    if (!Array.isArray(changes) || changes.length === 0 || !databaseWritable) return false;
    const target = openDatabase();
    if (!databaseWritable) return false;
    target.exec("BEGIN IMMEDIATE;");
    try {
        writeChanges(target, changes);
        target.exec("COMMIT;");
        return true;
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ SQLite não conseguiu gravar; os dados continuarão na RAM até o processo encerrar.", error);
            return false;
        }
        throw error;
    }
}

// Baileys Signal state is stored as binary V8 records, not per-key JSON files.
// This keeps Buffer/Uint8Array values intact and batches each keys.set() in one commit.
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
    if (!databasePersistent || !databaseWritable) {
        throw new Error("O banco SQLite persistente não está gravável; estado de autenticação não foi salvo.");
    }

    const upsert = target.prepare(
        "INSERT INTO baileys_auth_records (session_id, key_type, key_id, value_blob, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(session_id, key_type, key_id) DO UPDATE SET " +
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
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ SQLite não conseguiu persistir as chaves do WhatsApp.", error);
        }
        throw error;
    }
}

export function clearBaileysAuthKeys(sessionId) {
    const target = openDatabase();
    if (!databasePersistent || !databaseWritable) {
        throw new Error("O banco SQLite persistente não está gravável; chaves do WhatsApp não foram apagadas.");
    }
    target.exec("BEGIN IMMEDIATE;");
    try {
        target.prepare(
            "DELETE FROM baileys_auth_records WHERE session_id = ? AND key_type <> 'creds'"
        ).run(sessionId);
        target.exec("COMMIT;");
        return true;
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ SQLite não conseguiu limpar as chaves do WhatsApp.", error);
        }
        throw error;
    }
}

// Explicit full logout reset. Unlike Baileys' keys.clear(), this also removes creds.
export function clearBaileysAuthSession(sessionId) {
    if (typeof sessionId !== "string" || !sessionId.trim()) {
        throw new TypeError("Identificador da sessão Baileys inválido.");
    }
    const target = openDatabase();
    if (!databasePersistent || !databaseWritable) {
        throw new Error("O banco SQLite persistente não está gravável; sessão do WhatsApp não foi apagada.");
    }
    target.exec("BEGIN IMMEDIATE;");
    try {
        const result = target.prepare(
            "DELETE FROM baileys_auth_records WHERE session_id = ?"
        ).run(sessionId);
        target.exec("COMMIT;");
        return Number(result.changes || 0);
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        if (isStorageUnavailable(error)) {
            databaseWritable = false;
            warnPersistence("⚠️ SQLite não conseguiu apagar a sessão do WhatsApp.", error);
        }
        throw error;
    }
}

export function checkpointGachaDatabase() {
    if (!database || !databasePersistent || !databaseWritable) return;
    try {
        database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    } catch (error) {
        warnPersistence("⚠️ Não foi possível concluir o checkpoint do SQLite.", error);
    }
}

export function getGachaDatabaseStatus() {
    openDatabase();
    return { path: databasePath, persistent: databasePersistent, writable: databaseWritable, schemaReady };
}
