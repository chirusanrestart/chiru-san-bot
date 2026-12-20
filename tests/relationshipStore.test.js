import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-relations-"));
const legacyFile = path.join(directory, "relationships.json");
const databasePath = path.join(directory, "chiru.sqlite");
process.env.RELATIONSHIP_DATA_FILE = legacyFile;
process.env.GACHA_DB_FILE = databasePath;

const group = "120363000000000001@g.us";
const mel = "559911223344@s.whatsapp.net";
const partner = "559922334455@s.whatsapp.net";
const lover = "559933445566@s.whatsapp.net";
const legacy = {
    version: 1,
    groups: {
        [group]: {
            marriages: {
                [mel]: { partner, createdAt: 1700000000000 },
                [partner]: { partner: mel, createdAt: 1700000000000 }
            },
            lovers: {}
        }
    }
};
await fs.writeFile(legacyFile, JSON.stringify(legacy));

const store = await import("../src/services/relationshipStore.js");

test("imports relationship JSON once and keeps existing marriages", async () => {
    assert.deepEqual(await store.getRelationship(group, mel), { spouse: partner, lover: null });
    assert.equal(await fs.readFile(legacyFile, "utf8"), JSON.stringify(legacy));
});

test("persists marriage, lover and divorce atomically in SQLite", async () => {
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
    assert.deepEqual(await store.setLover(group, mel, lover), { changed: true, ok: true });
    assert.deepEqual(await store.getRelationship(group, mel), { spouse: partner, lover });

    const divorced = await store.divorce(group, mel);
    assert.equal(divorced.ok, true);
    assert.equal(divorced.spouse, partner);
    assert.deepEqual(await store.getRelationship(group, mel), { spouse: null, lover: null });
    assert.deepEqual(await store.getRelationship(group, partner), { spouse: null, lover: null });

    const database = new DatabaseSync(databasePath);
    try {
        const row = database.prepare(
            "SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?"
        ).get("relationships:group", group);
        assert.deepEqual(JSON.parse(row.data_json), { marriages: {}, lovers: {} });
        assert.equal(database.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
        database.close();
    }
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
    delete process.env.RELATIONSHIP_DATA_FILE;
    delete process.env.GACHA_DB_FILE;
});
