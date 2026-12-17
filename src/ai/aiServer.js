const API_BASE_URL = "https://melissa-api-server.hostless.app";

function getApiKey() {
  return String(process.env.MELISSA_API || "").trim();
}

export function isAIServerConfigured() {
  return Boolean(getApiKey());
}

async function post(path, body, { signal, timeoutMs = 45_000 } = {}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    const error = new Error("MELISSA_API não configurada.");
    error.code = "MELISSA_API_NOT_CONFIGURED";
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const abortExternal = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", abortExternal, { once: true });

  try {
    const response = await fetch(new URL(path, API_BASE_URL + "/"), {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "content-type": "application/json",
        "accept": "application/json",
        "user-agent": "ChiruSanBot/3.1"
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: "follow"
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || "Melissa API respondeu HTTP " + response.status);
      error.status = response.status;
      error.code = response.status === 429 ? "rate_limit_exceeded" : "AI_SERVER_HTTP_ERROR";
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") {
      const timeout = new Error("Tempo limite consultando o servidor de IA.");
      timeout.name = "TimeoutError";
      timeout.code = "AI_SERVER_TIMEOUT";
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abortExternal);
  }
}

export async function completeOnAIServer(request, { signal } = {}) {
  const result = await post("/ai/chat", request, { signal });
  const message = result.message || { role: "assistant", content: result.content || "" };
  return {
    model: result.model || request.model,
    choices: [{ message }],
    usage: result.usage || null
  };
}

export async function searchOnAIServer(query, options = {}) {
  return post("/ai/search", {
    query,
    search_depth: options.searchDepth === "advanced" ? "advanced" : "basic",
    max_results: Math.max(1, Math.min(10, Number(options.maxResults) || 5))
  }, { timeoutMs: 30_000 });
}


export async function listGroqModelsOnAIServer() {
  return post("/ai/models", {}, { timeoutMs: 30_000 });
}
