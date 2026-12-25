import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { getYtDlpLaunch } from "../src/services/ytdlpCommand.js";

test("keeps the existing yt-dlp command unless explicitly enabled", () => {
  const args = ["--no-playlist", "https://example.com/video"];
  const launch = getYtDlpLaunch(args, {});

  assert.equal(launch.command, "yt-dlp");
  assert.deepEqual(launch.args, args);
});

test("uses the Python bridge only when CHIRU_WREQ_YTDLP is exactly 1", () => {
  const args = ["--no-playlist", "https://example.com/video"];
  const launch = getYtDlpLaunch(args, { CHIRU_WREQ_YTDLP: "1" });

  assert.equal(launch.command, "python3");
  assert.equal(
    launch.args[0],
    path.resolve("scripts/yt-dlp-wreq.py")
  );
  assert.deepEqual(launch.args.slice(1), args);
});

test("does not enable the bridge for other truthy-looking values", () => {
  for (const value of ["true", "yes", "on", "0", ""]) {
    assert.equal(
      getYtDlpLaunch([], { CHIRU_WREQ_YTDLP: value }).command,
      "yt-dlp"
    );
  }
});
