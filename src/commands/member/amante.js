import { getRelationship, setLover, normalizeRelationshipJid } from "../../services/relationshipStore.js";

export default {
    name: "amante",
    description: "Escolhe discretamente um amante no grupo",
    async execute(sock, msg) {
        const groupJid = msg.key?.remoteJid;
        const userJid = normalizeRelationshipJid(msg.key?.participant);
        const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid;
        const targetJid = Array.isArray(mentioned) && mentioned.length === 1
            ? normalizeRelationshipJid(mentioned[0])
            : null;

        const reply = async text => sock.sendMessage(groupJid, { text }, { quoted: msg });
        if (!groupJid?.endsWith("@g.us")) return reply("💘 Esse comando funciona somente em grupos.");
        if (!userJid) return reply("⚠️ Não consegui identificar você.");
        if (!targetJid) return reply("💌 Marque exatamente uma pessoa: .amante @pessoa");
        if (userJid === targetJid) return reply("😂 Você não pode escolher a si mesmo!");

        const relationship = await getRelationship(groupJid, userJid);
        if (!relationship.spouse) return reply("💍 Você precisa estar casado para ter um amante!");
        const result = await setLover(groupJid, userJid, targetJid);
        const messages = {
            spouse: "😂 Seu cônjuge já ocupa esse cargo!",
            "already-has-lover": "👀 Você já tem um amante registrado. Primeiro resolva esse enredo!",
            "not-married": "💍 Você precisa estar casado para usar esse comando.",
            invalid: "❌ Não consegui registrar essa pessoa."
        };
        if (!result.ok) return reply(messages[result.reason] || "❌ Não consegui registrar o amante.");
        await sock.sendMessage(groupJid, {
            text: "🤫 *SEGREDO REGISTRADO!*\n\n💘 Você escolheu um amante. O Chiru guardará esse segredo... por enquanto. 👀",
            mentions: [userJid, targetJid]
        }, { quoted: msg });
    }
};
