import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { createLocalStickerBuffer } from "../src/services/localSticker.js";
import { renderWeddingCard } from "../src/services/weddingCard.js";

const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jW5kAAAAASUVORK5CYII=",
    "base64"
);

test("static sticker conversion uses the GPU-capable media-engine command", async () => {
    const source = await readFile(new URL("../src/services/sticker.js", import.meta.url), "utf8");
    assert.match(source, /mediaEngine\\(\\s*"gpu-sticker-webp"/);
});

test("local lote adapter delegates image conversion and returns the sticker bytes", async () => {
    let received;
    const expected = Buffer.from("local-webp");
    const result = await createLocalStickerBuffer(
        Buffer.from("image-bytes"),
        { packname: "Chiru", author: "Mel" },
        async (input, output, metadata, type) => {
            received = {
                bytes: await readFile(input),
                metadata,
                type
            };
            await writeFile(output, expected);
        }
    );

    assert.deepEqual(received, {
        bytes: Buffer.from("image-bytes"),
        metadata: { packname: "Chiru", author: "Mel" },
        type: "image"
    });
    assert.deepEqual(result, expected);
});

test("wedding cards use the local renderer even when Melissa API is configured", async () => {
    const previousKey = process.env.MELISSA_API;
    const previousFetch = globalThis.fetch;
    let externalCalls = 0;
    let localCalls = 0;

    process.env.MELISSA_API = "test-key";
    globalThis.fetch = async () => {
        externalCalls++;
        throw new Error("A API externa não deve ser chamada.");
    };

    try {
        const localResult = Buffer.from("local-wedding-card");
        const result = await renderWeddingCard(
            "<svg/>",
            { firstName: "Mel", secondName: "Furina" },
            async options => {
                localCalls++;
                assert.equal(options.firstName, "Mel");
                return localResult;
            }
        );

        assert.deepEqual(result, localResult);
        assert.equal(localCalls, 1);
        assert.equal(externalCalls, 0);
    } finally {
        globalThis.fetch = previousFetch;
        if (previousKey === undefined) delete process.env.MELISSA_API;
        else process.env.MELISSA_API = previousKey;
    }
});

test("all requested command pipelines avoid Melissa API calls", async () => {
    const files = [
        "src/commands/member/sticker.js",
        "src/commands/member/figsom.js",
        "src/services/loteCollector.js",
        "src/app.js",
        "src/services/weddingCard.js"
    ];

    for (const file of files) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), "utf8");
        assert.doesNotMatch(source, /processMedia|isMelissaApiConfigured|processFigSomFile/, file);
    }
});

test("lote and auto-sticker packs can explicitly bypass remote thumbnail processing", async () => {
    const [packSource, appSource, loteSource] = await Promise.all([
        readFile(new URL("../src/services/stickerPack.js", import.meta.url), "utf8"),
        readFile(new URL("../src/app.js", import.meta.url), "utf8"),
        readFile(new URL("../src/services/loteCollector.js", import.meta.url), "utf8")
    ]);

    assert.match(packSource, /options\.localOnly\s*!==\s*true/);
    assert.match(packSource, /createThumbnail\(cover,\s*options\)/);
    assert.match(appSource, /localOnly:\s*true/);
    assert.match(loteSource, /localOnly:\s*true/);
});
