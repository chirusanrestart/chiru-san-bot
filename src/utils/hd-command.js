import { downloadMedia } from "./download.js";
import { runFFmpegHD } from "../services/ffmpeg.js";
import { processMedia, isMelissaApiConfigured } from "../services/melissaApi.js";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createMessageMediaReferenceKey } from "../services/mediaReferenceKey.js";

export async function executeHDVariant(sock, msg, variant = "balanced") {
    const jid = msg.key.remoteJid;
    const quoted = msg.message?.extendedTextMessage?.contextInfo?.quotedMessage;
    const image = quoted?.imageMessage || msg.message?.imageMessage;
    const profiles = {
        balanced: { label: "HD equilibrado", emoji: "🌈✨", mode: "balanced" },
        anime: { label: "HD Anime", emoji: "🎨", mode: "anime" },
        sharp: { label: "HD Nitidez", emoji: "🔎", mode: "sharp" },
        vivid: { label: "HD Cores", emoji: "🌈", mode: "vivid" },
        natural: { label: "HD Natural", emoji: "📷", mode: "natural" },
        beauty: { label: "HD Beleza", emoji: "✨", mode: "beauty" }
    };
    const profile = profiles[variant] || profiles.balanced;
    if (!image) {
        await sock.sendMessage(jid, { text: "❌ Envie ou responda uma imagem com o comando HD." });
        return;
    }
    const caption = profile.emoji + " " + profile.label + " • imagem realçada";
    const cacheReferenceKey = createMessageMediaReferenceKey(
        msg,
        "hd",
        "image",
        {
            profile: profile.mode,
            caption,
            mimetype: "image/jpeg",
            pipeline: "hd-profile-v1"
        }
    );

    if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
        try {
            const cached = await sock.sendCachedMedia(
                jid,
                "image",
                cacheReferenceKey,
                { Mimetype: "image/jpeg", Caption: caption }
            );
            if (cached?.cacheHit) {
                console.log("[media-reference-cache] HIT ." + (profile.mode === "balanced" ? "hd" : "hd" + Object.keys(profiles).indexOf(variant)));
                return;
            }
        } catch (cacheError) {
            console.warn("[media-reference-cache] Lookup HD falhou; seguindo o processamento normal:", cacheError.message);
        }
    }

    await sock.sendMessage(jid, { text: `${profile.emoji} Aplicando ${profile.label} sem exagerar...` });
    const sendHDImage = async image => {
        const payload = { image, caption };
        if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
            payload.mediaCacheKey = cacheReferenceKey;
        }
        return sock.sendMessage(jid, payload);
    };
    const id = randomUUID();
    const input = `./temp/${id}.jpg`;
    const output = `./temp/${id}_hd.jpg`;
    try {
        await fs.mkdir("./temp", { recursive: true });

        const media = await downloadMedia(image, "image");
        if (isMelissaApiConfigured()) {
            try {
                const remote = await processMedia("hd", media, { profile: profile.mode });
                await sendHDImage(remote.data);
                return;
            } catch (remoteError) {
                console.warn("[Melissa API/" + profile.label + "] Falhou; usando processamento local:", remoteError.message);
            }
        }
        await fs.writeFile(input, media);
        await runFFmpegHD(input, output, profile.mode);
        const result = await fs.readFile(output);
        await sendHDImage(result);
    } catch (error) {
        console.error(`Erro ${profile.label}:`, error);
        await sock.sendMessage(jid, { text: "❌ Não consegui processar essa imagem. Tenta outra foto." });
    } finally {
        await fs.unlink(input).catch(() => {});
        await fs.unlink(output).catch(() => {});
    }
}
