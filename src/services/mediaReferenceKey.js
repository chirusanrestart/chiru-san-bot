import { createHash } from "node:crypto";

function normalizeForKey(value) {
    if (Array.isArray(value)) {
        return value.map(normalizeForKey);
    }
    if (value && typeof value === "object") {
        if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
            return {
                type: "bytes",
                sha256: createHash("sha256").update(value).digest("hex")
            };
        }
        const normalized = {};
        for (const key of Object.keys(value).sort()) {
            if (value[key] !== undefined) normalized[key] = normalizeForKey(value[key]);
        }
        return normalized;
    }
    if (typeof value === "number" && !Number.isFinite(value)) return null;
    return value;
}

export function createMediaReferenceKey({ operation, identity, options = {} } = {}) {
    if (typeof operation !== "string" || !operation.trim()) return null;
    if (!identity || typeof identity !== "object" || Array.isArray(identity)) return null;

    const payload = JSON.stringify(normalizeForKey({
        version: 1,
        operation: operation.trim(),
        identity,
        options
    }));

    return createHash("sha256")
        .update("chiru-whatsapp-media-reference-v1\0")
        .update(payload)
        .digest("hex");
}

export function getMessageMediaSourceIdentity(msg, mediaType) {
    const key = msg?.key;
    const contextInfo = msg?.message?.extendedTextMessage?.contextInfo;
    const quotedMessage = contextInfo?.quotedMessage;
    const quotedMessageId = contextInfo?.stanzaId || contextInfo?.stanzaID;
    const isQuoted = Boolean(quotedMessage && quotedMessageId);

    const messageId = isQuoted ? quotedMessageId : key?.id;
    const chatJid = (isQuoted && contextInfo?.remoteJid) || key?.remoteJid;
    if (typeof messageId !== "string" || !messageId.trim()) return null;
    if (typeof chatJid !== "string" || !chatJid.trim()) return null;
    if (typeof mediaType !== "string" || !mediaType.trim()) return null;

    return {
        chatJid,
        messageId,
        participant: isQuoted
            ? String(contextInfo?.participant || "")
            : String(key?.participant || ""),
        mediaType: mediaType.trim()
    };
}

export function createMessageMediaReferenceKey(msg, operation, mediaType, options = {}) {
    const identity = getMessageMediaSourceIdentity(msg, mediaType);
    if (!identity) return null;
    return createMediaReferenceKey({ operation, identity, options });
}

function normalizeMediaSourceUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;

    try {
        const url = new URL(rawUrl.trim());
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        url.hash = "";
        for (const key of [...url.searchParams.keys()]) {
            if (/^(utm_.+|fbclid|gclid|igshid)$/i.test(key)) {
                url.searchParams.delete(key);
            }
        }
        url.searchParams.sort();
        return url.toString();
    } catch {
        return null;
    }
}

export function createUrlMediaReferenceKey(rawUrl, operation, mediaType, options = {}) {
    const sourceUrl = normalizeMediaSourceUrl(rawUrl);
    if (!sourceUrl || typeof mediaType !== "string" || !mediaType.trim()) return null;
    return createMediaReferenceKey({
        operation,
        identity: {
            sourceUrl,
            mediaType: mediaType.trim()
        },
        options
    });
}
