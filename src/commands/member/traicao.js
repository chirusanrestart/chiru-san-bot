import { getRelationship, normalizeRelationshipJid } from "../../services/relationshipStore.js";

export default {
    name: "traicao",
    aliases: ["traição"],
    description: "Revela no grupo a traição virtual já registrada",
    async execute(sock, msg) {
        const groupJid = msg.key?.remoteJid;
        const userJid = normalizeRelationshipJid(msg.key?.participant);
        const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid;
        const requestedTarget = Array.isArray(mentioned) && mentioned.length === 1
            ? normalizeRelationshipJid(mentioned[0])
            : null;

        const reply = async text => sock.sendMessage(groupJid, { text }, { quoted: msg });
        if (!groupJid?.endsWith("@g.us")) return reply("💔 Esse comando funciona somente em grupos.");
        if (!userJid) return reply("⚠️ Não consegui identificar você.");

        const relationship = await getRelationship(groupJid, userJid);
        if (!relationship.spouse) return reply("💍 Você precisa estar casado para usar esse comando.");
        if (!relationship.lover) return reply("🤫 Você ainda não tem um amante registrado. Use .amante @pessoa primeiro!");
        if (requestedTarget && requestedTarget !== relationship.lover) {
            return reply("👀 Essa não é a pessoa registrada como seu amante. Use .amante para escolher primeiro.");
        }

        const spouse = relationship.spouse;
        const lover = relationship.lover;
        await sock.sendMessage(groupJid, {
            text: [
                "🚨 *ESCÂNDALO NO GRUPO!*",
                "",
                "💔 @" + userJid.split("@")[0] + " foi flagrado traindo @" + spouse.split("@")[0] + " com @" + lover.split("@")[0] + "!",
                "",
                "📺 A novela do Chiru ganhou mais um capítulo."
            ].join("\n"),
            mentions: [userJid, spouse, lover]
        }, { quoted: msg });
    }
};
