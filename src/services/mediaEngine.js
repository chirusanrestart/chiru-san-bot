import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const execFileAsync = promisify(execFile);
const SUPPORTED_COMMANDS = new Set([
    "sticker-webp",
    "webp-to-png",
    "gpu-sticker-webp",
    "gif-sticker-webp",
    "video-sticker-webp",
    "gpu-probe"
]);

const DEFAULT_TIMEOUT_MS = 120_000;
const VIDEO_STICKER_TIMEOUT_MS = 10 * 60_000;

export function resolveMediaEngineTimeout(command) {
    return command === "video-sticker-webp"
        ? VIDEO_STICKER_TIMEOUT_MS
        : DEFAULT_TIMEOUT_MS;
}

function forwardDiagnostics(output, writer) {
    const diagnostics = String(output || "").trim();
    if (!diagnostics) return;

    for (const line of diagnostics.split(/\r?\n/)) {
        writer(`[Media Engine] ${line}`);
    }
}

function resolveBinaryPath() {
    const configured = process.env.CHIRU_MEDIA_ENGINE_BIN?.trim();
    if (configured) {
        return path.resolve(configured);
    }

    return path.resolve(
        process.cwd(),
        "media-engine",
        "dist",
        "chiru-media-engine"
    );
}

export async function runMediaEngine(command, args = []) {
    if (!SUPPORTED_COMMANDS.has(command)) {
        throw new TypeError(`Unsupported media engine command: ${command}`);
    }
    if (!Array.isArray(args) || args.some(argument => typeof argument !== "string")) {
        throw new TypeError("Media engine arguments must be an array of strings.");
    }

    let result;
    try {
        result = await execFileAsync(
            resolveBinaryPath(),
            [command, ...args],
            {
                timeout: resolveMediaEngineTimeout(command),
                maxBuffer: 4 * 1024 * 1024,
                windowsHide: true
            }
        );
    } catch (error) {
        forwardDiagnostics(error?.stderr, console.error);
        throw error;
    }

    // The Go binary writes backend selection and hardware-fallback details to stderr.
    // Forward both streams so successful runs are just as observable as failures.
    forwardDiagnostics(result.stderr, console.info);
    forwardDiagnostics(result.stdout, console.info);
    return result.stdout;
}

export async function tryMediaEngine(command, args = []) {
    try {
        await runMediaEngine(command, args);
        return true;
    } catch (error) {
        if (error?.code === "ENOENT") {
            return false;
        }
        throw error;
    }
}
