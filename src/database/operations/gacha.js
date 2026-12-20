import { GACHA_CHARACTERS, getGachaRarity } from "../../services/gachaCatalog.js";
import { calculateCharacterSellPrice } from "../../services/characterSellEconomy.js";

const statementsByDatabase = new WeakMap();
const CHALLENGE_TIMEOUT_MS = 5 * 60 * 1000;
const TURN_TIMEOUT_MS = 15 * 60 * 1000;

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;

    cached = {
        profile: db.prepare(`
            SELECT user_jid, coins, shards, pulls, wins, losses, daily_claim_at, equipped_id
            FROM gacha_profiles WHERE user_jid = ?
        `),
        insertProfile: db.prepare(`
            INSERT OR IGNORE INTO gacha_profiles
                (user_jid, coins, shards, pulls, wins, losses, daily_claim_at, equipped_id, created_at, updated_at)
            VALUES (?, 300, 0, 0, 0, 0, NULL, NULL, ?, ?)
        `),
        updateProfile: db.prepare(`
            UPDATE gacha_profiles
            SET coins = ?, shards = ?, pulls = ?, wins = ?, losses = ?,
                daily_claim_at = ?, equipped_id = ?, updated_at = ?
            WHERE user_jid = ?
        `),
        characters: db.prepare(`
            SELECT character_id, count, level, xp
            FROM gacha_characters WHERE user_jid = ? ORDER BY character_id
        `),
        character: db.prepare(`
            SELECT count, level, xp FROM gacha_characters
            WHERE user_jid = ? AND character_id = ?
        `),
        insertCharacter: db.prepare(`
            INSERT INTO gacha_characters (user_jid, character_id, count, level, xp)
            VALUES (?, ?, ?, ?, ?)
        `),
        updateCharacter: db.prepare(`
            UPDATE gacha_characters SET count = ?, level = ?, xp = ?
            WHERE user_jid = ? AND character_id = ?
        `),
        deleteCharacter: db.prepare(`
            DELETE FROM gacha_characters WHERE user_jid = ? AND character_id = ?
        `),
        daily: db.prepare(`
            UPDATE gacha_profiles
            SET coins = ?, daily_claim_at = ?, updated_at = ?
            WHERE user_jid = ?
        `),
        equipped: db.prepare(`
            UPDATE gacha_profiles SET equipped_id = ?, updated_at = ? WHERE user_jid = ?
        `),
        battle: db.prepare("SELECT * FROM gacha_battles WHERE group_id = ?"),
        deleteBattle: db.prepare("DELETE FROM gacha_battles WHERE group_id = ?"),
        deleteBattleIfSame: db.prepare(`
            DELETE FROM gacha_battles WHERE group_id = ? AND status = ? AND updated_at = ?
        `),
        saveBattle: db.prepare(`
            INSERT INTO gacha_battles (
                group_id, status, challenger, target, challenger_character_id, target_character_id,
                created_at, updated_at, turn, challenger_max_hp, target_max_hp, challenger_hp, target_hp,
                challenger_defending, target_defending, challenger_skill_used, target_skill_used
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(group_id) DO UPDATE SET
                status = excluded.status,
                challenger = excluded.challenger,
                target = excluded.target,
                challenger_character_id = excluded.challenger_character_id,
                target_character_id = excluded.target_character_id,
                created_at = excluded.created_at,
                updated_at = excluded.updated_at,
                turn = excluded.turn,
                challenger_max_hp = excluded.challenger_max_hp,
                target_max_hp = excluded.target_max_hp,
                challenger_hp = excluded.challenger_hp,
                target_hp = excluded.target_hp,
                challenger_defending = excluded.challenger_defending,
                target_defending = excluded.target_defending,
                challenger_skill_used = excluded.challenger_skill_used,
                target_skill_used = excluded.target_skill_used
        `),
        leaderboard: db.prepare(`
            SELECT p.user_jid, p.coins, p.shards, p.wins, p.losses, p.pulls,
                   COUNT(c.character_id) AS collection,
                   COALESCE(SUM(c.level), 0) AS levels
            FROM gacha_profiles p
            LEFT JOIN gacha_characters c ON c.user_jid = p.user_jid
            GROUP BY p.user_jid
            ORDER BY p.wins DESC, levels DESC, collection DESC, p.pulls DESC
            LIMIT ?
        `),
        importExists: db.prepare("SELECT 1 FROM legacy_imports WHERE source = ?"),
        recordImport: db.prepare(`
            INSERT INTO legacy_imports (source, imported_at, checksum, row_count)
            VALUES (?, ?, ?, ?)
        `)
    };

    statementsByDatabase.set(db, cached);
    return cached;
}

