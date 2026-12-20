export const commandLimitsMigration = {
    version: 6,
    name: "command-limits",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS group_command_settings (
                group_jid TEXT NOT NULL,
                command_name TEXT NOT NULL,
                enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (group_jid, command_name)
            );

            CREATE TABLE IF NOT EXISTS group_rank_limits (
                group_jid TEXT PRIMARY KEY,
                max_requests INTEGER CHECK (
                    max_requests IS NULL OR max_requests BETWEEN 1 AND 100
                ),
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS rank_usage_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                group_jid TEXT NOT NULL,
                user_jid TEXT NOT NULL,
                used_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_rank_usage_group_user_time
                ON rank_usage_events(group_jid, user_jid, used_at);
        `);
    }
};
