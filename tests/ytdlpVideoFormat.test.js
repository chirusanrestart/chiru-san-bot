import assert from "node:assert/strict";
import test from "node:test";

import { getYtDlpVideoFormatSelector } from "../src/services/ytdlpVideoFormat.js";

test("prefers H.264 video and AAC audio for YouTube up to 720p", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isYouTube: true, isInstagram: false }),
    "bv*[vcodec^=avc1][height<=720]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a][height<=720]/bv*[height<=720]+ba/b[height<=720]/best"
  );
});

test("prefers H.264 video and AAC audio for Instagram", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isYouTube: false, isInstagram: true }),
    "bv*[vcodec^=avc1]+ba[acodec^=mp4a]/b[ext=mp4][vcodec^=avc1][acodec^=mp4a]/bestvideo*+bestaudio/best"
  );
});

test("leaves other providers on yt-dlp's existing default selection", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isYouTube: false, isInstagram: false }),
    null
  );
});
