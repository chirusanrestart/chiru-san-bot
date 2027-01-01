import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { serialize } from "node:v8";
import { BufferJSON, proto } from "@whiskeysockets/baileys";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-baileys-auth-"));
const gachaDatabasePath = path.join(directory, "gacha.sqlite");
const authDatabasePath = path.join(directory, "auth.sqlite");
const legacyDirectory = path.join(directory, "auth");
await fs.mkdir(legacyDirectory, { recursive: true });

process.env.GACHA_DB_FILE = gachaDatabasePath;
process.env.AUTH_DB_FILE = authDatabasePath;

const { getGachaDatabaseStatus } = await import("../src/services/gachaDatabase.js");
const gachaStatus = getGachaDatabaseStatus();
assert.equal(gachaStatus.path, gachaDatabasePath);
assert.equal(gachaStatus.persistent, true);

const legacyCombinedCreds = {
    registered: true,
    me: { id: "559911111111:1@s.whatsapp.net" },
    noiseKey: { public: Buffer.from([31, 32]), private: Buffer.from([33, 34]) }
};
const legacyCombinedPreKey = {
    public: Buffer.from([35, 36]),
    private: Buffer.from([37, 38])
};

// Recreate the old combined-database schema and records before authDatabase.js opens.
const oldCombinedDatabase = new DatabaseSync(gachaDatabasePath);
oldCombinedDatabase.exec(
    "CREATE TABLE baileys_auth_records (" +
    "session_id TEXT NOT NULL, key_type TEXT NOT NULL, key_id TEXT NOT NULL, " +
    "value_blob BLOB NOT NULL, updated_at INTEGER NOT NULL, " +
    "PRIMARY KEY (session_id, key_type, key_id)) WITHOUT ROWID;"
);
const insertLegacyAuth = oldCombinedDatabase.prepare(
    "INSERT INTO baileys_auth_records (session_id, key_type, key_id, value_blob, updated_at) " +
    "VALUES (?, ?, ?, ?, ?)"
);
insertLegacyAuth.run("legacy-combined-session", "creds", "main", serialize(legacyCombinedCreds), Date.now());
insertLegacyAuth.run("legacy-combined-session", "pre-key", "7", serialize(legacyCombinedPreKey), Date.now());
oldCombinedDatabase.close();

const { getAuthDatabaseStatus } = await import("../src/services/authDatabase.js");
const { useSQLiteAuthState } = await import("../src/services/baileysAuthStore.js");

