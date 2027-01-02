import assert from "node:assert/strict";
import test from "node:test";

import { createGpuCommand } from "../src/commands/member/gpu.js";

function createSocket(sent) {
    return {
        async sendMessage(jid, payload, options) {
            sent.push({ jid, payload, options });
            return { key: { id: String(sent.length) } };
        }
    };
}

test(".gpu probes Vulkan for an attached still image without invoking a CPU decoder", async () => {
    const calls = [];
    const sent = [];
    const command = createGpuCommand({
        async runMediaEngine(name, args) {
            calls.push({ name, args });
            return "media=image\nVULKAN_GPU|PowerVR Test|api=1.3.0|compute_queue=1|video_queue_ext=0|video_decode_queue_ext=0|h264_decode_ext=0\ngpu_image_decode=not_implemented";
        }
    });

    await command.execute(createSocket(sent), {
        key: { remoteJid: "123@s.whatsapp.net" },
        message: { imageMessage: { mimetype: "image/png" } }
    });

    assert.deepEqual(calls, [{ name: "gpu-probe", args: ["image"] }]);
    assert.ok(sent.some(item => String(item.payload.text).includes("Nenhum fallback para CPU")));
    assert.ok(!sent.some(item => item.payload.sticker));
});

test(".gpu accepts a quoted video and probes Vulkan Video H.264 without MediaCodec", async () => {
    const calls = [];
    const sent = [];
    const command = createGpuCommand({
        async runMediaEngine(name, args) {
            calls.push({ name, args });
            return "media=video\nVULKAN_GPU|PowerVR Test|api=1.3.0|compute_queue=1|video_queue_ext=0|video_decode_queue_ext=0|h264_decode_ext=0\ngpu_video_decode=not_implemented";
        }
    });

    await command.execute(createSocket(sent), {
        key: { remoteJid: "123@s.whatsapp.net" },
        message: {
            extendedTextMessage: {
                contextInfo: {
                    quotedMessage: {
                        videoMessage: { mimetype: "video/mp4" }
                    }
                }
            }
        }
    });

    assert.deepEqual(calls, [{ name: "gpu-probe", args: ["video"] }]);
    assert.ok(sent.some(item => String(item.payload.text).includes("Decodificação Vulkan Video")));
    assert.ok(!sent.some(item => item.payload.sticker));
});

test(".gpu rejects missing media without invoking the Media Engine", async () => {
    let called = false;
    const sent = [];
    const command = createGpuCommand({
        async runMediaEngine() {
            called = true;
            throw new Error("must not run");
        }
    });

    await command.execute(createSocket(sent), {
        key: { remoteJid: "123@s.whatsapp.net" },
        message: {}
    });

    assert.equal(called, false);
    assert.ok(sent.some(item => String(item.payload.text).includes("Envie uma imagem/vídeo")));
});
