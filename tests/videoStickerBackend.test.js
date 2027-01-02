import assert from "node:assert/strict";
import test from "node:test";
import { encodeVideoSticker, resolveVideoStickerBackend } from "../src/services/videoStickerBackend.js";

test("video sticker backend defaults to the existing FFmpeg route", () => {
    assert.equal(resolveVideoStickerBackend(""), "ffmpeg");
    assert.equal(resolveVideoStickerBackend(undefined), "ffmpeg");
    assert.equal(resolveVideoStickerBackend("ffmpeg"), "ffmpeg");
});

test("video sticker backend accepts the explicit Go selector", () => {
    assert.equal(resolveVideoStickerBackend("go"), "go");
    assert.equal(resolveVideoStickerBackend(" GO "), "go");
});

test("video sticker backend rejects unknown selectors rather than silently switching", () => {
    assert.throws(() => resolveVideoStickerBackend("automatic"), /must be "go" or "ffmpeg"/);
});

test("Go video backend forwards the output byte budget without calling FFmpeg", async () => {
    const previous = process.env.CHIRU_VIDEO_STICKER_BACKEND;
    process.env.CHIRU_VIDEO_STICKER_BACKEND = "go";
    const calls = [];
    const previousInfo = console.info;
    const logMessages = [];
    console.info = (...args) => logMessages.push(args.join(" "));
    try {
        const output = await encodeVideoSticker(
            "source.mp4",
            "sticker.webp",
            927605,
            async (command, args) => {
                calls.push({ command, args });
                return true;
            },
            async () => {
                throw new Error("FFmpeg fallback must not run for explicit Go mode");
            }
        );
        assert.equal(output, "sticker.webp");
        assert.deepEqual(calls, [{
            command: "video-sticker-webp",
            args: ["source.mp4", "sticker.webp", "76", "927605"]
        }]);
        assert.ok(logMessages.some(message => message.includes("backend selected: Go")));
    } finally {
        console.info = previousInfo;
        if (previous === undefined) delete process.env.CHIRU_VIDEO_STICKER_BACKEND;
        else process.env.CHIRU_VIDEO_STICKER_BACKEND = previous;
    }
});

test("Go video backend fails clearly when the binary is unavailable", async () => {
    const previous = process.env.CHIRU_VIDEO_STICKER_BACKEND;
    process.env.CHIRU_VIDEO_STICKER_BACKEND = "go";
    let fallbackCalled = false;
    try {
        await assert.rejects(
            encodeVideoSticker(
                "source.mp4",
                "sticker.webp",
                undefined,
                async () => false,
                async () => { fallbackCalled = true; }
            ),
            /binary is unavailable/
        );
        assert.equal(fallbackCalled, false);
    } finally {
        if (previous === undefined) delete process.env.CHIRU_VIDEO_STICKER_BACKEND;
        else process.env.CHIRU_VIDEO_STICKER_BACKEND = previous;
    }
});

test("default video backend delegates to the existing encoder", async () => {
    const previous = process.env.CHIRU_VIDEO_STICKER_BACKEND;
    delete process.env.CHIRU_VIDEO_STICKER_BACKEND;
    const calls = [];
    try {
        await encodeVideoSticker(
            "source.mp4",
            "sticker.webp",
            123456,
            async () => { throw new Error("Go backend must not run by default"); },
            async (...args) => { calls.push(args); }
        );
        assert.deepEqual(calls, [["source.mp4", "sticker.webp", 123456]]);
    } finally {
        if (previous === undefined) delete process.env.CHIRU_VIDEO_STICKER_BACKEND;
        else process.env.CHIRU_VIDEO_STICKER_BACKEND = previous;
    }
});

test("Go video backend reserves metadata bytes for ordinary animated stickers", async () => {
    const previous = process.env.CHIRU_VIDEO_STICKER_BACKEND;
    process.env.CHIRU_VIDEO_STICKER_BACKEND = "go";
    let receivedArgs;
    try {
        await encodeVideoSticker(
            "source.mp4",
            "sticker.webp",
            undefined,
            async (command, args) => {
                receivedArgs = args;
                return true;
            },
            async () => {
                throw new Error("FFmpeg fallback must not run for explicit Go mode");
            }
        );
        assert.deepEqual(receivedArgs, [
            "source.mp4",
            "sticker.webp",
            "76",
            "995904"
        ]);
    } finally {
        if (previous === undefined) delete process.env.CHIRU_VIDEO_STICKER_BACKEND;
        else process.env.CHIRU_VIDEO_STICKER_BACKEND = previous;
    }
});
