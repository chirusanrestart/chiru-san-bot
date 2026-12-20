import { coreMigration } from "./0001-core.js";
import { gachaMigration } from "./0002-gacha.js";
import { multiRpgMigration } from "./0003-multirpg.js";
import { relationshipsMigration } from "./0004-relationships.js";
import { groupRankingMigration } from "./0005-group-ranking.js";
import { commandLimitsMigration } from "./0006-command-limits.js";
import { groupSettingsCacheMigration } from "./0007-group-settings-cache.js";
import { aiPreferencesMemoryMigration } from "./0008-ai-preferences-memory.js";
import { characterLongTermMemoryMigration } from "./0009-character-long-term-memory.js";

export const databaseMigrations = Object.freeze([coreMigration, gachaMigration, multiRpgMigration, relationshipsMigration, groupRankingMigration, commandLimitsMigration, groupSettingsCacheMigration, aiPreferencesMemoryMigration, characterLongTermMemoryMigration]);

function validateMigrations(migrations) {
    if (!Array.isArray(migrations)) {
        throw new TypeError("Database migrations must be provided as an array.");
    }

    const versions = new Set();
    for (const migration of migrations) {
        if (!migration || !Number.isSafeInteger(migration.version) || migration.version < 1) {
            throw new TypeError("Each database migration must have a positive integer version.");
        }
        if (typeof migration.name !== "string" || !migration.name.trim()) {
            throw new TypeError(`Database migration ${migration.version} must have a name.`);
        }
        if (typeof migration.up !== "function") {
            throw new TypeError(`Database migration ${migration.version} must export an up(database) function.`);
        }
        if (versions.has(migration.version)) {
            throw new Error(`Duplicate database migration version: ${migration.version}.`);
        }
        versions.add(migration.version);
    }

    return [...migrations].sort((left, right) => left.version - right.version);
}

export function applyMigrations(database, migrations = databaseMigrations) {
    if (!database || typeof database.exec !== "function" || typeof database.prepare !== "function") {
        throw new TypeError("applyMigrations requires an open SQLite DatabaseSync instance.");
    }

    const orderedMigrations = validateMigrations(migrations);

    database.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at INTEGER NOT NULL
        );
    `);

    const findApplied = database.prepare(
        "SELECT name FROM schema_migrations WHERE version = ?"
    );
    const recordApplied = database.prepare(
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)"
    );

    for (const migration of orderedMigrations) {
        const applied = findApplied.get(migration.version);
        if (applied) {
            if (applied.name !== migration.name) {
                throw new Error(
                    `Database migration ${migration.version} was already applied as "${applied.name}", not "${migration.name}".`
                );
            }
            continue;
        }

        database.exec("BEGIN IMMEDIATE;");
        try {
            migration.up(database);
            recordApplied.run(migration.version, migration.name, Date.now());
            database.exec("COMMIT;");
        } catch (error) {
            try {
                database.exec("ROLLBACK;");
            } catch (rollbackError) {
                error.rollbackError = rollbackError;
            }
            throw error;
        }
    }

    return database.prepare(
        "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
    ).all();
}
