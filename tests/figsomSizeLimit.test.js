import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { processFigSomFile } from "../src/services/melissaApi.js";
import {
  MAX_ANIMATED_STICKER_BYTES,
  STICKER_METADATA_RESERVE_BYTES,
  MAX_ANIMATED_STICKER_ENCODED_BYTES
} from "../src/services/stickerLimits.js";

test("the shared animated sticker limit is 1,000,000 bytes with metadata reserve", () => {
  assert.equal(MAX_ANIMATED_STICKER_BYTES, 1_000_000);
  assert.equal(STICKER_METADATA_RESERVE_BYTES, 4_096);
  assert.equal(MAX_ANIMATED_STICKER_ENCODED_BYTES, 995_904);
});

test("accepts a 950,000-byte figsom sticker returned by the API", async () => {
  const directory = await mkdtemp(join(tmpdir(), "figsom-size-limit-"));
  const inputPath = join(directory, "input.mp4");
  const stickerPath = join(directory, "sticker.webp");
  const audioPath = join(directory, "audio.ogg");
  const previousFetch = globalThis.fetch;
  const previousApiKey = process.env.MELISSA_API;

  const stickerBytes = 950_000;
  const audioBytes = Buffer.from([0x4f, 0x67, 0x67, 0x53]);
  const responseBytes = Buffer.alloc(4 + stickerBytes + audioBytes.length, 0x57);
  responseBytes.writeUInt32BE(stickerBytes, 0);
  audioBytes.copy(responseBytes, 4 + stickerBytes);

  try {
    await writeFile(inputPath, Buffer.from("test input"));
    process.env.MELISSA_API = "test-api-key";
    globalThis.fetch = async () => new Response(responseBytes, {
      status: 200,
      headers: { "content-type": "application/vnd.chiru.figsom" }
    });

    await processFigSomFile(inputPath, stickerPath, audioPath);

    assert.equal((await stat(stickerPath)).size, stickerBytes);
    assert.equal((await stat(audioPath)).size, audioBytes.length);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousApiKey === undefined) delete process.env.MELISSA_API;
    else process.env.MELISSA_API = previousApiKey;
    await rm(directory, { recursive: true, force: true });
  }
});
