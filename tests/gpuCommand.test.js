import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import test from "node:test";

import { createGpuCommand } from "../src/commands/member/gpu.js";
import { runMediaEngine } from "../src/services/mediaEngine.js";

const gpuCommand = createGpuCommand({
    async downloadMediaToFile(source, type, filePath) {
        assert.equal(type, "image");
        await writeFile(filePath, await source.__whatsmeowDownload());
    },
    runMediaEngine,
    async addStickerMetadataBuffer(buffer) {
        return buffer;
    }
});

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function crc32(buffer) {
    let crc = 0xffffffff;
    for (const byte of buffer) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) {
            crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuffer = Buffer.from(type, "ascii");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
    return Buffer.concat([length, typeBuffer, data, checksum]);
}

function makeRgbaPng() {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(2, 0);
    header.writeUInt32BE(1, 4);
    header[8] = 8;
    header[9] = 6;
    const pixels = Buffer.from([0, 240, 30, 20, 255, 20, 40, 220, 128]);
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk("IHDR", header),
        pngChunk("IDAT", deflateSync(pixels)),
        pngChunk("IEND", Buffer.alloc(0))
    ]);
}

test(".gpu converts one attached still image and reports the CPU fallback", async () => {
    const previousVulkanBinary = process.env.CHIRU_MEDIA_VULKAN_BIN;
    process.env.CHIRU_MEDIA_VULKAN_BIN = path.join(os.tmpdir(), "chiru-vulkan-helper-intentionally-missing");
    const originalCwd = process.cwd();
    const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "chiru gpu command "));

    try {
        process.chdir(workingDirectory);
        const sent = [];
        const message = {
            key: { remoteJid: "123@s.whatsapp.net" },
            pushName: "Teste GPU",
            message: {
                imageMessage: {
                    mimetype: "image/png",
                    async __whatsmeowDownload() { return makeRgbaPng(); }
                }
            }
        };
        const sock = {
            async sendMessage(jid, payload, options) {
                sent.push({ jid, payload, options });
                return { key: { id: String(sent.length) } };
            }
        };

        await gpuCommand.execute(sock, message);

        const stickerMessage = sent.find(item => Buffer.isBuffer(item.payload.sticker));
        assert.ok(stickerMessage, "expected a static sticker to be sent");
        assert.equal(stickerMessage.payload.isAnimated, false);
        assert.equal(stickerMessage.payload.sticker.toString("ascii", 0, 4), "RIFF");
        assert.equal(stickerMessage.payload.sticker.toString("ascii", 8, 12), "WEBP");
        assert.ok(sent.some(item => typeof item.payload.text === "string" &&
            item.payload.text.includes("backend=CPU")));
    } finally {
        process.chdir(originalCwd);
        await rm(workingDirectory, { recursive: true, force: true });
        if (previousVulkanBinary === undefined) delete process.env.CHIRU_MEDIA_VULKAN_BIN;
        else process.env.CHIRU_MEDIA_VULKAN_BIN = previousVulkanBinary;
    }
});


test(".gpu accepts a quoted video and routes frame resizing through the Vulkan video pipeline", async () => {
    const originalCwd = process.cwd();
    const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "chiru gpu video command "));
    const calls = [];
    const sent = [];
    const videoCommand = createGpuCommand({
        async downloadMediaToFile(source, type, filePath) {
            assert.equal(type, "video");
            await writeFile(filePath, await source.__whatsmeowDownload());
        },
        async runMediaEngine(command, args) {
            calls.push({ command, args });
            await writeFile(args[1], Buffer.from("RIFF\\x04\\x00\\x00\\x00WEBP"));
            return "backend=Vulkan-GPU; decoder=Android-MediaCodec; encoder=Go-WebP; frames=12; gpu_frames=12; cpu_frames=0";
        },
        async addStickerMetadataBuffer(buffer) {
            return buffer;
        }
    });

    try {
        process.chdir(workingDirectory);
        const message = {
            key: { remoteJid: "123@s.whatsapp.net" },
            pushName: "Teste Vulkan",
            message: {
                extendedTextMessage: {
                    contextInfo: {
                        quotedMessage: {
                            videoMessage: {
                                mimetype: "video/mp4",
                                async __whatsmeowDownload() {
                                    return Buffer.from("test-video");
                                }
                            }
                        }
                    }
                }
            }
        };
        const sock = {
            async sendMessage(jid, payload, options) {
                sent.push({ jid, payload, options });
                return { key: { id: String(sent.length) } };
            }
        };

        await videoCommand.execute(sock, message);

        assert.equal(calls.length, 1);
        assert.equal(calls[0].command, "video-sticker-webp");
        assert.equal(calls[0].args[2], "76");
        assert.equal(calls[0].args[3], "995904");

        const stickerMessage = sent.find(item => Buffer.isBuffer(item.payload.sticker));
        assert.ok(stickerMessage, "expected an animated WebP sticker to be sent");
        assert.equal(stickerMessage.payload.isAnimated, true);
        assert.ok(sent.some(item => typeof item.payload.text === "string" &&
            item.payload.text.includes("backend=Vulkan-GPU")));
    } finally {
        process.chdir(originalCwd);
        await rm(workingDirectory, { recursive: true, force: true });
    }
});
