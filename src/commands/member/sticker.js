

import { downloadMediaToFile } from "../../utils/download.js";
import { createSticker, addStickerMetadataBuffer } from "../../services/sticker.js";
import { processMedia, isMelissaApiConfigured } from "../../services/melissaApi.js";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";


export default {

    name: "s",

    aliases: ["f", "fig", "sticker"],

    description: "Cria figurinhas estáticas e animadas com compressão adaptativa e aceleração Vulkan quando disponível",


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


        const video =
            quoted?.videoMessage ||
            msg.message?.videoMessage;

        const sticker =
            quoted?.stickerMessage ||
            msg.message?.stickerMessage;



        if (!image && !video && !sticker) {

            await sock.sendMessage(
                jid,
                {
                    text:
                    "❌ Envie ou responda uma imagem, vídeo ou figurinha com .s"
                }
            );

            return;

        }



        await sock.sendMessage(
            jid,
            {
                text:
                "🖼️ Criando figurinha..."
            }
        );



        const requester = String(msg.pushName || msg.verifiedBizName || "Usuário").trim();
        const stickerName = `Chiru-san-bot • ${requester}`;

        const id =
            randomUUID();



        const type =
            video || (sticker && sticker.isAnimated) ? "video" : "image";


        const ext =
            video ? "mp4" : sticker ? "webp" : "jpg";

        const source =
            video || image || sticker;

        const downloadType =
            sticker ? "sticker" : video ? "video" : "image";


        const input =
            `./temp/${id}.${ext}`;


        const output =
            `./temp/${id}.webp`;



        try {


            await fs.mkdir(
                "./temp",
                {
                    recursive: true
                }
            );



            await downloadMediaToFile(
                source,
                downloadType,
                input
            );

            // Tenta a conversão remota; se a API falhar, mantém o pipeline local.
            if (isMelissaApiConfigured()) {
                try {
                    const info = await fs.stat(input);
                    if (info.size > 0 && info.size <= 12 * 1024 * 1024) {
                        const original = await fs.readFile(input);
                        const remote = await processMedia("sticker", original, { animated: type === "video" });
                        const stickerWithMetadata = await addStickerMetadataBuffer(remote.data, stickerName, stickerName);
                        await sock.sendMessage(jid, { sticker: stickerWithMetadata });
                        return;
                    }
                    console.warn("[Melissa API/.s] Mídia acima do limite remoto; usando conversão local.");
                } catch (remoteError) {
                    console.warn("[Melissa API/.s] Falhou; usando conversão local:", remoteError.message);
                }
            }



            await createSticker(
                input,
                output,
                {
                    packname: stickerName,
                    author: stickerName
                },
                type
            );



            const sticker =
                await fs.readFile(
                    output
                );



            await sock.sendMessage(
                jid,
                {
                    sticker
                }
            );



        } catch(error) {


            console.error(
                "Erro sticker:",
                error
            );


            await sock.sendMessage(
                jid,
                {
                    text:
                    "❌ Erro ao criar figurinha"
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
