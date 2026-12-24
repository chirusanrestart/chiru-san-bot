import { exec } from "child_process";
import { promisify } from "util";
import { downloadMedia } from "../../utils/download.js";
import fs from "fs/promises";
import crypto from "crypto";
import { processFfmpegFile, isMelissaApiConfigured } from "../../services/melissaApi.js";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";

const execAsync = promisify(exec);

export default {
    name: "nord",
    description: "Aplica estilo Nord em imagens",

    async execute(sock, msg) {
        let input;
        let output;

        try {
            const quoted =
                msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;

            const image =
                msg.message?.imageMessage ||
                quoted?.imageMessage;

            if (!image) {
                await sock.sendMessage(
                    msg.key.remoteJid,
                    {
                        text: "❄️ Envie ou responda uma imagem usando .nord"
                    },
                    { quoted: msg }
                );
                return;
            }

            const caption = "❄️ Nord Edition • Arctic Tone 💙";
            const cacheReferenceKey = createMessageMediaReferenceKey(
                msg,
                "nord",
                "image",
                {
                    caption,
                    mimetype: "image/jpeg",
                    pipeline: "nord-v1"
                }
            );

            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                try {
                    const cached = await sock.sendCachedMedia(
                        msg.key.remoteJid,
                        "image",
                        cacheReferenceKey,
                        { Mimetype: "image/jpeg", Caption: caption }
                    );
                    if (cached?.cacheHit) {
                        console.log("[media-reference-cache] HIT .nord");
                        return;
                    }
                } catch (cacheError) {
                    console.warn("[media-reference-cache] Lookup .nord falhou; seguindo o processamento normal:", cacheError.message);
                }
            }

            const buffer = await downloadMedia(image, "image");

            const id = crypto.randomBytes(5).toString("hex");
            input = `./temp/${id}.jpg`;
            output = `./temp/${id}-nord.jpg`;

            // .nord também deve funcionar antes de qualquer comando criar ./temp.
            await fs.mkdir("./temp", { recursive: true });
            await fs.writeFile(input, buffer);

            if (isMelissaApiConfigured()) {
                await processFfmpegFile(input, output, { operation: "nord" });
            } else {
                await execAsync(
                    `ffmpeg -y -i "${input}" -vf "eq=contrast=1.15:brightness=0.03:saturation=0.82,colorbalance=rs=-0.08:gs=0.04:bs=0.28,curves=blue='0/0 0.45/0.55 0.75/0.82 1/1',unsharp=5:5:0.4" "${output}"`
                );

            }

            const payload = {
                image: { url: output },
                caption
            };
            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                payload.mediaCacheKey = cacheReferenceKey;
            }
            await sock.sendMessage(
                msg.key.remoteJid,
                payload,
                { quoted: msg }
            );
        } catch (err) {
            console.error("Erro no nord:", err);

            await sock.sendMessage(
                msg.key.remoteJid,
                {
                    text: "❌ Erro ao aplicar o filtro Nord."
                },
                { quoted: msg }
            );
        } finally {
            if (input) await fs.unlink(input).catch(() => {});
            if (output) await fs.unlink(output).catch(() => {});
        }
    }
};
