import {
    flushGroupRankings,
    getGroupRanking
} from "../../services/groupRanking.js";
import { isOwnerMessage } from "../../services/ownerAuth.js";
import { consumeRankUsage } from "../../services/rankCommandLimiter.js";

const MAX_RANK_LIMIT = 30;

function cleanName(value) {
    return String(value || "Usuário")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "Usuário";
}

function getUserJid(msg) {
    const key = msg?.key || {};
    const candidates = [
        key.participantAlt,
        key.participant,
        msg?.participant,
        key.remoteJidAlt
    ].filter(value => typeof value === "string");

    for (const domain of ["s.whatsapp.net", "lid"]) {
        for (const candidate of candidates) {
            const match = /^(\d+)(?::\d+)?@([a-z.]+)$/i.exec(candidate.trim());
            if (match && match[2].toLowerCase() === domain) {
                return match[1] + "@" + domain;
            }
        }
    }

    return "";
}

function formatRetryTime(resetAt) {
    const remainingMs = Math.max(1000, Number(resetAt) - Date.now());
    const totalMinutes = Math.ceil(remainingMs / 60000);
    if (totalMinutes >= 60) {
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return minutes ? hours + "h " + minutes + "min" : hours + "h";
    }

    return totalMinutes + " min";
}
function getLimit(args) {
    if (!args.length) return 10;

    const requested = Number(args[0]);
    if (!Number.isInteger(requested) || requested < 1) return null;
    return Math.min(MAX_RANK_LIMIT, requested);
}

function rankPosition(index) {
    if (index === 0) return "🥇";
    if (index === 1) return "🥈";
    if (index === 2) return "🥉";
    return String(index + 1) + ".";
}

function formatMessageTypes(types) {
    const labels = {
        text: "texto",
        image: "imagem",
        video: "vídeo",
        audio: "áudio",
        sticker: "figurinha",
        document: "documento",
        contact: "contato",
        location: "localização",
        reaction: "reação",
        poll: "enquete",
        interactive: "interativo",
        other: "outros"
    };

    return Object.entries(types || {})
        .filter(([, count]) => Number(count) > 0)
        .sort((left, right) => Number(right[1]) - Number(left[1]))
        .map(([type, count]) => `${labels[type] || type}: ${count}`)
        .join(" · ");
}

export default {
    name: "rank",
    aliases: ["ranking"],
    description: "Mostra o ranking de mensagens do grupo",

    async execute(sock, msg, args) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        if (!jid.endsWith("@g.us")) {
            await sock.sendMessage(jid, {
                text: "🏆 O comando .rank funciona somente em grupos."
            }, { quoted: msg });
            return;
        }

        const limit = getLimit(args);
        if (limit === null) {
            await sock.sendMessage(jid, {
                text: "🏆 Use .rank para ver o top 10 ou .rank 30 para ver até 30 membros."
            }, { quoted: msg });
            return;
        }

        try {
            const userJid = getUserJid(msg);
            if (!userJid) {
                await sock.sendMessage(jid, {
                    text: "❌ Não consegui identificar quem solicitou o ranking."
                }, { quoted: msg });
                return;
            }

            const owner = await isOwnerMessage(msg, sock);
            const quota = await consumeRankUsage(jid, userJid, owner);
            if (!quota.allowed) {
                await sock.sendMessage(jid, {
                    text: "⏳ Você atingiu o limite de " + quota.limit + " consultas em uma janela de 60 minutos.\n" +
                        "Tente novamente em aproximadamente " + formatRetryTime(quota.resetAt) + "."
                }, { quoted: msg });
                return;
            }

            await flushGroupRankings();
            const ranking = await getGroupRanking(jid, limit);

            if (!ranking.members.length) {
                await sock.sendMessage(jid, {
                    text: "🏆 *RANKING DO GRUPO*\n\nAinda não tenho mensagens contabilizadas por aqui. A contagem começa automaticamente com as próximas mensagens, sem importar o histórico antigo."
                }, { quoted: msg });
                return;
            }

            const lines = ranking.members.map((member, index) => {
                const position = rankPosition(index);
                const name = cleanName(member.name);
                const types = formatMessageTypes(member.messageTypes);
                const details = [
                    `${member.messages} ${member.messages === 1 ? "mensagem" : "mensagens"}`,
                    `${member.commands} comandos`
                ];
                if (types) details.push(types);

                if (member.isBot) {
                    return `${position} 🤖 Chiru-san Bot\n   ${details.join(" • ")}`;
                }

                return `${position} @${member.id.split("@")[0]}\n   ${name} • ${details.join(" • ")}`;
            });

            const groupTypes = formatMessageTypes(ranking.messageTypes);
            const text = [
                `🏆 *RANKING DO GRUPO • TOP ${limit}*`,
                "",
                `💬 Total contabilizado: *${ranking.totalMessages}* mensagens`,
                `👥 Entradas no ranking: *${ranking.membersTracked}*`,
                "",
                ...lines,
                ...(groupTypes ? ["", `📊 Tipos no grupo: ${groupTypes}`] : [])
            ].join("\n");

            await sock.sendMessage(jid, {
                text,
                mentions: ranking.members.filter(member => !member.isBot).map(member => member.id)
            }, { quoted: msg });
        } catch (error) {
            console.error("❌ Erro no comando .rank:", error?.message || error);
            await sock.sendMessage(jid, {
                text: "❌ Não consegui carregar o ranking deste grupo agora."
            }, { quoted: msg });
        }
    }
};
