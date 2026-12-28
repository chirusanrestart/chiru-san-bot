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

// Select only H.264 video. yt-dlp ranks matching formats by its normal
// quality rules, so this chooses the highest-quality/resolution AVC stream
// available and never falls back to VP9/AV1 or another video codec.
export function getYtDlpVideoFormatSelector({ isInstagram, isYouTube }) {
  return "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]";
}

// Keep H.264 ahead of VP9/AV1 in Instagram's fallback format selection.
export function getYtDlpVideoFormatSort({ isInstagram }) {
  return isInstagram ? "codec:h264" : null;
}
