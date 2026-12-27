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
