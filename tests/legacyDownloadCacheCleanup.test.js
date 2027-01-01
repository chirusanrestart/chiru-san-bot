import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const originalCwd = process.cwd();
const root = mkdtempSync(path.join(os.tmpdir(), "chiru-legacy-download-cache-"));
process.chdir(root);
const databasePath = path.join(root, "media-cache.sqlite");
const legacyDirectory = path.resolve("downloads", "content-cache");
const legacyKey = "download-content:v1:" + "a".repeat(64);

process.env.GACHA_DB_FILE = path.join(root, "gacha.sqlite");
process.env.MEDIA_CACHE_DB_FILE = databasePath;

mkdirSync(legacyDirectory, { recursive: true });
writeFileSync(path.join(legacyDirectory, "old-video.mp4"), Buffer.from("old local cache artifact"));

const seed = new DatabaseSync(databasePath);
seed.exec(
    "CREATE TABLE media_cache_records (" +
    "record_key TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;"
);
seed.prepare(
    "INSERT INTO media_cache_records (record_key, data_json, updated_at) VALUES (?, ?, ?)"
).run(legacyKey, JSON.stringify({ type: "video", expiresAt: Date.now() + 60_000 }), Date.now());
seed.close();

const { readMediaCacheRecord } = await import("../src/services/mediaCacheDatabase.js");

test("removes legacy local download-cache files and rows when media SQLite opens", () => {
    assert.equal(readMediaCacheRecord(legacyKey), undefined);
    assert.equal(existsSync(legacyDirectory), false);
});

test.after(() => {
    process.chdir(originalCwd);
    rmSync(root, { recursive: true, force: true });
});
