import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { executeMp3 } from "../src/commands/member/mp3.js";

const message = {
    key: { remoteJid: "123@s.whatsapp.net", id: "COMMAND-MP3-1" },
    message: {}
};
const url = "https://youtu.be/audio-cache-test";

test("checks both supported audio MIME references before downloading", async () => {
    let downloads = 0;
    let sends = 0;
    const lookups = [];
    const sock = {
        async sendCachedMedia(...args) {
            lookups.push(args);
            return { cacheHit: args[3]?.Mimetype === "audio/mp4" };
        },
        async sendMessage() {
            sends += 1;
        }
    };

    await executeMp3(sock, message, [url], {
        download: async () => {
            downloads += 1;
            throw new Error("download must not run on a CDN cache hit");
        }
    });

    assert.equal(downloads, 0);
    assert.equal(sends, 0);
    assert.equal(lookups.length, 2);
    assert.equal(lookups[0][0], message.key.remoteJid);
    assert.equal(lookups[0][1], "audio");
    assert.equal(lookups[0][3].Mimetype, "audio/mpeg");
    assert.equal(lookups[1][3].Mimetype, "audio/mp4");
    assert.match(lookups[0][2], /^[a-f0-9]{64}$/);
    assert.match(lookups[1][2], /^[a-f0-9]{64}$/);
    assert.notEqual(lookups[0][2], lookups[1][2]);
});

test("uploads on a CDN miss, attaches the matching MIME reference key, and removes the temporary audio", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-mp3-cdn-test-"));
    const file = path.join(directory, "audio.m4a");
    await writeFile(file, Buffer.from("temporary audio payload"));

    const sent = [];
    const lookups = [];
    const sock = {
        async sendCachedMedia(...args) {
            lookups.push(args);
            return { cacheHit: false };
        },
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: "SENT-MP3-1" } };
        }
    };

    try {
        await executeMp3(sock, message, [url], {
            download: async requestedUrl => {
                assert.equal(requestedUrl, url);
                return {
                    success: true,
                    file,
                    title: "Áudio de teste",
                    contentType: "audio/mp4"
                };
            }
        });

        const audioSend = sent.find(item => item.content?.audio);
        assert.ok(audioSend, "expected the audio to be sent");
        assert.equal(audioSend.content.mimetype, "audio/mp4");
        assert.equal(audioSend.content.fileName, "Áudio de teste.m4a");
        assert.equal(audioSend.content.mediaCacheKey, lookups[1][2]);
        await assert.rejects(stat(file), { code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("falls back to the normal download pipeline when CDN lookup fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-mp3-cdn-fallback-"));
    const file = path.join(directory, "audio.mp3");
    await writeFile(file, Buffer.from("temporary mp3 payload"));

    let downloads = 0;
    const sent = [];
    const sock = {
        async sendCachedMedia() {
            throw new Error("SQLite bridge unavailable");
        },
        async sendMessage(jid, content) {
            sent.push(content);
        }
    };

    try {
        await executeMp3(sock, message, [url], {
            download: async () => {
                downloads += 1;
                return { file, title: "Fallback", contentType: "audio/mpeg" };
            }
        });
        assert.equal(downloads, 1);
        const audioSend = sent.find(content => content?.audio);
        assert.ok(audioSend);
        assert.equal(audioSend.mimetype, "audio/mpeg");
        assert.match(audioSend.mediaCacheKey, /^[a-f0-9]{64}$/);
        await assert.rejects(stat(file), { code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
