export const characterLongTermMemoryMigration = {
    version: 9,
    name: "character-long-term-memory-and-leases",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS database_leases (
                lease_key TEXT PRIMARY KEY,
                owner_token TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_database_leases_expiry
                ON database_leases(expires_at);

            CREATE TABLE IF NOT EXISTS character_long_term_memory (
                user_id TEXT NOT NULL,
                chat_id TEXT NOT NULL,
                character_id TEXT NOT NULL,
                turn_count INTEGER NOT NULL DEFAULT 0,
                last_extracted_turn INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (user_id, chat_id, character_id)
            );

            CREATE TABLE IF NOT EXISTS character_long_term_memories (
                user_id TEXT NOT NULL,
                chat_id TEXT NOT NULL,
                character_id TEXT NOT NULL,
                position INTEGER NOT NULL,
                memory_text TEXT NOT NULL,
                PRIMARY KEY (user_id, chat_id, character_id, position),
                FOREIGN KEY (user_id, chat_id, character_id)
                    REFERENCES character_long_term_memory(user_id, chat_id, character_id)
                    ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_character_long_term_user
                ON character_long_term_memory(user_id);
        `);
    }
};
