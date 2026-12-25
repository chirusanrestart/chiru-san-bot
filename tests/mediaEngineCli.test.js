import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mediaEngineDir = path.join(root, "media-engine");

test("media engine CLI documents the static-image commands", () => {
    const result = spawnSync("go", ["run", ".", "--help"], {
        cwd: mediaEngineDir,
        encoding: "utf8",
        timeout: 120_000
    });

    assert.equal(
        result.status,
        0,
        `media-engine --help failed (status ${result.status}): ${result.stderr}`
    );
    assert.match(result.stdout, /sticker-webp/);
    assert.match(result.stdout, /webp-to-png/);
    assert.match(result.stdout, /gpu-sticker-webp/);
    assert.match(result.stdout, /gif-sticker-webp/);
    assert.match(result.stdout, /gpu-frame-batch/);
    assert.match(result.stdout, /video-sticker-webp/);
});
