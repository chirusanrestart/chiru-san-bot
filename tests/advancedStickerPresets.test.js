import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
    encodeAnimatedSticker,
    getAnimatedStickerProfiles
} from "../src/services/advancedSticker.js";
import {
    getFigSomStickerBudget,
    MAX_ANIMATED_STICKER_ENCODED_BYTES
} from "../src/services/stickerLimits.js";

const execFileAsync = promisify(execFile);
const EXPECTED_PROFILES = [
    { size: 512, fps: 15, quality: 73 },
    { size: 256, fps: 15, quality: 67 },
    { size: 192, fps: 15, quality: 61 },
    { size: 192, fps: 13, quality: 55 },
    { size: 192, fps: 13, quality: 52 },
    { size: 192, fps: 13, quality: 49 }
];

test("uses the six sticker presets observed in the supplied bot log, in order", () => {
    assert.deepEqual(getAnimatedStickerProfiles(), EXPECTED_PROFILES);
});

test("returns independent preset objects", () => {
    const profiles = getAnimatedStickerProfiles();
    profiles[0].quality = 1;
    assert.equal(getAnimatedStickerProfiles()[0].quality, 73);
});

test("calculates the FIGSOM WebP budget from the real 32 kbps audio size", () => {
    // This audio size reproduces the 927,605-byte WebP budget from the supplied log.
    assert.equal(getFigSomStickerBudget(68_295), 927_605);
});

test("keeps ordinary animated stickers on the existing 1 MB limit", () => {
    assert.equal(MAX_ANIMATED_STICKER_ENCODED_BYTES, 995_904);
});

test("rejects invalid or oversized FIGSOM audio sizes", () => {
    assert.throws(() => getFigSomStickerBudget(0), /áudio/i);
    assert.throws(() => getFigSomStickerBudget(-1), /áudio/i);
    assert.throws(() => getFigSomStickerBudget(256_001), /256\.000 bytes/);
    assert.throws(() => getFigSomStickerBudget(250_000, 254_100), /orçamento/i);
});

const hasFFmpeg = process.env.RUN_FFMPEG_STICKER_INTEGRATION === "1";

test("FFmpeg preserves 15.1 seconds of animation within the audio-aware WebP budget", {
    skip: !hasFFmpeg
}, async () => {
    const directory = await mkdtemp(join(tmpdir(), "chiru-figsom-preset-"));
    const input = join(directory, "source.mp4");
    const audio = join(directory, "audio.ogg");
    const output = join(directory, "sticker.webp");

    try {
        await execFileAsync("ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=15.1",
            "-t", "15.1",
            "-vf", "noise=alls=22:allf=t+u",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "96k", "-shortest",
            input
        ], { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 });

        await execFileAsync("ffmpeg", [
            "-hide_banner", "-loglevel", "error", "-y",
            "-i", input, "-t", "15.1", "-vn",
            "-ac", "1", "-ar", "48000", "-c:a", "libopus",
            "-b:a", "32k", "-avoid_negative_ts", "make_zero",
            audio
        ], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });

        const audioBytes = (await stat(audio)).size;
        const webpBudget = getFigSomStickerBudget(audioBytes);
        assert.ok(webpBudget > 0);

        await encodeAnimatedSticker(input, output, webpBudget);

        const { stdout: stickerInfo } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", output]);
        assert.ok(Math.abs(Number(stickerInfo.trim()) - 15.1) < 0.2, `Expected 15.1 seconds, got ${stickerInfo.trim()}`);

        const stickerBytes = (await stat(output)).size;
        assert.ok(stickerBytes > 0);
        assert.ok(
            stickerBytes <= webpBudget,
            `WebP size ${stickerBytes} exceeded audio-aware budget ${webpBudget}`
        );
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});