function normalizeUserJid(value) {
    if (typeof value !== "string") return "";
    const match = /^(\\d+(?::\\d+)?|[A-Za-z0-9._-]+)@(s\\.whatsapp\\.net|lid)$/.exec(value.trim());
    return match ? `${match[1].split(":")[0]}@${match[2]}` : "";
}

function normalizeGroupJid(value) {
    return typeof value === "string" && /^\\d+(?:-\\d+)?@g\\.us$/.test(value) ? value : "";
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
        pulls: 0,
        wins: 0,
        losses: 0,
        dailyClaimAt: null,
        equippedId: null,
        characters: {}
    };
}

function readProfile(db, userJid) {
    const s = statements(db);
    const row = s.profile.get(userJid);
    if (!row) return null;

    const characters = {};
    for (const owned of s.characters.all(userJid)) {
        characters[owned.character_id] = {
            count: Number(owned.count),
            level: Number(owned.level),
            xp: Number(owned.xp)
        };
    }

    return {
        coins: Number(row.coins),
        shards: Number(row.shards),
        pulls: Number(row.pulls),
        wins: Number(row.wins),
        losses: Number(row.losses),
        dailyClaimAt: row.daily_claim_at === null ? null : Number(row.daily_claim_at),
        equippedId: row.equipped_id ?? null,
        characters
    };
}

function ensureProfile(db, userJid, now = Date.now()) {
    statements(db).insertProfile.run(userJid, now, now);
    return readProfile(db, userJid);
}

function writeProfile(db, userJid, profile, now = Date.now()) {
    statements(db).updateProfile.run(
        profile.coins,
        profile.shards,
        profile.pulls,
        profile.wins,
        profile.losses,
        profile.dailyClaimAt,
        profile.equippedId,
        now,
        userJid
    );
}

function getCatalogCharacter(value) {
    if (!value || typeof value.id !== "string") return null;
    return GACHA_CHARACTERS.find(character => character.id === value.id) || null;
}

