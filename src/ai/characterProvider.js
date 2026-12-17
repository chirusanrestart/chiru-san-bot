// Adaptador de personagens: mantém o catálogo e o armazenamento independentes do provedor.
// Importar groq.js inicializa e registra as integrações já existentes antes do primeiro uso.
import "./groq.js";
import { aiProviderManager } from "./providerManager.js";
import { getUserAIModel } from "./modelPreferences.js";

export async function generateCharacterReply(messages, userId) {
    if (!Array.isArray(messages) || messages.length === 0) {
        throw new TypeError("A lista de mensagens para a IA está vazia.");
    }

    const response = await aiProviderManager.complete({
        model: await getUserAIModel(userId),
        messages,
        temperature: 0.9,
        max_tokens: 1200,
        reasoning_effort: "low",
    });

    const answer = response?.choices?.[0]?.message?.content?.trim();
    if (!answer) throw new Error("A IA não retornou uma resposta válida.");
    return answer;
}
