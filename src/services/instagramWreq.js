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


function isAllowedInstagramMediaUrl(value) {
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
        const host = parsed.hostname.toLowerCase();
        return host === "cdninstagram.com"
            || host.endsWith(".cdninstagram.com")
            || host === "fbcdn.net"
            || host.endsWith(".fbcdn.net");
    } catch {
        return false;
    }
}

export async function resolveInstagramMediaWithWreq(url, {
    execFileImpl = execFileAsync,
    binaryPath = resolveBinaryPath()
} = {}) {
    if (typeof url !== "string" || !url.trim()) {
        throw new TypeError("Instagram URL must be a non-empty string.");
    }

    let result;
    try {
        result = await execFileImpl(binaryPath, [
            "instagram-resolve",
            url
        ], {
            timeout: 45_000,
            maxBuffer: 1024 * 1024,
            windowsHide: true,
            encoding: "utf8"
        });
    } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
    }

    const line = String(result?.stdout || "")
        .split(/\r?\n/)
        .find(value => value.startsWith("media_url="));
    const mediaUrl = line?.slice("media_url=".length).trim();

    if (!mediaUrl || !isAllowedInstagramMediaUrl(mediaUrl)) {
        throw new Error("Rust wreq returned an invalid or unsupported Instagram media URL.");
    }

    return mediaUrl;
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
