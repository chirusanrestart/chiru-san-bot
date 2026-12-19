import { getRelationship, setLover, normalizeRelationshipJid } from "../../services/relationshipStore.js";

export default {
    name: "traicao",
    aliases: ["traição"],
    description: "Registra e anuncia uma traição fictícia no grupo",
    async execute(sock, msg) {
        const groupJid = msg.key?.remoteJid;
        const userJid = normalizeRelationshipJid(msg.key?.participant);
        const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid;
        const targetJid = Array.isArray(mentioned) && mentioned.length === 1
            ? normalizeRelationshipJid(mentioned[0])
            : null;

        const reply = async text => sock.sendMessage(groupJid, { text }, { quoted: msg });
        if (!groupJid?.endsWith("@g.us")) return reply("💔 Esse comando funciona somente em grupos.");
        if (!userJid) return reply("⚠️ Não consegui identificar você.");
        if (!targetJid) return reply("💀 Marque exatamente a pessoa com quem você vai trair: .traicao @pessoa");
        if (userJid === targetJid) return reply("😂 Trair a si mesmo não vale!");

        const relationship = await getRelationship(groupJid, userJid);
        if (!relationship.spouse) return reply("💍 Você precisa estar casado para usar esse comando.");
        const result = await setLover(groupJid, userJid, targetJid);
        const messages = {
            spouse: "😂 Escolheu o próprio cônjuge para trair? Isso é outro tipo de novela!",
            "already-has-lover": "👀 Você já registrou um amante. Use .amante para consultar a situação? Não, o segredo continua guardado!",
            "not-married": "💍 Você precisa estar casado para usar esse comando.",
            invalid: "❌ Não consegui registrar essa pessoa."
        };
        if (!result.ok) return reply(messages[result.reason] || "❌ Não consegui registrar a traição.");
        const mentions = [userJid, relationship.spouse, targetJid];
        await sock.sendMessage(groupJid, {
            text: "🚨 *ESCÂNDALO NO GRUPO!*\n\n💔 @"+userJid.split("@")[0]+" foi flagrado traindo @"+relationship.spouse.split("@")[0]+" com @"+targetJid.split("@")[0]+"!\n\n📺 A novela do Chiru ganhou mais um capítulo.",
            mentions
        }, { quoted: msg });
    }
};
