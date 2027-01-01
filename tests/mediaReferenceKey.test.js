import assert from "node:assert/strict";
import { test } from "node:test";

import {
    createMediaReferenceKey,
    createMessageMediaReferenceKey,
    getMessageMediaSourceIdentity
} from "../src/services/mediaReferenceKey.js";

test("logical reference keys are stable regardless of object property order", () => {
    const first = createMediaReferenceKey({
        operation: "sticker",
        identity: { chatJid: "123@g.us", messageId: "ABC", mediaType: "image" },
        options: { animated: false, author: "Chiru" }
    });
    const second = createMediaReferenceKey({
        options: { author: "Chiru", animated: false },
        identity: { mediaType: "image", messageId: "ABC", chatJid: "123@g.us" },
        operation: "sticker"
    });
    assert.equal(first, second);
    assert.match(first, /^[a-f0-9]{64}$/);
});

test("logical reference keys change when source or output options change", () => {
    const base = {
        operation: "sticker",
        identity: { chatJid: "123@g.us", messageId: "ABC", mediaType: "image" },
        options: { animated: false, author: "Chiru" }
    };
    const original = createMediaReferenceKey(base);
    assert.notEqual(original, createMediaReferenceKey({
        ...base,
        identity: { ...base.identity, messageId: "DEF" }
    }));
    assert.notEqual(original, createMediaReferenceKey({
        ...base,
        options: { ...base.options, author: "Melissa" }
    }));
});

test("quoted messages use the quoted WhatsApp message identity", () => {
    const msg = {
        key: { remoteJid: "123@g.us", id: "COMMAND", participant: "bot@s.whatsapp.net" },
        message: {
            extendedTextMessage: {
                contextInfo: {
                    stanzaId: "SOURCE",
                    participant: "user@s.whatsapp.net",
                    quotedMessage: { imageMessage: {} }
                }
            }
        }
    };
    assert.deepEqual(getMessageMediaSourceIdentity(msg, "image"), {
        chatJid: "123@g.us",
        messageId: "SOURCE",
        participant: "user@s.whatsapp.net",
        mediaType: "image"
    });
    assert.equal(
        createMessageMediaReferenceKey(msg, "sticker", "image"),
        createMessageMediaReferenceKey({
            ...msg,
            key: { ...msg.key, id: "OTHER_COMMAND" }
        }, "sticker", "image")
    );
});

test("direct media uses its own WhatsApp message key and missing IDs disable aliasing", () => {
    const msg = {
        key: { remoteJid: "123@s.whatsapp.net", id: "MEDIA-1" },
        message: { imageMessage: {} }
    };
    assert.deepEqual(getMessageMediaSourceIdentity(msg, "image"), {
        chatJid: "123@s.whatsapp.net",
        messageId: "MEDIA-1",
        participant: "",
        mediaType: "image"
    });
    assert.equal(createMessageMediaReferenceKey({ ...msg, key: { remoteJid: msg.key.remoteJid } }, "sticker", "image"), null);
});

test("GIF references include the selected conversion duration", () => {
    const msg = {
        key: { remoteJid: "123@g.us", id: "VIDEO-1" },
        message: { videoMessage: {} }
    };
    const fourSeconds = createMessageMediaReferenceKey(msg, "togif", "video", {
        duration: 4,
        mimetype: "video/mp4",
        gifPlayback: true,
        pipeline: "togif-v1"
    });
    const sixSeconds = createMessageMediaReferenceKey(msg, "togif", "video", {
        duration: 6,
        mimetype: "video/mp4",
        gifPlayback: true,
        pipeline: "togif-v1"
    });
    assert.notEqual(fourSeconds, sixSeconds);
});

test("upscale references separate exact dimensions and aspect-ratio modes", () => {
    const msg = {
        key: { remoteJid: "123@g.us", id: "IMAGE-UPSCALE-1" },
        message: { imageMessage: {} }
    };
    const preserve = createMessageMediaReferenceKey(msg, "upscale", "image", {
        dimensions: "1280x720",
        preserveAspectRatio: true,
        pipeline: "upscale-v1"
    });
    const stretch = createMessageMediaReferenceKey(msg, "upscale2", "image", {
        dimensions: "1280x720",
        preserveAspectRatio: false,
        pipeline: "upscale-v1"
    });
    const otherDimensions = createMessageMediaReferenceKey(msg, "upscale", "image", {
        dimensions: "1920x1080",
        preserveAspectRatio: true,
        pipeline: "upscale-v1"
    });
    assert.notEqual(preserve, stretch);
    assert.notEqual(preserve, otherDimensions);
});

test("FigSom creates independent references for sticker and audio parts", () => {
    const msg = {
        key: { remoteJid: "123@g.us", id: "FIGSOM-1" },
        message: { videoMessage: {} }
    };
    const sticker = createMessageMediaReferenceKey(msg, "figsom-sticker", "video", {
        duration: 5,
        animated: true,
        mimetype: "image/webp",
        pipeline: "figsom-v1"
    });
    const audio = createMessageMediaReferenceKey(msg, "figsom-audio", "video", {
        duration: 5,
        mimetype: "audio/ogg; codecs=opus",
        pushToTalk: true,
        channels: 1,
        sampleRate: 48000,
        bitrate: 32000,
        pipeline: "figsom-v1"
    });
    assert.notEqual(sticker, audio);
    assert.notEqual(sticker, createMessageMediaReferenceKey(msg, "figsom-sticker", "video", {
        duration: 6,
        animated: true,
        mimetype: "image/webp",
        pipeline: "figsom-v1"
    }));
});



test("URL media references ignore tracking parameters and fragments", async () => {
    const mediaKeys = await import("../src/services/mediaReferenceKey.js");
    assert.equal(typeof mediaKeys.createUrlMediaReferenceKey, "function");

    const first = mediaKeys.createUrlMediaReferenceKey(
        "https://www.youtube.com/watch?v=abc&utm_source=one#chapter",
        "mp4",
        "video",
        { pipeline: "mp4-download-v1" }
    );
    const second = mediaKeys.createUrlMediaReferenceKey(
        "https://www.youtube.com/watch?utm_campaign=two&v=abc",
        "mp4",
        "video",
        { pipeline: "mp4-download-v1" }
    );
    const differentVideo = mediaKeys.createUrlMediaReferenceKey(
        "https://www.youtube.com/watch?v=other",
        "mp4",
        "video",
        { pipeline: "mp4-download-v1" }
    );

    assert.equal(first, second);
    assert.notEqual(first, differentVideo);
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.equal(
        mediaKeys.createUrlMediaReferenceKey("file:///tmp/video.mp4", "mp4", "video"),
        null
    );
});
