import { downloadMedia } from "../../utils/download.js";
import { runFFmpegHD } from "../../services/ffmpeg.js";
import { processMedia, isMelissaApiConfigured } from "../../services/melissaApi.js";

import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";


export default {

    name: "hd",

    description:
        "Realça as cores, contraste e nitidez da imagem",


    async execute(sock, msg) {

        const jid =
            msg.key.remoteJid;


        const quoted =
            msg.message?.extendedTextMessage
                ?.contextInfo
                ?.quotedMessage;


        const image =
            quoted?.imageMessage ||
            msg.message?.imageMessage;


        if (!image) {

            await sock.sendMessage(
                jid,
                {
                    text:
                        "❌ Envie ou responda uma imagem com .hd"
                }
            );

            return;
        }


        const caption = "🌈✨ HD • cores realçadas";
        const cacheReferenceKey = createMessageMediaReferenceKey(
            msg,
            "hd",
            "image",
            {
                profile: "balanced",
                caption,
                mimetype: "image/jpeg",
                pipeline: "hd-balanced-v1"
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
                    console.log("[media-reference-cache] HIT .hd");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .hd falhou; seguindo o processamento normal:", cacheError.message);
            }
        }

        await sock.sendMessage(
            jid,
            {
                text: "🌈✨ Deixando a imagem bem vivinha..."
            }
        );

        const sendHDImage = async imageData => {
            const payload = { image: imageData, caption };
            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                payload.mediaCacheKey = cacheReferenceKey;
            }
            return sock.sendMessage(jid, payload);
        };

        const id =
            randomUUID();


        const input =
            `./temp/${id}.jpg`;


        const output =
            `./temp/${id}_hd.jpg`;


        try {

            await fs.mkdir(
                "./temp",
                {
                    recursive: true
                }
            );


            const media =
                await downloadMedia(
                    image,
                    "image"
                );



            if (isMelissaApiConfigured()) {
                try {
                    const remote = await processMedia("hd", media, { profile: "balanced" });
                    await sendHDImage(remote.data);
                    return;
                } catch (remoteError) {
                    console.warn("[Melissa API/.hd] Falhou; usando processamento local:", remoteError.message);
                }
            }

            await fs.writeFile(
                input,
                media
            );


            await runFFmpegHD(
                input,
                output
            );


            const result =
                await fs.readFile(
                    output
                );


            await sendHDImage(result);


        } catch (error) {

            console.error(
                "Erro HD:",
                error
            );


            await sock.sendMessage(
                jid,
                {
                    text:
                        "❌ Erro ao processar a imagem."
                }
            );


        } finally {

            await fs.unlink(input)
                .catch(() => {});


            await fs.unlink(output)
                .catch(() => {});

        }

    }

};
