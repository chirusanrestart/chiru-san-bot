import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeJid(value) {
    if (typeof value !== "string") return "";
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return "";
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : "";
}

function validateState(parsed) {
    if (!isRecord(parsed)) {
        throw new Error("O arquivo legado de relacionamentos precisa conter um objeto JSON.");
    }
    const groups = parsed.groups === undefined ? {} : parsed.groups;
    if (!isRecord(groups)) {
        throw new Error("O campo groups do arquivo legado de relacionamentos é inválido.");
    }
    return groups;
}

export function importLegacyRelationships(database) {
    const source = path.resolve(
        process.env.RELATIONSHIP_DATA_FILE?.trim() || "data/relationships.json"
    );
    if (!existsSync(source)) return { imported: false, reason: "missing", source };

    const ledger = database.prepare("SELECT 1 FROM legacy_imports WHERE source = ?");
    if (ledger.get(source)) return { imported: false, reason: "already_imported", source };

    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado de relacionamentos inválido em ${source}: ${error.message}`);
    }

    const groups = validateState(parsed);
    const checksum = createHash("sha256").update(raw).digest("hex");
    const now = Date.now();
    const insert = database.prepare(`
        INSERT INTO group_relationships (
            group_jid, user_jid, relationship_type, partner_jid, created_at
        ) VALUES (?, ?, ?, ?, ?)
    `);
    const recordImport = database.prepare(`
        INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
        VALUES (?, ?, ?, ?)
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
                throw new Error(`Grupo inválido no arquivo legado de relacionamentos: ${groupJid}.`);
            }

            for (const relationshipType of ["marriage", "lover"]) {
                const field = relationshipType === "marriage" ? "marriages" : "lovers";
                const entries = group[field] === undefined ? {} : group[field];
                if (!isRecord(entries)) {
                    throw new Error(`Campo ${field} inválido para o grupo ${groupJid}.`);
                }

                const seenUsers = new Set();
                for (const [originalUser, value] of Object.entries(entries)) {
                    const userJid = normalizeJid(originalUser);
                    const partnerJid = normalizeJid(value?.partner);
                    if (!userJid || !partnerJid || userJid === partnerJid) {
                        throw new Error(`Relação inválida no grupo ${groupJid}.`);
                    }
                    if (seenUsers.has(userJid)) {
                        throw new Error(`Usuário duplicado após normalização no grupo ${groupJid}.`);
                    }
                    seenUsers.add(userJid);
                    const createdAt = Number(value?.createdAt);
                    insert.run(
                        groupJid,
                        userJid,
                        relationshipType,
                        partnerJid,
                        Number.isFinite(createdAt) ? Math.trunc(createdAt) : now
                    );
                    rowCount++;
                }
            }
        }

        recordImport.run(source, now, checksum, rowCount);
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
