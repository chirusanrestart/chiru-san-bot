export const multiRpgMigration = {
    version: 3,
    name: "multirpg",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS multirpg_profiles (
                world_id TEXT NOT NULL,
                user_jid TEXT NOT NULL,
                coins INTEGER NOT NULL DEFAULT 300,
                shards INTEGER NOT NULL DEFAULT 0,
                unlocks INTEGER NOT NULL DEFAULT 0,
                wins INTEGER NOT NULL DEFAULT 0,
                losses INTEGER NOT NULL DEFAULT 0,
                daily_at INTEGER,
                equipped_character_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (world_id, user_jid)
            );

            CREATE TABLE IF NOT EXISTS multirpg_characters (
                world_id TEXT NOT NULL,
                user_jid TEXT NOT NULL,
                character_id TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 1 CHECK (count > 0),
                level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 50),
                xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
                PRIMARY KEY (world_id, user_jid, character_id),
                FOREIGN KEY (world_id, user_jid)
                    REFERENCES multirpg_profiles(world_id, user_jid)
                    ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_multirpg_profiles_leaderboard
                ON multirpg_profiles(world_id, wins DESC, unlocks DESC);

            CREATE TABLE IF NOT EXISTS multirpg_battles (
                world_id TEXT NOT NULL,
                group_jid TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
                from_jid TEXT NOT NULL,
                to_jid TEXT NOT NULL,
                from_character_id TEXT NOT NULL,
                to_character_id TEXT,
                created_at INTEGER NOT NULL,
                hp_a INTEGER,
                hp_b INTEGER,
                turn_jid TEXT,
                guard_a INTEGER NOT NULL DEFAULT 0 CHECK (guard_a IN (0, 1)),
                guard_b INTEGER NOT NULL DEFAULT 0 CHECK (guard_b IN (0, 1)),
                skill_a INTEGER NOT NULL DEFAULT 0 CHECK (skill_a IN (0, 1)),
                skill_b INTEGER NOT NULL DEFAULT 0 CHECK (skill_b IN (0, 1)),
                PRIMARY KEY (world_id, group_jid)
            );

            CREATE INDEX IF NOT EXISTS idx_multirpg_battles_status
                ON multirpg_battles(world_id, status, created_at);
        `);
    }
};
