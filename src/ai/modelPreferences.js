import path from "node:path";
import {
    importLegacyGachaJsonOnce,
    readGachaRecord,
    transactGachaRecords
} from "../services/gachaDatabase.js";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export const FREE_GROQ_MODELS = [
    { id: "openai/gpt-oss-120b", name: "GPT OSS 120B", description: "Modelo padrão e mais completo" },
    { id: "openai/gpt-oss-20b", name: "GPT OSS 20B", description: "Modelo mais leve e rápido" },
    { id: "qwen/qwen3.8-27b", name: "Qwen 3.8 27B", description: "Modelo geral da família Qwen" },
    { id: "openai/gpt-oss-safeguard-20b", name: "GPT OSS Safeguard 20B", description: "Modelo especializado em segurança" },
];

const DEFAULT_FILE = path.resolve(
    process.env.AI_MODEL_PREFERENCES_FILE?.trim() || "src/data/ai-model-preferences.json"
);
const NAMESPACE = "ai-model-preferences";

export function filterAvailableFreeGroqModels(response) {
    const data = Array.isArray(response?.data) ? response.data : [];
    const activeIds = new Set(
        data
            .filter(model => model && model.active !== false && typeof model.id === "string")
            .map(model => model.id)
    );
    return FREE_GROQ_MODELS.filter(model => activeIds.has(model.id));
}

export function createAIModelPreferences({ file = DEFAULT_FILE } = {}) {
    const legacyFile = path.resolve(file);
    let imported = false;
    let operationQueue = Promise.resolve();

    function serialize(operation) {
        const current = operationQueue.then(operation, operation);
        operationQueue = current.catch(() => {});
        return current;
    }

    function ensureImported() {
        if (imported) return;
        importLegacyGachaJsonOnce(
            "ai-model-preferences-json-import-v1:" + legacyFile,
            legacyFile,
            parsed => {
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
                return Object.entries(parsed).map(([userId, modelId]) => ({
                    namespace: NAMESPACE,
                    key: String(userId),
                    value: modelId
                }));
            }
        );
        imported = true;
    }

    async function getUserAIModel(userId) {
        ensureImported();
        return serialize(() => {
            if (!userId) return DEFAULT_GROQ_MODEL;
            const model = readGachaRecord(NAMESPACE, String(userId));
            return FREE_GROQ_MODELS.some(item => item.id === model)
                ? model
                : DEFAULT_GROQ_MODEL;
        });
    }

    async function setUserAIModel(userId, modelId) {
        ensureImported();
        return serialize(() => {
            if (!userId) throw new TypeError("Identificador do usuário não informado.");
            if (!FREE_GROQ_MODELS.some(item => item.id === modelId)) {
                throw new TypeError("Modelo Groq gratuito inválido.");
            }
            transactGachaRecords(tx => tx.set(NAMESPACE, String(userId), modelId));
            return modelId;
        });
    }

    return { getUserAIModel, setUserAIModel };
}

const defaultPreferences = createAIModelPreferences();

export const getUserAIModel = userId => defaultPreferences.getUserAIModel(userId);
export const setUserAIModel = (userId, modelId) => defaultPreferences.setUserAIModel(userId, modelId);
