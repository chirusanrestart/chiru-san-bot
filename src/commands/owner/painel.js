import {
    isCommandEnabled,
    setCommandEnabled
} from "../../services/commandLimiter.js";
import { getRankLimitConfig, setRankLimit } from "../../services/rankCommandLimiter.js";

const PROTECTED_COMMANDS = new Set([
    "painel",
    "on",
    "off",
    "identificador",
    "ban",
    "kick",
    "remover"
]);

const MEDIA_COMMANDS = new Set(["mp3", "mp4"]);

function normalizeCommandName(value) {
    return String(value || "")
        .trim()
        .replace(/^\./, "")
        .toLowerCase();
}

function formatLimit(limit) {
    return limit === null ? "sem limite" : limit + " consultas";
}

function helpText() {
    return [
        "🛠️ *PAINEL DO CHIRU*",
        "",
        "🏆 *.painel*",
        "Mostra o estado do Rank e as configurações deste grupo.",
        "",
        "🔹 *.painel rank on/off*",
        "Ativa ou desativa o comando .rank neste grupo.",
        "",
        "🔹 *.painel comando <nome> on/off*",
        "Ativa ou desativa outro comando. Também aceita aliases.",
        "Exemplo: .painel comando mp3 off",
        "",
        "🔹 *.painel ranklimite <1-100/off>*",
        "Define quantas vezes cada pessoa pode consultar o Rank por hora.",
        "Padrão: 3 consultas por pessoa a cada 60 minutos.",
        "",
        "🔒 Comandos essenciais e o próprio painel são protegidos."
    ].join("\n");
}

async function reply(sock, msg, text) {
    const jid = msg?.key?.remoteJid;
    if (!jid) return;
    await sock.sendMessage(jid, { text }, { quoted: msg });
}

function resolveCommand(handler, requestedName) {
    const name = normalizeCommandName(requestedName);
    if (!name) return null;

    if (/^pack(?:[2-9]|10)$/.test(name)) {
        return handler?.commands?.get("pack") || null;
    }

    if (MEDIA_COMMANDS.has(name)) {
        return { name };
    }

    const command = handler?.commands?.get(name);
    if (!command?.name) return null;

    return command;
}

export default {
    name: "painel",
    description: "Gerencia comandos e limites do bot pelo WhatsApp",
    category: "owner",
    ownerOnly: true,

    async execute(sock, msg, args = []) {
        const jid = msg?.key?.remoteJid;
        if (!jid?.endsWith("@g.us")) {
            await reply(sock, msg, "📌 O painel só pode ser usado dentro de um grupo.");
            return;
        }

        const handler = msg.commandHandler;
        const action = String(args[0] || "").trim().toLowerCase();

        try {
            if (!action) {
                const enabled = await isCommandEnabled(jid, "rank");
                const config = await getRankLimitConfig(jid);
                const status = enabled ? "🟢 Ativado" : "🔴 Desativado";
                const defaultLabel = config.isDefault ? " (padrão)" : "";

                await reply(
                    sock,
                    msg,
                    [
                        "🛠️ *PAINEL DO CHIRU*",
                        "",
                        "🏆 Rank: " + status,
                        "⏱️ Limite: " + formatLimit(config.limit) + " por pessoa / 60 minutos" + defaultLabel,
                        "",
                        "Digite *.painel ajuda* para ver os controles."
                    ].join("\n")
                );
                return;
            }

            if (action === "ajuda" || action === "help") {
                await reply(sock, msg, helpText());
                return;
            }

            if (action === "rank") {
                const status = String(args[1] || "").toLowerCase();
                if (status !== "on" && status !== "off") {
                    await reply(sock, msg, "Uso: .painel rank on ou .painel rank off");
                    return;
                }

                if (!handler?.commands?.has("rank")) {
                    await reply(sock, msg, "⚠️ O comando .rank não está carregado neste bot.");
                    return;
                }

                const enabled = status === "on";
                await setCommandEnabled(jid, "rank", enabled);
                await reply(
                    sock,
                    msg,
                    enabled
                        ? "🟢 O comando .rank foi ativado neste grupo."
                        : "🔴 O comando .rank foi desativado neste grupo."
                );
                return;
            }

            if (action === "comando") {
                const requestedName = normalizeCommandName(args[1]);
                const status = String(args[2] || "").toLowerCase();

                if (!requestedName || (status !== "on" && status !== "off")) {
                    await reply(sock, msg, "Uso: .painel comando <nome> on/off");
                    return;
                }

                const command = resolveCommand(handler, requestedName);
                if (!command) {
                    await reply(sock, msg, "❌ Esse comando não existe ou não está carregado.");
                    return;
                }

                const canonicalName = normalizeCommandName(command.name);
                if (PROTECTED_COMMANDS.has(canonicalName)) {
                    await reply(sock, msg, "🔒 Esse comando é protegido e não pode ser desativado pelo painel.");
                    return;
                }

                const enabled = status === "on";
                await setCommandEnabled(jid, canonicalName, enabled);
                await reply(
                    sock,
                    msg,
                    enabled
                        ? "🟢 O comando ." + canonicalName + " foi ativado neste grupo."
                        : "🔴 O comando ." + canonicalName + " foi desativado neste grupo."
                );
                return;
            }

            if (action === "ranklimite") {
                const value = String(args[1] || "").trim().toLowerCase();
                if (!value) {
                    await reply(sock, msg, "Uso: .painel ranklimite <1-100/off>");
                    return;
                }

                if (value === "off") {
                    await setRankLimit(jid, null);
                    await reply(sock, msg, "♾️ O limite de consultas do Rank foi desativado neste grupo.");
                    return;
                }

                if (!/^\d+$/.test(value)) {
                    await reply(sock, msg, "⚠️ Informe um número inteiro entre 1 e 100, ou off.");
                    return;
                }

                const limit = Number(value);
                if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
                    await reply(sock, msg, "⚠️ O limite precisa ficar entre 1 e 100 consultas por hora.");
                    return;
                }

                await setRankLimit(jid, limit);
                await reply(
                    sock,
                    msg,
                    "✅ Limite do Rank atualizado: " + limit + " consultas por pessoa a cada 60 minutos."
                );
                return;
            }

            await reply(sock, msg, helpText());
        } catch (error) {
            console.error("❌ Erro no painel do dono:", error?.message || error);
            await reply(sock, msg, "❌ Não consegui salvar essa configuração. Confira os arquivos de dados e tente novamente.");
        }
    }
};
