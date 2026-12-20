export const gachaMigration = {
    version: 2,
    name: "gacha",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS gacha_profiles (
                user_jid TEXT PRIMARY KEY,
                coins INTEGER NOT NULL DEFAULT 300,
                shards INTEGER NOT NULL DEFAULT 0,
                pulls INTEGER NOT NULL DEFAULT 0,
                wins INTEGER NOT NULL DEFAULT 0,
                losses INTEGER NOT NULL DEFAULT 0,
                daily_claim_at INTEGER,
                equipped_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gacha_characters (
                user_jid TEXT NOT NULL,
                character_id TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 1 CHECK (count > 0),
                level INTEGER NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 50),
                xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
                PRIMARY KEY (user_jid, character_id),
                FOREIGN KEY (user_jid) REFERENCES gacha_profiles(user_jid) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_gacha_profiles_leaderboard
                ON gacha_profiles(wins DESC, pulls DESC);

            CREATE TABLE IF NOT EXISTS gacha_battles (
                group_id TEXT PRIMARY KEY,
                status TEXT NOT NULL CHECK (status IN ('pending', 'active')),
                challenger TEXT NOT NULL,
                target TEXT NOT NULL,
                challenger_character_id TEXT NOT NULL,
                target_character_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                turn TEXT,
                challenger_max_hp INTEGER,
                target_max_hp INTEGER,
                challenger_hp INTEGER,
                target_hp INTEGER,
                challenger_defending INTEGER NOT NULL DEFAULT 0 CHECK (challenger_defending IN (0, 1)),
                target_defending INTEGER NOT NULL DEFAULT 0 CHECK (target_defending IN (0, 1)),
                challenger_skill_used INTEGER NOT NULL DEFAULT 0 CHECK (challenger_skill_used IN (0, 1)),
                target_skill_used INTEGER NOT NULL DEFAULT 0 CHECK (target_skill_used IN (0, 1))
            );

            CREATE INDEX IF NOT EXISTS idx_gacha_battles_status_updated
                ON gacha_battles(status, updated_at);
        `);
    }
};
