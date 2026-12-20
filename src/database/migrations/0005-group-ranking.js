export const groupRankingMigration = {
    version: 5,
    name: "group-ranking",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS group_rankings (
                group_jid TEXT PRIMARY KEY,
                total_messages INTEGER NOT NULL DEFAULT 0,
                first_message_at TEXT,
                last_message_at TEXT
            );

            CREATE TABLE IF NOT EXISTS group_ranking_members (
                group_jid TEXT NOT NULL,
                participant_jid TEXT NOT NULL,
                display_name TEXT NOT NULL DEFAULT '',
                messages INTEGER NOT NULL DEFAULT 0,
                commands INTEGER NOT NULL DEFAULT 0,
                first_message_at TEXT,
                last_message_at TEXT,
                is_bot INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
                PRIMARY KEY (group_jid, participant_jid),
                FOREIGN KEY (group_jid) REFERENCES group_rankings(group_jid) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS group_ranking_types (
                group_jid TEXT NOT NULL,
                message_type TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (group_jid, message_type),
                FOREIGN KEY (group_jid) REFERENCES group_rankings(group_jid) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS group_ranking_member_types (
                group_jid TEXT NOT NULL,
                participant_jid TEXT NOT NULL,
                message_type TEXT NOT NULL,
                count INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (group_jid, participant_jid, message_type),
                FOREIGN KEY (group_jid, participant_jid)
                    REFERENCES group_ranking_members(group_jid, participant_jid)
                    ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_group_ranking_members_sort
                ON group_ranking_members(group_jid, messages DESC, participant_jid);
        `);
    }
};
