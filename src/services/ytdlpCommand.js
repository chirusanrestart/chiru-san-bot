import { fileURLToPath } from "node:url";

const UTLS_WRAPPER = fileURLToPath(
  new URL("../../scripts/yt-dlp-utls.py", import.meta.url)
);

export function getVideoFormatSelector(isYouTube = false) {
  // Exige H.264 (avc1); mantém o limite original de 720p do YouTube.
  return isYouTube
    ? "bv*[vcodec^=avc1][height<=720]+ba/b[vcodec^=avc1][height<=720]"
    : "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]";
}

export function getYtDlpLaunch(args, env = process.env) {
  const bridgeEnabled =
    env.CHIRU_UTLS_YTDLP === "1" || env.CHIRU_WREQ_YTDLP === "1";

  if (!bridgeEnabled) {
    return {
      command: "yt-dlp",
      args
    };
  }

  return {
    command: "python3",
    args: [UTLS_WRAPPER, ...args]
  };
}

export function getYtDlpHeaderArgs({ isInstagram, isYouTube, origin }) {
  // Instagram works with yt-dlp's native request headers on the tested
  // Termux path. Do not override them with a synthetic browser identity.
  if (isInstagram) return [];

  return [
    "--user-agent",
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "--referer",
    isYouTube ? "https://www.youtube.com/" : origin
  ];
}

// Prefer WhatsApp-friendly codecs when the extractor exposes them. The last
// alternative preserves the previous behavior when H.264/AAC are unavailable.
export function getYtDlpVideoFormatSelector({ isInstagram, isYouTube }) {
  if (isInstagram) {
    return "bv*[vcodec^=avc1]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a]/bestvideo*+bestaudio/best";
  }

  if (isYouTube) {
    return "bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]/bv*[height<=720]+ba/b[height<=720]/best";
  }

  return null;
}
