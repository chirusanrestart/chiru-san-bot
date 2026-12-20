import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import {
  FIGSOM_FRAME_HEADER_BYTES,
  MAX_FIGSOM_AUDIO_BYTES,
  MAX_FIGSOM_TOTAL_BYTES,
  assertFigSomPayloadSizes
} from "./stickerLimits.js";

const API_BASE_URL = "https://melissa-api-server.hostless.app";
const DEFAULT_TIMEOUT_MS = 240_000;

function config() {
  return {
    baseUrl: API_BASE_URL,
    apiKey: (process.env.MELISSA_API || "").trim()
  };
}

export function isMelissaApiConfigured() {
  return Boolean(config().apiKey);
}

async function request(path, { body, timeoutMs = 45_000 } = {}) {
  const { baseUrl, apiKey } = config();
  if (!apiKey) {
    const error = new Error("MELISSA_API não configurada.");
    error.code = "MELISSA_API_NOT_CONFIGURED";
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const target = new URL(path, baseUrl + "/");
    console.log(`[Melissa API] POST ${target.pathname}`);
    const response = await fetch(target, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "content-type": "application/json",
        "accept": "video/mp4, audio/mp4, application/octet-stream, application/json",
        "user-agent": "ChiruSanBot/3.1"
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      // Hostless/proxies may redirect to their canonical hostname.
      redirect: "follow"
    });

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      const error = new Error("Melissa API recusou a chave configurada. Confira se MELISSA_API é igual a API_KEY no servidor.");
      error.code = "MELISSA_API_UNAUTHORIZED";
      throw error;
    }

    if (!response.ok) {
      let detail = "";
      const type = response.headers.get("content-type") || "";
      if (type.includes("application/json")) {
        const data = await response.json().catch(() => ({}));
        detail = data.details || data.error || data.message || "";
      } else {
        detail = (await response.text().catch(() => "")).slice(0, 350);
      }
      const error = new Error("Melissa API HTTP " + response.status + (detail ? ": " + detail : ""));
      error.code = "MELISSA_API_HTTP_ERROR";
      error.status = response.status;
      throw error;
    }

    if (!response.body) throw new Error("Melissa API retornou uma resposta sem conteúdo.");
    return response;
  } catch (error) {
    if (error.name === "AbortError") {
      const timeoutError = new Error("Tempo limite consultando a Melissa API.");
      timeoutError.code = "MELISSA_API_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function decodeHeader(response, name) {
  const value = response.headers.get(name);
  if (!value) return null;
  try { return Buffer.from(value, "base64url").toString("utf8").trim() || null; }
  catch { return null; }
}

function responseFilename(response) {
  const disposition = response.headers.get("content-disposition") || "";
  const encodedFilename = disposition.match(/filename\\*=UTF-8''([^;]+)/i);
  const plainFilename = disposition.match(/filename="?([^";]+)"?/i);
  try {
    return encodedFilename ? decodeURIComponent(encodedFilename[1]) : plainFilename?.[1] || null;
  } catch {
    return plainFilename?.[1] || null;
  }
}

async function saveBinaryResponse(response, outputPath, label) {
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json") || contentType.includes("text/html")) {
    const detail = (await response.text().catch(() => "")).slice(0, 350);
    throw new Error(`Melissa API devolveu ${contentType || "resposta sem tipo de arquivo"} em vez de mídia${detail ? ": " + detail : ""}`);
  }

  let bytes = 0;
  const source = Readable.fromWeb(response.body);
  source.on("data", chunk => { bytes += chunk.length; });
  await pipeline(source, createWriteStream(outputPath, { flags: "wx" }));
  if (bytes === 0) throw new Error("Melissa API retornou um arquivo vazio.");
  console.log(`[Melissa API] ${label}: ${bytes} bytes recebidos (${contentType || "tipo desconhecido"}).`);
}

export async function searchYouTube(query) {
  if (typeof query !== "string" || !query.trim()) throw new TypeError("Informe o nome para pesquisar no YouTube.");
  const response = await request("/youtube/search", {
    body: { query: query.trim().slice(0, 200) },
    timeoutMs: 60_000
  });
  const data = await response.json();
  if (!data?.result?.url || !data?.result?.title) throw new Error("A Melissa API não encontrou um resultado válido no YouTube.");
  return data.result;
}

export async function getYouTubePlaylist(url) {
  const response = await request("/youtube/playlist", {
    body: { url },
    timeoutMs: 120_000
  });
  const data = await response.json();
  if (!Array.isArray(data?.tracks)) throw new Error("A Melissa API retornou uma playlist inválida.");
  return data;
}

