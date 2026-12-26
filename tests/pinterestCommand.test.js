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

const immediateSendQueue = {
    async enqueue(work) {
        return work({ send: operation => operation() });
    }
};

function createPins(count) {
    return Array.from({ length: count }, (_, index) => ({
        url: "https://i.pinimg.com/originals/test-" + index + ".jpg",
        title: "Imagem " + (index + 1),
        pinUrl: "https://www.pinterest.com/pin/" + (1000 + index) + "/"
    }));
}

function createImageFetch() {
    return async url => ({
        ok: true,
        status: 200,
        url,
        headers: {
            get(name) {
                if (name === "content-type") return "image/jpeg";
                if (name === "content-length") return "4";
                return null;
            }
        },
        body: new ReadableStream({
            start(controller) {
                controller.enqueue(Uint8Array.from([255, 216, 255, 217]));
                controller.close();
            }
        })
    });
}

test("asks for a search term when no query is provided", async () => {
    const sock = createSocket();
    await executePinterest(sock, message, [], { sendQueue: immediateSendQueue });
    assert.ok(sock.sent[0].content.text.includes(".pin najimi osana 60"));
});

test("uses 20 results by default", async () => {
    const sock = createSocket();
    let requestedMax = 0;

    await executePinterest(sock, message, ["anime", "wallpaper"], {
        search: async (query, max) => {
            assert.equal(query, "anime wallpaper");
            requestedMax = max;
            return createPins(22);
        },
        fetchImpl: createImageFetch(),
        sendQueue: immediateSendQueue
    });

    assert.equal(requestedMax, 20);
    assert.equal(sock.sent.filter(item => item.content.image).length, 20);
    assert.ok(sock.sent.at(-1).content.text.includes("20 de 20"));
});

test("accepts an explicit count of 60 and removes it from the search query", async () => {
    const sock = createSocket();
    let requestedMax = 0;

    await executePinterest(sock, message, ["najimi", "osana", "60"], {
        search: async (query, max) => {
            assert.equal(query, "najimi osana");
            requestedMax = max;
            return createPins(60);
        },
        fetchImpl: createImageFetch(),
        sendQueue: immediateSendQueue
    });

    assert.equal(requestedMax, 60);
    assert.equal(sock.sent.filter(item => item.content.image).length, 60);
});

test("allows exactly 100 results", async () => {
    const sock = createSocket();
    let requestedMax = 0;

    await executePinterest(sock, message, ["najimi", "osana", "100"], {
        search: async (query, max) => {
            requestedMax = max;
            return [];
        },
        sendQueue: immediateSendQueue
    });

    assert.equal(requestedMax, 100);
});

test("rejects counts above 100 without starting a search", async () => {
    const sock = createSocket();
    let searched = false;

    await executePinterest(sock, message, ["najimi", "osana", "101"], {
        search: async () => {
            searched = true;
            return [];
        },
        sendQueue: immediateSendQueue
    });

    assert.equal(searched, false);
    assert.ok(sock.sent.at(-1).content.text.includes("1 e 100"));
});

test("rejects zero as an invalid image count", async () => {
    const sock = createSocket();
    let searched = false;

    await executePinterest(sock, message, ["najimi", "osana", "0"], {
        search: async () => {
            searched = true;
            return [];
        },
        sendQueue: immediateSendQueue
    });

    assert.equal(searched, false);
    assert.ok(sock.sent.at(-1).content.text.includes("1 e 100"));
});

test("rejects image hosts outside Pinterest CDN", async () => {
    const sock = createSocket();
    let fetched = false;

    await executePinterest(sock, message, ["teste"], {
        search: async () => [{ url: "https://example.com/image.jpg" }],
        fetchImpl: async () => {
            fetched = true;
            throw new Error("unexpected fetch");
        },
        sendQueue: immediateSendQueue
    });

    assert.equal(fetched, false);
    assert.ok(sock.sent.at(-1).content.text.includes("Não encontrei"));
});

test("reports when image downloads fail", async () => {
    const sock = createSocket();

    await executePinterest(sock, message, ["teste"], {
        search: async () => [{ url: "https://i.pinimg.com/image.jpg" }],
        fetchImpl: async url => ({
            ok: false,
            status: 503,
            url,
            headers: { get: () => null }
        }),
        sendQueue: immediateSendQueue
    });

    assert.ok(sock.sent.at(-1).content.text.includes("não consegui baixar as imagens"));
});

test("rejects fractional image counts", async () => {
    const sock = createSocket();
    let searched = false;

    await executePinterest(sock, message, ["najimi", "osana", "2.5"], {
        search: async () => {
            searched = true;
            return [];
        },
        sendQueue: immediateSendQueue
    });

    assert.equal(searched, false);
    assert.ok(sock.sent.at(-1).content.text.includes("1 e 100"));
});

test("routes every Pinterest image through the shared send queue", async () => {
    const sock = createSocket();
    let queued = 0;
    const sendQueue = {
        async enqueue(work) {
            queued++;
            return work({ send: operation => operation() });
        }
    };

    await executePinterest(sock, message, ["najimi", "osana", "2"], {
        search: async () => createPins(2),
        fetchImpl: createImageFetch(),
        sendQueue
    });

    assert.equal(queued, 2);
    assert.equal(sock.sent.filter(item => item.content.image).length, 2);
});
