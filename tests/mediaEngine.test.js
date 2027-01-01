import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import test from "node:test";
import { resolveMediaEngineTimeout, runMediaEngine, tryMediaEngine } from "../src/services/mediaEngine.js";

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
    const pixels = Buffer.from([
        0, 240, 30, 20, 255,
        20, 40, 220, 128
    ]);
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk("IHDR", header),
        pngChunk("IDAT", deflateSync(pixels)),
        pngChunk("IEND", Buffer.alloc(0))
    ]);
}

test("video sticker conversion gets a longer timeout without changing other Go commands", () => {
    assert.equal(resolveMediaEngineTimeout("video-sticker-webp"), 600_000);
    assert.equal(resolveMediaEngineTimeout("gif-sticker-webp"), 120_000);
    assert.equal(resolveMediaEngineTimeout("gpu-sticker-webp"), 120_000);
    assert.equal(resolveMediaEngineTimeout("sticker-webp"), 120_000);
});

test("converts an image to WebP and back using argument-safe file paths", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru media engine ; "));
    const input = path.join(directory, "source image ; no-shell.png");
    const sticker = path.join(directory, "static sticker ; output.webp");
    const restored = path.join(directory, "restored image ; output.png");

    try {
        await writeFile(input, makeRgbaPng());

        await runMediaEngine("sticker-webp", [input, sticker, "80"]);
        const webp = await readFile(sticker);
        assert.equal(webp.toString("ascii", 0, 4), "RIFF");
        assert.equal(webp.toString("ascii", 8, 12), "WEBP");

        await runMediaEngine("webp-to-png", [sticker, restored]);
        const png = await readFile(restored);
        assert.deepEqual(png.subarray(0, 8), PNG_SIGNATURE);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test("reports a missing helper so callers can use the FFmpeg fallback", async () => {
    const previous = process.env.CHIRU_MEDIA_ENGINE_BIN;
    process.env.CHIRU_MEDIA_ENGINE_BIN = path.join(
        os.tmpdir(),
        "chiru-media-engine-binary-that-does-not-exist"
    );

    try {
        assert.equal(
            await tryMediaEngine("webp-to-png", ["missing.webp", "output.png"]),
            false
        );
    } finally {
        if (previous === undefined) {
            delete process.env.CHIRU_MEDIA_ENGINE_BIN;
        } else {
            process.env.CHIRU_MEDIA_ENGINE_BIN = previous;
        }
    }
});

test("Go video sticker command is accepted and reports a missing binary cleanly", async () => {
    const previous = process.env.CHIRU_MEDIA_ENGINE_BIN;
    process.env.CHIRU_MEDIA_ENGINE_BIN = path.join(os.tmpdir(), "chiru-media-engine-video-test-missing");
    try {
        assert.equal(
            await tryMediaEngine("video-sticker-webp", ["source.mp4", "output.webp", "76"]),
            false
        );
    } finally {
        if (previous === undefined) delete process.env.CHIRU_MEDIA_ENGINE_BIN;
        else process.env.CHIRU_MEDIA_ENGINE_BIN = previous;
    }
});

test("rejects unsupported media engine commands", async () => {
    await assert.rejects(
        runMediaEngine("run-shell", []),
        /Unsupported media engine command/
    );
});

test("GPU sticker CLI falls back to CPU when the Vulkan helper is missing", async () => {
    const previousVulkanBinary = process.env.CHIRU_MEDIA_VULKAN_BIN;
    process.env.CHIRU_MEDIA_VULKAN_BIN = path.join(os.tmpdir(), "chiru-vulkan-helper-intentionally-missing");
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru gpu media test "));
    const input = path.join(directory, "source image.png");
    const output = path.join(directory, "gpu sticker.webp");
    try {
        await writeFile(input, makeRgbaPng());
        const report = await runMediaEngine("gpu-sticker-webp", [input, output, "80"]);
        assert.match(report, /backend=CPU/);
        const webp = await readFile(output);
        assert.equal(webp.toString("ascii", 0, 4), "RIFF");
        assert.equal(webp.toString("ascii", 8, 12), "WEBP");
    } finally {
        await rm(directory, { recursive: true, force: true });
        if (previousVulkanBinary === undefined) delete process.env.CHIRU_MEDIA_VULKAN_BIN;
        else process.env.CHIRU_MEDIA_VULKAN_BIN = previousVulkanBinary;
    }
});
