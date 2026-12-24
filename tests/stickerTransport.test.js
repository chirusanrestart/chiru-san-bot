import assert from "node:assert/strict";
import test from "node:test";

import { sendStickerBatch } from "../src/services/stickerTransport.js";
import { sendStickerWithAudio } from "../src/services/stickerAudio.js";
import { extractInteractiveResponseId, hasInteractiveResponse } from "../src/services/interactiveResponse.js";

test("Whatsmeow usa o construtor e transporte de pacote nativo", async () => {
    let nativeCall;
    const sock = {
        async sendStickerPackPayload() {},
        async sendMessage() {
            assert.fail("Whatsmeow não deve enviar as figurinhas individualmente");
        }
    };
    const stickers = [Buffer.from("one"), Buffer.from("two")];
    const options = { name: "Chiru pack" };

    const result = await sendStickerBatch(
        sock,
        "123@s.whatsapp.net",
        stickers,
        options,
        async (...args) => {
            nativeCall = args;
        }
    );

    assert.deepEqual(result, { mode: "pack", sent: 2 });
    assert.deepEqual(nativeCall, [sock, "123@s.whatsapp.net", stickers, options]);
});

test("Baileys mantém o envio nativo de pacotes", async () => {
    let nativeCall;
    const sock = {
        waUploadToServer() {},
        relayMessage() {},
        async sendMessage() {
            assert.fail("Baileys deve usar o envio nativo de pacote");
        }
    };
    const stickers = [Buffer.from("one"), Buffer.from("two")];
    const options = { name: "Chiru pack" };

    const result = await sendStickerBatch(sock, "123@s.whatsapp.net", stickers, options, async (...args) => {
        nativeCall = args;
    });

    assert.deepEqual(result, { mode: "pack", sent: 2 });
    assert.deepEqual(nativeCall, [sock, "123@s.whatsapp.net", stickers, options]);
});

test("transporte sem suporte a pacote mantém fallback individual", async () => {
    const sent = [];
    const sock = {
        async sendMessage(jid, content) {
            sent.push({ jid, content });
        }
    };
    const stickers = [Buffer.from("one"), Buffer.from("two")];

    const result = await sendStickerBatch(sock, "123@s.whatsapp.net", stickers);

    assert.deepEqual(result, { mode: "individual", sent: 2 });
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].content, { sticker: stickers[0] });
    assert.deepEqual(sent[1].content, { sticker: stickers[1] });
});

test("lote vazio não envia nada", async () => {
    let calls = 0;
    const result = await sendStickerBatch({ sendMessage: async () => { calls++; } }, "123@s.whatsapp.net", []);
    assert.deepEqual(result, { mode: "empty", sent: 0 });
    assert.equal(calls, 0);
});

test("FigSom usa o transporte nativo do Whatsmeow sem passar pelo proto do Baileys", async () => {
    const calls = [];
    const sock = {
        async sendAudioSticker(...args) {
            calls.push(args);
            return { messageId: "figsom-native" };
        }
    };
    const sticker = Buffer.from("webp");
    const audio = Buffer.from("ogg");

    const result = await sendStickerWithAudio(sock, "123@s.whatsapp.net", sticker, audio);

    assert.deepEqual(result, { messageId: "figsom-native" });
    assert.deepEqual(calls, [["123@s.whatsapp.net", sticker, audio]]);
});

test("FigSom encaminha as duas chaves de referência ao transporte nativo", async () => {
    const calls = [];
    const sock = {
        async sendAudioSticker(...args) {
            calls.push(args);
            return { messageId: "figsom-cached-reference" };
        }
    };
    const sticker = Buffer.from("webp");
    const audio = Buffer.from("ogg");
    const keys = {
        sticker: "a".repeat(64),
        audio: "b".repeat(64)
    };

    const result = await sendStickerWithAudio(
        sock,
        "123@s.whatsapp.net",
        sticker,
        audio,
        keys
    );

    assert.deepEqual(result, { messageId: "figsom-cached-reference" });
    assert.deepEqual(calls, [[
        "123@s.whatsapp.net",
        sticker,
        audio,
        keys.sticker,
        keys.audio
    ]]);
});

test("resposta de lista expõe o identificador selecionado", () => {
    assert.equal(
        extractInteractiveResponseId({
            listResponseMessage: {
                singleSelectReply: { selectedRowId: ".aki voltar" }
            }
        }),
        ".aki voltar"
    );
});

test("resposta native-flow extrai o ID do paramsJson", () => {
    assert.equal(
        extractInteractiveResponseId({
            interactiveResponseMessage: {
                nativeFlowResponseMessage: {
                    paramsJson: JSON.stringify({ id: ".aki sair" })
                }
            }
        }),
        ".aki sair"
    );
});

test("reconhece somente mensagens com resposta interativa", () => {
    assert.equal(hasInteractiveResponse({ buttonsResponseMessage: { selectedButtonId: "aki_back" } }), true);
    assert.equal(hasInteractiveResponse({ conversation: "oi" }), false);
});
