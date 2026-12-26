/**
 * Converts the public whatsmeow-node message event into the message shape
 * consumed by Chiru San's existing command handler.
 *
 * This module intentionally has no transport dependency so it can be tested
 * without starting a WhatsApp session.
 */

function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeWhatsmeowMessage(event) {
    if (!isRecord(event) || !isRecord(event.info) || !isRecord(event.message)) {
        return null;
    }

    const { info, message } = event;
    const remoteJid = typeof info.chat === "string" ? info.chat.trim() : "";
    const id = typeof info.id === "string" ? info.id.trim() : "";

    if (!remoteJid || !id) {
        return null;
    }

    const isGroup = info.isGroup === true || remoteJid.endsWith("@g.us");
    const sender = typeof info.sender === "string" && info.sender.trim()
        ? info.sender.trim()
        : undefined;

    const senderAlt = typeof info.senderAlt === "string" && info.senderAlt.trim()
        ? info.senderAlt.trim()
        : undefined;

    const key = {
        remoteJid,
        id,
        fromMe: info.isFromMe === true
    };

    if (isGroup && sender) {
        key.participant = sender;
    }

    if (isGroup && senderAlt) {
        key.participantAlt = senderAlt;
    }

    const timestamp = typeof info.timestamp === "number" && Number.isFinite(info.timestamp)
        ? info.timestamp
        : undefined;

    const normalized = {
        key,
        message,
        messageTimestamp: timestamp,
        pushName: typeof info.pushName === "string" ? info.pushName : ""
    };

    if (isGroup && sender) {
        normalized.participant = sender;
    }

    return normalized;
}
