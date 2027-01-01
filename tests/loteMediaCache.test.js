import assert from "node:assert/strict";
import test from "node:test";

import {
    createLoteImageReferenceKey,
    createLotePackReferenceKey,
    sendLoteStickerPack
} from "../src/services/loteMediaCache.js";

const jid = "123@g.us";
const options = {
    name: "Chiru-san-bot • Mel",
    publisher: "Chiru-san-bot • Mel",
    description: "🌸 Lote de imagens • Mel • pack 1"
};

function imageMessage(id) {
    return {
        key: {
            remoteJid: jid,
            participant: "456@s.whatsapp.net",
            id
        },
        message: {
            imageMessage: {
                mimetype: "image/jpeg"
            }
        }
    };
}

test("gera chave estável para a mesma foto do lote", () => {
    const first = createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel");
    const repeated = createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel");
    const other = createLoteImageReferenceKey(imageMessage("IMAGE-2"), "Mel");

    assert.match(first, /^[a-f0-9]{64}$/);
    assert.equal(repeated, first);
    assert.notEqual(other, first);
});

test("a chave do pack depende da lista ordenada e das opções de envio", () => {
    const first = createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel");
    const second = createLoteImageReferenceKey(imageMessage("IMAGE-2"), "Mel");
    const key = createLotePackReferenceKey([first, second], options);

    assert.match(key, /^[a-f0-9]{64}$/);
    assert.equal(createLotePackReferenceKey([first, second], options), key);
    assert.notEqual(createLotePackReferenceKey([second, first], options), key);
    assert.notEqual(
        createLotePackReferenceKey([first, second], { ...options, description: "outro pack" }),
        key
    );
    assert.equal(createLotePackReferenceKey([first, null], options), null);
});

test("cache hit do lote envia o pack existente sem chamar o transporte de criação", async () => {
    const requested = [];
    let packCalls = 0;
    const sock = {
        sendStickerPackPayload() {},
        async sendCachedMedia(...args) {
            requested.push(args);
            return { cacheHit: true };
        }
    };

    const result = await sendLoteStickerPack(
        sock,
        jid,
        [Buffer.from("one"), Buffer.from("two")],
        options,
        [
            createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel"),
            createLoteImageReferenceKey(imageMessage("IMAGE-2"), "Mel")
        ],
        async () => { packCalls++; }
    );

    assert.deepEqual(result, { mode: "cache", sent: 2, cacheHit: true });
    assert.equal(requested.length, 1);
    assert.equal(requested[0][0], jid);
    assert.equal(requested[0][1], "sticker-pack");
    assert.match(requested[0][2], /^[a-f0-9]{64}$/);
    assert.equal(packCalls, 0);
});

test("cache miss envia o pack anexando a chave para reutilização futura", async () => {
    let lookup;
    let sentOptions;
    const sock = {
        sendStickerPackPayload() {},
        async sendCachedMedia(...args) {
            lookup = args;
            return { cacheHit: false };
        }
    };

    const result = await sendLoteStickerPack(
        sock,
        jid,
        [Buffer.from("one")],
        options,
        [createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel")],
        async (_sock, _jid, _stickers, packOptions) => {
            sentOptions = packOptions;
        }
    );

    assert.deepEqual(result, { mode: "pack", sent: 1 });
    assert.equal(lookup[1], "sticker-pack");
    assert.equal(sentOptions.cacheReferenceKey, lookup[2]);
});

test("falha na consulta de cache não bloqueia o envio normal do lote", async () => {
    let packCalls = 0;
    const sock = {
        sendStickerPackPayload() {},
        async sendCachedMedia() {
            throw new Error("bridge indisponível");
        }
    };

    const result = await sendLoteStickerPack(
        sock,
        jid,
        [Buffer.from("one")],
        options,
        [createLoteImageReferenceKey(imageMessage("IMAGE-1"), "Mel")],
        async () => { packCalls++; }
    );

    assert.deepEqual(result, { mode: "pack", sent: 1 });
    assert.equal(packCalls, 1);
});
