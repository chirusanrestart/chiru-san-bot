import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { getYtDlpHeaderArgs, getYtDlpLaunch, getYtDlpVideoFormatSelector } from "../src/services/ytdlpCommand.js";

const wrapperPath = path.resolve("scripts/yt-dlp-utls.py");

test("keeps the existing yt-dlp command unless explicitly enabled", () => {
  const args = ["--no-playlist", "https://example.com/video"];
  const launch = getYtDlpLaunch(args, {});

  assert.equal(launch.command, "yt-dlp");
  assert.deepEqual(launch.args, args);
});

test("uses the Go uTLS adapter when CHIRU_UTLS_YTDLP is enabled", () => {
  const args = ["--no-playlist", "https://example.com/video"];
  const launch = getYtDlpLaunch(args, { CHIRU_UTLS_YTDLP: "1" });

  assert.equal(launch.command, "python3");
  assert.equal(launch.args[0], wrapperPath);
  assert.deepEqual(launch.args.slice(1), args);
});

test("keeps CHIRU_WREQ_YTDLP as a compatibility alias", () => {
  const args = ["--no-playlist", "https://example.com/video"];
  const launch = getYtDlpLaunch(args, { CHIRU_WREQ_YTDLP: "1" });

  assert.equal(launch.command, "python3");
  assert.equal(launch.args[0], wrapperPath);
  assert.deepEqual(launch.args.slice(1), args);
});

test("does not enable the bridge for values other than exactly 1", () => {
  for (const value of ["true", "yes", "on", "0", ""]) {
    assert.equal(
      getYtDlpLaunch([], {
        CHIRU_UTLS_YTDLP: value,
        CHIRU_WREQ_YTDLP: value
      }).command,
      "yt-dlp"
    );
  }
});

test("prefers H.264 video and AAC audio for YouTube with a 720p cap", () => {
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

test("does not change format selection for other sites", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isYouTube: false, isInstagram: false }),
    null
  );
});

test("keeps Instagram native headers and does not inject a synthetic browser identity", () => {
  assert.deepEqual(
    getYtDlpHeaderArgs({ isInstagram: true, isYouTube: false, origin: "https://instagram.com" }),
    []
  );
});

test("uses the YouTube referer for YouTube and the origin for other sites", () => {
  assert.deepEqual(
    getYtDlpHeaderArgs({ isInstagram: false, isYouTube: true, origin: "https://youtube.com" }),
    [
      "--user-agent",
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "--referer",
      "https://www.youtube.com/"
    ]
  );
  assert.deepEqual(
    getYtDlpHeaderArgs({ isInstagram: false, isYouTube: false, origin: "https://example.com" }).slice(-2),
    ["--referer", "https://example.com"]
  );
});
