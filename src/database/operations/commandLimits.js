const WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_LIMIT = 3;

const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;

    cached = {
        commandSetting: db.prepare(`
            SELECT enabled FROM group_command_settings
            WHERE group_jid = ? AND command_name = ?
        `),
        commandSettings: db.prepare(`
            SELECT command_name, enabled FROM group_command_settings
            WHERE group_jid = ? ORDER BY command_name
        `),
        setCommand: db.prepare(`
            INSERT INTO group_command_settings (group_jid, command_name, enabled, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(group_jid, command_name) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
        `),
        rankLimit: db.prepare(`
            SELECT max_requests FROM group_rank_limits WHERE group_jid = ?
        `),
        setRankLimit: db.prepare(`
            INSERT INTO group_rank_limits (group_jid, max_requests, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(group_jid) DO UPDATE SET
                max_requests = excluded.max_requests,
                updated_at = excluded.updated_at
        `),
        deleteExpiredUsage: db.prepare(`
            DELETE FROM rank_usage_events WHERE group_jid = ? AND used_at <= ?
        `),
        countUsage: db.prepare(`
            SELECT COUNT(*) AS count, MIN(used_at) AS first_used_at
            FROM rank_usage_events
            WHERE group_jid = ? AND user_jid = ? AND used_at > ?
        `),
        insertUsage: db.prepare(`
            INSERT INTO rank_usage_events (group_jid, user_jid, used_at)
            VALUES (?, ?, ?)
        `)
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function validGroup(value) {
    return typeof value === "string" && /^\d+(?:-\d+)?@g\.us$/.test(value);
}

function transaction(db, operation) {
    db.exec("BEGIN IMMEDIATE;");
    try {
        const result = operation();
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

function getCommandEnabled({ db, payload }) {
    const groupJid = payload?.groupJid;
    const commandName = payload?.commandName;
    if (!validGroup(groupJid) || typeof commandName !== "string" || !commandName) {
        return true;
    }
    const row = statements(db).commandSetting.get(groupJid, commandName);
    return row ? Number(row.enabled) !== 0 : true;
}

function getGroupCommandSettings({ db, payload }) {
    const groupJid = payload?.groupJid;
    if (!validGroup(groupJid)) return {};
    return Object.fromEntries(
        statements(db).commandSettings.all(groupJid)
            .map(row => [row.command_name, Number(row.enabled) !== 0])
    );
}

function setCommandEnabled({ db, payload }) {
    const groupJid = payload?.groupJid;
    const commandName = payload?.commandName;
    if (!validGroup(groupJid) || typeof commandName !== "string" || !commandName) {
        throw new Error("Invalid group command setting.");
    }
    transaction(db, () => {
        statements(db).setCommand.run(
            groupJid,
            commandName,
            payload.enabled === true ? 1 : 0,
            Number(payload.now) || Date.now()
        );
    });
    return true;
}

function getRankLimit({ db, payload }) {
    const groupJid = payload?.groupJid;
    if (!validGroup(groupJid)) throw new Error("Invalid group JID for Rank limit.");
    const row = statements(db).rankLimit.get(groupJid);
    if (!row) {
        return { limit: DEFAULT_LIMIT, windowMs: WINDOW_MS, isDefault: true };
    }

    const limit = row.max_requests === null ? null : Number(row.max_requests);
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
        throw new Error("Saved Rank limit configuration is invalid.");
    }
    return { limit, windowMs: WINDOW_MS, isDefault: false };
}

function setRankLimit({ db, payload }) {
    const groupJid = payload?.groupJid;
    const limit = payload?.limit;
    if (!validGroup(groupJid) ||
        (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100))) {
        throw new Error("Invalid Rank limit configuration.");
    }

    transaction(db, () => {
        statements(db).setRankLimit.run(
            groupJid,
            limit,
            Number(payload.now) || Date.now()
        );
    });
    return true;
}

function consumeRankUsage({ db, payload }) {
    const groupJid = payload?.groupJid;
    const userJid = payload?.userJid;
    const isOwner = payload?.isOwner === true;
    const now = Number(payload?.now);
    if (!validGroup(groupJid) || typeof userJid !== "string" || !userJid.includes("@") ||
        !Number.isFinite(now) || now < 0) {
        throw new Error("Invalid Rank usage request.");
    }

    return transaction(db, () => {
        const s = statements(db);
        const row = s.rankLimit.get(groupJid);
        const limit = !row
            ? DEFAULT_LIMIT
            : row.max_requests === null ? null : Number(row.max_requests);

        if (isOwner) {
            return {
                allowed: true,
                limit,
                remaining: null,
                resetAt: null,
                bypassed: true
            };
        }

        if (limit === null) {
            return {
                allowed: true,
                limit: null,
                remaining: null,
                resetAt: null,
                bypassed: false
            };
        }

        const cutoff = now - WINDOW_MS;
        s.deleteExpiredUsage.run(groupJid, cutoff);
        const usage = s.countUsage.get(groupJid, userJid, cutoff);
        const usedCount = Number(usage.count) || 0;

        if (usedCount >= limit) {
            return {
                allowed: false,
                limit,
                remaining: 0,
                resetAt: Number(usage.first_used_at) + WINDOW_MS,
                bypassed: false
            };
        }

        s.insertUsage.run(groupJid, userJid, now);
        const total = usedCount + 1;
        return {
            allowed: true,
            limit,
            remaining: Math.max(0, limit - total),
            resetAt: (usedCount > 0 ? Number(usage.first_used_at) : now) + WINDOW_MS,
            bypassed: false
        };
    });
}

export function createCommandLimitOperations() {
    return new Map([
        ["command.enabled.get", getCommandEnabled],
        ["command.enabled.get_group", getGroupCommandSettings],
        ["command.enabled.set", setCommandEnabled],
        ["rank.limit.get", getRankLimit],
        ["rank.limit.set", setRankLimit],
        ["rank.usage.consume", consumeRankUsage]
    ]);
}
