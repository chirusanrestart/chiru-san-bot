import test from "node:test";
import assert from "node:assert/strict";
import { executePinterest } from "../src/commands/member/pinterest.js";

const message = { key: { remoteJid: "559899999999@s.whatsapp.net" } };

function createSocket() {
    const sent = [];
    return {
        sent,
        async sendMessage(jid, content, options) { sent.push({ jid, content, options }); }
    };
}

test("asks for a search term when no query is provided", async () => {
    const sock = createSocket();
    await executePinterest(sock, message, []);
    assert.ok(sock.sent[0].content.text.includes(".pinterest anime wallpaper"));
});

test("sends at most five verified Pinterest images", async () => {
    const sock = createSocket();
    let requestedMax = 0;
    const pins = Array.from({ length: 7 }, (_, index) => ({
        url: `https://i.pinimg.com/originals/test-${index}.jpg`,
        title: `Imagem ${index + 1}`,
        pinUrl: `https://www.pinterest.com/pin/${1000 + index}/`
    }));
    await executePinterest(sock, message, ["anime", "wallpaper"], {
        search: async (query, max) => {
            assert.equal(query, "anime wallpaper");
            requestedMax = max;
            return pins;
        },
        fetchImpl: async url => ({
            ok: true, status: 200, url,
            headers: { get: name => name === "content-type" ? "image/jpeg" : name === "content-length" ? "4" : null },
            body: new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.from([255, 216, 255, 217])); controller.close(); } })
        })
    });
    assert.equal(requestedMax, 5);
    const images = sock.sent.filter(item => item.content.image);
    assert.equal(images.length, 5);
    assert.equal(images[0].content.mimetype, "image/jpeg");
    assert.ok(images[0].content.caption.includes("Imagem 1"));
    assert.ok(sock.sent.at(-1).content.text.includes("5 de 5"));
});

test("rejects image hosts outside Pinterest CDN", async () => {
    const sock = createSocket();
    let fetched = false;
    await executePinterest(sock, message, ["teste"], {
        search: async () => [{ url: "https://example.com/image.jpg" }],
        fetchImpl: async () => { fetched = true; throw new Error("unexpected fetch"); }
    });
    assert.equal(fetched, false);
    assert.ok(sock.sent.at(-1).content.text.includes("Não encontrei"));
});

test("reports when image downloads fail", async () => {
    const sock = createSocket();
    await executePinterest(sock, message, ["teste"], {
        search: async () => [{ url: "https://i.pinimg.com/image.jpg" }],
        fetchImpl: async url => ({ ok: false, status: 503, url, headers: { get: () => null } })
    });
    assert.ok(sock.sent.at(-1).content.text.includes("não consegui baixar as imagens"));
});
