import assert from "node:assert/strict";
import test from "node:test";

import stickerCommand from "../src/commands/member/sticker.js";
import figsomCommand from "../src/commands/member/figsom.js";

test(".s reutiliza a figurinha do WhatsApp antes de baixar e converter a foto", async () => {
    const jid = "123@g.us";
    const calls = [];
    const msg = {
        key: {
            remoteJid: jid,
            participant: "456@s.whatsapp.net",
            id: "COMMAND-1"
        },
        pushName: "Mel",
        message: {
            extendedTextMessage: {
                contextInfo: {
                    stanzaId: "IMAGE-1",
                    remoteJid: jid,
                    participant: "456@s.whatsapp.net",
                    quotedMessage: {
                        imageMessage: {
                            mimetype: "image/jpeg"
                        }
                    }
                }
            }
        }
    };
    const sock = {
        async sendCachedMedia(...args) {
            calls.push(args);
            return { cacheHit: true };
        },
        async sendMessage() {
            assert.fail(".s não deve baixar, converter ou enviar status em cache hit");
        }
    };

    await stickerCommand.execute(sock, msg);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], jid);
    assert.equal(calls[0][1], "sticker");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.deepEqual(calls[0][3], {
        Mimetype: "image/webp",
        StickerAnimated: false
    });
});

test(".figsom consulta as chaves da figurinha e do áudio como um par", async () => {
    const jid = "123@s.whatsapp.net";
    let lookup;
    const msg = {
        key: {
            remoteJid: jid,
            id: "VIDEO-1"
        },
        message: {
            videoMessage: {
                mimetype: "video/mp4"
            }
        }
    };
    const sock = {
        async sendCachedAudioSticker(...args) {
            lookup = args;
            return { cacheHit: true };
        },
        async sendMessage() {
            assert.fail(".figsom não deve baixar, converter ou enviar status em cache hit");
        }
    };

    await figsomCommand.execute(sock, msg);

    assert.equal(lookup[0], jid);
    assert.match(lookup[1], /^[a-f0-9]{64}$/);
    assert.match(lookup[2], /^[a-f0-9]{64}$/);
    assert.notEqual(lookup[1], lookup[2]);
});
