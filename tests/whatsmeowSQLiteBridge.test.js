import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const repositoryRoot = process.cwd();
const goDirectory = path.join(repositoryRoot, "whatsmeow");
const temporaryDirectory = mkdtempSync(path.join(tmpdir(), "chiru-node-sqlite-bridge-"));
const gachaDatabasePath = path.join(temporaryDirectory, "gacha.sqlite");
const mediaCacheDatabasePath = path.join(temporaryDirectory, "media-cache.sqlite");
process.env.GACHA_DB_FILE = gachaDatabasePath;
process.env.MEDIA_CACHE_DB_FILE = mediaCacheDatabasePath;

const {
    readGachaRecord,
    readGachaRecords,
    transactGachaRecords
} = await import("../src/services/gachaDatabase.js");
const {
    getMediaCacheDatabaseStatus,
    readMediaCacheRecord,
    writeMediaCacheRecord
} = await import("../src/services/mediaCacheDatabase.js");
const {
    attachWhatsmeowSQLiteBridge
} = await import("../src/services/whatsmeowSQLiteBridge.js");

const MEDIA_NAMESPACE = "whatsmeow-media-cache:v1";

test("compiled Go cache uses the dedicated Node-owned media-cache.sqlite", async () => {
    transactGachaRecords(tx => {
        tx.set("gacha", "existing-node-record", { owner: "node" });
        // Simulate the cache records created by the previous shared-database version.
        tx.set(MEDIA_NAMESPACE, "seeded-node-record", {
            url: "https://mmg.whatsapp.net/seeded.enc",
            mediaKey: Buffer.from("01234567890123456789012345678901").toString("base64"),
            expiresAt: new Date(Date.now() + 60_000).toISOString()
        });
    });

    const downloadCacheKey = `download-content:v1:${"a".repeat(64)}`;
    writeMediaCacheRecord(downloadCacheKey, {
        type: "video",
        expiresAt: Date.now() + 60_000
    });

    const executable = path.join(temporaryDirectory, "mediacache-test");
    execFileSync("go", ["test", "-c", "-o", executable, "./internal/mediacache"], {
        cwd: goDirectory,
        stdio: "pipe"
    });

    const child = spawn(executable, ["-test.run=^TestNodeSQLiteBridgeHelper$"], {
        cwd: goDirectory,
        env: {
            ...process.env,
            CHIRU_NODE_SQLITE_HELPER: "1"
        },
        stdio: ["pipe", "pipe", "pipe"]
    });

    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr += chunk; });
    const detachBridge = attachWhatsmeowSQLiteBridge(child);

    const exit = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    detachBridge();

    assert.equal(exit.code, 0, `Go bridge helper failed (signal=${exit.signal}): ${stderr}`);

    assert.deepEqual(readGachaRecord("gacha", "existing-node-record"), { owner: "node" });
    assert.deepEqual(
        readGachaRecords(MEDIA_NAMESPACE),
        {},
        "legacy media-cache namespace should be removed only after the dedicated DB copy"
    );

    const cacheStatus = getMediaCacheDatabaseStatus();
    assert.equal(cacheStatus.path, mediaCacheDatabasePath);
    assert.equal(cacheStatus.persistent, true);
    assert.equal(readMediaCacheRecord("temporary-node-record"), undefined);

    const seeded = readMediaCacheRecord("seeded-node-record");
    assert.equal(seeded.url, "https://mmg.whatsapp.net/seeded.enc");
    assert.equal(Buffer.from(seeded.mediaKey, "base64").length, 32);

    const downloadCacheRecord = readMediaCacheRecord(downloadCacheKey);
    assert.equal(downloadCacheRecord.type, "video");
    assert.equal(typeof downloadCacheRecord.expiresAt, "number");

    const stored = readMediaCacheRecord("go-written-record");
    assert.equal(stored.url, "https://mmg.whatsapp.net/bridge-check.enc");
    assert.equal(Buffer.from(stored.mediaKey, "base64").length, 32);
    assert.equal(Buffer.from(stored.fileEncSHA256, "base64").length, 32);

    const gachaDb = new DatabaseSync(gachaDatabasePath);
    const mediaDb = new DatabaseSync(mediaCacheDatabasePath);
    try {
        assert.equal(gachaDb.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
        assert.equal(mediaDb.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
        assert.equal(
            gachaDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_cache_records'").get(),
            undefined
        );
        assert.ok(
            mediaDb.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_cache_records'").get()
        );
    } finally {
        gachaDb.close();
        mediaDb.close();
    }
});