test("Baileys auth migrates out of the old combined DB and persists in auth.sqlite", async () => {
    try {
        const authStatus = getAuthDatabaseStatus();
        assert.equal(authStatus.path, authDatabasePath);
        assert.equal(authStatus.persistent, true);
        assert.equal(authStatus.writable, true);

        const migrated = await useSQLiteAuthState({
            sessionId: "legacy-combined-session",
            legacyDirectory: path.join(directory, "missing-legacy-auth")
        });
        assert.equal(migrated.state.creds.registered, true);
        assert.deepEqual(migrated.state.creds.noiseKey.public, legacyCombinedCreds.noiseKey.public);
        const migratedKeys = await migrated.state.keys.get("pre-key", ["7"]);
        assert.deepEqual(migratedKeys["7"].private, legacyCombinedPreKey.private);

        const oldDatabase = new DatabaseSync(gachaDatabasePath);
        try {
            const remaining = oldDatabase.prepare(
                "SELECT COUNT(*) AS count FROM baileys_auth_records"
            ).get().count;
            assert.equal(Number(remaining), 0, "legacy auth rows should be deleted only after successful copy");
        } finally {
            oldDatabase.close();
        }

        const legacyCreds = {
            registered: true,
            me: { id: "559999999999:1@s.whatsapp.net" },
            noiseKey: {
                public: Buffer.from([1, 2, 3]),
                private: Buffer.from([4, 5, 6])
            }
        };
        const legacyPreKey = {
            public: Buffer.from([7, 8, 9]),
            private: Buffer.from([10, 11, 12])
        };
        await fs.writeFile(
            path.join(legacyDirectory, "creds.json"),
            JSON.stringify(legacyCreds, BufferJSON.replacer)
        );
        await fs.writeFile(
            path.join(legacyDirectory, "pre-key-1.json"),
            JSON.stringify(legacyPreKey, BufferJSON.replacer)
        );

        const first = await useSQLiteAuthState({ sessionId: "test-session", legacyDirectory });
        assert.equal(first.state.creds.registered, true);
        assert.deepEqual(first.state.creds.noiseKey.public, legacyCreds.noiseKey.public);

        const imported = await first.state.keys.get("pre-key", ["1", "missing"]);
        assert.deepEqual(imported["1"].public, legacyPreKey.public);
        assert.equal(imported.missing, undefined);

        await first.state.keys.set({
            "pre-key": {
                "1": null,
                "2": { public: Buffer.from([13, 14]), private: Buffer.from([15, 16]) }
            },
            "sender-key": {
                "group-key-1": new Uint8Array([17, 18, 19])
            },
            "app-state-sync-key": {
                "sync-key-1": { keyData: Buffer.from([20, 21, 22]) }
            }
        });

        const keys = await first.state.keys.get("pre-key", ["1", "2"]);
        assert.equal(keys["1"], undefined);
        assert.deepEqual(keys["2"].private, Buffer.from([15, 16]));

        const senderKeys = await first.state.keys.get("sender-key", ["group-key-1"]);
        assert.deepEqual(senderKeys["group-key-1"], new Uint8Array([17, 18, 19]));

        const syncKeys = await first.state.keys.get("app-state-sync-key", ["sync-key-1"]);
        assert.ok(syncKeys["sync-key-1"]);
        assert.equal(typeof syncKeys["sync-key-1"], "object");
        assert.equal(typeof proto.Message.AppStateSyncKeyData.create, "function");

        const authDatabase = new DatabaseSync(authDatabasePath);
        try {
            const storage = authDatabase.prepare(
                "SELECT typeof(value_blob) AS storage_type FROM baileys_auth_records " +
                "WHERE session_id = ? AND key_type = ? AND key_id = ?"
            ).get("test-session", "sender-key", "group-key-1");
            assert.equal(storage.storage_type, "blob");
            assert.equal(authDatabase.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
        } finally {
            authDatabase.close();
        }

        first.state.creds.me = { id: "559988887777:1@s.whatsapp.net" };
        await first.saveCreds();

        const second = await useSQLiteAuthState({ sessionId: "test-session", legacyDirectory });
        assert.equal(second.state.creds.me.id, "559988887777:1@s.whatsapp.net");
        assert.equal(second.state.creds.registered, true);
        assert.equal((await second.state.keys.get("pre-key", ["2"]))["2"].public[0], 13);

        await second.state.keys.clear();
        assert.deepEqual(await second.state.keys.get("sender-key", ["group-key-1"]), {});
        assert.equal(second.state.creds.registered, true);

        const authFile = await fs.stat(authDatabasePath);
        assert.equal(authFile.mode & 0o777, 0o600);

        // The source JSON remains intact as a recovery backup after import.
        assert.equal(
            await fs.readFile(path.join(legacyDirectory, "creds.json"), "utf8"),
            JSON.stringify(legacyCreds, BufferJSON.replacer)
        );
        assert.equal(
            await fs.readFile(path.join(legacyDirectory, "pre-key-1.json"), "utf8"),
            JSON.stringify(legacyPreKey, BufferJSON.replacer)
        );
    } finally {
        delete process.env.GACHA_DB_FILE;
        delete process.env.AUTH_DB_FILE;
        await fs.rm(directory, { recursive: true, force: true });
    }
});
