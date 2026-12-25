import { fileURLToPath } from "node:url";

const WREQ_WRAPPER = fileURLToPath(
  new URL("../../scripts/yt-dlp-wreq.py", import.meta.url)
);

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
