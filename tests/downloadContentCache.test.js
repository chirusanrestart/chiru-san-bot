import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "chiru-download-cache-test-"));
process.env.MEDIA_CACHE_DB_FILE = path.join(root, "media-cache.sqlite");
process.env.GACHA_DB_FILE = ":memory:";

const { downloadWithContentCache } = await import("../src/services/downloadContentCache.js");

test("reuses the same downloaded file and metadata for a repeated URL", async () => {
    const cacheDirectory = path.join(root, "cache");
    const sourceDirectory = path.join(root, "source");
    await mkdir(sourceDirectory, { recursive: true });
    let downloads = 0;

    const download = async () => {
        downloads += 1;
        const file = path.join(sourceDirectory, "source-" + downloads + ".mp4");
        await writeFile(file, Buffer.from("same video payload"));
        return {
            success: true,
            file,
            title: "Vídeo de teste",
            description: "Descrição",
            thumbnail: "https://example.test/thumb.jpg",
            contentType: "video/mp4"
        };
    };

    const first = await downloadWithContentCache("https://youtu.be/example?utm_source=test", {
        type: "video",
        download,
        cacheDirectory,
        ttlMs: 60_000,
        maxCacheBytes: 1024
    });
    const second = await downloadWithContentCache("https://youtu.be/example", {
        type: "video",
        download,
        cacheDirectory,
        ttlMs: 60_000,
        maxCacheBytes: 1024
    });

    assert.equal(downloads, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(first.file, second.file);
    assert.equal(second.title, "Vídeo de teste");
    assert.equal((await readFile(second.file)).toString(), "same video payload");
});

test("redownloads after the cached source file expires", async () => {
    const cacheDirectory = path.join(root, "expiry-cache");
    const sourceDirectory = path.join(root, "expiry-source");
    await mkdir(sourceDirectory, { recursive: true });
    let downloads = 0;

    const download = async () => {
        downloads += 1;
        const file = path.join(sourceDirectory, "source-" + downloads + ".mp4");
        await writeFile(file, Buffer.from("video " + downloads));
        return { success: true, file, title: "Vídeo " + downloads };
    };

    const first = await downloadWithContentCache("https://example.test/video?id=expiry", {
        type: "video",
        download,
        cacheDirectory,
        ttlMs: 1,
        maxCacheBytes: 1024
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const second = await downloadWithContentCache("https://example.test/video?id=expiry", {
        type: "video",
        download,
        cacheDirectory,
        ttlMs: 60_000,
        maxCacheBytes: 1024
    });

    assert.equal(downloads, 2);
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, false);
    assert.equal(second.title, "Vídeo 2");
});

test("deduplicates concurrent downloads for the same URL", async () => {
    const cacheDirectory = path.join(root, "concurrent-cache");
    const sourceDirectory = path.join(root, "concurrent-source");
    await mkdir(sourceDirectory, { recursive: true });
    let downloads = 0;
    let releaseDownload;
    const downloadGate = new Promise(resolve => { releaseDownload = resolve; });

    const download = async () => {
        downloads += 1;
        await downloadGate;
        const file = path.join(sourceDirectory, "shared.mp4");
        await writeFile(file, Buffer.from("one shared download"));
        return { success: true, file, title: "Conteúdo compartilhado" };
    };

    const options = {
        type: "video",
        download,
        cacheDirectory,
        ttlMs: 60_000,
        maxCacheBytes: 1024
    };
    const firstPromise = downloadWithContentCache("https://example.test/video?id=concurrent", options);
    const secondPromise = downloadWithContentCache("https://example.test/video?id=concurrent", options);

    await new Promise(resolve => setImmediate(resolve));
    releaseDownload();
    const [first, second] = await Promise.all([firstPromise, secondPromise]);

    assert.equal(downloads, 1);
    assert.equal(first.file, second.file);
    assert.equal((await readFile(second.file)).toString(), "one shared download");
});

test.after(async () => {
    await rm(root, { recursive: true, force: true });
});
