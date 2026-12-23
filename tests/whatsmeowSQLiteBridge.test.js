import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const repositoryRoot = process.cwd();
const goDirectory = path.join(repositoryRoot, "whatsmeow");
const temporaryDirectory = mkdtempSync(path.join(tmpdir(), "chiru-node-sqlite-bridge-"));
process.env.GACHA_DB_FILE = path.join(temporaryDirectory, "gacha.sqlite");

const {
    readGachaRecord,
    transactGachaRecords
} = await import("../src/services/gachaDatabase.js");
const {
    attachWhatsmeowSQLiteBridge
} = await import("../src/services/whatsmeowSQLiteBridge.js");

const MEDIA_NAMESPACE = "whatsmeow-media-cache:v1";

test("compiled Go cache uses the bot's Node-owned node:sqlite database", async () => {
    transactGachaRecords(tx => {
        tx.set("gacha", "existing-node-record", { owner: "node" });
        tx.set(MEDIA_NAMESPACE, "seeded-node-record", {
            url: "https://mmg.whatsapp.net/seeded.enc",
            mediaKey: Buffer.from("01234567890123456789012345678901").toString("base64"),
            expiresAt: new Date(Date.now() + 60_000).toISOString()
        });
    });

    const executable = path.join(temporaryDirectory, "mediacache-test");
    execFileSync("go", ["test", "-c", "./internal/mediacache", "-o", executable], {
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

    const existing = readGachaRecord("gacha", "existing-node-record");
    assert.deepEqual(existing, { owner: "node" });

    const removed = readGachaRecord(MEDIA_NAMESPACE, "temporary-node-record");
    assert.equal(removed, undefined);

    const stored = readGachaRecord(MEDIA_NAMESPACE, "go-written-record");
    assert.equal(stored.url, "https://mmg.whatsapp.net/bridge-check.enc");
    assert.equal(Buffer.from(stored.mediaKey, "base64").length, 32);
    assert.equal(Buffer.from(stored.fileEncSHA256, "base64").length, 32);
});
