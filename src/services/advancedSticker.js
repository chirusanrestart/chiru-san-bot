import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, unlink, rename } from "node:fs/promises";

const execFileAsync = promisify(execFile);
const MAX_BYTES = 500 * 1024;
const MAX_DURATION = 10;
const MAX_FPS = 30;
const MAX_ATTEMPTS = 4;
const ESTIMATE_BYTES_PER_PIXEL_FRAME = 0.006;
const ESTIMATE_HEADROOM = 0.88;

const PROFILES = [
    { size: 512, quality: 76 },
    { size: 512, quality: 68 },
    { size: 480, quality: 70 },
    { size: 448, quality: 68 },
    { size: 416, quality: 64 },
    { size: 384, quality: 60 },
    { size: 352, quality: 56 },
    { size: 320, quality: 52 }
];

let vulkanProbe;
let vulkanDisabled = false;

async function run(args, timeout = 45_000) {
    return execFileAsync("ffmpeg", args, {
        timeout,
        killSignal: "SIGKILL",
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true
    });
}

async function getVideoInfo(input) {
    try {
        const { stdout } = await execFileAsync("ffprobe", [
            "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "format=duration:stream=avg_frame_rate,r_frame_rate",
            "-of", "json",
            input
        ], { timeout: 8_000, maxBuffer: 1024 * 1024 });

        const info = JSON.parse(stdout);
        const [num, den] = String(info.streams?.[0]?.avg_frame_rate || "15/1").split("/").map(Number);
        const fps = den ? num / den : num;
        const duration = Number(info.format?.duration);
        return {
            duration: Number.isFinite(duration) && duration > 0 ? Math.min(duration, MAX_DURATION) : MAX_DURATION,
            fps: Number.isFinite(fps) && fps > 0 ? Math.min(fps, MAX_FPS) : 15
        };
    } catch {
        return { duration: MAX_DURATION, fps: 15 };
    }
}

function estimateSize(profile, duration, fps) {
    const qualityFactor = Math.pow(profile.quality / 76, 1.2);
    return Math.ceil(
        duration * fps * profile.size * profile.size *
        ESTIMATE_BYTES_PER_PIXEL_FRAME * qualityFactor
    );
}

function chooseStartIndex(duration, fps) {
    const index = PROFILES.findIndex(profile =>
        estimateSize(profile, duration, fps) <= MAX_BYTES * ESTIMATE_HEADROOM
    );
    return index < 0 ? PROFILES.length - 1 : index;
}

async function detectCrop(input) {
    try {
        const { stderr = "" } = await run([
            "-hide_banner", "-nostdin", "-i", input,
            "-vf", "cropdetect=limit=0.08:round=2:reset=0",
            "-frames:v", "3", "-an", "-f", "null", "-"
        ], 8_000).catch(error => ({ stderr: error.stderr?.toString?.() || "" }));

        const matches = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
        if (matches.length < 2) return null;

        const counts = new Map();
        for (const match of matches) {
            const value = match.slice(1).map(Number);
            const key = value.join(":");
            counts.set(key, (counts.get(key) || 0) + 1);
        }
        const [key, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
        const [width, height, x, y] = key.split(":").map(Number);
        return count >= 2 && width > 1 && height > 1
            ? `crop=${width}:${height}:${x}:${y}`
            : null;
    } catch {
        return null;
    }
}

async function canUseVulkan() {
    if (vulkanDisabled) return false;
    if (!vulkanProbe) {
        vulkanProbe = run([
            "-hide_banner", "-loglevel", "error", "-nostdin",
            "-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk",
            "-f", "lavfi", "-i", "color=black:s=64x64:r=1:d=0.1",
            "-vf", "format=yuv420p,hwupload,scale_vulkan=w=32:h=32:format=yuv420p,hwdownload,format=yuv420p",
            "-frames:v", "1", "-f", "null", "-"
        ], 5_000).then(() => true, () => {
            vulkanDisabled = true;
            return false;
        });
    }
    return vulkanProbe;
}

function makeFilters(profile, crop, useVulkan) {
    const base = crop ? [crop] : [];
    if (useVulkan) {
        return [
            ...base,
            "format=yuv420p",
            "hwupload",
            `scale_vulkan=w=${profile.size}:h=${profile.size}:format=yuv420p`,
            "hwdownload",
            "format=yuv420p",
            `fps=${profile.fps}`
        ].join(",");
    }
    return [
        ...base,
        `scale=${profile.size}:${profile.size}`,
        `fps=${profile.fps}`
    ].join(",");
}

async function encode(input, output, profile, duration, crop, useVulkan) {
    const args = ["-hide_banner", "-nostdin", "-loglevel", "error", "-y"];
    if (useVulkan) {
        args.push("-init_hw_device", "vulkan=vk", "-filter_hw_device", "vk");
    }
    args.push(
        "-i", input,
        "-t", String(duration),
        "-vf", makeFilters(profile, crop, useVulkan),
        "-an",
        "-c:v", "libwebp",
        "-loop", "0",
        "-quality", String(profile.quality),
        "-compression_level", "6",
        "-method", "4",
        "-preset", "picture",
        "-f", "webp",
        output
    );
    await run(args, 45_000);
}

export async function encodeAnimatedSticker(input, output) {
    const { duration, fps: sourceFps } = await getVideoInfo(input);
    const crop = await detectCrop(input);
    const candidate = `${output}.candidate`;
    const startIndex = chooseStartIndex(duration, sourceFps);
    let bestSize = Number.POSITIVE_INFINITY;
    let lastError;

    await unlink(candidate).catch(() => {});
    await unlink(output).catch(() => {});

    try {
        for (const base of PROFILES.slice(startIndex, startIndex + MAX_ATTEMPTS)) {
            const profile = { ...base, fps: sourceFps };
            const useVulkan = await canUseVulkan();

            try {
                await encode(input, candidate, profile, duration, crop, useVulkan);
            } catch (error) {
                lastError = error;
                await unlink(candidate).catch(() => {});
                if (useVulkan) {
                    vulkanDisabled = true;
                    try {
                        await encode(input, candidate, profile, duration, crop, false);
                    } catch (cpuError) {
                        lastError = cpuError;
                        await unlink(candidate).catch(() => {});
                        continue;
                    }
                } else {
                    continue;
                }
            }

            const size = (await stat(candidate)).size;
            if (size < bestSize) bestSize = size;

            if (size > 0 && size <= MAX_BYTES - 4096) {
                await unlink(output).catch(() => {});
                await rename(candidate, output);
                console.info(
                    `Figurinha animada: estimativa ${estimateSize(profile, duration, sourceFps)} bytes, ${profile.size}px, ${profile.fps} FPS, qualidade ${profile.quality}, ${size} bytes reais.`
                );
                return output;
            }

            await unlink(candidate).catch(() => {});
        }

        throw new Error(
            bestSize < Number.POSITIVE_INFINITY
                ? `A figurinha continuou acima de 500 KiB após ${MAX_ATTEMPTS} tentativas adaptativas (${bestSize} bytes).`
                : `Não foi possível codificar a figurinha animada: ${lastError?.message || "FFmpeg falhou"}`
        );
    } finally {
        await unlink(candidate).catch(() => {});
    }
}
