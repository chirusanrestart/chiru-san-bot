import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import mp4 from "../src/commands/member/mp4.js";

const message = {
    key: { remoteJid: "123@s.whatsapp.net", id: "COMMAND-1" },
    message: {}
};
const url = "https://youtu.be/video-cache-test";

test("returns from the WhatsApp CDN cache before downloading the video", async () => {
    assert.equal(typeof mp4.executeMp4, "function");

    let downloads = 0;
    let sends = 0;
    let cacheRequest;
    const sock = {
        async sendCachedMedia(...args) {
            cacheRequest = args;
            return { cacheHit: true };
        },
        async sendMessage() {
            sends += 1;
        }
    };

    await mp4.executeMp4(sock, message, [url], {
        download: async () => {
            downloads += 1;
            throw new Error("download must not run on a CDN cache hit");
        }
    });

    assert.equal(downloads, 0);
    assert.equal(sends, 0);
    assert.equal(cacheRequest[0], message.key.remoteJid);
    assert.equal(cacheRequest[1], "video");
    assert.match(cacheRequest[2], /^[a-f0-9]{64}$/);
});

test("uploads on a CDN miss, attaches the reference key, and removes the temporary file", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-mp4-cdn-test-"));
    const file = path.join(directory, "video.mp4");
    await writeFile(file, Buffer.from("temporary video payload"));

    const sent = [];
    let cacheRequest;
    const sock = {
        async sendCachedMedia(...args) {
            cacheRequest = args;
            return { cacheHit: false };
        },
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: "SENT-1" } };
        }
    };

    try {
        await mp4.executeMp4(sock, message, [url], {
            download: async requestedUrl => {
                assert.equal(requestedUrl, url);
                return {
                    success: true,
                    file,
                    title: "Vídeo de teste",
                    contentType: "video/mp4"
                };
            }
        });

        const videoSend = sent.find(item => item.content?.video);
        assert.ok(videoSend, "expected the video to be sent");
        assert.equal(videoSend.content.mediaCacheKey, cacheRequest[2]);
        assert.equal(videoSend.content.caption, "🎬 Vídeo de teste");
        await assert.rejects(stat(file), { code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("falls back to the normal download pipeline when CDN lookup fails", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-mp4-cdn-fallback-"));
    const file = path.join(directory, "video.mp4");
    await writeFile(file, Buffer.from("temporary video payload"));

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
        await mp4.executeMp4(sock, message, [url], {
            download: async () => {
                downloads += 1;
                return { file, title: "Fallback", contentType: "video/mp4" };
            }
        });
        assert.equal(downloads, 1);
        assert.ok(sent.some(content => content?.video));
        assert.match(sent.find(content => content?.video).mediaCacheKey, /^[a-f0-9]{64}$/);
        await assert.rejects(stat(file), { code: "ENOENT" });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
