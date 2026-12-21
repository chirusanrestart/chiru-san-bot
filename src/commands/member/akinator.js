import {
    akinatorService,
    normalizeAkinatorInput,
    parseAkinatorAnswer
} from "../../services/akinator.js";

function getPlayerJid(msg) {
    const key = msg?.key || {};
    const group = String(key.remoteJid || "").endsWith("@g.us");
    const candidates = group
        ? [key.participantAlt, msg?.participantAlt, key.participant, msg?.participant]
        : [key.remoteJidAlt, key.remoteJid, msg?.participantAlt, msg?.participant];
    return candidates.find(value => typeof value === "string" &&
        (value.endsWith("@s.whatsapp.net") || value.endsWith("@lid"))) || null;
}

function answerGuide() {
    return "\n\n*Respostas:*\n1️⃣ Sim\n2️⃣ Não\n3️⃣ Não sei\n4️⃣ Provavelmente sim\n5️⃣ Provavelmente não\n\nResponda diretamente com *1* até *5*, sem prefixo. Também aceita *.aki 1* até *.aki 5* ou respostas por texto.\n⬅️ Voltar: retorna à pergunta anterior.\n🚪 Sair: encerra somente sua partida.";
}

function formatQuestion(result) {
    const step = Number.isFinite(Number(result?.step)) ? Number(result.step) + 1 : "?";
    const progress = Number.isFinite(Number(result?.progression))
        ? Number(result.progression).toFixed(1) + "%"
        : "?";
    return "🧞‍♂️ *Akinator*\nPergunta " + step + " • Progresso: " + progress +
        "\n\n❓ " + String(result?.question || "Akinator não retornou uma pergunta.") + answerGuide();
}

function formatGuess(result, session) {
    const guess = result?.guess || session?.client?.winResult;
    if (!guess?.name) return "🧞‍♂️ O Akinator chegou a um palpite, mas não retornou o nome. Responda *.aki não* para tentar outro.";
    const description = String(guess.description || "").trim().slice(0, 450);
    return "🧞‍♂️ *Meu palpite é: " + guess.name + "*"
        + (description ? "\n\n" + description : "")
        + "\n\nAcertei?\n✅ Responda *.aki sim*\n❌ Responda *.aki não*";
}

function formatResult(result, session) {
    if (result?.ko) return "🎉 Dessa vez você venceu! O Akinator não conseguiu adivinhar seu personagem.";
    if (result?.won || session?.client?.won) return formatGuess(result, session);
    return formatQuestion(result);
}

function errorMessage(error) {
    const code = Number(error?.statusCode ?? error?.status ??
        error?.response?.statusCode ?? error?.response?.status ?? 0);
    if (code === 429) return "⏳ A API do Akinator pediu uma pausa (HTTP 429). Sua partida foi preservada; aguarde e tente novamente.";
    if (error?.code === "ANTI_BOT_CHALLENGE") return "🛡️ O Akinator bloqueou temporariamente esta tentativa pela proteção anti-bot. Sua partida foi preservada.";
    if (error?.code === "HTML_RESPONSE" || error?.code === "INVALID_SESSION") {
        return "⚠️ A sessão da API parece ter expirado. Use *.aki cancelar* e inicie outra partida.";
    }
    console.error("❌ Erro na API do Akinator:", error);
    return "❌ Não consegui acessar o Akinator agora. Sua partida foi preservada quando possível; tente novamente daqui a pouco.";
}

async function send(sock, jid, msg, text) {
    await sock.sendMessage(jid, {
        text,
        footer: "Akinator • controles da sua partida",
        buttons: [
            { buttonId: "aki_back", buttonText: { displayText: "⬅️ Voltar" }, type: 1 },
            { buttonId: "aki_exit", buttonText: { displayText: "🚪 Sair" }, type: 1 }
        ]
    }, { quoted: msg });
}

