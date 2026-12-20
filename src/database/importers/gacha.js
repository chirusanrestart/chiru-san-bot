import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeUserJid(value) {
    if (typeof value !== "string") return "";
    const match = /^(\\d+(?::\\d+)?|[A-Za-z0-9._-]+)@(s\\.whatsapp\\.net|lid)$/.exec(value.trim());
    return match ? `${match[1].split(":")[0]}@${match[2]}` : "";
}

function integer(value, fallback = 0) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : fallback;
}

function nullableTimestamp(value) {
    if (value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.trunc(number) : null;
}

function validateLegacyState(parsed) {
    if (!isRecord(parsed)) {
        throw new Error("O arquivo legado do Gacha precisa conter um objeto JSON.");
    }

    const users = parsed.users === undefined ? {} : parsed.users;
    const battles = parsed.battles === undefined ? {} : parsed.battles;
    if (!isRecord(users) || !isRecord(battles)) {
        throw new Error("O arquivo legado do Gacha contém users ou battles inválido.");
    }

    return { users, battles };
}

function importProfile(database, userJid, value, now) {
    if (!isRecord(value)) {
        throw new Error(`Perfil Gacha inválido para ${userJid}.`);
    }

    const characters = value.characters === undefined ? {} : value.characters;
    if (!isRecord(characters)) {
        throw new Error(`Coleção Gacha inválida para ${userJid}.`);
    }

    database.prepare(`
        INSERT INTO gacha_profiles (
            user_jid, coins, shards, pulls, wins, losses, daily_claim_at,
            equipped_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        userJid,
        integer(value.coins, 300),
        integer(value.shards, 0),
        integer(value.pulls, 0),
        integer(value.wins, 0),
        integer(value.losses, 0),
        nullableTimestamp(value.dailyClaimAt),
        typeof value.equippedId === "string" ? value.equippedId : null,
        now,
        now
    );

    const insertCharacter = database.prepare(`
        INSERT INTO gacha_characters (user_jid, character_id, count, level, xp)
        VALUES (?, ?, ?, ?, ?)
    `);

    for (const [characterId, owned] of Object.entries(characters)) {
        if (!characterId || !isRecord(owned)) {
            throw new Error(`Personagem Gacha inválido na coleção de ${userJid}.`);
        }
        const count = Math.max(1, integer(owned.count, 1));
        const level = Math.min(50, Math.max(1, integer(owned.level, 1)));
        const xp = Math.max(0, integer(owned.xp, 0));
        insertCharacter.run(userJid, characterId, count, level, xp);
    }
}

function importBattle(database, groupId, value) {
    if (!isRecord(value)) {
        throw new Error(`Batalha Gacha inválida para o grupo ${groupId}.`);
    }

    const status = value.status;
    const challenger = normalizeUserJid(value.challenger);
    const target = normalizeUserJid(value.target);
    const challengerCharacterId = value.challengerCharacterId;
    const createdAt = nullableTimestamp(value.createdAt);
    const updatedAt = nullableTimestamp(value.updatedAt);
    if (!/^\\d+(?:-\\d+)?@g\\.us$/.test(groupId) ||
        !["pending", "active"].includes(status) ||
        !challenger || !target ||
        typeof challengerCharacterId !== "string" ||
        createdAt === null || updatedAt === null) {
        throw new Error(`Campos obrigatórios inválidos na batalha Gacha de ${groupId}.`);
    }

    const targetCharacterId = typeof value.targetCharacterId === "string"
        ? value.targetCharacterId
        : null;
    const defending = isRecord(value.defending) ? value.defending : {};
    const skillUsed = isRecord(value.skillUsed) ? value.skillUsed : {};

    if (status === "active" &&
        (!targetCharacterId || typeof value.turn !== "string" ||
            !Number.isFinite(Number(value.challengerHp)) ||
            !Number.isFinite(Number(value.targetHp)))) {
        throw new Error(`Estado ativo inválido na batalha Gacha de ${groupId}.`);
    }

    database.prepare(`
        INSERT INTO gacha_battles (
            group_id, status, challenger, target, challenger_character_id, target_character_id,
            created_at, updated_at, turn, challenger_max_hp, target_max_hp, challenger_hp, target_hp,
            challenger_defending, target_defending, challenger_skill_used, target_skill_used
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        groupId,
        status,
        challenger,
        target,
        challengerCharacterId,
        targetCharacterId,
        createdAt,
        updatedAt,
        typeof value.turn === "string" ? value.turn : null,
        nullableTimestamp(value.challengerMaxHp),
        nullableTimestamp(value.targetMaxHp),
        nullableTimestamp(value.challengerHp),
        nullableTimestamp(value.targetHp),
        defending[challenger] ? 1 : 0,
        defending[target] ? 1 : 0,
        skillUsed[challenger] ? 1 : 0,
        skillUsed[target] ? 1 : 0
    );
}

export function importLegacyGacha(database) {
    const source = path.resolve(
        process.env.GACHA_DATA_FILE?.trim() || "data/gacha.json"
    );

    if (!existsSync(source)) {
        return { imported: false, reason: "missing", source };
    }

    const ledger = database.prepare(
        "SELECT 1 FROM legacy_imports WHERE source = ?"
    );
    if (ledger.get(source)) {
        return { imported: false, reason: "already_imported", source };
    }

    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado do Gacha inválido em ${source}: ${error.message}`);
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

        const seenUsers = new Set();
        for (const [originalJid, profile] of Object.entries(legacy.users)) {
            const userJid = normalizeUserJid(originalJid);
            if (!userJid) throw new Error(`JID inválido no arquivo legado do Gacha: ${originalJid}.`);
            if (seenUsers.has(userJid)) {
                throw new Error(`JID duplicado após normalização no arquivo legado do Gacha: ${userJid}.`);
            }
            seenUsers.add(userJid);
            importProfile(database, userJid, profile, now);
        }

        for (const [groupId, battle] of Object.entries(legacy.battles)) {
            importBattle(database, groupId, battle);
        }

        importRow.run(source, now, checksum, seenUsers.size);
        database.exec("COMMIT;");
        return { imported: true, source, rowCount: seenUsers.size, checksum };
    } catch (error) {
        try {
            database.exec("ROLLBACK;");
        } catch (rollbackError) {
            error.rollbackError = rollbackError;
        }
        throw error;
    }
}
