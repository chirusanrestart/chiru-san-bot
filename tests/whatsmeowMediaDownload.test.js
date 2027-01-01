import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { downloadMedia, downloadMediaToFile } from "../src/utils/download.js";

test("Whatsmeow injected downloader returns a Buffer", async () => {
    const expected = Buffer.from("whatsmeow media bytes");
    const message = { __whatsmeowDownload: async () => expected };

    const actual = await downloadMedia(message, "image");
    assert.deepEqual(actual, expected);
});

test("Whatsmeow injected downloader streams media into an exclusive file", async () => {
    const expected = Buffer.from("whatsmeow file media");
    const message = { __whatsmeowDownload: async () => expected };
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-whatsmeow-test-"));
    const filePath = path.join(directory, "received.bin");

    try {
        assert.equal(await downloadMediaToFile(message, "video", filePath), filePath);
        assert.deepEqual(await readFile(filePath), expected);
        await assert.rejects(
            downloadMediaToFile(message, "video", filePath),
            error => error?.code === "EEXIST"
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
