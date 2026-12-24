import { createMediaReferenceKey } from "./mediaReferenceKey.js";

export function createStickerPackReferenceKey(query, requester, packOptions = {}) {
    const normalizedQuery = String(query || "")
        .toLocaleLowerCase("pt-BR")
        .replace(/\s+/g, " ").trim();
    if (!normalizedQuery || typeof requester !== "string" || !requester.trim()) {
        return null;
    }

    return createMediaReferenceKey({
        operation: "sticker-pack",
        identity: {
            query: normalizedQuery,
            requester
        },
        options: packOptions
    });
}

export async function sendCachedStickerPack(sock, jid, cacheReferenceKey) {
    if (
        typeof cacheReferenceKey !== "string" ||
        !/^[a-f0-9]{64}$/.test(cacheReferenceKey) ||
        typeof sock?.sendCachedMedia !== "function"
    ) {
        return false;
    }

    try {
        const cached = await sock.sendCachedMedia(
            jid,
            "sticker-pack",
            cacheReferenceKey
        );

        if (cached?.cacheHit) {
            console.log("[media-reference-cache] HIT .pack");
            return true;
        }
    } catch (cacheError) {
        console.warn(
            "[media-reference-cache] Lookup .pack falhou; seguindo a geração normal:",
            cacheError.message
        );
    }

    return false;
}
