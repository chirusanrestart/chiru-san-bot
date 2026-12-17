import { listAvailableFreeGroqModels } from "../../ai/groq.js";
import {
    getUserAIModel,
    setUserAIModel,
} from "../../ai/modelPreferences.js";

export default {
    name: "list-ia",
    aliases: ["modelos-ia"],
    description: "Lista e permite escolher modelos gratuitos da Groq",

    async execute(sock, msg, args) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;
        const userId = msg.key?.participant || jid;

        try {
            const models = await listAvailableFreeGroqModels();
            if (!models.length) {
                await sock.sendMessage(jid, {
                    text: "⚠️ A Groq não retornou modelos de conversa gratuitos ativos neste momento."
                }, { quoted: msg });
                return;
            }

            const currentModel = await getUserAIModel(userId);
            const requested = args.join(" ").trim();

            if (requested) {
                const selected = /^\d+$/.test(requested)
                    ? models[Number(requested) - 1]
                    : models.find(model => model.id === requested);

                if (!selected) {
                    await sock.sendMessage(jid, {
                        text: `❌ Modelo inválido. Use *.list-ia* para ver os números disponíveis.`
                    }, { quoted: msg });
                    return;
                }

                await setUserAIModel(userId, selected.id);
                await sock.sendMessage(jid, {
                    text: `✅ Seu modelo de IA agora é *${selected.name}*.\n\n🧠 ID: ${selected.id}`
                }, { quoted: msg });
                return;
            }

            const lines = [
                "🌸 *MODELOS DE IA • GROQ GRATUITA*",
                "",
                ...models.map((model, index) =>
                    `${index + 1}. ${model.id === currentModel ? "⭐ " : ""}*${model.name}*
   ${model.description}
   \`${model.id}\``
                ),
                "",
                `🧠 Modelo atual: *${models.find(model => model.id === currentModel)?.name || "GPT OSS 120B"}*`,
                "",
                "Para escolher, envie *.list-ia NÚMERO*.",
                "Exemplo: *.list-ia 2*",
                "",
                "_A escolha é individual e fica salva para seu usuário._"
            ];

            await sock.sendMessage(jid, { text: lines.join("\n") }, { quoted: msg });
        } catch (error) {
            console.error("Erro no comando .list-ia:", error?.message || error);
            await sock.sendMessage(jid, {
                text: "⚠️ Não consegui consultar os modelos da Groq agora. Confira se MELISSA_API está configurada e se o servidor de IA está online."
            }, { quoted: msg });
        }
    }
};
