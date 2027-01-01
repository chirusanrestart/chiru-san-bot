import assert from "node:assert/strict";
import test from "node:test";

import {
    createStickerPackReferenceKey,
    sendCachedStickerPack
} from "../src/services/packMediaCache.js";

const options = {
    name: "Chiru-san-bot • Mel",
    publisher: "Chiru san bot • Mel",
    description: "🌸 Pack solicitado por Mel"
};

test("gera chave estável para a mesma consulta .pack normalizada", () => {
    const first = createStickerPackReferenceKey("  Zero   Two ", "Mel", options);
    const repeated = createStickerPackReferenceKey("zero two", "Mel", options);

    assert.match(first, /^[a-f0-9]{64}$/);
    assert.equal(repeated, first);
    assert.notEqual(createStickerPackReferenceKey("zero two", "Outra pessoa", options), first);
    assert.notEqual(
        createStickerPackReferenceKey("zero two", "Mel", { ...options, description: "outro" }),
        first
    );
    assert.equal(createStickerPackReferenceKey("   ", "Mel", options), null);
});

test(".pack encerra a geração quando o cache retorna o pack existente", async () => {
    const calls = [];
    const sock = {
        async sendCachedMedia(...args) {
            calls.push(args);
            return { cacheHit: true };
        }
    };

    const key = createStickerPackReferenceKey("zero two", "Mel", options);
    const sent = await sendCachedStickerPack(sock, "123@g.us", key);

    assert.equal(sent, true);
    assert.deepEqual(calls, [["123@g.us", "sticker-pack", key]]);
});

test(".pack segue a geração normal em cache miss ou falha do bridge", async () => {
    const key = createStickerPackReferenceKey("zero two", "Mel", options);
    assert.equal(
        await sendCachedStickerPack({
            async sendCachedMedia() {
                return { cacheHit: false };
            }
        }, "123@g.us", key),
        false
    );

    assert.equal(
        await sendCachedStickerPack({
            async sendCachedMedia() {
                throw new Error("bridge indisponível");
            }
        }, "123@g.us", key),
        false
    );

    assert.equal(await sendCachedStickerPack({}, "123@g.us", key), false);
});
