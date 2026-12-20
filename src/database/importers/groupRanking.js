import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function integer(value, fallback = 0) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : fallback;
}

function cleanName(value) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
}

function validateState(parsed) {
    if (!isRecord(parsed) || !isRecord(parsed.groups)) {
        throw new Error("O arquivo legado do ranking precisa conter um objeto JSON com groups.");
    }
    return parsed.groups;
}

export function importLegacyGroupRanking(database) {
    const source = path.resolve(
        process.env.GROUP_RANKINGS_FILE?.trim() || "data/group-rankings.json"
    );
    if (!existsSync(source)) return { imported: false, reason: "missing", source };

    const ledger = database.prepare("SELECT 1 FROM legacy_imports WHERE source = ?");
    if (ledger.get(source)) return { imported: false, reason: "already_imported", source };

    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado do ranking inválido em ${source}: ${error.message}`);
    }
    const groups = validateState(parsed);
    const checksum = createHash("sha256").update(raw).digest("hex");
    const now = Date.now();

    const insertGroup = database.prepare(`
        INSERT INTO group_rankings (group_jid, total_messages, first_message_at, last_message_at)
        VALUES (?, ?, ?, ?)
    `);
    const insertMember = database.prepare(`
        INSERT INTO group_ranking_members (
            group_jid, participant_jid, display_name, messages, commands,
            first_message_at, last_message_at, is_bot
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertType = database.prepare(`
        INSERT INTO group_ranking_types (group_jid, message_type, count)
        VALUES (?, ?, ?)
    `);
    const insertMemberType = database.prepare(`
        INSERT INTO group_ranking_member_types (
            group_jid, participant_jid, message_type, count
        ) VALUES (?, ?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (ledger.get(source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        let rowCount = 0;
        for (const [groupJid, group] of Object.entries(groups)) {
            if (!groupJid.endsWith("@g.us") || !isRecord(group)) {
                throw new Error(`Grupo inválido no ranking legado: ${groupJid}.`);
            }
            const members = group.members === undefined ? {} : group.members;
            const groupTypes = group.messageTypes === undefined ? {} : group.messageTypes;
            if (!isRecord(members) || !isRecord(groupTypes)) {
                throw new Error(`Agregados inválidos no ranking legado do grupo ${groupJid}.`);
            }

            insertGroup.run(
                groupJid,
                integer(group.totalMessages),
                typeof group.firstMessageAt === "string" ? group.firstMessageAt : null,
                typeof group.lastMessageAt === "string" ? group.lastMessageAt : null
            );

            for (const [type, count] of Object.entries(groupTypes)) {
                if (!type) throw new Error(`Tipo de mensagem inválido no grupo ${groupJid}.`);
                insertType.run(groupJid, type, integer(count));
            }

            for (const [originalJid, member] of Object.entries(members)) {
                if (!originalJid.includes("@") || !isRecord(member)) {
                    throw new Error(`Membro inválido no ranking legado do grupo ${groupJid}.`);
                }
                const name = cleanName(member.name);
                const isBot = member.isBot === true || originalJid === "chiru-san-bot@bot";
                const memberTypes = member.messageTypes === undefined ? {} : member.messageTypes;
                if (!isRecord(memberTypes)) {
                    throw new Error(`Tipos de mensagem inválidos para ${originalJid}.`);
                }

                insertMember.run(
                    groupJid,
                    originalJid,
                    isBot ? "Chiru-san Bot" : name,
                    integer(member.messages),
                    integer(member.commands),
                    typeof member.firstMessageAt === "string" ? member.firstMessageAt : null,
                    typeof member.lastMessageAt === "string" ? member.lastMessageAt : null,
                    isBot ? 1 : 0
                );
                rowCount++;

                for (const [type, count] of Object.entries(memberTypes)) {
                    if (!type) throw new Error(`Tipo de mensagem inválido para ${originalJid}.`);
                    insertMemberType.run(groupJid, originalJid, type, integer(count));
                }
            }
        }

        database.prepare(`
            INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
            VALUES (?, ?, ?, ?)
        `).run(source, now, checksum, rowCount);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount, checksum };
    } catch (error) {
        try {
            database.exec("ROLLBACK;");
        } catch (rollbackError) {
            error.rollbackError = rollbackError;
        }
        throw error;
    }
}
