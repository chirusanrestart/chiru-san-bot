import { divorce, normalizeRelationshipJid } from "../../services/relationshipStore.js";

export default {
    name: "divorcio",
    aliases: ["divórcio"],
    description: "Encerra seu casamento virtual no grupo",
    async execute(sock, msg) {
        const groupJid = msg.key?.remoteJid;
        const userJid = normalizeRelationshipJid(msg.key?.participant);
        const reply = async text => sock.sendMessage(groupJid, { text }, { quoted: msg });
        if (!groupJid?.endsWith("@g.us")) return reply("💔 O divórcio virtual acontece somente em grupos.");
        if (!userJid) return reply("⚠️ Não consegui identificar você.");

        const result = await divorce(groupJid, userJid);
        if (!result.ok) {
            return reply(result.reason === "not-married"
                ? "💍 Você não tem um casamento registrado neste grupo."
                : "❌ Não consegui concluir o divórcio.");
        }

        const spouse = result.spouse;
        await sock.sendMessage(groupJid, {
            text: [
                "💔 *DIVÓRCIO VIRTUAL!*",
                "",
                "📜 @" + userJid.split("@")[0] + " encerrou o casamento com @" + spouse.split("@")[0] + ".",
                "🧹 O vínculo de amante dos dois também foi removido.",
                "",
                "🌧️ Fim de um capítulo da novela."
            ].join("\n"),
            mentions: [userJid, spouse]
        }, { quoted: msg });
    }
};
