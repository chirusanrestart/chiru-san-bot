const statementsByDatabase = new WeakMap();

function statements(db) {
    let cached = statementsByDatabase.get(db);
    if (cached) return cached;

    cached = {
        setting: db.prepare(`
            SELECT enabled FROM group_settings
            WHERE group_jid = ? AND setting_key = ?
        `),
        setSetting: db.prepare(`
            INSERT INTO group_settings (group_jid, setting_key, enabled, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(group_jid, setting_key) DO UPDATE SET
                enabled = excluded.enabled,
                updated_at = excluded.updated_at
        `),
        menuName: db.prepare(
            "SELECT menu_name FROM menu_settings WHERE group_jid = ?"
        ),
        setMenuName: db.prepare(`
            INSERT INTO menu_settings (group_jid, menu_name, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(group_jid) DO UPDATE SET
                menu_name = excluded.menu_name,
                updated_at = excluded.updated_at
        `),
        cache: db.prepare(`
            SELECT value_json, expires_at
            FROM group_metadata_cache
            WHERE cache_key = ? AND expires_at > ?
        `),
        setCache: db.prepare(`
            INSERT INTO group_metadata_cache (cache_key, value_json, expires_at, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(cache_key) DO UPDATE SET
                value_json = excluded.value_json,
                expires_at = excluded.expires_at,
                updated_at = excluded.updated_at
        `),
        deleteExpiredCache: db.prepare(
            "DELETE FROM group_metadata_cache WHERE expires_at <= ?"
        )
    };
    statementsByDatabase.set(db, cached);
    return cached;
}

function validGroup(value) {
    return typeof value === "string" && /^\d+(?:-\d+)?@g\.us$/.test(value);
}

function getSetting({ db, payload }) {
    const groupJid = payload?.groupJid;
    const settingKey = payload?.settingKey;
    if (!validGroup(groupJid)) return null;
    const row = statements(db).setting.get(groupJid, settingKey);
    return row ? Number(row.enabled) !== 0 : null;
}

function setSetting({ db, payload }) {
    const groupJid = payload?.groupJid;
    const settingKey = payload?.settingKey;
    if (!validGroup(groupJid) ||
        !["bot_enabled", "welcome_enabled", "autosticker_enabled"].includes(settingKey)) {
        throw new Error("Invalid group setting.");
    }
    statements(db).setSetting.run(
        groupJid,
        settingKey,
        payload.enabled === true ? 1 : 0,
        Number(payload.now) || Date.now()
    );
    return true;
}

function getMenuName({ db, payload }) {
    const groupJid = payload?.groupJid;
    if (!validGroup(groupJid)) return null;
    return statements(db).menuName.get(groupJid)?.menu_name ?? null;
}

function setMenuName({ db, payload }) {
    const groupJid = payload?.groupJid;
    const menuName = payload?.menuName;
    if (!validGroup(groupJid) || typeof menuName !== "string" || !menuName.trim()) {
        throw new Error("Invalid group menu setting.");
    }
    statements(db).setMenuName.run(
        groupJid,
        menuName.trim().slice(0, 80),
        Number(payload.now) || Date.now()
    );
    return true;
}

function getGroupMetadata({ db, payload }) {
    const key = payload?.key;
    const now = Number(payload?.now) || Date.now();
    if (typeof key !== "string" || !key) return null;
    const row = statements(db).cache.get(key, now);
    if (!row) return null;
    try {
        return JSON.parse(row.value_json);
    } catch {
        return null;
    }
}

function setGroupMetadata({ db, payload }) {
    const key = payload?.key;
    const value = payload?.value;
    const expiresAt = Number(payload?.expiresAt);
    if (typeof key !== "string" || !key ||
        typeof value !== "string" ||
        !Number.isFinite(expiresAt) || expiresAt <= 0) {
        throw new Error("Invalid group metadata cache entry.");
    }
    statements(db).setCache.run(
        key,
        value,
        Math.trunc(expiresAt),
        Number(payload.now) || Date.now()
    );
    return true;
}

function deleteExpiredMetadata({ db, payload }) {
    const now = Number(payload?.now) || Date.now();
    const result = statements(db).deleteExpiredCache.run(now);
    return Number(result.changes) || 0;
}

export function createGroupSettingsOperations() {
    return new Map([
        ["group.setting.get", getSetting],
        ["group.setting.set", setSetting],
        ["menu.name.get", getMenuName],
        ["menu.name.set", setMenuName],
        ["groupMetadataCache.get", getGroupMetadata],
        ["groupMetadataCache.set", setGroupMetadata],
        ["groupMetadataCache.deleteExpired", deleteExpiredMetadata]
    ]);
}
