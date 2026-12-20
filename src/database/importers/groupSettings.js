import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validGroup(value) {
    return typeof value === "string" && /^\d+(?:-\d+)?@g\.us$/.test(value.trim())
        ? value.trim()
        : "";
}

function readSource(file, label) {
    const source = path.resolve(file);
    if (!existsSync(source)) return null;
    const raw = readFileSync(source, "utf8");
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`JSON legado de ${label} inválido em ${source}: ${error.message}`);
    }
    if (!isRecord(parsed)) throw new Error(`JSON legado de ${label} precisa conter um objeto.`);
    return { source, raw, parsed };
}

function imported(database, source) {
    return Boolean(database.prepare(
        "SELECT 1 FROM legacy_imports WHERE source = ?"
    ).get(source));
}

function mapFrom(parsed) {
    if (isRecord(parsed.groups)) return parsed.groups;
    if (isRecord(parsed.settings)) return parsed.settings;
    if (isRecord(parsed.data)) return parsed.data;
    return Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== "version" && key !== "updatedAt"));
}

function booleanValue(value, source, group) {
    if (typeof value === "boolean") return value;
    if (value === 0 || value === 1) return value === 1;
    if (isRecord(value)) {
        for (const key of ["enabled", "active", "isEnabled"]) {
            if (typeof value[key] === "boolean") return value[key];
        }
        if (typeof value.disabled === "boolean") return !value.disabled;
    }
    throw new Error(`Valor de configuração inválido para ${group} em ${source}.`);
}

function importBooleanMap(database, file, label, settingKey, useEnabledGroups = false) {
    const data = readSource(file, label);
    if (!data) return { imported: false, reason: "missing", source: path.resolve(file) };
    const { source, raw, parsed } = data;
    if (imported(database, source)) return { imported: false, reason: "already_imported", source };

    let entries;
    if (useEnabledGroups && Array.isArray(parsed.enabledGroups)) {
        entries = Object.fromEntries(parsed.enabledGroups.map(group => [group, true]));
    } else {
        entries = mapFrom(parsed);
    }

    const insert = database.prepare(`
        INSERT INTO group_settings (group_jid, setting_key, enabled, updated_at)
        VALUES (?, ?, ?, ?)
    `);
    database.exec("BEGIN IMMEDIATE;");
    try {
        if (imported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }
        const now = Date.now();
        let rowCount = 0;
        for (const [originalGroup, value] of Object.entries(entries)) {
            const groupJid = validGroup(originalGroup);
            if (!groupJid) throw new Error(`JID de grupo inválido em ${source}: ${originalGroup}.`);
            insert.run(groupJid, settingKey, booleanValue(value, source, groupJid) ? 1 : 0, now);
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

export function importLegacyGroupState(database) {
    return importBooleanMap(database, process.env.GROUP_STATE_FILE?.trim() || "data/group-states.json", "estado dos grupos", "bot_enabled");
}

export function importLegacyWelcomeSettings(database) {
    return importBooleanMap(
        database,
        process.env.WELCOME_SETTINGS_FILE?.trim() || "data/group-welcome.json",
        "configurações de boas-vindas",
        "welcome_enabled"
    );
}

export function importLegacyAutoSticker(database) {
    return importBooleanMap(
        database,
        process.env.AUTOSTICKER_SETTINGS_FILE?.trim() || "src/data/autosticker.json",
        "configurações de auto-sticker",
        "autosticker_enabled",
        true
    );
}

export function importLegacyMenuSettings(database) {
    const data = readSource(process.env.MENU_SETTINGS_FILE?.trim() || "data/menu-settings.json", "configurações do menu");
    if (!data) return { imported: false, reason: "missing", source: path.resolve("data/menu-settings.json") };
    const { source, raw, parsed } = data;
    if (imported(database, source)) return { imported: false, reason: "already_imported", source };

    const entries = mapFrom(parsed);
    const insert = database.prepare(`
        INSERT INTO menu_settings (group_jid, menu_name, updated_at)
        VALUES (?, ?, ?)
    `);
    database.exec("BEGIN IMMEDIATE;");
    try {
        if (imported(database, source)) {
            database.exec("ROLLBACK;");
            return { imported: false, reason: "already_imported", source };
        }

        const now = Date.now();
        let rowCount = 0;
        for (const [originalGroup, value] of Object.entries(entries)) {
            const groupJid = validGroup(originalGroup);
            if (!groupJid) throw new Error(`JID inválido nas configurações do menu: ${originalGroup}.`);
            const name = typeof value === "string"
                ? value
                : isRecord(value)
                    ? value.name ?? value.menuName ?? value.value
                    : null;
            if (typeof name !== "string" || !name.trim()) {
                throw new Error(`Nome de menu inválido para o grupo ${groupJid}.`);
            }
            insert.run(groupJid, name.trim().slice(0, 80), now);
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
