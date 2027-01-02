import { MAX_ANIMATED_STICKER_ENCODED_BYTES } from "./stickerLimits.js";

export function resolveVideoStickerBackend(value = process.env.CHIRU_VIDEO_STICKER_BACKEND) {
    const backend = String(value || "").trim().toLowerCase();
    if (!backend) return "ffmpeg";
    if (backend === "go" || backend === "ffmpeg") return backend;
    throw new TypeError("CHIRU_VIDEO_STICKER_BACKEND must be \"go\" or \"ffmpeg\".");
}

export async function encodeVideoSticker(
    input,
    output,
    maxAnimatedStickerBytes,
    mediaEngine,
    fallbackEncoder
) {
    const selectedBackend = resolveVideoStickerBackend();
    if (selectedBackend === "go") {
        console.info("[Sticker] Video sticker backend selected: Go (CHIRU_VIDEO_STICKER_BACKEND=go).");
        if (typeof mediaEngine !== "function") {
            throw new TypeError("The Go video sticker backend requires a media engine function.");
        }
        const outputBudget = maxAnimatedStickerBytes ?? MAX_ANIMATED_STICKER_ENCODED_BYTES;
        const args = [input, output, "76", String(outputBudget)];
        const converted = await mediaEngine("video-sticker-webp", args);
        if (!converted) {
            throw new Error("The Go video sticker backend was selected, but the media engine binary is unavailable.");
        }
        return output;
    }

    console.info("[Sticker] Video sticker backend selected: FFmpeg.");
    if (typeof fallbackEncoder !== "function") {
        throw new TypeError("The FFmpeg video sticker backend requires an encoder function.");
    }
    await fallbackEncoder(input, output, maxAnimatedStickerBytes);
    return output;
}
