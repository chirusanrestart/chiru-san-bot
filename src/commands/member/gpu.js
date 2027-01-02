import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { MAX_ANIMATED_STICKER_ENCODED_BYTES } from "../../services/stickerLimits.js";

const defaultDependencies = {
    async downloadMediaToFile(...args) {
        const { downloadMediaToFile } = await import("../../utils/download.js");
        return downloadMediaToFile(...args);
    },
    async runMediaEngine(...args) {
        const { runMediaEngine } = await import("../../services/mediaEngine.js");
        return runMediaEngine(...args);
    },
    async addStickerMetadataBuffer(...args) {
        const { addStickerMetadataBuffer } = await import("../../services/sticker.js");
        return addStickerMetadataBuffer(...args);
    }
};

export function createGpuCommand(dependencies = defaultDependencies) {
    const { downloadMediaToFile, runMediaEngine, addStickerMetadataBuffer } = dependencies;

    return {
        name: "gpu",
        description: "Testa imagens e vídeos com redimensionamento Vulkan quando disponível",

        async execute(sock, msg) {
            const jid = msg.key?.remoteJid;
            if (!jid) return;

            const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
            const image = quoted?.imageMessage || msg.message?.imageMessage;
            const sticker = quoted?.stickerMessage || msg.message?.stickerMessage;
            const video = quoted?.videoMessage || msg.message?.videoMessage;

            if (sticker?.isAnimated) {
                await sock.sendMessage(jid, {
                    text: "❌ O teste .gpu aceita imagens estáticas, figurinhas WebP estáticas e vídeos."
                }, { quoted: msg });
                return;
            }

            const source = video || image || sticker;
            if (!source) {
                await sock.sendMessage(jid, {
                    text: "❌ Envie uma imagem/vídeo ou responda a uma imagem, figurinha estática ou vídeo com .gpu."
                }, { quoted: msg });
                return;
            }

            const isVideo = Boolean(video);
            const id = randomUUID();
            const input = `./temp/${id}.${isVideo ? "mp4" : "source"}`;
            const output = `./temp/${id}.webp`;
            const requester = String(msg.pushName || msg.verifiedBizName || "Usuário").trim();
            const stickerName = `Chiru GPU • ${requester}`;

            try {
                await sock.sendMessage(jid, {
                    text: isVideo
                        ? "🧪 Testando vídeo: decodificação + redimensionamento Vulkan + WebP animado..."
                        : "🧪 Testando redimensionamento 512×512..."
                }, { quoted: msg });

                await fs.mkdir("./temp", { recursive: true });
                await downloadMediaToFile(source, isVideo ? "video" : sticker ? "sticker" : "image", input);

                const report = isVideo
                    ? await runMediaEngine("video-sticker-webp", [
                        input,
                        output,
                        "76",
                        String(MAX_ANIMATED_STICKER_ENCODED_BYTES)
                    ])
                    : await runMediaEngine("gpu-sticker-webp", [input, output, "80"]);

                const encoded = await fs.readFile(output);
                const stickerWithMetadata = await addStickerMetadataBuffer(
                    encoded,
                    stickerName,
                    requester
                );

                await sock.sendMessage(jid, {
                    sticker: stickerWithMetadata,
                    isAnimated: isVideo
                }, { quoted: msg });

                await sock.sendMessage(jid, {
                    text: `✅ Teste concluído. ${String(report || "").trim()}`
                }, { quoted: msg });
            } catch (error) {
                console.error("[.gpu] Falha no teste Vulkan:", error);
                await sock.sendMessage(jid, {
                    text: "❌ Não foi possível concluir o teste GPU. Confira o log do Media Engine."
                }, { quoted: msg });
            } finally {
                await fs.unlink(input).catch(() => {});
                await fs.unlink(output).catch(() => {});
            }
        }
    };
}

export default createGpuCommand();
