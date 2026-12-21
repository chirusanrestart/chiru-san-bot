import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BufferJSON, proto } from "@whiskeysockets/baileys";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-baileys-auth-"));
const databasePath = path.join(directory, "chiru.sqlite");
const legacyDirectory = path.join(directory, "auth");
await fs.mkdir(legacyDirectory, { recursive: true });
process.env.GACHA_DB_FILE = databasePath;
const { getGachaDatabaseStatus } = await import("../src/services/gachaDatabase.js");
const databaseStatus = getGachaDatabaseStatus();
assert.equal(
    databaseStatus.path,
    databasePath,
    "SQLite path mismatch: " + JSON.stringify({ env: process.env.GACHA_DB_FILE, databaseStatus })
);
assert.equal(
    databaseStatus.persistent,
    true,
    "SQLite did not open persistently: " + JSON.stringify(databaseStatus)
);
const { useSQLiteAuthState } = await import("../src/services/baileysAuthStore.js");

test("Baileys auth state migrates legacy JSON once and persists Signal keys as SQLite BLOBs", async () => {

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

    try {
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

        const database = new DatabaseSync(databasePath);
        try {
            const storage = database.prepare(
                "SELECT typeof(value_blob) AS storage_type FROM baileys_auth_records " +
                "WHERE session_id = ? AND key_type = ? AND key_id = ?"
            ).get("test-session", "sender-key", "group-key-1");
            assert.equal(storage.storage_type, "blob");
        } finally {
            database.close();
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
        await fs.rm(directory, { recursive: true, force: true });
    }
});