export default {
    name: "akinator",
    aliases: ["aki"],
    description: "Joga Akinator com sessões independentes por pessoa",

    async execute(sock, msg, args = []) {
        const chatJid = msg?.key?.remoteJid;
        const playerJid = getPlayerJid(msg);
        if (!chatJid || !playerJid) return;

        const input = normalizeAkinatorInput(args.join(" "));
        const session = akinatorService.getSession(chatJid, playerJid);

        if (["cancelar", "cancel", "sair", "parar"].includes(input)) {
            const result = akinatorService.cancel(chatJid, playerJid);
            if (result.status === "cancelled") await send(sock, chatJid, msg, "🛑 Sua partida do Akinator foi encerrada.");
            else if (result.status === "busy") await send(sock, chatJid, msg, "⏳ Sua solicitação ainda está em andamento. Aguarde antes de cancelar.");
            else await send(sock, chatJid, msg, "Você não tem uma partida ativa. Use *.aki* para começar.");
            return;
        }

        if (!input || ["iniciar", "start", "jogar", "novo"].includes(input)) {
            if (session) {
                const current = session.busy
                    ? "⏳ Sua partida está processando uma solicitação."
                    : session.client?.won
                        ? formatGuess(null, session)
                        : formatQuestion(session.client);
                await send(sock, chatJid, msg, "🎮 Você já tem uma partida ativa.\n\n" + current + "\n\nUse *.aki cancelar* para encerrar e começar outra.");
                return;
            }
            const started = await akinatorService.start(chatJid, playerJid);
            if (started.status === "busy") await send(sock, chatJid, msg, "⏳ Sua partida está sendo iniciada. Aguarde um instante.");
            else if (started.status === "error") await send(sock, chatJid, msg, errorMessage(started.error));
            else if (started.status === "ok") await send(sock, chatJid, msg, formatResult(started.result, started.session));
            return;
        }

        if (!session) {
            await send(sock, chatJid, msg, "Você ainda não tem uma partida ativa. Envie *.aki* para começar.");
            return;
        }
        if (session.busy) {
            await send(sock, chatJid, msg, "⏳ Sua resposta anterior ainda está sendo processada. Aguarde um instante.");
            return;
        }

        if (["voltar", "back"].includes(input)) {
            const result = await akinatorService.back(chatJid, playerJid);
            if (result.status === "error") await send(sock, chatJid, msg, errorMessage(result.error));
            else if (result.status === "ok") await send(sock, chatJid, msg, formatResult(result.result, result.session));
            return;
        }

        if (session.client?.won) {
            if (["sim", "s", "yes", "1", "correto", "acertei"].includes(input)) {
                const result = await akinatorService.confirmWin(chatJid, playerJid);
                if (result.status === "error") await send(sock, chatJid, msg, errorMessage(result.error));
                else if (result.status === "ok") await send(sock, chatJid, msg, "🎯 Acertei! O Akinator venceu. Use *.aki* para jogar novamente.");
                return;
            }
            if (["nao", "n", "no", "2", "errado", "continuar"].includes(input)) {
                const result = await akinatorService.continueAfterWrongGuess(chatJid, playerJid);
                if (result.status === "error") await send(sock, chatJid, msg, errorMessage(result.error));
                else if (result.status === "ok") await send(sock, chatJid, msg, formatResult(result.result, result.session));
                return;
            }
            await send(sock, chatJid, msg, "Responda *.aki sim* se o palpite estiver certo ou *.aki não* se estiver errado.");
            return;
        }

        const answer = parseAkinatorAnswer(input);
        if (answer === null) {
            await send(sock, chatJid, msg, "Não reconheci essa resposta." + answerGuide());
            return;
        }
        const result = await akinatorService.answer(chatJid, playerJid, answer);
        if (result.status === "error") await send(sock, chatJid, msg, errorMessage(result.error));
        else if (result.status === "ok") await send(sock, chatJid, msg, formatResult(result.result, result.session));
        else await send(sock, chatJid, msg, "Não encontrei sua partida ativa. Use *.aki* para começar.");
    }
};
