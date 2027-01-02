const defaultDependencies = {
    async runMediaEngine(...args) {
        const { runMediaEngine } = await import("../../services/mediaEngine.js");
        return runMediaEngine(...args);
    }
};

export function createGpuCommand(dependencies = defaultDependencies) {
    const { runMediaEngine } = dependencies;

    return {
        name: "gpu",
        description: "Diagnostica a GPU Vulkan para imagens e vídeos sem fallback de CPU ou MediaCodec",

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

            const mediaType = video ? "video" : "image";

            try {
                await sock.sendMessage(jid, {
                    text: "🧪 Consultando a GPU Vulkan para " +
                        (mediaType === "video" ? "vídeo..." : "imagem...")
                }, { quoted: msg });

                const report = String(await runMediaEngine("gpu-probe", [mediaType]) || "").trim();
                if (!report.includes("VULKAN_GPU|")) {
                    throw new Error("O probe não confirmou uma GPU física Vulkan.");
                }

                const limitation = mediaType === "video"
                    ? "⚠️ Decodificação Vulkan Video ainda não está implementada. As extensões H.264 listadas são apenas capacidades anunciadas pelo driver, não uma decodificação executada."
                    : "⚠️ Decodificação JPEG/PNG/WebP diretamente em Vulkan ainda não está implementada. O teste não usou decoder CPU.";

                await sock.sendMessage(jid, {
                    text: "🔬 Diagnóstico Vulkan (" + mediaType + ")\n\n" +
                        report + "\n\n" + limitation +
                        "\nNenhum fallback para CPU ou MediaCodec foi executado."
                }, { quoted: msg });
            } catch (error) {
                console.error("[.gpu] Falha no diagnóstico Vulkan:", error);
                const reason = String(error?.message || error || "erro desconhecido").slice(0, 900);
                await sock.sendMessage(jid, {
                    text: "❌ O teste Vulkan falhou sem fallback.\n" + reason
                }, { quoted: msg });
            }
        }
    };
}

export default createGpuCommand();
