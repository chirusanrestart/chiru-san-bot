import {
    findGroupParticipant,
    getMessageParticipantIdentifiers,
    isGroupAdminParticipant
} from "../../services/groupAdmin.js";

export default {
    name: "ban",
    aliases: ["kick", "remover"],
    description: "Remove um membro do grupo (somente administradores)",

    async execute(sock, msg) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        const reply = async text => sock.sendMessage(jid, { text }, { quoted: msg });

        if (!jid.endsWith("@g.us")) {
            await reply("❌ Este comando só pode ser usado em grupos.");
            return;
        }

        let metadata;
        try {
            metadata = await sock.groupMetadata(jid);
        } catch (error) {
            console.error("Falha ao consultar grupo no .ban:", error?.message || error);
            await reply("⚠️ Não consegui consultar os participantes deste grupo.");
            return;
        }

        const sender = findGroupParticipant(metadata, getMessageParticipantIdentifiers(msg));

        if (!isGroupAdminParticipant(sender)) {
            await reply("⛔ Só administradores do grupo podem usar .ban.");
            return;
        }

        const bot = findGroupParticipant(metadata, [sock.user?.id, sock.user?.lid]);

        if (!isGroupAdminParticipant(bot)) {
            await reply("⚠️ Preciso ser administrador do grupo para remover alguém.");
            return;
        }

        const context = msg.message?.extendedTextMessage?.contextInfo ||
            msg.message?.imageMessage?.contextInfo ||
            msg.message?.videoMessage?.contextInfo ||
            {};
        const mentioned = context.mentionedJid || [];
        const quotedSender = context.participant;
        const targetInput = mentioned[0] || quotedSender || null;

        if (!targetInput) {
            await reply("📌 Marque a pessoa ou responda à mensagem dela com .ban\n\nExemplo: .ban @pessoa");
            return;
        }

        const target = findGroupParticipant(metadata, [targetInput]);

        if (!target) {
            await reply("❌ Não encontrei essa pessoa entre os participantes do grupo.");
            return;
        }

        if (isGroupAdminParticipant(target)) {
            await reply("🛡️ Não vou remover um administrador do grupo.");
            return;
        }

        if (target === bot) {
            await reply("🤖 Não posso remover a mim mesma do grupo!");
            return;
        }

        try {
            await sock.groupParticipantsUpdate(jid, [target.id || target.jid], "remove");
            await reply("✅ Membro removido do grupo.");
        } catch (error) {
            console.error("Falha ao executar .ban:", error?.message || error);
            await reply("❌ Não consegui remover esse membro. Confira se ainda está no grupo e se o bot continua como administrador.");
        }
    }
};
