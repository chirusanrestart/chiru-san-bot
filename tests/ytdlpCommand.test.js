import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { getYtDlpLaunch } from "../src/services/ytdlpCommand.js";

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
