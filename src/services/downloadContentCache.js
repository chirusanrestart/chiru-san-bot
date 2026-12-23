import { copyFile, mkdir, rename, stat, unlink, chmod } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

import {
    readMediaCacheRecord,
    readMediaCacheRecords,
    writeMediaCacheRecord,
    deleteMediaCacheRecord
} from "./mediaCacheDatabase.js";

const KEY_PREFIX = "download-content:v1:";
const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_MAX_CACHE_BYTES = 512 * 1024 * 1024;
const DEFAULT_CACHE_DIRECTORY = path.resolve("downloads", "content-cache");
const inFlight = new Map();

function normalizeSourceUrl(rawUrl) {
    try {
        const url = new URL(String(rawUrl));
        url.hash = "";
        for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_.+|fbclid|gclid|igshid|si)$/i.test(key)) {
                url.searchParams.delete(key);
            }
        }
        url.searchParams.sort();
        return url.toString();
    } catch {
        return String(rawUrl);
    }
}

function createCacheKey(url, type) {
    return createHash("sha256")
        .update("chiru-download-cache-v1\0")
        .update(type)
        .update("\0")
        .update(normalizeSourceUrl(url))
        .digest("hex");
}

function extensionFor(type) {
    if (type === "video") return "mp4";
    if (type === "audio") return "m4a";
    throw new TypeError("O cache de download aceita somente vídeo ou áudio.");
}

async function removeEntry(key, filePath) {
    try {
        deleteMediaCacheRecord(KEY_PREFIX + key);
    } catch (error) {
        console.warn("[download-cache] Não foi possível remover metadados expirados:", error?.message || error);
    }
    if (filePath) await unlink(filePath).catch(() => {});
}

async function readCachedResult(key, type, cacheDirectory, now) {
    const recordKey = KEY_PREFIX + key;
    const record = readMediaCacheRecord(recordKey);
    if (!record) return null;

    const filePath = path.join(cacheDirectory, key + "." + extensionFor(type));
    if (
        record.type !== type ||
        !Number.isFinite(record.expiresAt) ||
        record.expiresAt <= now
    ) {
        await removeEntry(key, filePath);
        return null;
    }

    let metadata;
    try {
        metadata = await stat(filePath);
    } catch {
        await removeEntry(key, filePath);
        return null;
    }
    if (!metadata.isFile() || metadata.size <= 0 || metadata.size !== record.byteSize) {
        await removeEntry(key, filePath);
        return null;
    }

    const nextRecord = { ...record, lastAccessAt: now };
    try {
        writeMediaCacheRecord(recordKey, nextRecord);
    } catch (error) {
        console.warn("[download-cache] Não foi possível atualizar o acesso do cache:", error?.message || error);
    }

    return {
        success: true,
        file: filePath,
        title: record.title || path.basename(filePath),
        description: record.description || null,
        thumbnail: record.thumbnail || null,
        contentType: record.contentType || null,
        cachePersistent: true,
        cacheHit: true
    };
}

async function pruneCache(cacheDirectory, maxCacheBytes, incomingBytes, now) {
    const records = readMediaCacheRecords();
    const entries = [];
    let totalBytes = 0;

    for (const [recordKey, record] of Object.entries(records)) {
        if (!recordKey.startsWith(KEY_PREFIX)) continue;
        const key = recordKey.slice(KEY_PREFIX.length);
        let extension;
        try {
            extension = extensionFor(record?.type);
        } catch {
            deleteMediaCacheRecord(recordKey);
            continue;
        }
        const filePath = path.join(cacheDirectory, key + "." + extension);
        if (!Number.isFinite(record?.expiresAt) || record.expiresAt <= now) {
            await removeEntry(key, filePath);
            continue;
        }

        let metadata;
        try {
            metadata = await stat(filePath);
        } catch {
            await removeEntry(key, filePath);
            continue;
        }
        if (!metadata.isFile() || metadata.size <= 0) {
            await removeEntry(key, filePath);
            continue;
        }

        entries.push({
            key,
            filePath,
            byteSize: metadata.size,
            lastAccessAt: Number(record.lastAccessAt) || Number(record.createdAt) || 0
        });
        totalBytes += metadata.size;
    }

    entries.sort((left, right) => left.lastAccessAt - right.lastAccessAt);
    while (totalBytes + incomingBytes > maxCacheBytes && entries.length > 0) {
        const oldest = entries.shift();
        await removeEntry(oldest.key, oldest.filePath);
        totalBytes -= oldest.byteSize;
    }

    return totalBytes + incomingBytes <= maxCacheBytes;
}

/**
 * Reuses downloaded source files before running a provider download again.
 * WhatsApp CDN upload expiry is handled separately by the Go media cache.
 */
export async function downloadWithContentCache(url, {
    type = "video",
    download,
    cacheDirectory = DEFAULT_CACHE_DIRECTORY,
    ttlMs = DEFAULT_TTL_MS,
    maxCacheBytes = DEFAULT_MAX_CACHE_BYTES
} = {}) {
    if (typeof download !== "function") {
        throw new TypeError("download precisa ser uma função.");
    }

    const extension = extensionFor(type);
    const key = createCacheKey(url, type);
    const existing = inFlight.get(key);
    if (existing) return existing;

    const task = (async () => {
        try {
            const cached = await readCachedResult(key, type, cacheDirectory, Date.now());
            if (cached) {
                console.log("[download-cache] Reutilizando conteúdo já baixado.");
                return cached;
            }
        } catch (error) {
            console.warn("[download-cache] Leitura indisponível; seguindo com download normal:", error?.message || error);
        }

        const result = await download();
        if (!result?.file || maxCacheBytes <= 0 || ttlMs <= 0) return result;

        let sourceMetadata;
        try {
            sourceMetadata = await stat(result.file);
        } catch {
            return result;
        }
        if (!sourceMetadata.isFile() || sourceMetadata.size <= 0 || sourceMetadata.size > maxCacheBytes) {
            return result;
        }

        const targetPath = path.join(cacheDirectory, key + "." + extension);
        const temporaryPath = targetPath + "." + randomUUID() + ".tmp";
        try {
            await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
            const now = Date.now();
            if (!await pruneCache(cacheDirectory, maxCacheBytes, sourceMetadata.size, now)) {
                return result;
            }

            await copyFile(result.file, temporaryPath);
            try { await chmod(temporaryPath, 0o600); } catch {}
            await unlink(targetPath).catch(() => {});
            await rename(temporaryPath, targetPath);

            const record = {
                type,
                byteSize: sourceMetadata.size,
                title: result.title || null,
                description: result.description || null,
                thumbnail: result.thumbnail || null,
                contentType: result.contentType || null,
                createdAt: now,
                lastAccessAt: now,
                expiresAt: now + ttlMs
            };
            writeMediaCacheRecord(KEY_PREFIX + key, record);
            await unlink(result.file).catch(() => {});

            console.log("[download-cache] Conteúdo armazenado para reutilização.");
            return {
                ...result,
                file: targetPath,
                cachePersistent: true,
                cacheHit: false
            };
        } catch (error) {
            await unlink(temporaryPath).catch(() => {});
            await unlink(targetPath).catch(() => {});
            console.warn("[download-cache] Não foi possível persistir o arquivo; usando o download original:", error?.message || error);
            return result;
        }
    })();

    inFlight.set(key, task);
    try {
        return await task;
    } finally {
        if (inFlight.get(key) === task) inFlight.delete(key);
    }
}