export async function downloadYouTubePlaylistToFile(url, outputPath, { mode = "video" } = {}) {
  const normalizedMode = mode === "audio" ? "audio" : "video";
  const response = await request("/youtube/playlist/download", {
    body: { url, mode: normalizedMode },
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  await saveBinaryResponse(response, outputPath, "faixa da playlist recebida");
  return {
    success: true,
    file: outputPath,
    contentType: response.headers.get("content-type") || null,
    title: decodeHeader(response, "x-media-title-b64") || responseFilename(response),
    description: decodeHeader(response, "x-media-description-b64"),
    thumbnail: response.headers.get("x-media-thumbnail-url") || null,
    source: "melissa-api-playlist"
  };
}

export async function downloadToFile(url, outputPath, { mode = "video" } = {}) {
  const response = await request("/download", {
    body: { url, mode: mode === "audio" ? "audio" : "video" },
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  await saveBinaryResponse(response, outputPath, "download concluído");

  return {
    success: true,
    file: outputPath,
    contentType: response.headers.get("content-type") || null,
    title: decodeHeader(response, "x-media-title-b64") || responseFilename(response),
    description: decodeHeader(response, "x-media-description-b64"),
    thumbnail: response.headers.get("x-media-thumbnail-url") || null,
    source: "melissa-api"
  };
}

export async function searchPinterest(query, { min = 1, max = 60 } = {}) {
  if (!query?.trim()) throw new TypeError("A busca do Pinterest está vazia.");
  const safeMax = Math.max(1, Math.min(60, Math.trunc(Number(max) || 60)));
  const safeMin = Math.max(1, Math.min(safeMax, Math.trunc(Number(min) || 1)));
  const response = await request("/pinterest/search", {
    body: { query: query.trim().slice(0, 200), min: safeMin, max: safeMax },
    timeoutMs: 60_000
  });
  const data = await response.json();
  if (!Array.isArray(data?.results)) throw new Error("Resposta inválida da pesquisa Pinterest.");
  return data;
}


export async function processPinterestStickerPack(query, packname = query, publisher = "Chiru-san-bot") {
  if (typeof query !== "string" || !query.trim()) {
    throw new TypeError("Informe o nome para pesquisar o pack no Pinterest.");
  }
  const response = await request("/pinterest/pack", {
    body: {
      query: query.trim().slice(0, 200),
      packname: String(packname || query).slice(0, 128),
      publisher: String(publisher || "Chiru-san-bot").slice(0, 128)
    },
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  const data = await response.json();
  if (!data?.ok || !Array.isArray(data.results)) {
    throw new Error(data?.details || data?.error || "A Melissa API não conseguiu gerar o pack.");
  }
  return data.results;
}

export async function downloadPinterestImage(src, outputPath) {
  const response = await request("/pinterest/image", { body: { src }, timeoutMs: 30_000 });
  await saveBinaryResponse(response, outputPath, "imagem Pinterest recebida");
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  return {
    success: true,
    file: outputPath,
    contentType: contentType || null,
    prepared: contentType.includes("image/webp") && response.headers.get("x-sticker-prepared") === "1",
    animated: contentType.includes("image/gif")
  };
}


export async function processStickerPack(items, packname = "Figurinhas", publisher = "Melissa") {
  if (!Array.isArray(items) || !items.length) throw new TypeError("Informe as mídias do pack.");
  const response = await request("/media/process-pack", {
    body: {
      packname: String(packname || "Figurinhas").slice(0, 128),
      publisher: String(publisher || "Melissa").slice(0, 128),
      items: items.slice(0, 60).map(item => ({
        src: item.url,
        animated: Boolean(item.animated)
      }))
    },
    timeoutMs: DEFAULT_TIMEOUT_MS
  });
  const data = await response.json();
  if (!data?.ok || !Array.isArray(data.results)) {
    throw new Error("A Melissa API retornou um pack inválido.");
  }
  return data.results;
}


export async function processMedia(kind, media, options = {}) {
  const operations = new Set(["sticker", "toimg", "hd", "upscale", "wedding-card", "thumbnail"]);
  if (!operations.has(kind)) throw new TypeError("Tipo de processamento de mídia desconhecido.");
  const buffer = Buffer.isBuffer(media) ? media : Buffer.from(media);
  if (!buffer.length) throw new TypeError("A mídia está vazia.");
  if (buffer.length > 12 * 1024 * 1024) throw new Error("A mídia excede o limite de 12 MiB para processamento na nuvem.");

  const { baseUrl, apiKey } = config();
  if (!apiKey) {
    const error = new Error("MELISSA_API não configurada.");
    error.code = "MELISSA_API_NOT_CONFIGURED";
    throw error;
  }

  const controller = new AbortController();
  const timeoutMs = kind === "sticker" && options.animated ? 240_000 : 60_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const headers = {
      "x-api-key": apiKey,
      "content-type": "application/octet-stream",
      "accept": "image/webp, image/png, image/jpeg, application/octet-stream",
      "x-media-operation": kind,
      "x-media-animated": options.animated ? "1" : "0",
      "x-media-packname": encodeURIComponent(String(options.packname || "Figurinhas").slice(0, 128)),
      "x-media-publisher": encodeURIComponent(String(options.publisher || options.author || "Melissa").slice(0, 128)),
      "x-media-profile": String(options.profile || "balanced").slice(0, 32),
      "x-media-width": String(Number(options.width) || ""),
      "x-media-height": String(Number(options.height) || ""),
      "x-media-preserve-ratio": options.preserveAspectRatio === false ? "0" : "1",
      "user-agent": "ChiruSanBot/3.3"
    };
    const response = await fetch(new URL("/media/stream", baseUrl + "/"), {
      method: "POST",
      headers,
      body: Readable.from([buffer]),
      duplex: "half",
      signal: controller.signal,
      redirect: "follow"
    });

    if (!response.ok) {
      const type = response.headers.get("content-type") || "";
      const detail = type.includes("application/json")
        ? await response.json().catch(() => ({}))
        : { error: (await response.text().catch(() => "")).slice(0, 300) };
      throw new Error("Melissa API HTTP " + response.status + ": " +
        String(detail.details || detail.error || "Falha no processamento").slice(0, 300));
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json") || contentType.includes("text/html")) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error("Melissa API retornou erro em vez de mídia" + (detail ? ": " + detail : ""));
    }
    const result = Buffer.from(await response.arrayBuffer());
    if (!result.length) throw new Error("Melissa API retornou mídia vazia.");
    return { data: result, contentType };
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Tempo limite consultando a Melissa API para " + kind + ".");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}


export async function processFfmpegFile(inputPath, outputPath, { operation, duration = 6 } = {}) {
  if (!["togif", "nord"].includes(operation)) throw new TypeError("Operação FFmpeg remota inválida.");
  const { baseUrl, apiKey } = config();
  if (!apiKey) { const error = new Error("MELISSA_API não configurada."); error.code = "MELISSA_API_NOT_CONFIGURED"; throw error; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150_000);
  timer.unref?.();
  try {
    const headers = { "x-api-key": apiKey, "content-type": "application/octet-stream", "accept": operation === "togif" ? "video/mp4" : "image/jpeg", "user-agent": "ChiruSanBot/3.2" };
    if (operation === "togif") headers["x-media-duration"] = String(duration);
    const response = await fetch(new URL("/media/" + operation, baseUrl + "/"), { method: "POST", headers, body: createReadStream(inputPath), duplex: "half", signal: controller.signal, redirect: "follow" });
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error("Melissa API HTTP " + response.status + ": " + String(detail.details || detail.error || "Falha no processamento").slice(0, 300));
    }
    await saveBinaryResponse(response, outputPath, operation + " processado na nuvem");
    return { success: true, file: outputPath };
  } catch (error) {
    if (error.name === "AbortError") throw new Error("Tempo limite consultando a Melissa API para " + operation + ".");
    throw error;
  } finally { clearTimeout(timer); }
}
export async function processFigSomFile(inputPath, stickerOutputPath, audioOutputPath) {
  const { baseUrl, apiKey } = config();
  if (!apiKey) {
    const error = new Error("MELISSA_API não configurada.");
    error.code = "MELISSA_API_NOT_CONFIGURED";
    throw error;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 240_000);
  timer.unref?.();

  try {
    const response = await fetch(new URL("/media/figsom", baseUrl + "/"), {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "content-type": "video/mp4",
        "accept": "application/json",
        "user-agent": "ChiruSanBot/3.2"
      },
      body: createReadStream(inputPath),
      duplex: "half",
      signal: controller.signal,
      redirect: "follow"
    });

    if (!response.ok) {
      const detail = await response.json().catch(() => ({}));
      throw new Error(
        "Melissa API HTTP " + response.status + ": " +
        String(detail.details || detail.error || "Falha no processamento").slice(0, 300)
      );
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("application/vnd.chiru.figsom") || !response.body) {
      const detail = (await response.text().catch(() => "")).slice(0, 300);
      throw new Error("Melissa API retornou formato inválido para figsom" + (detail ? ": " + detail : ""));
    }

    const declaredLengthHeader = response.headers.get("content-length");
    const declaredLength = Number(declaredLengthHeader);
    if (declaredLengthHeader && Number.isFinite(declaredLength) &&
        declaredLength > MAX_FIGSOM_TOTAL_BYTES) {
      await response.body.cancel().catch(() => {});
      throw new Error("A resposta da API ultrapassou o limite total de 1.000.000 bytes.");
    }

    const stickerStream = createWriteStream(stickerOutputPath, { flags: "wx" });
    const audioStream = createWriteStream(audioOutputPath, { flags: "wx" });
    let prefix = Buffer.alloc(FIGSOM_FRAME_HEADER_BYTES);
    let prefixBytes = 0;
    let stickerSize = null;
    let stickerReceived = 0;
    let audioReceived = 0;

    const writeChunk = (target, chunk) => new Promise((resolve, reject) => {
      if (!chunk.length) return resolve();
      target.write(chunk, error => error ? reject(error) : resolve());
    });

    try {
      await pipeline(Readable.fromWeb(response.body), new Writable({
        write(chunk, encoding, callback) {
          (async () => {
            let offset = 0;
            if (stickerSize === null) {
              const take = Math.min(FIGSOM_FRAME_HEADER_BYTES - prefixBytes, chunk.length);
              chunk.copy(prefix, prefixBytes, 0, take);
              prefixBytes += take;
              offset += take;
              if (prefixBytes === 4) {
                stickerSize = prefix.readUInt32BE(0);
                if (stickerSize < 1 || stickerSize > MAX_FIGSOM_TOTAL_BYTES - FIGSOM_FRAME_HEADER_BYTES - 1) {
                  throw new Error("Tamanho da figurinha inválido no retorno da API.");
                }
              }
            }

            if (stickerSize !== null && offset < chunk.length) {
              const stickerRemaining = stickerSize - stickerReceived;
              if (stickerRemaining > 0) {
                const take = Math.min(stickerRemaining, chunk.length - offset);
                const nextStickerReceived = stickerReceived + take;
                if (FIGSOM_FRAME_HEADER_BYTES + nextStickerReceived + audioReceived > MAX_FIGSOM_TOTAL_BYTES) {
                  throw new Error("A figurinha com áudio ultrapassou o limite total de 1.000.000 bytes.");
                }
                await writeChunk(stickerStream, chunk.subarray(offset, offset + take));
                stickerReceived = nextStickerReceived;
                offset += take;
              }
              if (offset < chunk.length) {
                const audioChunk = chunk.subarray(offset);
                const nextAudioReceived = audioReceived + audioChunk.length;
                if (nextAudioReceived > MAX_FIGSOM_AUDIO_BYTES) {
                  throw new Error("O áudio da figurinha ultrapassou 256.000 bytes.");
                }
                if (FIGSOM_FRAME_HEADER_BYTES + stickerReceived + nextAudioReceived > MAX_FIGSOM_TOTAL_BYTES) {
                  throw new Error("A figurinha com áudio ultrapassou o limite total de 1.000.000 bytes.");
                }
                await writeChunk(audioStream, audioChunk);
                audioReceived = nextAudioReceived;
              }
            }
          })().then(() => callback(), callback);
        }
      }));

      if (prefixBytes !== FIGSOM_FRAME_HEADER_BYTES || stickerSize === null ||
          stickerReceived !== stickerSize || audioReceived < 1) {
        throw new Error("Transferência da figurinha com som incompleta.");
      }
      assertFigSomPayloadSizes(stickerReceived, audioReceived);

      stickerStream.end();
      audioStream.end();
      await Promise.all([finished(stickerStream), finished(audioStream)]);
    } catch (error) {
      stickerStream.destroy();
      audioStream.destroy();
      throw error;
    }

    console.log("[Melissa API] Figsom recebido em stream: " +
      stickerReceived + " bytes WebP; " + audioReceived + " bytes OGG.");
    return { stickerPath: stickerOutputPath, audioPath: audioOutputPath };
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("Tempo limite consultando a Melissa API para criar a figurinha com som.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkMelissaApi() {
  const { baseUrl } = config();
  const response = await fetch(new URL("/health", baseUrl), {
    headers: { "user-agent": "ChiruSanBot/3.1" },
    signal: AbortSignal.timeout(10_000),
    redirect: "follow"
  });
  if (!response.ok) throw new Error("Health check da Melissa API falhou: HTTP " + response.status);
  return response.json();
}
