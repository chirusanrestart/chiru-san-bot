import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { unlink, stat } from "node:fs/promises";
import path from "node:path";

const execFileAsync = promisify(execFile);

function resolveBinaryPath() {
    const configured = process.env.CHIRU_WREQ_BINARY?.trim();
    if (configured) return path.resolve(configured);

    return path.resolve(
        process.cwd(),
        "experiments",
        "wreq-armv7",
        "dist",
        "chiru-http-probe"
    );
}

export async function downloadInstagramWithWreq(url, outputPath, {
    execFileImpl = execFileAsync,
    binaryPath = resolveBinaryPath()
} = {}) {
    if (typeof url !== "string" || !url.trim()) {
        throw new TypeError("Instagram URL must be a non-empty string.");
    }
    if (typeof outputPath !== "string" || !outputPath.trim()) {
        throw new TypeError("Instagram output path must be a non-empty string.");
    }

    try {
        await execFileImpl(binaryPath, [
            "instagram-download",
            url,
            outputPath
        ], {
            timeout: 210_000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
            encoding: "utf8"
        });
    } catch (error) {
        await unlink(outputPath).catch(() => {});
        if (error?.code === "ENOENT") return null;
        throw error;
    }

    try {
        const info = await stat(outputPath);
        if (!info.isFile() || info.size === 0) {
            throw new Error("Rust wreq did not create a valid Instagram video file.");
        }

        return {
            success: true,
            file: outputPath,
            bytes: info.size,
            contentType: "video/mp4",
            source: "instagram-wreq"
        };
    } catch (error) {
        await unlink(outputPath).catch(() => {});
        throw error;
    }
}
