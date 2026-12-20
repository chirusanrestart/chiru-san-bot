import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-relationship-sqlite-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyPath = path.join(directory, "relationships-legacy.json");
const group = "120363000000000001@g.us";
const first = "559911223344@s.whatsapp.net";
const partner = "559922334455@s.whatsapp.net";
const lover = "559933445566@s.whatsapp.net";

await fs.writeFile(legacyPath, JSON.stringify({
    version: 1,
    groups: {
        [group]: {
            marriages: {
                [first]: { partner, createdAt: 1000 },
                [partner]: { partner: first, createdAt: 1000 }
            },
            lovers: {
                [first]: { partner: lover, createdAt: 2000 }
            }
        }
    }
}), "utf8");

process.env.CHIRU_DB_PATH = databasePath;
process.env.RELATIONSHIP_DATA_FILE = legacyPath;

const client = await import("../src/database/client.js");
await client.openDatabase({ path: databasePath });
const store = await import("../src/services/relationshipStore.js");

after(async () => {
    await client.closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("imports symmetric marriages and one-way lovers from the legacy JSON", async () => {
    assert.deepEqual(await store.getRelationship(group, first), {
        spouse: partner,
        lover
    });
    assert.deepEqual(await store.getRelationship(group, partner), {
        spouse: first,
        lover: null
    });

    const imports = await client.requestDatabase("database.legacy.imports.list");
    assert.equal(imports.filter(row => row.source === legacyPath).length, 1);
    assert.ok(await fs.readFile(legacyPath, "utf8"));
});

test("creates a symmetric marriage atomically and rejects either already-married participant", async () => {
    const groupId = "120363000000000002@g.us";
    const a = "550001@s.whatsapp.net";
    const b = "550002@s.whatsapp.net";
    const c = "550003@s.whatsapp.net";

    assert.deepEqual(await store.createMarriage(groupId, a, b), {
        changed: true,
        ok: true
    });
    assert.deepEqual(await store.getRelationship(groupId, a), {
        spouse: b,
        lover: null
    });
    assert.deepEqual(await store.getRelationship(groupId, b), {
        spouse: a,
        lover: null
    });
    assert.deepEqual(await store.createMarriage(groupId, c, b), {
        changed: false,
        ok: false,
        reason: "already-married"
    });
});

test("parallel conflicting marriage requests cannot create overlapping spouses", async () => {
    const groupId = "120363000000000003@g.us";
    const a = "551001@s.whatsapp.net";
    const b = "551002@s.whatsapp.net";
    const c = "551003@s.whatsapp.net";

    const results = await Promise.all([
        store.createMarriage(groupId, a, b),
        store.createMarriage(groupId, a, c)
    ]);

    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(results.filter(result => result.reason === "already-married").length, 1);
    const relationship = await store.getRelationship(groupId, a);
    assert.ok([b, c].includes(relationship.spouse));
    const partnerRelationship = await store.getRelationship(
        groupId,
        relationship.spouse
    );
    assert.equal(partnerRelationship.spouse, a);
});

test("lover constraints and divorce remove both spouses and both lover links", async () => {
    const groupId = "120363000000000004@g.us";
    const a = "552001@s.whatsapp.net";
    const b = "552002@s.whatsapp.net";
    const c = "552003@s.whatsapp.net";

    assert.deepEqual(await store.setLover(groupId, a, c), {
        changed: false,
        ok: false,
        reason: "not-married"
    });
    await store.createMarriage(groupId, a, b);
    assert.deepEqual(await store.setLover(groupId, a, b), {
        changed: false,
        ok: false,
        reason: "spouse"
    });
    assert.deepEqual(await store.setLover(groupId, a, c), {
        changed: true,
        ok: true
    });
    assert.deepEqual(await store.setLover(groupId, a, "552004@s.whatsapp.net"), {
        changed: false,
        ok: false,
        reason: "already-has-lover"
    });
    await store.setLover(groupId, b, c);

    const divorced = await store.divorce(groupId, a);
    assert.equal(divorced.ok, true);
    assert.equal(divorced.spouse, b);
    assert.deepEqual(await store.getRelationship(groupId, a), {
        spouse: null,
        lover: null
    });
    assert.deepEqual(await store.getRelationship(groupId, b), {
        spouse: null,
        lover: null
    });
});

test("relationships stay isolated by group and survive a worker restart", async () => {
    const groupA = "120363000000000005@g.us";
    const groupB = "120363000000000006@g.us";
    const a = "553001@s.whatsapp.net";
    const b = "553002@s.whatsapp.net";

    await store.createMarriage(groupA, a, b);
    assert.deepEqual(await store.getRelationship(groupB, a), {
        spouse: null,
        lover: null
    });

    await client.closeDatabase();
    await client.openDatabase({ path: databasePath });

    assert.deepEqual(await store.getRelationship(groupA, a), {
        spouse: b,
        lover: null
    });
    assert.deepEqual(await store.getRelationship(groupB, a), {
        spouse: null,
        lover: null
    });
});

test("malformed legacy relationship JSON aborts import and leaves the ledger empty", async () => {
    const invalidDir = path.join(directory, "invalid");
    await fs.mkdir(invalidDir, { recursive: true });
    const invalidPath = path.join(invalidDir, "relationships.json");
    const invalidDb = path.join(invalidDir, "chiru.sqlite");
    await fs.writeFile(invalidPath, "{ invalid JSON", "utf8");

    await client.closeDatabase();
    process.env.CHIRU_DB_PATH = invalidDb;
    process.env.RELATIONSHIP_DATA_FILE = invalidPath;

    try {
        await assert.rejects(
            client.openDatabase({ path: invalidDb }),
            /JSON legado de relacionamentos inválido/
        );
        const database = new DatabaseSync(invalidDb);
        try {
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM legacy_imports"
            ).get().count, 0);
            assert.equal(database.prepare(
                "SELECT COUNT(*) AS count FROM group_relationships"
            ).get().count, 0);
        } finally {
            database.close();
        }
        assert.equal(await fs.readFile(invalidPath, "utf8"), "{ invalid JSON");
    } finally {
        process.env.CHIRU_DB_PATH = databasePath;
        process.env.RELATIONSHIP_DATA_FILE = legacyPath;
        await client.openDatabase({ path: databasePath });
    }
});
