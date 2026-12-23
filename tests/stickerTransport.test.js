import assert from "node:assert/strict";
import test from "node:test";

import { sendStickerBatch } from "../src/services/stickerTransport.js";

test("Whatsmeow envia cada figurinha individualmente", async () => {
    const sent = [];
    const sock = {
        async sendMessage(jid, content) {
            sent.push({ jid, content });
        }
    };
    const stickers = [Buffer.from("one"), Buffer.from("two")];

    const result = await sendStickerBatch(sock, "123@s.whatsapp.net", stickers, {}, async () => {
        assert.fail("Whatsmeow não deve chamar o transporte nativo do Baileys");
    });

    assert.deepEqual(result, { mode: "individual", sent: 2 });
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[0].content, { sticker: stickers[0] });
    assert.deepEqual(sent[1].content, { sticker: stickers[1] });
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

test("lote vazio não envia nada", async () => {
    let calls = 0;
    const result = await sendStickerBatch({ sendMessage: async () => { calls++; } }, "123@s.whatsapp.net", []);
    assert.deepEqual(result, { mode: "empty", sent: 0 });
    assert.equal(calls, 0);
});
