import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

test("persists marriage, lover and divorce state per group", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-relations-"));
    process.env.RELATIONSHIP_DATA_FILE = path.join(directory, "relationships.json");

    try {
        const store = await import("../src/services/relationshipStore.js");
        const group = "120363000000000001@g.us";
        const mel = "559911223344@s.whatsapp.net";
        const partner = "559922334455@s.whatsapp.net";
        const lover = "559933445566@s.whatsapp.net";

        assert.deepEqual(await store.createMarriage(group, mel, partner), {
            changed: true,
            ok: true
        });
        assert.deepEqual(await store.createMarriage(group, mel, lover), {
            changed: false,
            ok: false,
            reason: "already-married"
        });
        assert.deepEqual(await store.setLover(group, mel, partner), {
            changed: false,
            ok: false,
            reason: "spouse"
        });
        assert.deepEqual(await store.setLover(group, mel, lover), {
            changed: true,
            ok: true
        });
        assert.deepEqual(await store.getRelationship(group, mel), {
            spouse: partner,
            lover
        });

        const divorced = await store.divorce(group, mel);
        assert.equal(divorced.ok, true);
        assert.equal(divorced.spouse, partner);
        assert.deepEqual(await store.getRelationship(group, mel), {
            spouse: null,
            lover: null
        });
        assert.deepEqual(await store.getRelationship(group, partner), {
            spouse: null,
            lover: null
        });

        await closeDatabase();
        await openDatabase({ path: databasePath });
        assert.deepEqual(await store.getRelationship(group, mel), {
            spouse: null,
            lover: null
        });
        const database = new DatabaseSync(databasePath);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_relationships"
            ).get().count, 0);
        } finally {
            database.close();
        }
        await closeDatabase();
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
        delete process.env.RELATIONSHIP_DATA_FILE;
        delete process.env.CHIRU_DB_PATH;
    }
});
