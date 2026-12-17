import fs from "node:fs/promises";
import path from "node:path";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";

export const FREE_GROQ_MODELS = [
    { id: "openai/gpt-oss-120b", name: "GPT OSS 120B", description: "Modelo padrão e mais completo" },
    { id: "openai/gpt-oss-20b", name: "GPT OSS 20B", description: "Modelo mais leve e rápido" },
    { id: "qwen/qwen3.8-27b", name: "Qwen 3.8 27B", description: "Modelo geral da família Qwen" },
    { id: "openai/gpt-oss-safeguard-20b", name: "GPT OSS Safeguard 20B", description: "Modelo especializado em segurança" },
];

const DEFAULT_FILE = path.resolve("src/data/ai-model-preferences.json");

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
    let operationQueue = Promise.resolve();

    function serialize(operation) {
        const current = operationQueue.then(operation, operation);
        operationQueue = current.catch(() => {});
        return current;
    }

    async function load() {
        try {
            const parsed = JSON.parse(await fs.readFile(file, "utf8"));
            return parsed && typeof parsed === "object" && !Array.isArray(parsed)
                ? parsed
                : {};
        } catch (error) {
            if (error.code === "ENOENT") return {};
            throw error;
        }
    }

    async function save(data) {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const temporaryFile = `${file}.tmp`;
        await fs.writeFile(temporaryFile, JSON.stringify(data, null, 2));
        await fs.rename(temporaryFile, file);
    }

    async function getUserAIModel(userId) {
        return serialize(async () => {
            if (!userId) return DEFAULT_GROQ_MODEL;
            const preferences = await load();
            const model = Object.hasOwn(preferences, userId) ? preferences[userId] : null;
            return FREE_GROQ_MODELS.some(item => item.id === model)
                ? model
                : DEFAULT_GROQ_MODEL;
        });
    }

    async function setUserAIModel(userId, modelId) {
        return serialize(async () => {
            if (!userId) throw new TypeError("Identificador do usuário não informado.");
            if (!FREE_GROQ_MODELS.some(item => item.id === modelId)) {
                throw new TypeError("Modelo Groq gratuito inválido.");
            }
            const preferences = await load();
            Object.defineProperty(preferences, userId, {
                value: modelId,
                enumerable: true,
                configurable: true,
                writable: true,
            });
            await save(preferences);
            return modelId;
        });
    }

    return { getUserAIModel, setUserAIModel };
}

const defaultPreferences = createAIModelPreferences();

export const getUserAIModel = userId => defaultPreferences.getUserAIModel(userId);
export const setUserAIModel = (userId, modelId) => defaultPreferences.setUserAIModel(userId, modelId);
