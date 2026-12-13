import { Jimp } from "jimp";
import { downloadMedia } from "../../utils/download.js";

function unwrapMessage(message) {
    let current = message;

    while (current) {
        const wrapped =
            current.ephemeralMessage?.message ||
            current.viewOnceMessage?.message ||
            current.viewOnceMessageV2?.message ||
            current.viewOnceMessageV2Extension?.message;

        if (!wrapped) break;
        current = wrapped;
    }

    return current;
}

function getImageMessage(message) {
    const current = unwrapMessage(message);
    return current?.imageMessage || null;
}

export default {
    name: "fotobot",
    aliases: ["setfoto"],
    description: "Altera a foto do perfil do bot usando uma imagem",
    category: "owner",
    ownerOnly: true,

    async execute(sock, msg) {
        const jid = msg.key?.remoteJid;
        const reply = text => sock.sendMessage(jid, { text }, { quoted: msg });

        const currentMessage = unwrapMessage(msg.message);
        const quotedMessage = unwrapMessage(
            currentMessage?.extendedTextMessage?.contextInfo?.quotedMessage ||
            currentMessage?.imageMessage?.contextInfo?.quotedMessage ||
            currentMessage?.videoMessage?.contextInfo?.quotedMessage
        );

        const imageMessage =
            getImageMessage(currentMessage) ||
            getImageMessage(quotedMessage);

        if (!imageMessage) {
            await reply(
                "📌 Envie uma imagem com a legenda .fotobot ou responda a uma imagem com .fotobot."
            );
            return;
        }

        try {
            const input = await downloadMedia(imageMessage, "image");
            if (!input?.length) {
                throw new Error("A imagem recebida está vazia.");
            }

            const image = await Jimp.read(input);
            image.cover({ w: 640, h: 640 });

            const profilePicture = await image.getBuffer("image/jpeg", {
                quality: 85
            });

            const botJid = sock.user?.id;
            if (!botJid) {
                throw new Error("O identificador do perfil do bot não está disponível.");
            }

            await sock.updateProfilePicture(botJid, profilePicture);
            await reply("✅ Foto do perfil do bot atualizada!");
        } catch (error) {
            console.error("Falha no comando .fotobot:", error?.message || error);
            await reply(
                "❌ Não consegui atualizar a foto. Verifique se a imagem é válida e tente novamente."
            );
        }
    }
};
