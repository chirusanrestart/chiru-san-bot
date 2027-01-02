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
        description: "Gera figurinhas estáticas e animadas com redimensionamento Vulkan obrigatório e WebP pelo Go",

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
            const input = "./temp/" + id + (isVideo ? ".mp4" : ".source");
            const output = "./temp/" + id + ".webp";
            const requester = String(msg.pushName || msg.verifiedBizName || "Usuário").trim();
            const stickerName = "Chiru GPU • " + requester;

            try {
                await sock.sendMessage(jid, {
                    text: isVideo
                        ? "🧪 Gerando figurinha animada: frames + Vulkan Compute + WebP Go..."
                        : "🧪 Gerando figurinha estática: Vulkan Compute + WebP Go..."
                }, { quoted: msg });

                await fs.mkdir("./temp", { recursive: true });
                await downloadMediaToFile(source, isVideo ? "video" : sticker ? "sticker" : "image", input);

                const report = isVideo
                    ? await runMediaEngine("video-sticker-webp", [
                        input,
                        output,
                        "76",
                        String(MAX_ANIMATED_STICKER_ENCODED_BYTES),
                        "gpu"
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
                    text: "✅ Figurinha gerada.\n" + String(report || "").trim()
                }, { quoted: msg });
            } catch (error) {
                console.error("[.gpu] Falha ao gerar figurinha com Vulkan:", error);
                const reason = String(error?.message || error || "erro desconhecido").slice(0, 900);
                await sock.sendMessage(jid, {
                    text: "❌ Não foi possível gerar a figurinha no modo GPU, sem fallback de redimensionamento CPU.\n" + reason
                }, { quoted: msg });
            } finally {
                await fs.unlink(input).catch(() => {});
                await fs.unlink(output).catch(() => {});
            }
        }
    };
}

export default createGpuCommand();
