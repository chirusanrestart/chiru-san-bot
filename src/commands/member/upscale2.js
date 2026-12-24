import { downloadMedia } from "../../utils/download.js";
import { upscaleImage } from "../../services/upscale.js";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";

export default {
    name: "upscale2",
    description: "Redimensiona uma imagem para dimensões exatas",

    async execute(sock, msg, args) {
        const jid = msg.key.remoteJid;
        const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
        const image = quoted?.imageMessage || msg.message?.imageMessage;

        if (!image) {
            await sock.sendMessage(jid, {
                text: "🖼️ Envie uma foto com `.upscale2 1280x720` ou responda à foto com esse comando."
            });
            return;
        }

        if (!args[0]) {
            await sock.sendMessage(jid, {
                text: "📐 Informe a resolução exata. Exemplo: `.upscale2 1280x720`\nLimite: 1920x1080. A imagem poderá ser esticada ou comprimida."
            });
            return;
        }

        const caption = `✨ Upscale concluído!\n📐 Dimensões exatas: ${args[0]}\n⚠️ A proporção pode ter sido alterada para corresponder exatamente à resolução.`;
        const cacheReferenceKey = createMessageMediaReferenceKey(
            msg,
            "upscale2",
            "image",
            {
                dimensions: args[0],
                preserveAspectRatio: false,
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
                    console.log("[media-reference-cache] HIT .upscale2");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .upscale2 falhou; seguindo o processamento normal:", cacheError.message);
            }
        }

        let processingMessage;

        try {
            processingMessage = await sock.sendMessage(jid, {
                text: "📐 Ajustando a imagem para as dimensões exatas..."
            });

            const buffer = await downloadMedia(image, "image");
            const result = await upscaleImage(buffer, args[0], false);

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
            console.error("Erro no comando upscale2:", error?.message || error);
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
