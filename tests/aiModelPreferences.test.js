import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import {
    DEFAULT_GROQ_MODEL,
    FREE_GROQ_MODELS,
    filterAvailableFreeGroqModels,
    createAIModelPreferences,
} from "../src/ai/modelPreferences.js";

test("uses GPT OSS 120B as the default model", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-ai-models-"));
    try {
        const preferences = createAIModelPreferences({
            file: path.join(directory, "preferences.json"),
        });
        assert.equal(await preferences.getUserAIModel("user-1"), DEFAULT_GROQ_MODEL);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("filters the catalog to active free chat models only", () => {
    const result = filterAvailableFreeGroqModels({
        data: [
            { id: "openai/gpt-oss-120b", active: true },
            { id: "openai/gpt-oss-20b", active: true },
            { id: "whisper-large-v3-turbo", active: true },
            { id: "qwen/qwen3.8-27b", active: false },
            { id: "some-paid-model", active: true },
        ],
    });
    assert.deepEqual(result.map(model => model.id), [
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
    ]);
});

test("persists a model choice per user and rejects unknown models", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-ai-models-"));
    try {
        const preferences = createAIModelPreferences({
            file: path.join(directory, "preferences.json"),
        });
        const selected = FREE_GROQ_MODELS[1].id;
        await preferences.setUserAIModel("user-1", selected);
        assert.equal(await preferences.getUserAIModel("user-1"), selected);
        assert.equal(await preferences.getUserAIModel("user-2"), DEFAULT_GROQ_MODEL);
        await assert.rejects(
            preferences.setUserAIModel("user-1", "not-a-free-model"),
            /Modelo Groq gratuito inválido/
        );
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
