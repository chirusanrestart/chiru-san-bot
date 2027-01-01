import { downloadMedia } from "../../utils/download.js";
import { upscaleImage } from "../../services/upscale.js";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";

export default {
    name: "upscale",
    description: "Redimensiona uma imagem mantendo a proporção",

    async execute(sock, msg, args) {
        const jid = msg.key.remoteJid;
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const image = quoted?.imageMessage || msg.message?.imageMessage;

        if (!image) {
            await sock.sendMessage(jid, {
                text: "🖼️ Envie uma foto com `.upscale 1280x720` ou responda à foto com esse comando."
            });
            return;
        }

        if (!args[0]) {
            await sock.sendMessage(jid, {
                text: "📐 Informe a resolução desejada. Exemplo: `.upscale 1280x720`\nLimite: 1920x1080."
            });
            return;
        }

        const caption = `✨ Upscale concluído!\n📐 Resolução solicitada: ${args[0]}\n💗 Proporção preservada, sem cortes.`;
        const cacheReferenceKey = createMessageMediaReferenceKey(
            msg,
            "upscale",
            "image",
            {
                dimensions: args[0],
                preserveAspectRatio: true,
                mimetype: "image/jpeg",
                caption,
                pipeline: "upscale-v1"
            }
        );

        if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
            try {
                const cached = await sock.sendCachedMedia(
                    jid,
                    "image",
                    cacheReferenceKey,
                    { Mimetype: "image/jpeg", Caption: caption }
                );
                if (cached?.cacheHit) {
                    console.log("[media-reference-cache] HIT .upscale");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .upscale falhou; seguindo o processamento normal:", cacheError.message);
            }
        }

        let processingMessage;

        try {
            processingMessage = await sock.sendMessage(jid, {
                text: "🖼️ Redimensionando a imagem sem deformar..."
            });

            const buffer = await downloadMedia(image, "image");
            const result = await upscaleImage(buffer, args[0], true);

            const payload = {
                image: result,
                mimetype: "image/jpeg",
                caption
            };
            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                payload.mediaCacheKey = cacheReferenceKey;
            }
            await sock.sendMessage(jid, payload, { quoted: msg });
        } catch (error) {
            console.error("Erro no comando upscale:", error?.message || error);
            await sock.sendMessage(jid, {
                text: `❌ Não consegui redimensionar a imagem.\n${error?.message || "Tente novamente com outra imagem."}`
            }, { quoted: msg });
        } finally {
            if (processingMessage?.key) {
                await sock.sendMessage(jid, {
                    delete: processingMessage.key
                }).catch(() => {});
            }
        }
    }
};
