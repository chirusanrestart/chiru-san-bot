import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeMemories(values) {
    if (!Array.isArray(values)) return [];
    const seen = new Set();
    const output = [];
    for (const value of values) {
        if (typeof value !== "string") continue;
        const memory = value.replace(/\s+/g, " ").trim().slice(0, 240);
        const normalized = memory.toLocaleLowerCase("pt-BR");
        if (!memory || seen.has(normalized)) continue;
        seen.add(normalized);
        output.push(memory);
        if (output.length >= 20) break;
    }
    return output;
}

export function importLegacyCharacterLongTermMemory(database) {
    const source = path.resolve(
        process.env.CHARACTER_LONG_TERM_MEMORY_FILE?.trim()
            || "src/data/character-long-term-memory.json"
    );
    if (!existsSync(source)) return { imported: false, reason: "missing", source };

    const ledger = database.prepare("SELECT 1 FROM legacy_imports WHERE source = ?");
    if (ledger.get(source)) return { imported: false, reason: "already_imported", source };

    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado da memória duradoura inválido em ${source}: ${error.message}`);
    }
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.entries)) {
        throw new Error("Formato inválido no JSON legado da memória duradoura.");
    }

    const insertParent = database.prepare(`
        INSERT INTO character_long_term_memory (
            user_id, chat_id, character_id, turn_count, last_extracted_turn, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertMemory = database.prepare(`
        INSERT INTO character_long_term_memories (
            user_id, chat_id, character_id, position, memory_text
        ) VALUES (?, ?, ?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (ledger.get(source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        const now = Date.now();
        let rowCount = 0;
        for (const [key, value] of Object.entries(parsed.entries)) {
            let tuple;
            try { tuple = JSON.parse(key); } catch {
                throw new Error(`Chave inválida no JSON legado da memória duradoura: ${key}.`);
            }
            if (!Array.isArray(tuple) || tuple.length !== 3 ||
                tuple.some(item => item === null || item === undefined) || !isRecord(value)) {
                throw new Error(`Entrada inválida no JSON legado da memória duradoura: ${key}.`);
            }

            const [userId, chatId, characterId] = tuple.map(String);
            const memories = normalizeMemories(value.memories);
            const turnCount = Math.max(0, Number(value.turnCount) || 0);
            const lastExtractedTurn = Math.max(0, Number(value.lastExtractedTurn) || 0);
            insertParent.run(userId, chatId, characterId, turnCount, lastExtractedTurn, now);
            memories.forEach((memory, position) =>
                insertMemory.run(userId, chatId, characterId, position, memory)
            );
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
