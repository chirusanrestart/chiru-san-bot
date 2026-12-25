import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unlink, readFile, writeFile, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runFFmpegSticker } from "./ffmpeg.js";
import { tryMediaEngine } from "./mediaEngine.js";
import { encodeAnimatedSticker } from "./advancedSticker.js";
import webp from "node-webpmux";
import {
    MAX_ANIMATED_STICKER_BYTES,
    MAX_ANIMATED_STICKER_ENCODED_BYTES
} from "./stickerLimits.js";

const execFileAsync = promisify(execFile);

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
    mediaEngine = tryMediaEngine,
    fallbackEncoder = encodeAnimatedSticker
) {
    if (resolveVideoStickerBackend() === "go") {
        const outputBudget = maxAnimatedStickerBytes ?? MAX_ANIMATED_STICKER_ENCODED_BYTES;
        const args = [input, output, "76", String(outputBudget)];
        const converted = await mediaEngine("video-sticker-webp", args);
        if (!converted) {
            throw new Error("The Go video sticker backend was selected, but the media engine binary is unavailable.");
        }
        return output;
    }
    await fallbackEncoder(input, output, maxAnimatedStickerBytes);
    return output;
}

async function removeTemporaryFile(filePath) {
    try {
        await unlink(filePath);
    } catch {}
}

async function prepareImageForSticker(input, output) {
    const squareInput = `${output}.square.png`;
    await removeTemporaryFile(squareInput);
    try {
        await execFileAsync("ffmpeg", [
            "-y",
            "-i", input,
            "-vf", "format=rgba,scale=512:512:force_original_aspect_ratio=decrease:flags=lanczos,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0,format=rgba",
            "-frames:v", "1",
            "-an",
            squareInput
        ], { maxBuffer: 16 * 1024 * 1024 });
        return squareInput;
    } catch (error) {
        await removeTemporaryFile(squareInput);
        throw error;
    }
}

export async function addStickerMetadataBuffer(buffer, packname = "chiru-san-bot", author = "Usuário") {
    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-sticker-exif-"));
    const file = path.join(directory, "sticker.webp");
    try {
        await writeFile(file, Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
        const img = new webp.Image();
        await img.load(file);
        img.exif = createExif(
            String(packname || "Figurinhas").trim().slice(0, 128) || "Figurinhas",
            String(author || "Usuário").trim().slice(0, 128) || "Usuário"
        );
        await img.save(file);
        return await readFile(file);
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}

function createExif(packname, author) {
    const json = {
        "sticker-pack-id": "chiru-san-bot",
        "sticker-pack-name": packname,
        "sticker-pack-publisher": author,
        "emojis": ["🌸"]
    };
    const jsonBuff = Buffer.from(JSON.stringify(json), "utf-8");
    const exifAttr = Buffer.from([
        0x49, 0x49, 0x2a, 0x00,
        0x08, 0x00,
        0x00, 0x00,
        0x01, 0x00,
        0x41, 0x57,
        0x07, 0x00,
        0x00, 0x00,
        0x00, 0x00,
        0x16, 0x00,
        0x00, 0x00
    ]);
    const exif = Buffer.concat([exifAttr, jsonBuff]);
    exif.writeUIntLE(jsonBuff.length, 14, 4);
    return exif;
}

export async function createSticker(input, output, metadata, type = "image", mediaEngine = tryMediaEngine, maxAnimatedStickerBytes) {
    let temporaryInput = null;
    try {
        if (type === "video") {
            await encodeVideoSticker(
                input,
                output,
                maxAnimatedStickerBytes,
                mediaEngine
            );
        } else {
            const converted = await mediaEngine(
                "gpu-sticker-webp",
                [input, output, "80"]
            );

            if (!converted) {
                // FFmpeg permanece como fallback quando o binário Go não está instalado.
                temporaryInput = await prepareImageForSticker(input, output);
                await runFFmpegSticker(temporaryInput, output, "image");
            }
        }

        const img = new webp.Image();
        await img.load(output);
        img.exif = createExif(metadata.packname, metadata.author);
        await img.save(output);

        if (type === "video") {
            const info = await stat(output);
            const maxBytes = MAX_ANIMATED_STICKER_BYTES;
            if (info.size > maxBytes) {
                throw new Error(`A figurinha animada excedeu 1.000.000 bytes após adicionar os metadados (${info.size} bytes).`);
            }
        }
        return output;
    } finally {
        if (temporaryInput) await removeTemporaryFile(temporaryInput);
    }
}
