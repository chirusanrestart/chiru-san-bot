import { chmodSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
    getGachaDatabasePath,
    getGachaDatabaseStatus,
    readGachaRecords,
    transactGachaRecords
} from "./gachaDatabase.js";

const LEGACY_NAMESPACE = "whatsmeow-media-cache:v1";
const LEGACY_DOWNLOAD_CONTENT_PREFIX = "download-content:v1:";
const LEGACY_DOWNLOAD_CONTENT_DIR = path.resolve(
    process.env.CHIRU_LEGACY_DOWNLOAD_CONTENT_CACHE_DIR?.trim() || path.join("downloads", "content-cache")
);

function resolveMediaCacheDatabasePath() {
    const configured = process.env.MEDIA_CACHE_DB_FILE?.trim();
    return configured ? path.resolve(configured) : path.resolve("data/media-cache.sqlite");
}

const databasePath = resolveMediaCacheDatabasePath();
let database = null;
let databasePersistent = false;
let schemaReady = false;
let legacyMigrationDone = false;
let warningShown = false;

function warn(message, error) {
    if (warningShown) return;
    warningShown = true;
    console.warn(message, error?.message || error || "");
}

function assertSeparateDatabasePaths() {
    const gachaPath = getGachaDatabasePath();
    if (gachaPath !== ":memory:" && path.resolve(gachaPath) === databasePath) {
        throw new Error("MEDIA_CACHE_DB_FILE precisa apontar para um arquivo diferente de GACHA_DB_FILE.");
    }
}

function createSchema(target) {
    target.exec(
        "CREATE TABLE IF NOT EXISTS media_cache_records (" +
        "record_key TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;"
    );
    schemaReady = true;
}

function removeLegacyLocalDownloadCache(target) {
    target.prepare("DELETE FROM media_cache_records WHERE record_key LIKE ?")
        .run(LEGACY_DOWNLOAD_CONTENT_PREFIX + "%");
    try {
        rmSync(LEGACY_DOWNLOAD_CONTENT_DIR, { recursive: true, force: true });
    } catch (error) {
        warn("⚠️ Não foi possível remover todos os arquivos do antigo cache local de downloads.", error);
    }
}

function migrateLegacyMediaCacheRecords(target) {
    if (legacyMigrationDone) return;
    if (!databasePersistent) {
        legacyMigrationDone = true;
        return;
    }

    const sourceStatus = getGachaDatabaseStatus();
    if (!sourceStatus.persistent || sourceStatus.path === ":memory:") return;
    if (path.resolve(sourceStatus.path) === databasePath) {
        throw new Error("O banco de cache de mídia não pode ser o mesmo arquivo do gacha.");
    }

    const legacyRecords = readGachaRecords(LEGACY_NAMESPACE);
    const entries = Object.entries(legacyRecords);
    if (entries.length === 0) {
        legacyMigrationDone = true;
        return;
    }

    const insert = target.prepare(
        "INSERT OR IGNORE INTO media_cache_records (record_key, data_json, updated_at) VALUES (?, ?, ?)"
    );
    target.exec("BEGIN IMMEDIATE;");
    try {
        const now = Date.now();
        for (const [key, value] of entries) {
            insert.run(key, JSON.stringify(value), now);
        }
        target.exec("COMMIT;");
    } catch (error) {
        try { target.exec("ROLLBACK;"); } catch {}
        legacyMigrationDone = false;
        throw error;
    }

    // Remove the old namespace only after the dedicated DB commit succeeded.
    if (sourceStatus.writable) {
        try {
            transactGachaRecords(tx => tx.clear(LEGACY_NAMESPACE));
        } catch (error) {
            warn("⚠️ Cache antigo continua em gacha.sqlite como backup; será tentada nova migração.", error);
        }
    } else {
        warn("⚠️ gacha.sqlite está somente para leitura; registros antigos foram preservados após a cópia.");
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
            throw new Error("SQLite não ativou WAL para media-cache.sqlite.");
        }
        target.exec("PRAGMA synchronous = FULL;");
        createSchema(target);
        try { chmodSync(databasePath, 0o600); } catch {}
        database = target;
        databasePersistent = true;
        migrateLegacyMediaCacheRecords(target);
        removeLegacyLocalDownloadCache(target);
        return database;
    } catch (error) {
        try { target?.close(); } catch {}
        database = null;
        databasePersistent = false;
        target = new DatabaseSync(":memory:");
        target.exec("PRAGMA busy_timeout = 5000;");
        createSchema(target);
        database = target;
        warn("⚠️ media-cache.sqlite não está disponível; usando cache em memória neste processo.", error);
        return database;
    }
}

export function readMediaCacheRecords() {
    const rows = openDatabase().prepare(
        "SELECT record_key, data_json FROM media_cache_records"
    ).all();
    const records = {};
    for (const row of rows) records[row.record_key] = JSON.parse(row.data_json);
    return records;
}

export function readMediaCacheRecord(key) {
    const row = openDatabase().prepare(
        "SELECT data_json FROM media_cache_records WHERE record_key = ?"
    ).get(key);
    return row ? JSON.parse(row.data_json) : undefined;
}

export function writeMediaCacheRecord(key, value) {
    if (typeof key !== "string" || !key) throw new TypeError("Chave do cache de mídia inválida.");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new TypeError("Registro do cache de mídia inválido.");
    }
    openDatabase().prepare(
        "INSERT INTO media_cache_records (record_key, data_json, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(record_key) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at"
    ).run(key, JSON.stringify(value), Date.now());
    return true;
}

export function deleteMediaCacheRecord(key) {
    if (typeof key !== "string" || !key) throw new TypeError("Chave do cache de mídia inválida.");
    return Number(openDatabase().prepare(
        "DELETE FROM media_cache_records WHERE record_key = ?"
    ).run(key).changes || 0);
}

export function getMediaCacheDatabaseStatus() {
    openDatabase();
    return {
        path: databasePersistent ? databasePath : ":memory:",
        persistent: databasePersistent,
        writable: true,
        schemaReady,
        legacyMigrationDone
    };
}

export function checkpointMediaCacheDatabase() {
    if (!database || !databasePersistent) return;
    try {
        database.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    } catch (error) {
        warn("⚠️ Não foi possível concluir o checkpoint de media-cache.sqlite.", error);
    }
}
