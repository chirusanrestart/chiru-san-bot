import { createGachaOperations } from "./gacha.js";
import { createMultiRpgOperations } from "./multirpg.js";
import { createRelationshipOperations } from "./relationships.js";
import { createGroupRankingOperations } from "./groupRanking.js";
import { createCommandLimitOperations } from "./commandLimits.js";
import { createGroupSettingsOperations } from "./groupSettings.js";
import { createLeaseOperations } from "./leases.js";
import { createCharacterLongTermMemoryOperations } from "./characterLongTermMemory.js";
import { createAIPreferenceOperations } from "./aiPreferences.js";

export function createOperationRegistry() {
    let pingSequence = 0;

    const registry = new Map([
        ["database.ping", ({ payload }) => ({
            ok: true,
            nonce: typeof payload?.nonce === "string" ? payload.nonce : null,
            sequence: ++pingSequence
        })],
        ["database.migrations.list", ({ db }) => db.prepare(
            "SELECT version, name, applied_at FROM schema_migrations ORDER BY version"
        ).all().map(row => ({
            version: row.version,
            name: row.name,
            appliedAt: row.applied_at
        }))],
        ["database.legacy.imports.list", ({ db }) => db.prepare(
            "SELECT source, imported_at, checksum, row_count FROM legacy_imports ORDER BY source"
        ).all().map(row => ({
            source: row.source,
            importedAt: row.imported_at,
            checksum: row.checksum,
            rowCount: row.row_count
        }))],
        ["database.barrier", () => true]
    ]);

    for (const operations of [createGachaOperations(), createMultiRpgOperations(), createRelationshipOperations(), createGroupRankingOperations(), createCommandLimitOperations(), createGroupSettingsOperations(), createLeaseOperations(), createCharacterLongTermMemoryOperations(), createAIPreferenceOperations()]) {
        for (const [name, handler] of operations) {
            if (registry.has(name)) throw new Error(`Duplicate database operation: ${name}`);
            registry.set(name, handler);
        }
    }

    return registry;
}

export function executeDatabaseOperation(db, operation, payload, registry) {
    const handler = registry.get(operation);
    if (typeof handler !== "function") {
        throw new Error(`Unknown database operation: ${operation}`);
    }

    return handler({ db, payload });
}
