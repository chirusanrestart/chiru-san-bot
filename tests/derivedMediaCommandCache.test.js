import assert from "node:assert/strict";
import test from "node:test";

import toGifCommand from "../src/commands/member/togif.js";
import toImgCommand from "../src/commands/member/toimg.js";
import nordCommand from "../src/commands/member/nord.js";
import upscaleCommand from "../src/commands/member/upscale.js";
import upscale2Command from "../src/commands/member/upscale2.js";
import hdCommand from "../src/commands/member/hd.js";
import hd2Command from "../src/commands/member/hd2.js";
import hd3Command from "../src/commands/member/hd3.js";
import hd4Command from "../src/commands/member/hd4.js";
import hd5Command from "../src/commands/member/hd5.js";
import hd6Command from "../src/commands/member/hd6.js";

const jid = "123@g.us";

function imageMsg(id = "IMAGE-1") {
    return {
        key: {
            remoteJid: jid,
            participant: "456@s.whatsapp.net",
            id: "COMMAND-" + id
        },
        message: {
            imageMessage: {
                mimetype: "image/jpeg"
            }
        }
    };
}

function quotedStickerMsg() {
    return {
        key: {
            remoteJid: jid,
            participant: "456@s.whatsapp.net",
            id: "TOIMG-COMMAND"
        },
        message: {
            extendedTextMessage: {
                contextInfo: {
                    stanzaId: "STICKER-1",
                    remoteJid: jid,
                    participant: "456@s.whatsapp.net",
                    quotedMessage: {
                        stickerMessage: {
                            mimetype: "image/webp",
                            isAnimated: false
                        }
                    }
                }
            }
        }
    };
}

function cacheHitSocket(calls) {
    return {
        async sendCachedMedia(...args) {
            calls.push(args);
            return { cacheHit: true };
        },
        async sendMessage() {
            assert.fail("cache hit não deve iniciar download, conversão ou enviar status");
        }
    };
}

test(".togif reutiliza o vídeo convertido com as opções GIF corretas", async () => {
    const calls = [];
    await toGifCommand.execute(cacheHitSocket(calls), {
        ...imageMsg("TOGIF"),
        message: { videoMessage: { mimetype: "video/mp4" } }
    }, ["4"]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], jid);
    assert.equal(calls[0][1], "video");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.deepEqual(calls[0][3], {
        Mimetype: "video/mp4",
        Caption: "✨ GIF pronto!",
        Seconds: 4,
        GIFPlayback: true
    });
});

test(".toimg reutiliza o PNG antes de baixar a figurinha", async () => {
    const calls = [];
    await toImgCommand.execute(cacheHitSocket(calls), quotedStickerMsg());

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], jid);
    assert.equal(calls[0][1], "image");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.deepEqual(calls[0][3], { Mimetype: "image/png" });
});

test(".nord reutiliza a imagem processada antes de baixar a foto", async () => {
    const calls = [];
    await nordCommand.execute(cacheHitSocket(calls), imageMsg("NORD"));

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], jid);
    assert.equal(calls[0][1], "image");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.deepEqual(calls[0][3], {
        Mimetype: "image/jpeg",
        Caption: "❄️ Nord Edition • Arctic Tone 💙"
    });
});

test(".upscale reutiliza o resultado com proporção preservada", async () => {
    const calls = [];
    await upscaleCommand.execute(cacheHitSocket(calls), imageMsg("UPSCALE"), ["1280x720"]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], "image");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.match(calls[0][3].Caption, /Proporção preservada/);
});

test(".upscale2 reutiliza o resultado com dimensões exatas", async () => {
    const calls = [];
    await upscale2Command.execute(cacheHitSocket(calls), imageMsg("UPSCALE2"), ["1280x720"]);

    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], "image");
    assert.match(calls[0][2], /^[a-f0-9]{64}$/);
    assert.match(calls[0][3].Caption, /Dimensões exatas/);
    assert.match(calls[0][3].Caption, /proporção pode ter sido alterada/);
});

test(".hd e .hd2 até .hd6 consultam a referência com o perfil correto", async () => {
    const commands = [
        [hdCommand, "balanced", "HD • cores realçadas"],
        [hd2Command, "anime", "HD Anime"],
        [hd3Command, "sharp", "HD Nitidez"],
        [hd4Command, "vivid", "HD Cores"],
        [hd5Command, "natural", "HD Natural"],
        [hd6Command, "beauty", "HD Beleza"]
    ];

    for (const [command, profile, captionText] of commands) {
        const calls = [];
        await command.execute(cacheHitSocket(calls), imageMsg("HD-" + profile));

        assert.equal(calls.length, 1, profile);
        assert.equal(calls[0][0], jid, profile);
        assert.equal(calls[0][1], "image", profile);
        assert.match(calls[0][2], /^[a-f0-9]{64}$/, profile);
        assert.ok(calls[0][3].Caption.includes(captionText), profile);
    }
});
