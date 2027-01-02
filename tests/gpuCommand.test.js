import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createGpuCommand } from "../src/commands/member/gpu.js";

function createSocket(sent) {
    return {
        async sendMessage(jid, payload, options) {
            sent.push({ jid, payload, options });
            return { key: { id: String(sent.length) } };
        }
    };
}

async function withWorkingDirectory(run) {
    const previousCwd = process.cwd();
    const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "chiru-gpu-command-"));
    try {
        process.chdir(workingDirectory);
        await run(workingDirectory);
    } finally {
        process.chdir(previousCwd);
        await rm(workingDirectory, { recursive: true, force: true });
    }
}

test(".gpu creates a static WebP sticker using the Vulkan image command", async () => {
    await withWorkingDirectory(async () => {
        const calls = [];
        const sent = [];
        const command = createGpuCommand({
            async downloadMediaToFile(source, type, filePath) {
                assert.equal(type, "image");
                await writeFile(filePath, Buffer.from("image-source"));
            },
            async runMediaEngine(name, args) {
                calls.push({ name, args });
                assert.equal(name, "gpu-sticker-webp");
                await writeFile(args[1], Buffer.from("RIFF0000WEBP"));
                return "backend=Vulkan-GPU; device=PowerVR Test; encoder=Go-WebP";
            },
            async addStickerMetadataBuffer(buffer) {
                return Buffer.concat([buffer, Buffer.from("metadata")]);
            }
        });

        await command.execute(createSocket(sent), {
            key: { remoteJid: "123@s.whatsapp.net" },
            pushName: "GPU Test",
            message: { imageMessage: { mimetype: "image/png" } }
        });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].args.length, 3);
        assert.equal(calls[0].args[2], "80");
        const sticker = sent.find(item => Buffer.isBuffer(item.payload.sticker));
        assert.ok(sticker, "expected a static sticker to be sent");
        assert.equal(sticker.payload.isAnimated, false);
        assert.equal(sticker.payload.sticker.toString("ascii", 0, 4), "RIFF");
        assert.ok(sent.some(item => String(item.payload.text).includes("encoder=Go-WebP")));
    });
});

test(".gpu creates an animated WebP sticker and requires GPU video mode", async () => {
    await withWorkingDirectory(async () => {
        const calls = [];
        const sent = [];
        const command = createGpuCommand({
            async downloadMediaToFile(source, type, filePath) {
                assert.equal(type, "video");
                await writeFile(filePath, Buffer.from("video-source"));
            },
            async runMediaEngine(name, args) {
                calls.push({ name, args });
                assert.equal(name, "video-sticker-webp");
                await writeFile(args[1], Buffer.from("RIFF0000WEBP"));
                return "backend=Vulkan-GPU; decoder=Android-MediaCodec; encoder=Go-WebP; frames=12; gpu_frames=12; cpu_frames=0";
            },
            async addStickerMetadataBuffer(buffer) {
                return buffer;
            }
        });

        await command.execute(createSocket(sent), {
            key: { remoteJid: "123@s.whatsapp.net" },
            pushName: "GPU Video Test",
            message: {
                extendedTextMessage: {
                    contextInfo: {
                        quotedMessage: {
                            videoMessage: {
                                mimetype: "video/mp4",
                                async __whatsmeowDownload() { return Buffer.from("video-source"); }
                            }
                        }
                    }
                }
            }
        });

        assert.equal(calls.length, 1);
        assert.equal(calls[0].args.length, 5);
        assert.equal(calls[0].args[3], "995904");
        assert.equal(calls[0].args[4], "gpu");
        const sticker = sent.find(item => Buffer.isBuffer(item.payload.sticker));
        assert.ok(sticker, "expected an animated sticker to be sent");
        assert.equal(sticker.payload.isAnimated, true);
        assert.ok(sent.some(item => String(item.payload.text).includes("encoder=Go-WebP")));
    });
});

test(".gpu does not send a sticker when Vulkan processing fails", async () => {
    await withWorkingDirectory(async () => {
        const sent = [];
        const command = createGpuCommand({
            async downloadMediaToFile(source, type, filePath) {
                await writeFile(filePath, Buffer.from("image-source"));
            },
            async runMediaEngine() {
                throw new Error("Vulkan GPU resize is required");
            },
            async addStickerMetadataBuffer(buffer) {
                return buffer;
            }
        });

        await command.execute(createSocket(sent), {
            key: { remoteJid: "123@s.whatsapp.net" },
            message: { imageMessage: { mimetype: "image/png" } }
        });

        assert.ok(!sent.some(item => Buffer.isBuffer(item.payload.sticker)));
        assert.ok(sent.some(item => String(item.payload.text).includes("sem fallback")));
    });
});
