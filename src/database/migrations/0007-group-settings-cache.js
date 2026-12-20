export const groupSettingsCacheMigration = {
    version: 7,
    name: "group-settings-cache",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS group_settings (
                group_jid TEXT NOT NULL,
                setting_key TEXT NOT NULL CHECK (
                    setting_key IN ('bot_enabled', 'welcome_enabled', 'autosticker_enabled')
                ),
                enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (group_jid, setting_key)
            );

            CREATE TABLE IF NOT EXISTS menu_settings (
                group_jid TEXT PRIMARY KEY,
                menu_name TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS group_metadata_cache (
                cache_key TEXT PRIMARY KEY,
                value_json TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_group_metadata_cache_expiry
                ON group_metadata_cache(expires_at);
        `);
    }
};
