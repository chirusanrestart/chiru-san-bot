import { createMediaReferenceKey, createMessageMediaReferenceKey } from "./mediaReferenceKey.js";
import { sendStickerBatch } from "./stickerTransport.js";
import { sendStickerPack } from "./stickerPack.js";

const isReferenceKey = value =>
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function createLoteImageReferenceKey(msg, requester) {
    return createMessageMediaReferenceKey(
        msg,
        "lote-sticker-image",
        "image",
        {
            animated: false,
            mimetype: "image/webp",
            packname: "Chiru-san-bot",
            publisher: String(requester || "usuário").trim(),
            pipeline: "lote-image-to-sticker-v1"
        }
    );
}

export function createLotePackReferenceKey(sourceReferenceKeys, options = {}) {
    if (
        !Array.isArray(sourceReferenceKeys) ||
        sourceReferenceKeys.length === 0 ||
        sourceReferenceKeys.some(key => !isReferenceKey(key))
    ) {
        return null;
    }

    return createMediaReferenceKey({
        operation: "lote-sticker-pack",
        identity: {
            sourceReferenceKeys
        },
        options: {
            pipeline: "lote-sticker-pack-v1",
            name: options.name || "",
            publisher: options.publisher || "",
            description: options.description || ""
        }
    });
}

export async function sendLoteStickerPack(
    sock,
    jid,
    stickers,
    options,
    sourceReferenceKeys,
    sendAsPack = sendStickerPack
) {
    const cacheReferenceKey = createLotePackReferenceKey(sourceReferenceKeys, options);

    if (cacheReferenceKey && typeof sock?.sendCachedMedia === "function") {
        try {
            const cached = await sock.sendCachedMedia(
                jid,
                "sticker-pack",
                cacheReferenceKey
            );

            if (cached?.cacheHit) {
                console.log("[media-reference-cache] HIT .lote pack");
                return {
                    mode: "cache",
                    sent: stickers.length,
                    cacheHit: true
                };
            }
        } catch (cacheError) {
            console.warn(
                "[media-reference-cache] Lookup .lote falhou; seguindo o envio normal:",
                cacheError.message
            );
        }
    }

    return sendStickerBatch(
        sock,
        jid,
        stickers,
        {
            ...options,
            cacheReferenceKey: cacheReferenceKey || ""
        },
        sendAsPack
    );
}
