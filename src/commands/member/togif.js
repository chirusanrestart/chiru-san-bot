import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { downloadMediaToFile } from "../../utils/download.js";
import { convertVideoToGifPlayback } from "../../services/gif.js";
import { processFfmpegFile, isMelissaApiConfigured } from "../../services/melissaApi.js";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";

const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const TEMP_DIRECTORY = "./temp";

function getVideoMessage(msg) {
    const currentVideo = msg.message?.videoMessage;
    const quotedVideo = msg.message?.extendedTextMessage
        ?.contextInfo?.quotedMessage?.videoMessage;

    return quotedVideo || currentVideo || null;
}

function getDuration(args = []) {
    if (args.length > 1) return null;
    if (!args[0]) return 6;

    const duration = Number(args[0]);
    return Number.isInteger(duration) && duration >= 1 && duration <= 6
        ? duration
        : null;
}

export default {
    name: "togif",
    description: "Converte um vídeo em GIF",

    async execute(sock, msg, args = []) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        const videoMessage = getVideoMessage(msg);
        if (!videoMessage) {
            await sock.sendMessage(jid, {
                text: "🎞️ Envie um vídeo com .togif na legenda ou responda a um vídeo com .togif.\nExemplo: .togif 4"
            }, { quoted: msg });
            return;
        }

        const duration = getDuration(args);
        if (duration === null) {
            await sock.sendMessage(jid, {
                text: "⏱️ Informe uma duração inteira entre 1 e 6 segundos.\nExemplos: .togif ou .togif 4"
            }, { quoted: msg });
            return;
        }

        const declaredSize = Number(videoMessage.fileLength || 0);
        if (Number.isFinite(declaredSize) && declaredSize > MAX_INPUT_BYTES) {
            await sock.sendMessage(jid, {
                text: "❌ Esse vídeo ultrapassa o limite de 64 MiB."
            }, { quoted: msg });
            return;
        }

        const cacheReferenceKey = createMessageMediaReferenceKey(
            msg,
            "togif",
            "video",
            {
                duration,
                mimetype: "video/mp4",
                gifPlayback: true,
                pipeline: "togif-v1"
            }
        );

        if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
            try {
                const cached = await sock.sendCachedMedia(
                    jid,
                    "video",
                    cacheReferenceKey,
                    {
                        Mimetype: "video/mp4",
                        Caption: "✨ GIF pronto!",
                        Seconds: duration,
                        GIFPlayback: true
                    }
                );
                if (cached?.cacheHit) {
                    console.log("[media-reference-cache] HIT .togif");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .togif falhou; seguindo a conversão normal:", cacheError.message);
            }
        }

        const id = randomUUID();
        const input = `${TEMP_DIRECTORY}/${id}.mp4`;
        const output = `${TEMP_DIRECTORY}/${id}-gif.mp4`;

        try {
            await fs.mkdir(TEMP_DIRECTORY, { recursive: true });
            await sock.sendMessage(jid, {
                text: `🎞️ Convertendo os primeiros ${duration} segundos em GIF...`
            }, { quoted: msg });

            await downloadMediaToFile(videoMessage, "video", input);

            const inputInfo = await fs.stat(input);
            if (inputInfo.size > MAX_INPUT_BYTES) {
                const error = new Error("O vídeo ultrapassa o limite de 64 MiB.");
                error.code = "TOGIF_FILE_TOO_LARGE";
                throw error;
            }

            if (isMelissaApiConfigured()) {
                await processFfmpegFile(input, output, { operation: "togif", duration });
            } else {
                await convertVideoToGifPlayback(input, output, { duration });
            }

            const payload = {
                video: { url: output },
                mimetype: "video/mp4",
                seconds: duration,
                gifPlayback: true,
                caption: "✨ GIF pronto!"
            };
            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                payload.mediaCacheKey = cacheReferenceKey;
            }
            await sock.sendMessage(jid, payload, { quoted: msg });
        } catch (error) {
            console.error("[.togif] Falha:", error?.stderr || error?.message || error);

            await sock.sendMessage(jid, {
                text: error?.code === "TOGIF_FILE_TOO_LARGE"
                    ? "❌ Esse vídeo ultrapassa o limite de 64 MiB."
                    : "❌ Não consegui converter esse vídeo. Confira se o FFmpeg está instalado e tente novamente."
            }, { quoted: msg });
        } finally {
            await Promise.all([
                fs.unlink(input).catch(() => {}),
                fs.unlink(output).catch(() => {})
            ]);
        }
    }
};