function calculateStats(character, owned) {
    if (!character || !owned) return null;
    const level = Math.min(50, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const growth = level - 1;
    return {
        ...character,
        count: Math.max(1, Math.floor(Number(owned.count) || 1)),
        level,
        xp: Math.max(0, Math.floor(Number(owned.xp) || 0)),
        hp: character.hp + growth * 3,
        atk: character.atk + growth * 2,
        def: character.def + growth
    };
}

function awardXp(db, userJid, characterId, amount) {
    const s = statements(db);
    const owned = s.character.get(userJid, characterId);
    if (!owned) return null;

    const gained = Math.max(0, Math.floor(Number(amount) || 0));
    let xp = Math.max(0, Number(owned.xp) || 0) + gained;
    let level = Math.min(50, Math.max(1, Number(owned.level) || 1));
    const oldLevel = level;

    while (level < 50 && xp >= 100) {
        xp -= 100;
        level++;
    }
    if (level >= 50) xp = Math.min(xp, 99);

    s.updateCharacter.run(Number(owned.count), level, xp, userJid, characterId);
    return { count: Number(owned.count), level, xp, xpGained: gained, levelsGained: level - oldLevel };
}

function readBattle(row) {
    if (!row) return null;
    const battle = {
        groupId: row.group_id,
        status: row.status,
        challenger: row.challenger,
        target: row.target,
        challengerCharacterId: row.challenger_character_id,
        targetCharacterId: row.target_character_id,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        turn: row.turn
    };

    if (row.status === "active") {
        battle.challengerMaxHp = Number(row.challenger_max_hp);
        battle.targetMaxHp = Number(row.target_max_hp);
        battle.challengerHp = Number(row.challenger_hp);
        battle.targetHp = Number(row.target_hp);
        battle.defending = {
            [row.challenger]: Boolean(row.challenger_defending),
            [row.target]: Boolean(row.target_defending)
        };
        battle.skillUsed = {
            [row.challenger]: Boolean(row.challenger_skill_used),
            [row.target]: Boolean(row.target_skill_used)
        };
    }
    return battle;
}

function saveBattle(db, battle) {
    const defending = battle.defending || {};
    const skillUsed = battle.skillUsed || {};
    statements(db).saveBattle.run(
        battle.groupId,
        battle.status,
        battle.challenger,
        battle.target,
        battle.challengerCharacterId,
        battle.targetCharacterId ?? null,
        battle.createdAt,
        battle.updatedAt,
        battle.turn ?? null,
        battle.challengerMaxHp ?? null,
        battle.targetMaxHp ?? null,
        battle.challengerHp ?? null,
        battle.targetHp ?? null,
        defending[battle.challenger] ? 1 : 0,
        defending[battle.target] ? 1 : 0,
        skillUsed[battle.challenger] ? 1 : 0,
        skillUsed[battle.target] ? 1 : 0
    );
}

function battleExpired(battle, now) {
    const duration = battle.status === "pending" ? CHALLENGE_TIMEOUT_MS : TURN_TIMEOUT_MS;
    return Number(now) - Number(battle.updatedAt) >= duration;
}

function getBattle(db, groupJid) {
    return readBattle(statements(db).battle.get(groupJid));
}

function otherPlayer(battle, player) {
    return battle.challenger === player ? battle.target : battle.challenger;
}

function getBattleCharacter(db, userJid, characterId) {
    const character = GACHA_CHARACTERS.find(item => item.id === characterId);
    const owned = statements(db).character.get(userJid, characterId);
    return calculateStats(character, owned);
}

function finishBattle(db, battle, winner, loser, reason) {
    const winnerProfile = ensureProfile(db, winner);
    const loserProfile = ensureProfile(db, loser);
    winnerProfile.coins += 100;
    winnerProfile.wins += 1;
    loserProfile.coins += 25;
    loserProfile.losses += 1;

    const winnerCharacterId = battle.challenger === winner
        ? battle.challengerCharacterId
        : battle.targetCharacterId;
    const loserCharacterId = battle.challenger === loser
        ? battle.challengerCharacterId
        : battle.targetCharacterId;

    awardXp(db, winner, winnerCharacterId, 50);
    awardXp(db, loser, loserCharacterId, 20);
    writeProfile(db, winner, winnerProfile);
    writeProfile(db, loser, loserProfile);
    statements(db).deleteBattle.run(battle.groupId);

    return {
        ok: true,
        finished: true,
        winner,
        loser,
        reason,
        winnerReward: { coins: 100, xp: 50 },
        loserReward: { coins: 25, xp: 20 }
    };
}

function profileGet({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    if (!userJid) throw new Error("Invalid Gacha player JID.");
    return transaction(db, () => ensureProfile(db, userJid));
}

function profilePeek({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    if (!userJid) return null;
    return readProfile(db, userJid);
}

function summon({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const count = Number(payload?.count);
    const cost = Number(payload?.cost);
    const characters = payload?.characters;

    if (!userJid || ![1, 10].includes(count) || !Number.isSafeInteger(cost) || cost < 0 ||
        !Array.isArray(characters) || characters.length !== count) {
        return { ok: false, reason: "invalid_request" };
    }

    for (const item of characters) {
        if (!getCatalogCharacter(item) || !getGachaRarity(item.rarity)) {
            return { ok: false, reason: "invalid_character" };
        }
    }

    return transaction(db, () => {
        const profile = readProfile(db, userJid) || defaultProfile();
        if (profile.coins < cost) {
            return rollbackResult({
                ok: false,
                reason: "insufficient_coins",
                required: cost,
                profile
            });
        }

        ensureProfile(db, userJid);
        const pulls = [];
        for (const item of characters) {
            const character = getCatalogCharacter(item);
            const rarity = getGachaRarity(character.rarity);
            const current = statements(db).character.get(userJid, character.id);
            if (current) {
                const nextCount = Number(current.count) + 1;
                statements(db).updateCharacter.run(
                    nextCount,
                    Number(current.level),
                    Number(current.xp),
                    userJid,
                    character.id
                );
                profile.shards += rarity.shards;
                pulls.push({
                    ...character,
                    duplicate: true,
                    shardsAwarded: rarity.shards,
                    count: nextCount
                });
            } else {
                statements(db).insertCharacter.run(userJid, character.id, 1, 1, 0);
                pulls.push({
                    ...character,
                    duplicate: false,
                    shardsAwarded: 0,
                    count: 1
                });
            }
        }

        profile.coins -= cost;
        profile.pulls += count;
        writeProfile(db, userJid, profile);
        return {
            ok: true,
            pulls,
            spentCoins: cost,
            profile: readProfile(db, userJid)
        };
    });
}

function dailyClaim({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const now = Number(payload?.now);
    const reward = Number(payload?.reward);
    const cooldownMs = Number(payload?.cooldownMs);
    if (!userJid || !Number.isFinite(now) || now < 0 ||
        !Number.isSafeInteger(reward) || reward < 0 ||
        !Number.isFinite(cooldownMs) || cooldownMs < 0) {
        return { ok: false, reason: "invalid_request" };
    }

    return transaction(db, () => {
        const profile = readProfile(db, userJid) || defaultProfile();
        const previous = Number(profile.dailyClaimAt);
        if (profile.dailyClaimAt !== null && Number.isFinite(previous) && now - previous < cooldownMs) {
            return rollbackResult({
                ok: false,
                reason: "cooldown",
                resetAt: previous + cooldownMs,
                profile
            });
        }

        ensureProfile(db, userJid);
        profile.dailyClaimAt = now;
        profile.coins += reward;
        writeProfile(db, userJid, profile, now);
        return { ok: true, reward, profile: readProfile(db, userJid) };
    });
}

function equipCharacter({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const character = getCatalogCharacter(payload?.character);
    if (!userJid || !character) return { ok: false, reason: "invalid_request" };

    return transaction(db, () => {
        const profile = readProfile(db, userJid) || defaultProfile();
        const owned = profile.characters[character.id];
        if (!owned) return rollbackResult({ ok: false, reason: "not_owned", character });

        statements(db).equipped.run(character.id, Date.now(), userJid);
        profile.equippedId = character.id;
        return {
            ok: true,
            character: calculateStats(character, owned),
            profile: readProfile(db, userJid)
        };
    });
}

function trainCharacter({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const character = getCatalogCharacter(payload?.character);
    const coinsCost = Number(payload?.coinsCost);
    const shardsCost = Number(payload?.shardsCost);
    const xpGain = Number(payload?.xpGain);
    const maxLevel = Number(payload?.maxLevel);
    if (!userJid || !character || ![coinsCost, shardsCost, xpGain, maxLevel].every(Number.isFinite)) {
        return { ok: false, reason: "invalid_request" };
    }

    return transaction(db, () => {
        const profile = readProfile(db, userJid) || defaultProfile();
        const owned = profile.characters[character.id];
        if (!owned) return rollbackResult({ ok: false, reason: "not_owned" });
        if (owned.level >= maxLevel) return rollbackResult({ ok: false, reason: "max_level" });
        if (profile.coins < coinsCost) {
            return rollbackResult({ ok: false, reason: "insufficient_coins", profile });
        }
        if (profile.shards < shardsCost) {
            return rollbackResult({ ok: false, reason: "insufficient_shards", profile });
        }

        ensureProfile(db, userJid);
        profile.coins -= coinsCost;
        profile.shards -= shardsCost;
        const oldLevel = owned.level;
        const updated = awardXp(db, userJid, character.id, xpGain);
        writeProfile(db, userJid, profile);
        const refreshed = readProfile(db, userJid);
        return {
            ok: true,
            spentCoins: coinsCost,
            spentShards: shardsCost,
            levelsGained: updated.level - oldLevel,
            character: calculateStats(character, refreshed.characters[character.id]),
            profile: refreshed
        };
    });
}

function sellCharacter({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const character = getCatalogCharacter(payload?.character);
    const amount = Number(payload?.quantity);
    if (!userJid || !character || !Number.isSafeInteger(amount) || amount <= 0) {
        return { ok: false, reason: "invalid_request" };
    }

    return transaction(db, () => {
        const profile = readProfile(db, userJid) || defaultProfile();
        const owned = profile.characters[character.id];
        if (!owned) return rollbackResult({ ok: false, reason: "not_owned" });

        const ownedCount = Math.max(1, Math.floor(Number(owned.count) || 1));
        if (amount > ownedCount) {
            return rollbackResult({ ok: false, reason: "insufficient_count", available: ownedCount });
        }
        if (profile.equippedId === character.id && amount >= ownedCount) {
            return rollbackResult({ ok: false, reason: "equipped", available: ownedCount });
        }

        const soldCharacter = calculateStats(character, owned);
        const pricePerUnit = calculateCharacterSellPrice(character, owned);
        const totalPrice = pricePerUnit * amount;
        if (!Number.isSafeInteger(totalPrice)) return rollbackResult({ ok: false, reason: "invalid_value" });

        ensureProfile(db, userJid);
        if (amount === ownedCount) {
            statements(db).deleteCharacter.run(userJid, character.id);
        } else {
            statements(db).updateCharacter.run(
                ownedCount - amount,
                owned.level,
                owned.xp,
                userJid,
                character.id
            );
        }
        profile.coins += totalPrice;
        writeProfile(db, userJid, profile);

        return {
            ok: true,
            character: soldCharacter,
            quantity: amount,
            pricePerUnit,
            totalPrice,
            remainingCount: ownedCount - amount,
            profile: readProfile(db, userJid)
        };
    });
}

function creditProfile({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    if (!userJid) throw new Error("Invalid Gacha player JID.");
    return transaction(db, () => {
        const profile = ensureProfile(db, userJid);
        profile.coins += Math.max(0, Math.floor(Number(payload?.coins) || 0));
        profile.wins += Math.max(0, Math.floor(Number(payload?.wins) || 0));
        profile.losses += Math.max(0, Math.floor(Number(payload?.losses) || 0));
        writeProfile(db, userJid, profile);
        return readProfile(db, userJid);
    });
}

function awardCharacterExperience({ db, payload }) {
    const userJid = normalizeUserJid(payload?.userJid);
    const character = getCatalogCharacter(payload?.character);
    if (!userJid || !character) return null;
    return transaction(db, () => {
        const existing = readProfile(db, userJid);
        if (!existing?.characters[character.id]) return rollbackResult(null);
        const owned = awardXp(db, userJid, character.id, payload?.amount);
        return calculateStats(character, readProfile(db, userJid).characters[character.id]) && {
            ...calculateStats(character, readProfile(db, userJid).characters[character.id]),
            xpGained: owned.xpGained,
            levelsGained: owned.levelsGained
        };
    });
}

function leaderboard({ db, payload }) {
    const requested = Math.floor(Number(payload?.limit) || 10);
    const limit = Math.min(30, Math.max(1, requested));
    return statements(db).leaderboard.all(limit).map(row => ({
        id: row.user_jid,
        coins: Number(row.coins) || 0,
        shards: Number(row.shards) || 0,
        wins: Number(row.wins) || 0,
        losses: Number(row.losses) || 0,
        pulls: Number(row.pulls) || 0,
        collection: Number(row.collection) || 0,
        levels: Number(row.levels) || 0
    }));
}

function createBattle({ db, payload }) {
    const groupId = normalizeGroupJid(payload?.groupId);
    const challenger = normalizeUserJid(payload?.challenger);
    const target = normalizeUserJid(payload?.target);
    const now = Number(payload?.now);
    if (!groupId || !challenger || !target || !Number.isFinite(now)) {
        return { ok: false, reason: "invalid_input" };
    }
    if (challenger === target) return { ok: false, reason: "self_challenge" };

    return transaction(db, () => {
        const current = getBattle(db, groupId);
        if (current && battleExpired(current, now)) statements(db).deleteBattle.run(groupId);
        else if (current) return rollbackResult({ ok: false, reason: "battle_exists" });

        const challengerProfile = readProfile(db, challenger);
        if (!challengerProfile?.equippedId ||
            !getBattleCharacter(db, challenger, challengerProfile.equippedId)) {
            return rollbackResult({ ok: false, reason: "challenger_not_equipped" });
        }

        const battle = {
            groupId,
            status: "pending",
            challenger,
            target,
            challengerCharacterId: challengerProfile.equippedId,
            targetCharacterId: null,
            createdAt: now,
            updatedAt: now,
            turn: null
        };
        saveBattle(db, battle);
        return { ok: true, battle };
    });
}

function respondBattle({ db, payload }) {
    const groupId = normalizeGroupJid(payload?.groupId);
    const target = normalizeUserJid(payload?.target);
    const now = Number(payload?.now);
    const accept = payload?.accept === true;
    if (!groupId || !target || !Number.isFinite(now)) return { ok: false, reason: "invalid_input" };

    return transaction(db, () => {
        const battle = getBattle(db, groupId);
        if (!battle || battle.status !== "pending") {
            return rollbackResult({ ok: false, reason: "no_pending_challenge" });
        }
        if (battle.target !== target) return rollbackResult({ ok: false, reason: "not_target" });
        if (battleExpired(battle, now)) {
            statements(db).deleteBattle.run(groupId);
            return { ok: false, reason: "expired" };
        }
        if (!accept) {
            statements(db).deleteBattle.run(groupId);
            return { ok: true, rejected: true };
        }

        const challengerProfile = readProfile(db, battle.challenger);
        const targetProfile = readProfile(db, target);
        const challengerCharacter = getBattleCharacter(db, battle.challenger, battle.challengerCharacterId);
        const targetCharacter = targetProfile?.equippedId
            ? getBattleCharacter(db, target, targetProfile.equippedId)
            : null;
        if (!challengerCharacter) {
            return rollbackResult({ ok: false, reason: "challenger_not_equipped" });
        }
        if (!targetCharacter) return rollbackResult({ ok: false, reason: "target_not_equipped" });

        battle.status = "active";
        battle.targetCharacterId = targetProfile.equippedId;
        battle.challengerMaxHp = challengerCharacter.hp;
        battle.targetMaxHp = targetCharacter.hp;
        battle.challengerHp = challengerCharacter.hp;
        battle.targetHp = targetCharacter.hp;
        battle.turn = battle.challenger;
        battle.defending = { [battle.challenger]: false, [battle.target]: false };
        battle.skillUsed = { [battle.challenger]: false, [battle.target]: false };
        battle.updatedAt = now;
        saveBattle(db, battle);
        return { ok: true, battle };
    });
}

function performBattleAction({ db, payload }) {
    const groupId = normalizeGroupJid(payload?.groupId);
    const actor = normalizeUserJid(payload?.actor);
    const action = payload?.action;
    const now = Number(payload?.now);
    if (!groupId || !actor || !Number.isFinite(now)) return { ok: false, reason: "invalid_input" };

    return transaction(db, () => {
        const battle = getBattle(db, groupId);
        if (!battle || battle.status !== "active") {
            return rollbackResult({ ok: false, reason: "no_active_battle" });
        }
        if (actor !== battle.challenger && actor !== battle.target) {
            return rollbackResult({ ok: false, reason: "not_participant" });
        }
        if (battleExpired(battle, now)) {
            statements(db).deleteBattle.run(groupId);
            return { ok: false, reason: "expired" };
        }
        if (action === "status") return rollbackResult({ ok: true, battle });
        if (action === "fugir") {
            return finishBattle(db, battle, otherPlayer(battle, actor), actor, "forfeit");
        }
        if (!["atacar", "habilidade", "defender"].includes(action)) {
            return rollbackResult({ ok: false, reason: "invalid_action" });
        }
        if (battle.turn !== actor) return rollbackResult({ ok: false, reason: "not_your_turn" });

        const opponent = otherPlayer(battle, actor);
        const actorCharacterId = battle.challenger === actor
            ? battle.challengerCharacterId
            : battle.targetCharacterId;
        const opponentCharacterId = battle.challenger === opponent
            ? battle.challengerCharacterId
            : battle.targetCharacterId;
        const actorCharacter = getBattleCharacter(db, actor, actorCharacterId);
        const opponentCharacter = getBattleCharacter(db, opponent, opponentCharacterId);
        if (!actorCharacter || !opponentCharacter) {
            return rollbackResult({ ok: false, reason: "character_missing" });
        }

        if (action === "defender") {
            battle.defending[actor] = true;
            battle.turn = opponent;
            battle.updatedAt = now;
            saveBattle(db, battle);
            return { ok: true, defended: true, battle };
        }
        if (action === "habilidade" && battle.skillUsed[actor]) {
            return rollbackResult({ ok: false, reason: "skill_used" });
        }

        let damage = action === "habilidade"
            ? Math.max(1, Math.floor(actorCharacter.atk * 1.5) - opponentCharacter.def)
            : Math.max(1, actorCharacter.atk - Math.floor(opponentCharacter.def / 2));
        if (battle.defending[opponent]) {
            damage = Math.max(1, Math.floor(damage / 2));
            battle.defending[opponent] = false;
        }
        if (action === "habilidade") battle.skillUsed[actor] = true;

        const hpKey = battle.challenger === opponent ? "challengerHp" : "targetHp";
        battle[hpKey] = Math.max(0, battle[hpKey] - damage);
        battle.updatedAt = now;
        if (battle[hpKey] <= 0) return finishBattle(db, battle, actor, opponent, action);

        battle.turn = opponent;
        saveBattle(db, battle);
        return { ok: true, damage, action, battle };
    });
}

function getBattleOperation({ db, payload }) {
    const groupId = normalizeGroupJid(payload?.groupId);
    const now = Number(payload?.now);
    if (!groupId || !Number.isFinite(now)) return null;

    return transaction(db, () => {
        const battle = getBattle(db, groupId);
        if (!battle) return rollbackResult(null);
        if (battleExpired(battle, now)) {
            statements(db).deleteBattleIfSame.run(groupId, battle.status, battle.updatedAt);
            return null;
        }
        return rollbackResult(battle);
    });
}

export function createGachaOperations() {
    return new Map([
        ["gacha.profile.get", profileGet],
        ["gacha.profile.peek", profilePeek],
        ["gacha.summon", summon],
        ["gacha.daily.claim", dailyClaim],
        ["gacha.character.equip", equipCharacter],
        ["gacha.character.train", trainCharacter],
        ["gacha.character.sell", sellCharacter],
        ["gacha.profile.credit", creditProfile],
        ["gacha.character.award_xp", awardCharacterExperience],
        ["gacha.leaderboard.get", leaderboard],
        ["gacha.battle.create", createBattle],
        ["gacha.battle.respond", respondBattle],
        ["gacha.battle.action", performBattleAction],
        ["gacha.battle.get", getBattleOperation]
    ]);
}
