import { createWriteStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const API_BASE_URL = "https://api.saveapi.org/v1";
const CREATE_TIMEOUT_MS = 180_000;
const DOWNLOAD_TIMEOUT_MS = 300_000;

function getApiKey() {
  return (process.env.SAVEAPI_API_KEY || "").trim();
}

export function isSaveApiConfigured() {
  return Boolean(getApiKey());
}

function createError(message, code) {
  const error = new Error(message);
  if (code) error.code = code;
  return error;
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      redirect: "follow"
    });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw createError("Tempo limite consultando o SaveAPI.", "SAVEAPI_TIMEOUT");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function createYouTubeLink(url, quality) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw createError("SAVEAPI_API_KEY não configurada.", "SAVEAPI_NOT_CONFIGURED");
  }

  const target = new URL("/v1/youtube/create", API_BASE_URL);
  target.searchParams.set("url", url);
  target.searchParams.set("quality", quality);

  const response = await fetchWithTimeout(target, {
    method: "GET",
    headers: {
      authorization: "Bearer " + apiKey,
      accept: "application/json",
      "user-agent": "ChiruSanBot/1.0"
    }
  }, CREATE_TIMEOUT_MS);

  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.url) {
    const code = data?.error?.code || ("HTTP_" + response.status);
    const detail = data?.error?.message || "O SaveAPI não conseguiu gerar o link.";
    throw createError("SaveAPI " + code + ": " + detail, code);
  }

  let downloadUrl;
  try {
    downloadUrl = new URL(data.url);
  } catch {
    throw createError("SaveAPI retornou um link de download inválido.", "SAVEAPI_INVALID_RESPONSE");
  }

  if (downloadUrl.protocol !== "https:") {
    throw createError("SaveAPI retornou um link que não usa HTTPS.", "SAVEAPI_INVALID_RESPONSE");
  }

  return data;
}

export async function downloadYouTubeToFile(url, outputPath, { mode = "video" } = {}) {
  if (typeof url !== "string" || !url.trim()) {
    throw new TypeError("Informe um link válido do YouTube.");
  }

  const normalizedMode = mode === "audio" ? "audio" : "video";
  const quality = normalizedMode === "audio" ? "mp3" : "720p";
  const result = await createYouTubeLink(url.trim(), quality);

  await mkdir(path.dirname(outputPath), { recursive: true });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  timer.unref?.();
  let outputCreated = false;
  let contentType = "";

  try {
    const response = await fetch(result.url, {
      method: "GET",
      headers: {
        accept: normalizedMode === "audio" ? "audio/mpeg, audio/mp4, application/octet-stream" : "video/mp4, application/octet-stream",
        "user-agent": "ChiruSanBot/1.0"
      },
      signal: controller.signal,
      redirect: "follow"
    });

    if (!response.ok || !response.body) {
      throw createError("Falha ao receber o arquivo do SaveAPI: HTTP " + response.status, "SAVEAPI_FILE_HTTP_ERROR");
    }

    contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json") || contentType.includes("text/html")) {
      const detail = (await response.text().catch(() => "")).slice(0, 250);
      throw createError("SaveAPI retornou uma resposta inválida em vez de mídia." + (detail ? " " + detail : ""), "SAVEAPI_INVALID_MEDIA");
    }

    const output = createWriteStream(outputPath, { flags: "wx" });
    output.once("open", () => { outputCreated = true; });
    await pipeline(Readable.fromWeb(response.body), output);

    const fileStat = await stat(outputPath);
    if (!fileStat.size) {
      throw createError("SaveAPI retornou um arquivo vazio.", "SAVEAPI_EMPTY_FILE");
    }
  } catch (error) {
    if (outputCreated) await unlink(outputPath).catch(() => {});
    if (error?.name === "AbortError") {
      throw createError("Tempo limite baixando o arquivo do SaveAPI.", "SAVEAPI_DOWNLOAD_TIMEOUT");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const ext = String(result.ext || (normalizedMode === "audio" ? "mp3" : "mp4"))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 5);

  console.log("[SaveAPI] YouTube " + normalizedMode + " recebido: " + (result.file_size_str || "tamanho não informado") + ".");

  return {
    success: true,
    file: outputPath,
    contentType: contentType || (normalizedMode === "audio" ? "audio/mpeg" : "video/mp4"),
    title: result.title || result.filename || null,
    description: null,
    thumbnail: result.thumbnail || null,
    quality: result.quality || quality,
    extension: ext || (normalizedMode === "audio" ? "mp3" : "mp4"),
    source: "saveapi-youtube"
  };
}
