import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function createLocalStickerBuffer(
    media,
    metadata = {},
    createStickerImpl = null
) {
    const inputBuffer = Buffer.isBuffer(media)
        ? media
        : Buffer.from(media ?? []);

    if (inputBuffer.length === 0) {
        throw new TypeError("A mídia recebida para a figurinha está vazia.");
    }
    const processor = createStickerImpl ?? (await import("./sticker.js")).createSticker;
    if (typeof processor !== "function") {
        throw new TypeError("O processador local de figurinhas é inválido.");
    }

    const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-local-sticker-"));
    const input = path.join(directory, "input.bin");
    const output = path.join(directory, "output.webp");

    try {
        await writeFile(input, inputBuffer, { flag: "wx" });
        await processor(input, output, metadata, "image");

        const sticker = await readFile(output);
        if (sticker.length === 0) {
            throw new Error("O processador local gerou uma figurinha vazia.");
        }

        return sticker;
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
}
