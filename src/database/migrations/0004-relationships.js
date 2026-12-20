export const relationshipsMigration = {
    version: 4,
    name: "relationships",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS group_relationships (
                group_jid TEXT NOT NULL,
                user_jid TEXT NOT NULL,
                relationship_type TEXT NOT NULL CHECK (relationship_type IN ('marriage', 'lover')),
                partner_jid TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (group_jid, user_jid, relationship_type)
            );

            CREATE INDEX IF NOT EXISTS idx_group_relationship_partner
                ON group_relationships(group_jid, relationship_type, partner_jid);
        `);
    }
};
