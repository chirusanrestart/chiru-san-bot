import { fileURLToPath } from "node:url";

const WREQ_WRAPPER = fileURLToPath(
  new URL("../../scripts/yt-dlp-wreq.py", import.meta.url)
);

export function getVideoFormatSelector(isYouTube = false) {
  // H.264 (avc1) é obrigatório para evitar VP9/AV1 em vídeos enviados ao WhatsApp.
  // O limite de 720p do YouTube permanece inalterado.
  return isYouTube
    ? "bv*[vcodec^=avc1][height<=720]+ba/b[vcodec^=avc1][height<=720]"
    : "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]";
}

export function getYtDlpLaunch(args, env = process.env) {
  if (env.CHIRU_WREQ_YTDLP !== "1") {
    return {
      command: "yt-dlp",
      args
    };
  }

  return {
    command: "python3",
    args: [WREQ_WRAPPER, ...args]
  };
}
