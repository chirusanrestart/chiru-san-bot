export const aiPreferencesMemoryMigration = {
    version: 8,
    name: "ai-preferences-short-memory",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS ai_model_preferences (
                user_jid TEXT PRIMARY KEY,
                model_name TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_short_memory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_jid TEXT NOT NULL,
                sequence INTEGER NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                UNIQUE (user_jid, sequence)
            );

            CREATE INDEX IF NOT EXISTS idx_ai_short_memory_user_sequence
                ON ai_short_memory(user_jid, sequence DESC);
        `);
    }
};
