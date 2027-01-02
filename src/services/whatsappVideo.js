import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVICE_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_MP4_REMUX_PATH = path.resolve(SERVICE_DIRECTORY, "../../media-engine/dist/chiru-mp4-remux");

function run(command, args, { timeoutMs = 180_000, maxOutputBytes = 2 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    let stdout = Buffer.alloc(0);
    let stderr = "";
    let settled = false;
    let timeout;

    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      error ? reject(error) : resolve(value);
    };

    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      finish(error);
      return;
    }

    timeout = setTimeout(() => {
      child.kill("SIGTERM");
      const forceKill = setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 1500);
      forceKill.unref?.();
      finish(new Error(`${command} excedeu o tempo limite de ${timeoutMs} ms.`));
    }, timeoutMs);
    timeout.unref?.();

    child.stdout.on("data", chunk => {
      if (stdout.length + chunk.length > maxOutputBytes) {
        child.kill("SIGTERM");
        finish(new Error(`${command} excedeu o limite de saída.`));
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", chunk => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.once("error", finish);
    child.once("close", (code, signal) => {
      if (code === 0) finish(null, stdout);
      else finish(new Error(stderr.trim() || `${command} encerrou com código ${code}${signal ? ` (${signal})` : ""}.`));
    });
  });
}

async function probeVideo(filePath, ffprobePath, timeoutMs) {
  const output = await run(ffprobePath, [
    "-v", "error",
    "-show_entries",
    "stream=index,codec_type,codec_name,profile,pix_fmt,has_b_frames,width,height,duration,sample_rate,channels:stream_disposition=attached_pic:format=format_name,duration",
    "-of", "json",
    filePath
  ], { timeoutMs, maxOutputBytes: 1024 * 1024 });
  return JSON.parse(output.toString("utf8"));
}

function firstPositiveUint32(...values) {
  for (const value of values) {
    const number = Number(value);
    if (Number.isInteger(number) && number > 0 && number <= 0xffffffff) return number;
  }
  return 0;
}

function normalizeMp4Filename(value) {
  const original = String(value || "video.mp4").replace(/[\\/\r\n"]/g, "_").trim().slice(0, 180) || "video.mp4";
  const withoutExtension = original.replace(/\.[^.]+$/, "");
  return `${withoutExtension || "video"}.mp4`;
}

export function buildWhatsAppVideoMediaOptions(content = {}, media = {}, metadata = {}) {
  return {
    Mimetype: "video/mp4",
    Seconds: firstPositiveUint32(content.seconds, media?.seconds, metadata.seconds),
    Width: firstPositiveUint32(content.width, media?.width, metadata.width),
    Height: firstPositiveUint32(content.height, media?.height, metadata.height),
    FileName: normalizeMp4Filename(content.fileName || media?.fileName || media?.filename || "video.mp4")
  };
}

export async function prepareWhatsAppVideo(inputPath, options = {}) {
  if (typeof inputPath !== "string" || !inputPath.trim()) {
    throw new TypeError("O caminho do vídeo precisa ser uma string não vazia.");
  }

  const ffmpegPath = options.ffmpegPath || process.env.FFMPEG_PATH || "ffmpeg";
  const ffprobePath = options.ffprobePath || process.env.FFPROBE_PATH || "ffprobe";
  const mp4RemuxPath = options.mp4RemuxPath ||
    process.env.CHIRU_MP4_REMUX_BIN ||
    DEFAULT_MP4_REMUX_PATH;
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 180_000;
  const inputProbe = await probeVideo(inputPath, ffprobePath, Math.min(timeoutMs, 30_000));
  const streams = Array.isArray(inputProbe?.streams) ? inputProbe.streams : [];
  const video = streams.find(stream =>
    stream?.codec_type === "video" && Number(stream?.disposition?.attached_pic || 0) !== 1
  );
  if (!video) throw new Error("O arquivo não contém uma faixa de vídeo válida.");

  const inputFormats = String(inputProbe?.format?.format_name || "").split(",");
  if (!inputFormats.includes("mp4")) {
    throw new Error("O arquivo precisa estar em MP4; conversão de vídeo está desativada.");
  }
  const mode = "remux";
  const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-whatsapp-video-"));
  const outputPath = path.join(directory, "video.mp4");

  try {
    const audio = streams.find(stream => stream?.codec_type === "audio");

    const buildArgs = () => {
      const args = [
        "-hide_banner", "-loglevel", "error", "-y",
        "-i", inputPath,
        "-map", `0:${video.index}`,
        "-map_metadata", "0",
        "-sn", "-dn"
      ];
      if (audio) args.push("-map", `0:${audio.index}`);
      args.push("-c", "copy", "-movflags", "+faststart", "-f", "mp4", outputPath);
      return args;
    };

    const validateOutput = async () => {
      const outputStat = await stat(outputPath);
      if (!outputStat.isFile() || outputStat.size <= 0) {
        throw new Error("O remuxer não gerou um MP4 válido.");
      }

      const probe = await probeVideo(
        outputPath,
        ffprobePath,
        Math.min(timeoutMs, 30_000)
      );
      const outputStreams = Array.isArray(probe?.streams) ? probe.streams : [];
      const outputVideo = outputStreams.find(stream =>
        stream?.codec_type === "video" &&
        Number(stream?.disposition?.attached_pic || 0) !== 1
      );
      const outputAudio = outputStreams.find(stream => stream?.codec_type === "audio");
      const outputFormats = String(probe?.format?.format_name || "").split(",");
      if (!outputFormats.includes("mp4") || !outputVideo) {
        throw new Error("O arquivo remuxado não contém um MP4 com faixa de vídeo válida.");
      }

      return { probe, video: outputVideo, audio: outputAudio };
    };

    let backend = "mp4v2";
    let validated;
    try {
      await run(mp4RemuxPath, [inputPath, outputPath], { timeoutMs });
      validated = await validateOutput();
    } catch (mp4v2Error) {
      await rm(outputPath, { force: true }).catch(() => {});
      console.warn(
        `[Whatsmeow/Video] MP4v2 falhou; tentando FFmpeg com -c copy: ${mp4v2Error.message}`
      );
      try {
        await run(ffmpegPath, buildArgs(), { timeoutMs });
        validated = await validateOutput();
        backend = "ffmpeg";
      } catch (ffmpegError) {
        throw new Error(
          `MP4v2 falhou: ${mp4v2Error.message}; FFmpeg -c copy também falhou: ${ffmpegError.message}`,
          { cause: ffmpegError }
        );
      }
    }
    const { probe: outputProbe, video: outputVideo, audio: outputAudio } = validated;
    const videoDuration = Number(outputVideo?.duration);
    const containerDuration = Number(outputProbe?.format?.duration);
    const duration = Number.isFinite(videoDuration) && videoDuration > 0
      ? videoDuration
      : containerDuration;

    return {
      mediaPath: outputPath,
      mode,
      backend,
      metadata: {
        seconds: Number.isFinite(duration) && duration > 0 ? Math.max(1, Math.ceil(duration)) : 0,
        width: firstPositiveUint32(outputVideo?.width),
        height: firstPositiveUint32(outputVideo?.height),
        videoCodec: String(outputVideo?.codec_name || ""),
        audioCodec: String(outputAudio?.codec_name || "")
      },
      cleanup: () => rm(directory, { recursive: true, force: true })
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
