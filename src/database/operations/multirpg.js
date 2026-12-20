import { findCharacter, getWorld, RARITIES } from "../../services/multigachaCatalog.js";
import { calculateCharacterSellPrice } from "../../services/characterSellEconomy.js";

const statementsByDatabase = new WeakMap();
const DAY_MS = 86400000;
const CHALLENGE_TIMEOUT_MS = 300000;

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;

    cached = {
        profile: db.prepare(`
            SELECT coins, shards, unlocks, wins, losses, daily_at, equipped_character_id
            FROM multirpg_profiles WHERE world_id = ? AND user_jid = ?
        `),
        insertProfile: db.prepare(`
            INSERT OR IGNORE INTO multirpg_profiles (
                world_id, user_jid, coins, shards, unlocks, wins, losses,
                daily_at, equipped_character_id, created_at, updated_at
            ) VALUES (?, ?, 300, 0, 0, 0, 0, NULL, NULL, ?, ?)
        `),
        updateProfile: db.prepare(`
            UPDATE multirpg_profiles
            SET coins = ?, shards = ?, unlocks = ?, wins = ?, losses = ?,
                daily_at = ?, equipped_character_id = ?, updated_at = ?
            WHERE world_id = ? AND user_jid = ?
        `),
        characters: db.prepare(`
            SELECT character_id, count, level, xp
            FROM multirpg_characters
            WHERE world_id = ? AND user_jid = ?
            ORDER BY character_id
        `),
        character: db.prepare(`
            SELECT count, level, xp FROM multirpg_characters
            WHERE world_id = ? AND user_jid = ? AND character_id = ?
        `),
        insertCharacter: db.prepare(`
            INSERT INTO multirpg_characters
                (world_id, user_jid, character_id, count, level, xp)
            VALUES (?, ?, ?, ?, ?, ?)
        `),
        updateCharacter: db.prepare(`
            UPDATE multirpg_characters SET count = ?, level = ?, xp = ?
            WHERE world_id = ? AND user_jid = ? AND character_id = ?
        `),
        deleteCharacter: db.prepare(`
            DELETE FROM multirpg_characters
            WHERE world_id = ? AND user_jid = ? AND character_id = ?
        `),
        battle: db.prepare(`
            SELECT world_id, group_jid, status, from_jid, to_jid, from_character_id,
                   to_character_id, created_at, hp_a, hp_b, turn_jid,
                   guard_a, guard_b, skill_a, skill_b
            FROM multirpg_battles WHERE world_id = ? AND group_jid = ?
        `),
        saveBattle: db.prepare(`
            INSERT INTO multirpg_battles (
                world_id, group_jid, status, from_jid, to_jid, from_character_id,
                to_character_id, created_at, hp_a, hp_b, turn_jid,
                guard_a, guard_b, skill_a, skill_b
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(world_id, group_jid) DO UPDATE SET
                status = excluded.status,
                from_jid = excluded.from_jid,
                to_jid = excluded.to_jid,
                from_character_id = excluded.from_character_id,
                to_character_id = excluded.to_character_id,
                created_at = excluded.created_at,
                hp_a = excluded.hp_a,
                hp_b = excluded.hp_b,
                turn_jid = excluded.turn_jid,
                guard_a = excluded.guard_a,
                guard_b = excluded.guard_b,
                skill_a = excluded.skill_a,
                skill_b = excluded.skill_b
        `),
        deleteBattle: db.prepare(
            "DELETE FROM multirpg_battles WHERE world_id = ? AND group_jid = ?"
        )
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function normalizeUserJid(value) {
    if (typeof value !== "string") return "";
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(value.trim());
    return match ? `${match[1].split(":")[0]}@${match[2]}` : "";
}

function validWorld(value) {
    const worldId = typeof value === "string" ? value.toLowerCase() : "";
    return getWorld(worldId) ? worldId : "";
}

function rollbackResult(result) {
    return { __rollback: true, result };
}

function transaction(db, operation) {
    db.exec("BEGIN IMMEDIATE;");
    try {
        const result = operation();
        if (result?.__rollback === true) {
            db.exec("ROLLBACK;");
            return result.result;
        }
        db.exec("COMMIT;");
        return result;
    } catch (error) {
        try {
            db.exec("ROLLBACK;");
        } catch (rollbackError) {
            error.rollbackError = rollbackError;
        }
        throw error;
    }
}

function defaultProfile() {
    return {
        coins: 300,
        shards: 0,
        unlocks: 0,
        wins: 0,
        losses: 0,
        dailyAt: null,
        characters: {},
        equipped: null
    };
}

function readProfile(db, worldId, userJid) {
    const row = statements(db).profile.get(worldId, userJid);
    if (!row) return null;

    const characters = {};
    for (const owned of statements(db).characters.all(worldId, userJid)) {
        characters[owned.character_id] = {
            count: Number(owned.count),
            level: Number(owned.level),
            xp: Number(owned.xp)
        };
    }

    return {
        coins: Number(row.coins),
        shards: Number(row.shards),
        unlocks: Number(row.unlocks),
        wins: Number(row.wins),
        losses: Number(row.losses),
        dailyAt: row.daily_at === null ? null : Number(row.daily_at),
        characters,
        equipped: row.equipped_character_id ?? null
    };
}

function ensureProfile(db, worldId, userJid, now = Date.now()) {
    statements(db).insertProfile.run(worldId, userJid, now, now);
    return readProfile(db, worldId, userJid);
}

function writeProfile(db, worldId, userJid, profile, now = Date.now()) {
    statements(db).updateProfile.run(
        profile.coins,
        profile.shards,
        profile.unlocks,
        profile.wins,
        profile.losses,
        profile.dailyAt,
        profile.equipped,
        now,
        worldId,
        userJid
    );
}

function getCatalogCharacter(worldId, query) {
    if (typeof query !== "string" || !query.trim()) return null;
    return findCharacter(worldId, query);
}

function stats(character, owned) {
    if (!character || !owned) return null;
    const level = Math.max(1, Math.min(50, Math.floor(Number(owned.level) || 1)));
    const growth = level - 1;
    return {
        ...character,
        count: Number(owned.count) || 1,
        level,
        xp: Number(owned.xp) || 0,
        hp: character.hp + 3 * growth,
        atk: character.atk + 2 * growth,
        def: character.def + growth
    };
}

function readBattle(row) {
    if (!row) return null;
    const battle = {
        world: row.world_id,
        group: row.group_jid,
        from: row.from_jid,
        to: row.to_jid,
        fromChar: row.from_character_id,
        status: row.status,
        created: Number(row.created_at)
    };

    if (row.to_character_id !== null) battle.toChar = row.to_character_id;
    if (row.status === "active") {
        battle.hpA = Number(row.hp_a);
        battle.hpB = Number(row.hp_b);
        battle.turn = row.turn_jid;
        battle.guardA = Boolean(row.guard_a);
        battle.guardB = Boolean(row.guard_b);
        battle.skillA = Boolean(row.skill_a);
        battle.skillB = Boolean(row.skill_b);
    }
    return battle;
}

function saveBattle(db, battle) {
    statements(db).saveBattle.run(
        battle.world,
        battle.group,
        battle.status,
        battle.from,
        battle.to,
        battle.fromChar,
        battle.toChar ?? null,
        battle.created,
        battle.hpA ?? null,
        battle.hpB ?? null,
        battle.turn ?? null,
        battle.guardA ? 1 : 0,
        battle.guardB ? 1 : 0,
        battle.skillA ? 1 : 0,
        battle.skillB ? 1 : 0
    );
}

function profileGet({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    if (!worldId) throw new Error("Jogo inválido");
    if (!userJid) throw new Error("Jogador inválido");

    return transaction(db, () => ({
        profile: ensureProfile(db, worldId, userJid)
    }));
}

function unlockCharacter({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    const character = worldId ? getCatalogCharacter(worldId, payload?.query) : null;
    if (!worldId || !userJid || !character) {
        return { ok: false, reason: "unknown" };
    }

    const price = RARITIES.find(rarity => rarity.name === character.rarity)?.price ?? 200;
    return transaction(db, () => {
        const profile = readProfile(db, worldId, userJid) || defaultProfile();
        if (profile.characters[character.id]) {
            return rollbackResult({
                ok: false,
                reason: "owned",
                changed: false,
                profile
            });
        }
        if (profile.coins < price) {
            return rollbackResult({
                ok: false,
                reason: "coins",
                changed: false,
                price,
                profile
            });
        }

        ensureProfile(db, worldId, userJid);
        profile.coins -= price;
        profile.characters[character.id] = { count: 1, level: 1, xp: 0 };
        profile.unlocks++;
        statements(db).insertCharacter.run(worldId, userJid, character.id, 1, 1, 0);
        writeProfile(db, worldId, userJid, profile);
        return {
            ok: true,
            character: stats(character, profile.characters[character.id]),
            price,
            profile: readProfile(db, worldId, userJid)
        };
    });
}

function daily({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    const now = Number(payload?.now);
    if (!worldId || !userJid) return { ok: false, reason: "invalid" };
    if (!Number.isFinite(now) || now < 0) return { ok: false, reason: "invalid" };

    return transaction(db, () => {
        const profile = readProfile(db, worldId, userJid) || defaultProfile();
        if (profile.dailyAt !== null && now - profile.dailyAt < DAY_MS) {
            return rollbackResult({
                ok: false,
                reason: "cooldown",
                resetAt: profile.dailyAt + DAY_MS,
                changed: false
            });
        }

        ensureProfile(db, worldId, userJid, now);
        profile.dailyAt = now;
        profile.coins += 250;
        profile.shards += 10;
        writeProfile(db, worldId, userJid, profile, now);
        return {
            ok: true,
            reward: 250,
            shards: 10,
            profile: readProfile(db, worldId, userJid)
        };
    });
}

function collection({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    if (!worldId || !userJid) return [];

    const profile = readProfile(db, worldId, userJid);
    if (!profile) return [];

    return Object.entries(profile.characters).map(([characterId, owned]) => {
        const character = findCharacter(worldId, characterId);
        return character ? stats(character, owned) : null;
    }).filter(Boolean).sort((a, b) =>
        b.level - a.level || a.name.localeCompare(b.name, "pt-BR")
    );
}

function characterGet({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    const character = worldId ? getCatalogCharacter(worldId, payload?.query) : null;
    if (!userJid || !character) return null;

    const profile = readProfile(db, worldId, userJid);
    const owned = profile?.characters?.[character.id];
    return owned ? stats(character, owned) : { ...character, owned: false };
}

function sellCharacter({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    const character = worldId ? getCatalogCharacter(worldId, payload?.query) : null;
    const amount = Number(payload?.quantity);
    if (!worldId || !userJid || !character) return { ok: false, reason: "unknown" };
    if (!Number.isSafeInteger(amount) || amount <= 0) {
        return { ok: false, reason: "invalid_quantity" };
    }

    return transaction(db, () => {
        const profile = readProfile(db, worldId, userJid) || defaultProfile();
        const owned = profile.characters[character.id];
        if (!owned) return rollbackResult({ ok: false, reason: "not_owned", changed: false });

        const ownedCount = Math.max(1, Math.floor(Number(owned.count) || 1));
        if (amount > ownedCount) {
            return rollbackResult({
                ok: false,
                reason: "insufficient_count",
                available: ownedCount,
                changed: false
            });
        }
        if (profile.equipped === character.id && amount >= ownedCount) {
            return rollbackResult({
                ok: false,
                reason: "equipped",
                available: ownedCount,
                changed: false
            });
        }

        const soldCharacter = stats(character, owned);
        const pricePerUnit = calculateCharacterSellPrice(character, owned);
        const totalPrice = pricePerUnit * amount;
        if (!Number.isSafeInteger(totalPrice)) {
            return rollbackResult({ ok: false, reason: "invalid_value", changed: false });
        }

        ensureProfile(db, worldId, userJid);
        if (amount === ownedCount) {
            statements(db).deleteCharacter.run(worldId, userJid, character.id);
        } else {
            statements(db).updateCharacter.run(
                ownedCount - amount,
                owned.level,
                owned.xp,
                worldId,
                userJid,
                character.id
            );
        }

        profile.coins += totalPrice;
        writeProfile(db, worldId, userJid, profile);
        return {
            ok: true,
            character: soldCharacter,
            quantity: amount,
            pricePerUnit,
            totalPrice,
            remainingCount: ownedCount - amount,
            profile: readProfile(db, worldId, userJid)
        };
    });
}

function equipCharacter({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    const character = worldId ? getCatalogCharacter(worldId, payload?.query) : null;
    if (!userJid || !character) return { ok: false, reason: "unknown" };

    return transaction(db, () => {
        const profile = readProfile(db, worldId, userJid) || defaultProfile();
        const owned = profile.characters[character.id];
        if (!owned) {
            return rollbackResult({ ok: false, reason: "not_owned", changed: false });
        }

        ensureProfile(db, worldId, userJid);
        profile.equipped = character.id;
        writeProfile(db, worldId, userJid, profile);
        return { ok: true, character: stats(character, owned) };
    });
}

function trainCharacter({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const userJid = normalizeUserJid(payload?.user);
    if (!worldId || !userJid) return { ok: false, reason: "invalid" };

    return transaction(db, () => {
        const profile = readProfile(db, worldId, userJid) || defaultProfile();
        const query = typeof payload?.query === "string" ? payload.query : "";
        const character = getCatalogCharacter(worldId, query || profile.equipped);
        const owned = character ? profile.characters[character.id] : null;

        if (!owned) return rollbackResult({ ok: false, reason: "not_owned", changed: false });
        if (owned.level >= 50) return rollbackResult({ ok: false, reason: "max", changed: false });
        if (profile.coins < 50 || profile.shards < 10) {
            return rollbackResult({ ok: false, reason: "resources", changed: false });
        }

        ensureProfile(db, worldId, userJid);
        profile.coins -= 50;
        profile.shards -= 10;
        owned.xp += 100;
        while (owned.xp >= 100 && owned.level < 50) {
            owned.xp -= 100;
            owned.level++;
        }
        statements(db).updateCharacter.run(
            owned.count,
            owned.level,
            owned.xp,
            worldId,
            userJid,
            character.id
        );
        writeProfile(db, worldId, userJid, profile);

        return {
            ok: true,
            character: stats(character, owned),
            profile: readProfile(db, worldId, userJid)
        };
    });
}

function createChallenge({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const group = typeof payload?.group === "string" ? payload.group.trim() : "";
    const from = normalizeUserJid(payload?.from);
    const to = normalizeUserJid(payload?.to);
    if (!worldId || !group || !from || !to || from === to) {
        return { ok: false, reason: "invalid" };
    }

    return transaction(db, () => {
        const existing = statements(db).battle.get(worldId, group);
        if (existing) {
            return rollbackResult({ ok: false, reason: "exists", changed: false });
        }

        const profile = readProfile(db, worldId, from);
        const character = profile?.equipped
            ? findCharacter(worldId, profile.equipped)
            : null;
        if (!character) {
            return rollbackResult({ ok: false, reason: "equip", changed: false });
        }

        const battle = {
            world: worldId,
            group,
            from,
            to,
            fromChar: character.id,
            status: "pending",
            created: Number(payload?.now)
        };
        saveBattle(db, battle);
        return { ok: true };
    });
}

function respondChallenge({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const group = typeof payload?.group === "string" ? payload.group.trim() : "";
    const userJid = normalizeUserJid(payload?.user);
    const accept = payload?.accept === true;
    const now = Number(payload?.now);
    if (!worldId || !group || !userJid || !Number.isFinite(now)) {
        return { ok: false, reason: "invalid" };
    }

    return transaction(db, () => {
        const battle = readBattle(statements(db).battle.get(worldId, group));
        if (!battle || battle.status !== "pending") {
            return rollbackResult({ ok: false, reason: "none", changed: false });
        }
        if (battle.to !== userJid) {
            return rollbackResult({ ok: false, reason: "target", changed: false });
        }
        if (now - battle.created > CHALLENGE_TIMEOUT_MS) {
            statements(db).deleteBattle.run(worldId, group);
            return { ok: false, reason: "expired" };
        }
        if (!accept) {
            statements(db).deleteBattle.run(worldId, group);
            return { ok: true, rejected: true };
        }

        const challenger = readProfile(db, worldId, battle.from);
        const target = readProfile(db, worldId, userJid);
        const fromCharacter = findCharacter(worldId, battle.fromChar);
        const toCharacter = target?.equipped ? findCharacter(worldId, target.equipped) : null;
        if (!toCharacter || !fromCharacter ||
            !challenger?.characters?.[fromCharacter.id] ||
            !target?.characters?.[toCharacter.id]) {
            return rollbackResult({ ok: false, reason: "equip", changed: false });
        }

        battle.status = "active";
        battle.toChar = toCharacter.id;
        battle.hpA = stats(fromCharacter, challenger.characters[fromCharacter.id]).hp;
        battle.hpB = stats(toCharacter, target.characters[toCharacter.id]).hp;
        battle.turn = battle.from;
        battle.guardA = false;
        battle.guardB = false;
        battle.skillA = false;
        battle.skillB = false;
        saveBattle(db, battle);
        return { ok: true, battle };
    });
}

function finishBattle(db, worldId, battle, winner, loser, result) {
    const winnerProfile = ensureProfile(db, worldId, winner);
    const loserProfile = ensureProfile(db, worldId, loser);
    winnerProfile.wins++;
    loserProfile.losses++;
    winnerProfile.coins += 100;
    loserProfile.coins += 25;
    writeProfile(db, worldId, winner, winnerProfile);
    writeProfile(db, worldId, loser, loserProfile);
    statements(db).deleteBattle.run(worldId, battle.group);
    return result;
}

function battleAction({ db, payload }) {
    const worldId = validWorld(payload?.world);
    const group = typeof payload?.group === "string" ? payload.group.trim() : "";
    const userJid = normalizeUserJid(payload?.user);
    const action = payload?.action;
    if (!worldId || !group || !userJid) return { ok: false, reason: "invalid" };

    return transaction(db, () => {
        const battle = readBattle(statements(db).battle.get(worldId, group));
        if (!battle || battle.status !== "active") {
            return rollbackResult({ ok: false, reason: "none", changed: false });
        }
        if (userJid !== battle.from && userJid !== battle.to) {
            return rollbackResult({ ok: false, reason: "player", changed: false });
        }
        if (battle.turn !== userJid) {
            return rollbackResult({ ok: false, reason: "turn", changed: false });
        }

        const isA = userJid === battle.from;
        const own = readProfile(db, worldId, userJid);
        const otherUser = isA ? battle.to : battle.from;
        const other = readProfile(db, worldId, otherUser);
        const ownCharacterId = isA ? battle.fromChar : battle.toChar;
        const otherCharacterId = isA ? battle.toChar : battle.fromChar;
        const ownCharacter = findCharacter(worldId, ownCharacterId);
        const otherCharacter = findCharacter(worldId, otherCharacterId);
        const ownOwned = own?.characters?.[ownCharacterId];
        const otherOwned = other?.characters?.[otherCharacterId];
        const ownStats = stats(ownCharacter, ownOwned);
        const otherStats = stats(otherCharacter, otherOwned);

        if (!ownStats || !otherStats) {
            return rollbackResult({ ok: false, reason: "player", changed: false });
        }

        if (action === "fugir") {
            const winner = isA ? battle.to : battle.from;
            const loser = userJid;
            return finishBattle(db, worldId, battle, winner, loser, {
                ok: true,
                finished: true,
                winner
            });
        }

        if (!["atacar", "habilidade", "defender"].includes(action)) {
            return rollbackResult({ ok: false, reason: "action", changed: false });
        }

        const usedSkill = isA ? battle.skillA : battle.skillB;
        if (action === "habilidade" && usedSkill) {
            return rollbackResult({ ok: false, reason: "skill", changed: false });
        }

        if (action === "defender") {
            if (isA) battle.guardA = true;
            else battle.guardB = true;
        } else {
            let damage = action === "habilidade"
                ? Math.max(1, Math.floor(ownStats.atk * 1.5) - otherStats.def)
                : Math.max(1, ownStats.atk - Math.floor(otherStats.def / 2));
            const opponentGuarded = isA ? battle.guardB : battle.guardA;
            if (opponentGuarded) {
                damage = Math.max(1, Math.floor(damage / 2));
                if (isA) battle.guardB = false;
                else battle.guardA = false;
            }
            if (action === "habilidade") {
                if (isA) battle.skillA = true;
                else battle.skillB = true;
            }

            if (isA) battle.hpB = Math.max(0, battle.hpB - damage);
            else battle.hpA = Math.max(0, battle.hpA - damage);

            if (battle.hpA === 0 || battle.hpB === 0) {
                const winner = battle.hpA === 0 ? battle.to : battle.from;
                const loser = winner === battle.from ? battle.to : battle.from;
                return finishBattle(db, worldId, battle, winner, loser, {
                    ok: true,
                    finished: true,
                    winner,
                    damage
                });
            }

            battle.turn = isA ? battle.to : battle.from;
            saveBattle(db, battle);
            return { ok: true, battle, damage };
        }

        battle.turn = isA ? battle.to : battle.from;
        saveBattle(db, battle);
        return {
            ok: true,
            battle,
            damage: 0,
            defended: true
        };
    });
}

export function createMultiRpgOperations() {
    return new Map([
        ["multirpg.profile.get", profileGet],
        ["multirpg.character.unlock", unlockCharacter],
        ["multirpg.daily.claim", daily],
        ["multirpg.collection.get", collection],
        ["multirpg.character.get", characterGet],
        ["multirpg.character.sell", sellCharacter],
        ["multirpg.character.equip", equipCharacter],
        ["multirpg.character.train", trainCharacter],
        ["multirpg.inventory.get", profileGet],
        ["multirpg.battle.create", createChallenge],
        ["multirpg.battle.respond", respondChallenge],
        ["multirpg.battle.action", battleAction]
    ]);
}
