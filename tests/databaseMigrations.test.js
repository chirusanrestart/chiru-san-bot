import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

let migrationsModule;
let migrationImportError;
try {
    migrationsModule = await import("../src/database/migrations/index.js");
} catch (error) {
    migrationImportError = error;
}

function getApplyMigrations() {
    assert.equal(
        migrationImportError,
        undefined,
        "src/database/migrations/index.js must export applyMigrations"
    );
    assert.equal(typeof migrationsModule.applyMigrations, "function");
    return migrationsModule.applyMigrations;
}

function tableExists(database, tableName) {
    return Boolean(database.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(tableName));
}

test("creates the version ledger and legacy import ledger on first run", () => {
    const applyMigrations = getApplyMigrations();
    const database = new DatabaseSync(":memory:");

    try {
        applyMigrations(database);

        assert.equal(tableExists(database, "schema_migrations"), true);
        assert.equal(tableExists(database, "legacy_imports"), true);

        const applied = database.prepare(
            "SELECT version, name FROM schema_migrations ORDER BY version"
        ).all().map(row => ({ version: row.version, name: row.name }));
        assert.deepEqual(applied, [
            { version: 1, name: "core" },
            { version: 2, name: "gacha" },
            { version: 3, name: "multirpg" },
            { version: 4, name: "relationships" },
            { version: 5, name: "group-ranking" },
                { version: 6, name: "command-limits" },
                { version: 7, name: "group-settings-cache" },
                { version: 8, name: "ai-preferences-short-memory" },
                { version: 9, name: "character-long-term-memory-and-leases" }
            ]);

        const importColumns = database.prepare(
            "PRAGMA table_info(legacy_imports)"
        ).all().map(column => column.name);
        assert.deepEqual(importColumns, [
            "source",
            "imported_at",
            "checksum",
            "row_count"
        ]);
    } finally {
        database.close();
    }
});

test("applies migrations in ascending version order and never applies them twice", () => {
    const applyMigrations = getApplyMigrations();
    const database = new DatabaseSync(":memory:");
    const executionOrder = [];
    const migrations = [
        {
            version: 2,
            name: "second",
            up(db) {
                executionOrder.push(2);
                db.exec("CREATE TABLE migration_second (value TEXT NOT NULL)");
            }
        },
        {
            version: 1,
            name: "first",
            up(db) {
                executionOrder.push(1);
                db.exec("CREATE TABLE migration_first (value TEXT NOT NULL)");
            }
        }
    ];

    try {
        applyMigrations(database, migrations);
        applyMigrations(database, migrations);

        assert.deepEqual(executionOrder, [1, 2]);
        assert.deepEqual(
            database.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()
                .map(row => ({ version: row.version, name: row.name })),
            [
                { version: 1, name: "first" },
                { version: 2, name: "second" }
            ]
        );
    } finally {
        database.close();
    }
});

test("rolls back a failed migration and leaves its version unapplied", () => {
    const applyMigrations = getApplyMigrations();
    const database = new DatabaseSync(":memory:");
    const migrations = [
        {
            version: 1,
            name: "stable",
            up(db) {
                db.exec("CREATE TABLE stable_data (value TEXT NOT NULL)");
            }
        },
        {
            version: 2,
            name: "broken",
            up(db) {
                db.exec("CREATE TABLE should_rollback (value TEXT NOT NULL)");
                throw new Error("intentional migration failure");
            }
        }
    ];

    try {
        assert.throws(
            () => applyMigrations(database, migrations),
            /intentional migration failure/
        );

        assert.equal(tableExists(database, "stable_data"), true);
        assert.equal(tableExists(database, "should_rollback"), false);
        assert.deepEqual(
            database.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all()
                .map(row => ({ version: row.version, name: row.name })),
            [{ version: 1, name: "stable" }]
        );
    } finally {
        database.close();
    }
});
