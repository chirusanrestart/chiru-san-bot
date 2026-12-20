export const coreMigration = {
    version: 1,
    name: "core",
    up(database) {
        database.exec(`
            CREATE TABLE IF NOT EXISTS legacy_imports (
                source TEXT PRIMARY KEY,
                imported_at INTEGER NOT NULL,
                checksum TEXT NOT NULL,
                row_count INTEGER NOT NULL CHECK (row_count >= 0)
            );
        `);
    }
};
