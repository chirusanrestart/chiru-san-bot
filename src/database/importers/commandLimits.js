import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeGroupJid(value) {
    return typeof value === "string" && /^\d+(?:-\d+)?@g\.us$/.test(value.trim())
        ? value.trim()
        : "";
}

function normalizeUserJid(value) {
    if (typeof value !== "string") return "";
    const match = /^(\d+)(?::\d+)?@(s\.whatsapp\.net|lid)$/i.exec(value.trim());
    return match ? match[1] + "@" + match[2].toLowerCase() : "";
}

function readJson(source, label) {
    const raw = readFileSync(source, "utf8");
    try {
        return { raw, parsed: JSON.parse(raw) };
    } catch (error) {
        throw new Error(`JSON legado de ${label} inválido em ${source}: ${error.message}`);
    }
}

function recordImport(database, source, raw, rowCount) {
    database.prepare(`
        INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
        VALUES (?, ?, ?, ?)
    `).run(
        source,
        Date.now(),
        createHash("sha256").update(raw).digest("hex"),
        rowCount
    );
}

function alreadyImported(database, source) {
    return Boolean(database.prepare(
        "SELECT 1 FROM legacy_imports WHERE source = ?"
    ).get(source));
}

export function importLegacyCommandLimits(database) {
    const source = path.resolve(
        process.env.COMMAND_LIMITS_FILE?.trim() || "data/command-limits.json"
    );
    if (!existsSync(source)) return { imported: false, reason: "missing", source };
    if (alreadyImported(database, source)) return { imported: false, reason: "already_imported", source };

    const { raw, parsed } = readJson(source, "limites de comandos");
    if (!isRecord(parsed)) {
        throw new Error("O JSON legado de limites de comandos precisa conter um objeto.");
    }

    const insert = database.prepare(`
        INSERT INTO group_command_settings (group_jid, command_name, enabled, updated_at)
        VALUES (?, ?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (alreadyImported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        const now = Date.now();
        let rowCount = 0;
        for (const [originalGroup, settings] of Object.entries(parsed)) {
            const groupJid = normalizeGroupJid(originalGroup);
            if (!groupJid || !isRecord(settings)) {
                throw new Error(`Configuração de grupo inválida no JSON legado: ${originalGroup}.`);
            }
            for (const [commandName, enabled] of Object.entries(settings)) {
                const normalizedName = String(commandName).trim().replace(/^\./, "").toLowerCase();
                if (!/^[a-z0-9][a-z0-9_-]*$/.test(normalizedName)) {
                    throw new Error(`Nome de comando inválido no JSON legado: ${commandName}.`);
                }
                insert.run(groupJid, normalizedName, enabled === false ? 0 : 1, now);
                rowCount++;
            }
        }

        recordImport(database, source, raw, rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount };
    } catch (error) {
        try { database.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
}

export function importLegacyRankLimits(database) {
    const source = path.resolve(
        process.env.RANK_COMMAND_LIMITS_FILE?.trim() || "data/rank-command-limits.json"
    );
    if (!existsSync(source)) return { imported: false, reason: "missing", source };
    if (alreadyImported(database, source)) return { imported: false, reason: "already_imported", source };

    const { raw, parsed } = readJson(source, "limites do Rank");
    if (!isRecord(parsed) || !isRecord(parsed.groups)) {
        throw new Error("O JSON legado de limites do Rank precisa conter groups.");
    }

    const insertLimit = database.prepare(`
        INSERT INTO group_rank_limits (group_jid, max_requests, updated_at)
        VALUES (?, ?, ?)
    `);
    const insertUsage = database.prepare(`
        INSERT INTO rank_usage_events (group_jid, user_jid, used_at)
        VALUES (?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (alreadyImported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        const now = Date.now();
        let rowCount = 0;
        for (const [originalGroup, state] of Object.entries(parsed.groups)) {
            const groupJid = normalizeGroupJid(originalGroup);
            if (!groupJid || !isRecord(state)) {
                throw new Error(`Configuração inválida no JSON legado do Rank: ${originalGroup}.`);
            }

            if (Object.hasOwn(state, "limit")) {
                const limit = state.limit;
                if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
                    throw new Error(`Limite legado inválido para o grupo ${groupJid}.`);
                }
                insertLimit.run(groupJid, limit, now);
                rowCount++;
            }

            const usage = state.usage === undefined ? {} : state.usage;
            if (!isRecord(usage)) {
                throw new Error(`Histórico de uso inválido para o grupo ${groupJid}.`);
            }

            for (const [originalUser, timestamps] of Object.entries(usage)) {
                const userJid = normalizeUserJid(originalUser);
                if (!userJid || !Array.isArray(timestamps)) {
                    throw new Error(`Usuário ou histórico inválido no limite do Rank: ${originalUser}.`);
                }
                for (const timestamp of timestamps) {
                    if (!Number.isFinite(timestamp)) {
                        throw new Error(`Timestamp inválido no histórico de uso do Rank para ${userJid}.`);
                    }
                    insertUsage.run(groupJid, userJid, Math.trunc(timestamp));
                    rowCount++;
                }
            }
        }

        recordImport(database, source, raw, rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount };
    } catch (error) {
        try { database.exec("ROLLBACK;"); } catch (rollbackError) { error.rollbackError = rollbackError; }
        throw error;
    }
}
