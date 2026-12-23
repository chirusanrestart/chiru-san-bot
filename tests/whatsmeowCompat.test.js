import test from "node:test";
import assert from "node:assert/strict";
import { normalizeWhatsmeowMessage } from "../src/services/whatsmeowCompat.js";

test("maps a private Whatsmeow message to the Baileys-compatible shape", () => {
    const originalMessage = { conversation: "oi" };
    const result = normalizeWhatsmeowMessage({
        info: {
            id: "MSG-1",
            chat: "559899999999@s.whatsapp.net",
            sender: "559899999999@s.whatsapp.net",
            isFromMe: false,
            isGroup: false,
            timestamp: 1766430000,
            pushName: "Melissa"
        },
        message: originalMessage
    });

    assert.deepEqual(result, {
        key: {
            remoteJid: "559899999999@s.whatsapp.net",
            id: "MSG-1",
            fromMe: false
        },
        message: originalMessage,
        messageTimestamp: 1766430000,
        pushName: "Melissa"
    });
});

test("preserves the group sender as participant without changing the chat JID", () => {
    const originalMessage = { extendedTextMessage: { text: ".menu" } };
    const result = normalizeWhatsmeowMessage({
        info: {
            id: "MSG-2",
            chat: "120363000000000001@g.us",
            sender: "559899999999@s.whatsapp.net",
            isFromMe: false,
            isGroup: true,
            timestamp: 1766430001,
            pushName: "Melissa"
        },
        message: originalMessage
    });

    assert.equal(result.key.remoteJid, "120363000000000001@g.us");
    assert.equal(result.key.participant, "559899999999@s.whatsapp.net");
    assert.equal(result.participant, "559899999999@s.whatsapp.net");
    assert.equal(result.message, originalMessage);
});

test("maps messages sent by the bot without inventing a group participant", () => {
    const result = normalizeWhatsmeowMessage({
        info: {
            id: "MSG-3",
            chat: "120363000000000001@g.us",
            sender: "559899999999@s.whatsapp.net",
            isFromMe: true,
            isGroup: true,
            timestamp: 1766430002,
            pushName: ""
        },
        message: { conversation: "resposta" }
    });

    assert.equal(result.key.fromMe, true);
    assert.equal(result.key.participant, "559899999999@s.whatsapp.net");
});

test("rejects incomplete Whatsmeow events instead of creating malformed messages", () => {
    assert.equal(normalizeWhatsmeowMessage(null), null);
    assert.equal(normalizeWhatsmeowMessage({ info: {}, message: {} }), null);
    assert.equal(normalizeWhatsmeowMessage({
        info: { id: "MSG-4", chat: "559899999999@s.whatsapp.net" },
        message: null
    }), null);
});
