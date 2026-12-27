import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile, chmod } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  prepareWhatsAppVideo,
  buildWhatsAppVideoMediaOptions
} from "../src/services/whatsappVideo.js";

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once("error", reject);
    child.once("close", code => code === 0
      ? resolve(stdout)
      : reject(new Error(stderr || `${command} exited ${code}`)));
  });
}

async function createFixture(t, name, args) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-video-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, name);
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args, inputPath]);
  return { directory, inputPath };
}

async function probe(filePath) {
  const output = await run("ffprobe", [
    "-v", "error",
    "-show_entries", "stream=codec_type,codec_name,profile,pix_fmt,has_b_frames,width,height,sample_rate,channels:format=format_name,duration",
    "-of", "json",
    filePath
  ]);
  return JSON.parse(output);
}

const commonInputs = [
  "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=24:duration=1",
  "-f", "lavfi", "-i", "sine=frequency=1000:sample_rate=44100:duration=1"
];

test("remuxes a compatible H.264/AAC MP4 without re-encoding", async t => {
  const fixture = await createFixture(t, "compatible.mp4", [
    ...commonInputs,
    "-c:v", "libx264", "-profile:v", "baseline", "-bf", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-profile:a", "aac_low", "-b:a", "128k", "-movflags", "+faststart"
  ]);
  const prepared = await prepareWhatsAppVideo(fixture.inputPath);
  try {
    assert.equal(prepared.mode, "remux");
    const output = await probe(prepared.mediaPath);
    const video = output.streams.find(stream => stream.codec_type === "video");
    const audio = output.streams.find(stream => stream.codec_type === "audio");
    assert.equal(video.codec_name, "h264");
    assert.equal(video.pix_fmt, "yuv420p");
    assert.equal(Number(video.has_b_frames), 0);
    assert.match(video.profile, /baseline|main/i);
    assert.equal(audio.codec_name, "aac");
    assert.equal(audio.profile, "LC");
    assert.equal(prepared.metadata.width, 320);
    assert.equal(prepared.metadata.height, 240);
    assert.equal(prepared.metadata.seconds, 1);
  } finally {
    await prepared.cleanup();
  }
  await assert.rejects(stat(prepared.mediaPath));
});

test("falls back to transcode when a compatible input fails during remux", async t => {
  const fixture = await createFixture(t, "remux-fallback.mp4", [
    ...commonInputs,
    "-c:v", "libx264", "-profile:v", "baseline", "-bf", "0", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-profile:a", "aac_low", "-b:a", "128k"
  ]);

  const wrapperPath = path.join(fixture.directory, "ffmpeg-remux-fails.mjs");
  await writeFile(wrapperPath, [
    "#!/usr/bin/env node",
    'import { spawnSync } from "node:child_process";',
    'const args = process.argv.slice(2);',
    'if (args.includes("copy")) process.exit(17);',
    'const result = spawnSync("ffmpeg", args, { stdio: "inherit" });',
    'process.exit(result.status ?? 1);',
    ""
  ].join("\n"));
  await chmod(wrapperPath, 0o755);

  const prepared = await prepareWhatsAppVideo(fixture.inputPath, {
    ffmpegPath: wrapperPath
  });
  try {
    assert.equal(prepared.mode, "transcode");
    const output = await probe(prepared.mediaPath);
    const video = output.streams.find(stream => stream.codec_type === "video");
    assert.equal(video.codec_name, "h264");
    assert.equal(video.pix_fmt, "yuv420p");
    assert.equal(Number(video.has_b_frames), 0);
  } finally {
    await prepared.cleanup();
  }
});

test("transcodes an incompatible MP4 video stream to WhatsApp-compatible H.264/AAC", async t => {
  const fixture = await createFixture(t, "mpeg4-source.mp4", [
    ...commonInputs,
    "-c:v", "mpeg4", "-q:v", "5",
    "-c:a", "aac", "-b:a", "96k"
  ]);
  const prepared = await prepareWhatsAppVideo(fixture.inputPath);
  try {
    assert.equal(prepared.mode, "transcode");
    const output = await probe(prepared.mediaPath);
    const video = output.streams.find(stream => stream.codec_type === "video");
    const audio = output.streams.find(stream => stream.codec_type === "audio");
    assert.equal(video.codec_name, "h264");
    assert.equal(video.pix_fmt, "yuv420p");
    assert.equal(Number(video.has_b_frames), 0);
    assert.match(video.profile, /baseline/i);
    assert.equal(audio.codec_name, "aac");
    assert.equal(audio.profile, "LC");
    assert.equal(audio.sample_rate, "44100");
    assert.equal(Number(audio.channels), 2);
    assert.match(output.format.format_name, /mp4/);
  } finally {
    await prepared.cleanup();
  }
});

test("rejects media without a video stream", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-audio-only-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "audio.m4a");
  await run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=1000:duration=1", "-c:a", "aac", inputPath]);
  await assert.rejects(prepareWhatsAppVideo(inputPath), /faixa de vídeo/i);
});

test("forces the MP4 MIME type and derives video metadata from the normalized file", () => {
  assert.deepEqual(buildWhatsAppVideoMediaOptions(
    { mimetype: "video/webm", seconds: 0, width: 0, height: 0, fileName: "clip.webm" },
    { mimetype: "video/webm", filename: "clip.webm" },
    { seconds: 4, width: 640, height: 360 }
  ), {
    Mimetype: "video/mp4",
    Seconds: 4,
    Width: 640,
    Height: 360,
    FileName: "clip.mp4"
  });
});

test("keeps a video-only source playable without inventing an audio track", async t => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-video-only-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const inputPath = path.join(directory, "silent.mp4");
  await run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=320x240:rate=24:duration=1",
    "-c:v", "mpeg4", "-q:v", "5", "-an", inputPath
  ]);
  const prepared = await prepareWhatsAppVideo(inputPath);
  try {
    const output = await probe(prepared.mediaPath);
    assert.equal(output.streams.filter(stream => stream.codec_type === "video").length, 1);
    assert.equal(output.streams.filter(stream => stream.codec_type === "audio").length, 0);
    assert.equal(output.streams.find(stream => stream.codec_type === "video").codec_name, "h264");
  } finally {
    await prepared.cleanup();
  }
});
