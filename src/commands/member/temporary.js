import { getGroupTemporary, flushGroupTemporary } from "../../services/groupTemporary.js";

function formatDuration(milliseconds) {
    let seconds = Math.floor(Math.max(0, milliseconds) / 1000);
    const days = Math.floor(seconds / 86400);
    seconds %= 86400;
    const hours = Math.floor(seconds / 3600);
    seconds %= 3600;
    const minutes = Math.floor(seconds / 60);
    seconds %= 60;

    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours || days) parts.push(`${hours}h`);
    if (minutes || hours || days) parts.push(`${minutes}min`);
    parts.push(`${seconds}s`);
    return parts.join(" ");
}

function cleanName(value) {
    return String(value || "Participante")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "Participante";
}

export default {
    name: "temporary",
    aliases: [],
    description: "Mostra o tempo de permanência dos participantes do grupo",

    async execute(sock, msg) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        if (!jid.endsWith("@g.us")) {
            await sock.sendMessage(jid, {
                text: "⏳ O comando .temporary funciona somente em grupos."
            }, { quoted: msg });
            return;
        }

        try {
            await flushGroupTemporary();
            const members = await getGroupTemporary(jid);
            if (!members.length) {
                await sock.sendMessage(jid, {
                    text: "⏳ Ainda não tenho participantes ativos contabilizados neste grupo."
                }, { quoted: msg });
                return;
            }

            const lines = members.map((member, index) =>
                `${index + 1}. *${cleanName(member.name)}*\n   ⏱️ ${formatDuration(member.durationMs)}`
            );

            await sock.sendMessage(jid, {
                text: [
                    "⏳ *TEMPO DE PERMANÊNCIA DO GRUPO*",
                    "",
                    ...lines,
                    "",
                    "💗 A contagem pausa quando alguém sai e continua quando retorna."
                ].join("\n")
            }, { quoted: msg });
        } catch (error) {
            console.error("❌ Erro no comando .temporary:", error?.message || error);
            await sock.sendMessage(jid, {
                text: "❌ Não consegui consultar os tempos deste grupo agora."
            }, { quoted: msg });
        }
    }
};
