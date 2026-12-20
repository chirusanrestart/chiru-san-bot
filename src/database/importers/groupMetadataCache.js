import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value) {
    if (typeof value === "string" && !/^\d+$/.test(value)) {
        const parsed = Date.parse(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : null;
}

export function importLegacyGroupMetadataCache(database) {
    const source = path.resolve("data/cache/group-metadata.json");
    if (!existsSync(source)) return { imported: false, reason: "missing", source };

    const ledger = database.prepare(
        "SELECT 1 FROM legacy_imports WHERE source = ?"
    );
    if (ledger.get(source)) return { imported: false, reason: "already_imported", source };

    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado do cache de metadados inválido em ${source}: ${error.message}`);
    }
    if (!isRecord(parsed)) {
        throw new Error("O arquivo legado do cache de metadados precisa conter um objeto.");
    }

    const entries = isRecord(parsed.entries)
        ? parsed.entries
        : isRecord(parsed.cache)
            ? parsed.cache
            : Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "version" && key !== "updatedAt"));
    const now = Date.now();
    const insert = database.prepare(`
        INSERT INTO group_metadata_cache (cache_key, value_json, expires_at, updated_at)
        VALUES (?, ?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (ledger.get(source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        let rowCount = 0;
        for (const [key, entry] of Object.entries(entries)) {
            if (!key || !isRecord(entry)) {
                throw new Error(`Entrada inválida no cache de metadados: ${key}.`);
            }
            const expiresAt = timestamp(entry.expiresAt ?? entry.expires_at ?? entry.expiry);
            const value = entry.value ?? entry.metadata ?? entry.data;
            if (expiresAt === null || !isRecord(value)) {
                throw new Error(`Valor ou expiração inválidos no cache de metadados: ${key}.`);
            }
            if (expiresAt <= now) continue;
            insert.run(key, JSON.stringify(value), expiresAt, now);
            rowCount++;
        }

        database.prepare(`
            INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
            VALUES (?, ?, ?, ?)
        `).run(source, now, createHash("sha256").update(raw).digest("hex"), rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount };
    } catch (error) {
        try { database.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
}
