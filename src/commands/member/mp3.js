import Downloader from "../../services/downloader.js";
import { promises as fs } from "node:fs";
import { isMelissaApiConfigured, searchYouTube } from "../../services/melissaApi.js";
import { searchYoutube as searchLocal } from "../../services/youtubeSearch.js";
import { createUrlMediaReferenceKey } from "../../services/mediaReferenceKey.js";

function createAudioReferenceCandidates(url) {
  return ["audio/mpeg", "audio/mp4"].map(mimetype => ({
    mimetype,
    key: createUrlMediaReferenceKey(url, "mp3", "audio", {
      mimetype,
      pipeline: "mp3-download-v1"
    })
  })).filter(item => item.key);
}

export async function executeMp3(sock, msg, args, {
  download = (url, options) => Downloader.download(url, options)
} = {}) {
  const jid = msg.key.remoteJid;
  const input = args.join(" ").trim();
  if (!input) {
    await sock.sendMessage(jid, {
      text: "🎵 Envie um link ou o nome da música.\nExemplos:\n.mp3 https://youtu.be/...\n.mp3 nome da música"
    }, { quoted: msg });
    return;
  }

  let url = input.match(/https?:\/\/[^\s<>]+/i)?.[0]?.replace(/[),.!?]+$/, "");
  let searchedTitle = "";
  let downloadedFile = null;
  let cacheReferenceKey = "";

  try {
    if (!url) {
      await sock.sendMessage(jid, { text: "🔎 Pesquisando a música no YouTube..." }, { quoted: msg });
      const found = isMelissaApiConfigured() ? await searchYouTube(input) : await searchLocal(input);
      if (!found?.url) throw new Error("Não encontrei essa música no YouTube.");
      url = found.url;
      searchedTitle = found.title || "";
    }

    let audioCandidates = [];
    if (typeof sock.sendCachedMedia === "function") {
      audioCandidates = createAudioReferenceCandidates(url);
      for (const candidate of audioCandidates) {
        try {
          const cached = await sock.sendCachedMedia(jid, "audio", candidate.key, {
            Mimetype: candidate.mimetype,
            PushToTalk: false
          });
          if (cached?.cacheHit) {
            console.log("[media-reference-cache] HIT .mp3");
            return;
          }
        } catch (cacheError) {
          console.warn("[media-reference-cache] Lookup .mp3 falhou; seguindo o download normal:", cacheError?.message || cacheError);
          break;
        }
      }
    }

    await sock.sendMessage(jid, { text: "🎵 Preparando o áudio..." }, { quoted: msg });
    const result = await download(url, { type: "audio" });
    downloadedFile = result.file;
    if (!downloadedFile) throw new Error("O servidor não retornou o áudio.");

    const title = String(result.title || searchedTitle || "audio").replace(/\.(mp3|m4a|webm|opus)$/i, "");
    if (result.thumbnail) {
      await sock.sendMessage(jid, {
        image: { url: result.thumbnail },
        caption: "🎵 " + title
      }).catch(() => {});
    }
    const mimetype = String(result.contentType || "").toLowerCase().includes("audio/mp4")
      ? "audio/mp4"
      : "audio/mpeg";
    const isM4a = mimetype === "audio/mp4";
    const payload = {
      audio: { url: downloadedFile },
      mimetype,
      fileName: title + (isM4a ? ".m4a" : ".mp3"),
      ptt: false
    };

    if (audioCandidates.length && typeof sock.sendCachedMedia === "function") {
      cacheReferenceKey = audioCandidates.find(item => item.mimetype === mimetype)?.key || "";
      if (cacheReferenceKey) payload.mediaCacheKey = cacheReferenceKey;
    }

    await sock.sendMessage(jid, payload, { quoted: msg });
  } catch (err) {
    console.error("[mp3]", err);
    await sock.sendMessage(jid, {
      text: "❌ Não consegui baixar esse áudio: " + String(err.message || "").slice(0, 300)
    }, { quoted: msg });
  } finally {
    if (downloadedFile) await fs.unlink(downloadedFile).catch(() => {});
  }
}

export default {
  name: "mp3",
  description: "Baixa áudio por link ou pesquisa pelo nome no YouTube",
  execute: executeMp3
};
