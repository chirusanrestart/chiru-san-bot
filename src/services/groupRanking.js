import { requestDatabase } from "../database/client.js";

const MAX_RANK_LIMIT = 30;
const BOT_PARTICIPANT_ID = "chiru-san-bot@bot";
const BOT_DISPLAY_NAME = "Chiru-san Bot";

function cleanDisplayName(value) {
    if (typeof value !== "string") return "";
    return value
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
}

function getMessagePayload(message) {
    let payload = message;
    for (let depth = 0; depth < 5 && payload; depth++) {
        const nested = payload.ephemeralMessage?.message
            || payload.viewOnceMessage?.message
            || payload.viewOnceMessageV2?.message
            || payload.documentWithCaptionMessage?.message;
        if (!nested) break;
        payload = nested;
    }
    return payload;
}

function getMessageText(message) {
    return String(
        message?.conversation
        || message?.extendedTextMessage?.text
        || message?.imageMessage?.caption
        || message?.videoMessage?.caption
        || ""
    );
}

function getMessageType(message) {
    if (
        typeof message?.conversation === "string" ||
        typeof message?.extendedTextMessage?.text === "string"
    ) return "text";

    const knownTypes = [
        ["imageMessage", "image"],
        ["videoMessage", "video"],
        ["audioMessage", "audio"],
        ["stickerMessage", "sticker"],
        ["documentMessage", "document"],
        ["contactMessage", "contact"],
        ["contactsArrayMessage", "contact"],
        ["locationMessage", "location"],
        ["liveLocationMessage", "location"],
        ["reactionMessage", "reaction"],
        ["pollCreationMessage", "poll"],
        ["pollCreationMessageV2", "poll"],
        ["pollCreationMessageV3", "poll"],
        ["pollUpdateMessage", "poll"],
        ["buttonsResponseMessage", "interactive"],
        ["listResponseMessage", "interactive"],
        ["templateButtonReplyMessage", "interactive"],
        ["interactiveResponseMessage", "interactive"]
    ];

    for (const [field, type] of knownTypes) {
        if (message?.[field]) return type;
    }

    if (
        message?.protocolMessage ||
        message?.senderKeyDistributionMessage ||
        message?.messageContextInfo
    ) return null;

    return message && Object.keys(message).length ? "other" : null;
}

function getMessageTime(value) {
    let timestamp = value;
    if (timestamp && typeof timestamp.toNumber === "function") {
        timestamp = timestamp.toNumber();
    }

    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric) || numeric <= 0) return new Date().toISOString();

    const milliseconds = numeric < 1e12 ? numeric * 1000 : numeric;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime())
        ? new Date().toISOString()
        : date.toISOString();
}

export async function recordGroupMessage(msg) {
    const groupJid = msg?.key?.remoteJid;
    const isBotMessage = msg?.key?.fromMe === true;
    const participantJid = isBotMessage
        ? BOT_PARTICIPANT_ID
        : msg?.key?.participant || msg?.participant || msg?.key?.participantAlt;

    if (
        typeof groupJid !== "string" ||
        !groupJid.endsWith("@g.us") ||
        typeof participantJid !== "string" ||
        !participantJid.includes("@") ||
        !msg?.message ||
        typeof msg.message !== "object"
    ) return false;

    const payload = getMessagePayload(msg.message);
    const messageType = getMessageType(payload);
    if (!messageType) return false;

    const isCommand = getMessageText(payload).trimStart().startsWith(".");
    const timestamp = getMessageTime(msg.messageTimestamp);
    const displayName = isBotMessage ? BOT_DISPLAY_NAME : cleanDisplayName(msg.pushName);

    return requestDatabase("ranking.record", {
        groupJid,
        participantJid,
        displayName,
        isBot: isBotMessage,
        messageType,
        timestamp,
        isCommand
    });
}

export async function getGroupRanking(groupJid, limit = 10) {
    const requestedLimit = Number(limit);
    const safeLimit = Number.isFinite(requestedLimit)
        ? Math.min(MAX_RANK_LIMIT, Math.max(1, Math.floor(requestedLimit)))
        : 10;

    return requestDatabase("ranking.get", {
        groupJid,
        limit: safeLimit
    });
}

export async function flushGroupRankings() {
    return requestDatabase("ranking.flush");
}
