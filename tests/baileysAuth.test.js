import assert from "node:assert/strict";
import test from "node:test";

import { createCachedAuthState } from "../src/services/baileysAuth.js";

test("cached auth state preserves credentials, caches reads, and persists key writes", async () => {
    const persisted = new Map([
        ["session:peer@s.whatsapp.net", { marker: "initial" }]
    ]);
    let getCalls = 0;
    let setCalls = 0;

    const keys = {
        async get(type, ids) {
            getCalls++;

            return Object.fromEntries(
                ids
                    .filter(id => persisted.has(`${type}:${id}`))
                    .map(id => [id, persisted.get(`${type}:${id}`)])
            );
        },

        async set(updates) {
            setCalls++;

            for (const [type, entries] of Object.entries(updates)) {
                for (const [id, value] of Object.entries(entries)) {
                    persisted.set(`${type}:${id}`, value);
                }
            }
        }
    };

    const creds = { registered: true };
    const auth = createCachedAuthState({ creds, keys });

    assert.strictEqual(auth.creds, creds);

    const firstRead = await auth.keys.get("session", ["peer@s.whatsapp.net"]);
    const secondRead = await auth.keys.get("session", ["peer@s.whatsapp.net"]);

    assert.deepStrictEqual(firstRead, { "peer@s.whatsapp.net": { marker: "initial" } });
    assert.deepStrictEqual(secondRead, firstRead);
    assert.equal(getCalls, 1, "the second read should be served from cache");

    const updatedKey = { marker: "updated" };
    await auth.keys.set({
        session: {
            "peer@s.whatsapp.net": updatedKey
        }
    });

    assert.equal(setCalls, 1, "key writes must reach the original persistent store");
    assert.deepStrictEqual(
        persisted.get("session:peer@s.whatsapp.net"),
        updatedKey
    );
    assert.deepStrictEqual(
        await auth.keys.get("session", ["peer@s.whatsapp.net"]),
        { "peer@s.whatsapp.net": updatedKey }
    );
    assert.equal(getCalls, 1, "the updated key should already be available in cache");
});
