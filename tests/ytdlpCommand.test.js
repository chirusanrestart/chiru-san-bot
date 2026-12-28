import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import {
  getYtDlpHeaderArgs,
  getYtDlpLaunch,
  getYtDlpVideoFormatSelector,
  getYtDlpVideoFormatSort
} from "../src/services/ytdlpCommand.js";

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

test("does not override Instagram's default request headers", () => {
  assert.deepEqual(
    getYtDlpHeaderArgs({
      isInstagram: true,
      isYouTube: false,
      origin: "https://www.instagram.com"
    }),
    []
  );
});

test("preserves the existing request headers for non-Instagram downloads", () => {
  assert.deepEqual(
    getYtDlpHeaderArgs({
      isInstagram: false,
      isYouTube: true,
      origin: "https://www.youtube.com"
    }),
    [
      "--user-agent",
      "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "--referer",
      "https://www.youtube.com/"
    ]
  );
});

test("selects the best available H.264 video for Instagram without VP9/AV1 fallback", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isInstagram: true, isYouTube: false }),
    "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]"
  );
});

test("selects the best available H.264 video for YouTube without a 720p cap", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isInstagram: false, isYouTube: true }),
    "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]"
  );
});

test("requires H.264 for every other video source too", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isInstagram: false, isYouTube: false }),
    "bv*[vcodec^=avc1]+ba/b[vcodec^=avc1]"
  );
});

test("sorts Instagram fallback formats to prefer H.264 over VP9/AV1", () => {
  assert.equal(
    getYtDlpVideoFormatSort({ isInstagram: true }),
    "codec:h264"
  );
});

test("does not change format sorting for non-Instagram sites", () => {
  assert.equal(
    getYtDlpVideoFormatSort({ isInstagram: false }),
    null
  );
});

test("leaves other sites on yt-dlp's default format selection", () => {
  assert.equal(
    getYtDlpVideoFormatSelector({ isInstagram: false, isYouTube: false }),
    null
  );
});
