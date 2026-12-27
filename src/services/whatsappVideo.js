import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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

function isWhatsAppCompatibleMp4(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const videoStreams = streams.filter(stream =>
    stream?.codec_type === "video" && Number(stream?.disposition?.attached_pic || 0) !== 1
  );
  const audioStreams = streams.filter(stream => stream?.codec_type === "audio");
  const video = videoStreams[0];
  const audio = audioStreams[0];
  const formatNames = String(probe?.format?.format_name || "").split(",");
  const profile = String(video?.profile || "").toLowerCase();
  const allowedProfile = profile === "baseline" || profile === "constrained baseline" || profile === "main";
  const videoCompatible = Boolean(
    video &&
    video.codec_name === "h264" &&
    allowedProfile &&
    video.pix_fmt === "yuv420p" &&
    Number(video.has_b_frames) === 0
  );
  const audioCompatible = audioStreams.length === 0 || Boolean(
    audioStreams.length === 1 &&
    audio?.codec_name === "aac" &&
    String(audio?.profile || "").toLowerCase() === "lc" &&
    Number(audio?.channels) >= 1 && Number(audio?.channels) <= 2 &&
    [44100, 48000].includes(Number(audio?.sample_rate))
  );

  return formatNames.includes("mp4") && videoCompatible && audioCompatible;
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
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 180_000;
  const inputProbe = await probeVideo(inputPath, ffprobePath, Math.min(timeoutMs, 30_000));
  const streams = Array.isArray(inputProbe?.streams) ? inputProbe.streams : [];
  const video = streams.find(stream =>
    stream?.codec_type === "video" && Number(stream?.disposition?.attached_pic || 0) !== 1
  );
  if (!video) throw new Error("O arquivo não contém uma faixa de vídeo válida.");

  let mode = isWhatsAppCompatibleMp4(inputProbe) ? "remux" : "transcode";
  const directory = await mkdtemp(path.join(os.tmpdir(), "chiru-whatsapp-video-"));
  const outputPath = path.join(directory, "video.mp4");

  try {
    const audio = streams.find(stream => stream?.codec_type === "audio");

    const buildArgs = selectedMode => {
      const args = [
        "-hide_banner", "-loglevel", "error", "-y",
        "-i", inputPath,
        "-map", `0:${video.index}`,
        "-map_metadata", "0",
        "-sn", "-dn"
      ];
      if (audio) args.push("-map", `0:${audio.index}`);

      if (selectedMode === "remux") {
        args.push("-c", "copy");
      } else {
        args.push(
          "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,format=yuv420p",
          "-c:v", "libx264",
          "-preset", "veryfast",
          "-crf", "23",
          "-profile:v", "baseline",
          "-bf", "0",
          "-pix_fmt", "yuv420p",
          "-c:a", "aac",
          "-profile:a", "aac_low",
          "-b:a", "128k",
          "-ar", "44100",
          "-ac", "2"
        );
      }

      args.push("-movflags", "+faststart", "-f", "mp4", outputPath);
      return args;
    };

    const validateOutput = async () => {
      const outputStat = await stat(outputPath);
      if (!outputStat.isFile() || outputStat.size <= 0) {
        throw new Error("FFmpeg não gerou um MP4 válido.");
      }

      const probe = await probeVideo(
        outputPath,
        ffprobePath,
        Math.min(timeoutMs, 30_000)
      );
      if (!isWhatsAppCompatibleMp4(probe)) {
        throw new Error("O MP4 preparado ainda não atende ao perfil H.264/AAC compatível com WhatsApp.");
      }

      const outputStreams = Array.isArray(probe?.streams) ? probe.streams : [];
      return {
        probe,
        video: outputStreams.find(stream =>
          stream?.codec_type === "video" &&
          Number(stream?.disposition?.attached_pic || 0) !== 1
        ),
        audio: outputStreams.find(stream => stream?.codec_type === "audio")
      };
    };

    let validated;

    if (mode === "remux") {
      try {
        await run(ffmpegPath, buildArgs("remux"), { timeoutMs });
        validated = await validateOutput();
      } catch (remuxError) {
        mode = "transcode";
        console.warn(
          "[Whatsmeow] Remux falhou; ativando Transcode de reserva:",
          remuxError?.message || remuxError
        );
        await rm(outputPath, { force: true });
        await run(ffmpegPath, buildArgs("transcode"), { timeoutMs });
        validated = await validateOutput();
      }
    } else {
      await run(ffmpegPath, buildArgs("transcode"), { timeoutMs });
      validated = await validateOutput();
    }

    const { probe: outputProbe, video: outputVideo, audio: outputAudio } = validated;
    const duration = Number(outputProbe?.format?.duration || outputVideo?.duration || 0);

    return {
      mediaPath: outputPath,
      mode,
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
