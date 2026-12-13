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
    return unwrapMessage(message)?.imageMessage || null;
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
            const image = await downloadMedia(imageMessage, "image");
            if (!image?.length) {
                throw new Error("A imagem recebida está vazia.");
            }

            const botJid = sock.user?.id;
            if (!botJid) {
                throw new Error("O identificador do perfil do bot não está disponível.");
            }

            // O Baileys processa e ajusta a imagem usando Jimp instalado como peer opcional.
            await sock.updateProfilePicture(botJid, image);
            await reply("✅ Foto do perfil do bot atualizada!");
        } catch (error) {
            console.error("Falha no comando .fotobot:", error?.message || error);
            await reply(
                "❌ Não consegui atualizar a foto. Verifique se a imagem é válida e tente novamente."
            );
        }
    }
};
