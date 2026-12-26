import fs from "node:fs";
import { downloadMedia } from "../../utils/download.js";
import { webpToImage } from "../../services/ffmpeg.js";
import { processMedia, isMelissaApiConfigured } from "../../services/melissaApi.js";
import { createMessageMediaReferenceKey } from "../../services/mediaReferenceKey.js";


export default {

    name: "toimg",

    description: "Converte figurinha em imagem",

    async execute(sock, msg) {

        const quoted =
            msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;


        if (!quoted?.stickerMessage) {

            await sock.sendMessage(
                msg.key.remoteJid,
                {
                    text: "🖼️ Responda uma figurinha usando .toimg"
                }
            );

            return;
        }


        const cacheReferenceKey = createMessageMediaReferenceKey(
            msg,
            "toimg",
            "sticker",
            {
                output: "image/png",
                pipeline: "toimg-v1"
            }
        );

        if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
            try {
                const cached = await sock.sendCachedMedia(
                    msg.key.remoteJid,
                    "image",
                    cacheReferenceKey,
                    { Mimetype: "image/png" }
                );
                if (cached?.cacheHit) {
                    console.log("[media-reference-cache] HIT .toimg");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .toimg falhou; seguindo a conversão normal:", cacheError.message);
            }
        }

        const id = Date.now();


        if (!fs.existsSync("./temp")) {
            fs.mkdirSync("./temp");
        }


        const input =
            `./temp/${id}.webp`;

        const output =
            `./temp/${id}.png`;


        try {

            const media = await downloadMedia(quoted.stickerMessage, "sticker");
            if (isMelissaApiConfigured()) {
                try {
                    const payload = { image: remote.data, mimetype: "image/png" };
                    if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                        payload.mediaCacheKey = cacheReferenceKey;
                    }
                    await sock.sendMessage(msg.key.remoteJid, payload);
                    return;
                } catch (remoteError) {
                    console.warn("[Melissa API/.toimg] Falhou; usando conversão local:", remoteError.message);
                }
            }

            fs.writeFileSync(input, media);


            await webpToImage(
                input,
                output
            );


            const payload = {
                image: fs.readFileSync(output),
                mimetype: "image/png"
            };
            if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
                payload.mediaCacheKey = cacheReferenceKey;
            }
            await sock.sendMessage(msg.key.remoteJid, payload);


        } catch (error) {

            console.error(
                "Erro no toimg:",
                error
            );


            await sock.sendMessage(
                msg.key.remoteJid,
                {
                    text: "❌ Deu erro convertendo a figurinha."
                }
            );


        } finally {


            if (fs.existsSync(input)) {
                fs.unlinkSync(input);
            }


            if (fs.existsSync(output)) {
                fs.unlinkSync(output);
            }

        }

    }

};
