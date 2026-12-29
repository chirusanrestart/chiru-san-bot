import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";

const execFileAsync = promisify(execFile);
const SUPPORTED_COMMANDS = new Set([
    "sticker-webp",
    "webp-to-png",
    "gpu-sticker-webp",
    "gif-sticker-webp",
    "video-sticker-webp"
]);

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

    const { stdout } = await execFileAsync(
        resolveBinaryPath(),
        [command, ...args],
        {
            timeout: 120_000,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true
        }
    );

    return stdout;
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
