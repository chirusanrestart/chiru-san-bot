import { fileURLToPath } from "node:url";

const UTLS_WRAPPER = fileURLToPath(
  new URL("../../scripts/yt-dlp-utls.py", import.meta.url)
);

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

// Instagram: highest-quality H.264 available, with no non-H.264 fallback.
// YouTube: highest-quality H.264 up to 720p, also with no codec fallback.
export function getYtDlpVideoFormatSelector({ isInstagram, isYouTube }) {
  if (isInstagram) {
    return "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]";
  }

  if (isYouTube) {
    return "bv*[vcodec^=avc1][height<=720]+ba/b[height<=720][vcodec^=avc1]";
  }

  return null;
}

// Explicit H.264 sorting for Instagram; the selector itself rejects other codecs.
export function getYtDlpVideoFormatSort({ isInstagram }) {
  return isInstagram ? "codec:h264" : null;
}
