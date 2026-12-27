// Prefer WhatsApp-friendly H.264 video and AAC audio when the extractor
// offers them. Keep yt-dlp's previous selection as a fallback for sources
// that do not expose this codec combination.
export function getYtDlpVideoFormatSelector({ isInstagram, isYouTube }) {
  if (isInstagram) {
    return "bv*[vcodec^=avc1]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a]/bestvideo*+bestaudio/best";
  }

  if (isYouTube) {
    return "bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]/bv*[height<=720]+ba/b[height<=720]/best";
  }

  return null;
}
