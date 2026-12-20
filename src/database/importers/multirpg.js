import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { getWorld } from "../../services/multigachaCatalog.js";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeUserJid(value) {
    if (typeof value !== "string") return "";
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(value.trim());
    return match ? `${match[1].split(":")[0]}@${match[2]}` : "";
}

function integer(value, fallback = 0) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : fallback;
}

function nullableNumber(value) {
    if (value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.trunc(number) : null;
}

function validateLegacyState(parsed) {
    if (!isRecord(parsed)) {
        throw new Error("O arquivo legado do MultiRPG precisa conter um objeto JSON.");
    }

    const users = parsed.users === undefined ? {} : parsed.users;
    const battles = parsed.battles === undefined ? {} : parsed.battles;
    if (!isRecord(users) || !isRecord(battles)) {
        throw new Error("O arquivo legado do MultiRPG contém users ou battles inválido.");
    }

    return { users, battles };
}

function insertProfile(database, worldId, userJid, profile, now) {
    if (!isRecord(profile)) {
        throw new Error(`Perfil MultiRPG inválido para ${worldId}/${userJid}.`);
    }

    const characters = profile.characters === undefined ? {} : profile.characters;
    if (!isRecord(characters)) {
        throw new Error(`Coleção MultiRPG inválida para ${worldId}/${userJid}.`);
    }

    database.prepare(`
        INSERT INTO multirpg_profiles (
            world_id, user_jid, coins, shards, unlocks, wins, losses,
            daily_at, equipped_character_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        worldId,
        userJid,
        integer(profile.coins, 300),
        integer(profile.shards, 0),
        integer(profile.unlocks, 0),
        integer(profile.wins, 0),
        integer(profile.losses, 0),
        nullableNumber(profile.dailyAt),
        typeof profile.equipped === "string" ? profile.equipped : null,
        now,
        now
    );

    const insertCharacter = database.prepare(`
        INSERT INTO multirpg_characters (
            world_id, user_jid, character_id, count, level, xp
        ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const [characterId, owned] of Object.entries(characters)) {
        if (!characterId || !isRecord(owned)) {
            throw new Error(`Personagem MultiRPG inválido para ${worldId}/${userJid}.`);
        }

        insertCharacter.run(
            worldId,
            userJid,
            characterId,
            Math.max(1, integer(owned.count, 1)),
            Math.min(50, Math.max(1, integer(owned.level, 1))),
            Math.max(0, integer(owned.xp, 0))
        );
    }
}

function parseBattleKey(key, battle) {
    const worldId = typeof battle.world === "string" ? battle.world : String(key).split(":", 1)[0];
    const groupJid = typeof battle.group === "string" ? battle.group : String(key).slice(worldId.length + 1);
    if (!getWorld(worldId) || !groupJid || groupJid.includes("\n")) {
        throw new Error(`Chave de batalha MultiRPG inválida: ${key}.`);
    }
    return { worldId, groupJid };
}

function insertBattle(database, key, value) {
    if (!isRecord(value)) throw new Error(`Batalha MultiRPG inválida: ${key}.`);

    const { worldId, groupJid } = parseBattleKey(key, value);
    const from = normalizeUserJid(value.from);
    const to = normalizeUserJid(value.to);
    const fromCharacterId = value.fromChar;
    const toCharacterId = typeof value.toChar === "string" ? value.toChar : null;
    const status = value.status;
    const createdAt = nullableNumber(value.created);

    if (!from || !to || from === to ||
        typeof fromCharacterId !== "string" || !fromCharacterId ||
        !["pending", "active"].includes(status) ||
        createdAt === null || createdAt < 0) {
        throw new Error(`Campos obrigatórios inválidos na batalha MultiRPG ${key}.`);
    }

    const hpA = nullableNumber(value.hpA);
    const hpB = nullableNumber(value.hpB);
    const turnJid = typeof value.turn === "string" ? normalizeUserJid(value.turn) : null;
    if (status === "active" &&
        (typeof toCharacterId !== "string" || hpA === null || hpB === null || !turnJid)) {
        throw new Error(`Estado ativo inválido na batalha MultiRPG ${key}.`);
    }

    database.prepare(`
        INSERT INTO multirpg_battles (
            world_id, group_jid, status, from_jid, to_jid, from_character_id,
            to_character_id, created_at, hp_a, hp_b, turn_jid,
            guard_a, guard_b, skill_a, skill_b
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        worldId,
        groupJid,
        status,
        from,
        to,
        fromCharacterId,
        toCharacterId,
        createdAt,
        hpA,
        hpB,
        turnJid,
        value.guardA ? 1 : 0,
        value.guardB ? 1 : 0,
        value.skillA ? 1 : 0,
        value.skillB ? 1 : 0
    );
}

export function importLegacyMultiRpg(database) {
    const source = path.resolve(
        process.env.MULTIGACHA_DATA_FILE?.trim() || "data/multigacha.json"
    );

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
        throw new Error(`JSON legado do MultiRPG inválido em ${source}: ${error.message}`);
    }

    const legacy = validateLegacyState(parsed);
    const checksum = createHash("sha256").update(raw).digest("hex");
    const now = Date.now();
    const importRow = database.prepare(`
        INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
        VALUES (?, ?, ?, ?)
    `);

    database.exec("BEGIN IMMEDIATE;");
    try {
        if (ledger.get(source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        const seenProfiles = new Set();
        for (const [worldId, worldProfiles] of Object.entries(legacy.users)) {
            if (!getWorld(worldId) || !isRecord(worldProfiles)) {
                throw new Error(`Universo MultiRPG inválido no JSON legado: ${worldId}.`);
            }

            for (const [originalJid, profile] of Object.entries(worldProfiles)) {
                const userJid = normalizeUserJid(originalJid);
                if (!userJid) {
                    throw new Error(`JID inválido no arquivo legado do MultiRPG: ${originalJid}.`);
                }

                const profileKey = `${worldId}\u0000${userJid}`;
                if (seenProfiles.has(profileKey)) {
                    throw new Error(`Perfil duplicado após normalização no MultiRPG: ${worldId}/${userJid}.`);
                }
                seenProfiles.add(profileKey);
                insertProfile(database, worldId, userJid, profile, now);
            }
        }

        for (const [key, battle] of Object.entries(legacy.battles)) {
            insertBattle(database, key, battle);
        }

        importRow.run(source, now, checksum, seenProfiles.size);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount: seenProfiles.size, checksum };
    } catch (error) {
        try {
            database.exec("ROLLBACK;");
        } catch (rollbackError) {
            error.rollbackError = rollbackError;
        }
        throw error;
    }
}
