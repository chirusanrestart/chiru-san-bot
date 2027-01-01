import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";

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
        description: "Testa o redimensionamento de uma imagem para figurinha 512x512 usando Vulkan quando disponível",

        async execute(sock, msg) {
            const jid = msg.key?.remoteJid;
            if (!jid) return;

            const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
            const image = quoted?.imageMessage || msg.message?.imageMessage;
            const sticker = quoted?.stickerMessage || msg.message?.stickerMessage;
            const video = quoted?.videoMessage || msg.message?.videoMessage;

            if (sticker?.isAnimated || video) {
                await sock.sendMessage(jid, {
                    text: "❌ O teste .gpu aceita somente imagens estáticas ou figurinhas WebP estáticas."
                }, { quoted: msg });
                return;
            }

            const source = image || sticker;
            if (!source) {
                await sock.sendMessage(jid, {
                    text: "❌ Envie uma imagem ou responda a uma imagem/figurinha estática com .gpu."
                }, { quoted: msg });
                return;
            }

            const id = randomUUID();
            const input = `./temp/${id}.source`;
            const output = `./temp/${id}.webp`;
            const requester = String(msg.pushName || msg.verifiedBizName || "Usuário").trim();
            const stickerName = `Chiru GPU • ${requester}`;

            try {
                await sock.sendMessage(jid, {
                    text: "🧪 Testando redimensionamento 512×512..."
                }, { quoted: msg });

                await fs.mkdir("./temp", { recursive: true });
                await downloadMediaToFile(source, sticker ? "sticker" : "image", input);

                const report = await runMediaEngine(
                    "gpu-sticker-webp",
                    [input, output, "80"]
                );

                const encoded = await fs.readFile(output);
                const stickerWithMetadata = await addStickerMetadataBuffer(
                    encoded,
                    stickerName,
                    requester
                );

                await sock.sendMessage(jid, {
                    sticker: stickerWithMetadata,
                    isAnimated: false
                }, { quoted: msg });

                await sock.sendMessage(jid, {
                    text: `✅ Teste concluído. ${report.trim()}`
                }, { quoted: msg });
            } catch (error) {
                console.error("[.gpu] Falha no teste de redimensionamento:", error);
                await sock.sendMessage(jid, {
                    text: "❌ Não foi possível criar a figurinha de teste. Confira o log do Media Engine."
                }, { quoted: msg });
            } finally {
                await fs.unlink(input).catch(() => {});
                await fs.unlink(output).catch(() => {});
            }
        }
    };
}

export default createGpuCommand();
