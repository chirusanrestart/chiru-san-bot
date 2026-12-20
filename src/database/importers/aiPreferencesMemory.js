import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readJson(source, label) {
    if (!existsSync(source)) return null;
    const raw = readFileSync(source, "utf8");
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch (error) {
        throw new Error(`JSON legado de ${label} inválido em ${source}: ${error.message}`);
    }
    if (!isRecord(parsed)) throw new Error(`JSON legado de ${label} precisa conter um objeto.`);
    return { source, raw, parsed };
}

function alreadyImported(db, source) {
    return Boolean(db.prepare("SELECT 1 FROM legacy_imports WHERE source = ?").get(source));
}

function recordImport(db, source, raw, rowCount) {
    db.prepare(`
        INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
        VALUES (?, ?, ?, ?)
    `).run(source, Date.now(), createHash("sha256").update(raw).digest("hex"), rowCount);
}

export function importLegacyAIModelPreferences(database) {
    const sourcePath = path.resolve("src/data/ai-model-preferences.json");
    const data = readJson(sourcePath, "preferências da IA");
    if (!data) return { imported: false, reason: "missing", source: sourcePath };
    const { source, raw, parsed } = data;
    if (alreadyImported(database, source)) return { imported: false, reason: "already_imported", source };
    const users = isRecord(parsed.users) ? parsed.users
        : isRecord(parsed.preferences) ? parsed.preferences
            : Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "version" && key !== "updatedAt"));

    const insert = database.prepare(`
        INSERT INTO ai_model_preferences (user_jid, model_name, updated_at)
        VALUES (?, ?, ?)
    `);
    database.exec("BEGIN IMMEDIATE;");
    try {
        if (alreadyImported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }
        let rowCount = 0;
        const now = Date.now();
        for (const [userJid, preference] of Object.entries(users)) {
            const model = typeof preference === "string"
                ? preference
                : isRecord(preference)
                    ? preference.model ?? preference.modelName ?? preference.selectedModel
                    : null;
            if (!userJid || typeof model !== "string" || !model.trim()) {
                throw new Error(`Preferência de modelo inválida para ${userJid}.`);
            }
            insert.run(userJid, model.trim(), now);
            rowCount++;
        }
        recordImport(database, source, raw, rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount };
    } catch (error) {
        try { database.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
}

export function importLegacyAIShortMemory(database) {
    const sourcePath = path.resolve("src/data/memory.json");
    const data = readJson(sourcePath, "memória curta da IA");
    if (!data) return { imported: false, reason: "missing", source: sourcePath };
    const { source, raw, parsed } = data;
    if (alreadyImported(database, source)) return { imported: false, reason: "already_imported", source };
    const users = isRecord(parsed.users) ? parsed.users
        : isRecord(parsed.memory) ? parsed.memory
            : Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "version" && key !== "updatedAt"));

    const insert = database.prepare(`
        INSERT INTO ai_short_memory (user_jid, sequence, role, content, created_at)
        VALUES (?, ?, ?, ?, ?)
    `);
    database.exec("BEGIN IMMEDIATE;");
    try {
        if (alreadyImported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }
        let rowCount = 0;
        const now = Date.now();
        for (const [userJid, memoryValue] of Object.entries(users)) {
            const messages = Array.isArray(memoryValue)
                ? memoryValue
                : isRecord(memoryValue) && Array.isArray(memoryValue.messages)
                    ? memoryValue.messages
                    : null;
            if (!userJid || !messages) {
                throw new Error(`Histórico de memória curta inválido para ${userJid}.`);
            }
            messages.forEach((message, index) => {
                const role = typeof message === "string" ? "user" : message?.role;
                const content = typeof message === "string" ? message : message?.content ?? message?.text;
                const createdAt = Number(message?.createdAt ?? message?.timestamp);
                if (typeof role !== "string" || !role ||
                    typeof content !== "string" ||
                    (message && typeof message === "object" &&
                     Number.isFinite(createdAt) === false &&
                     (message.createdAt !== undefined || message.timestamp !== undefined))) {
                    throw new Error(`Mensagem inválida na memória curta para ${userJid}.`);
                }
                insert.run(
                    userJid,
                    index,
                    role,
                    content,
                    Number.isFinite(createdAt) && createdAt > 0 ? Math.trunc(createdAt) : now
                );
                rowCount++;
            });
        }
        recordImport(database, source, raw, rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount };
    } catch (error) {
        try { database.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
}
