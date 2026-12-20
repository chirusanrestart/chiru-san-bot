import path from "node:path";
import {
    importLegacyGachaJsonOnce,
    readGachaRecord,
    transactGachaRecords
} from "./gachaDatabase.js";

const statePath = path.resolve(process.env.GROUP_RANKINGS_FILE?.trim() || "data/group-rankings.json");
const NAMESPACE = "group-ranking";
const FLUSH_DELAY_MS = 750;
const MAX_RANK_LIMIT = 30;
const BOT_PARTICIPANT_ID = "chiru-san-bot@bot";
const BOT_DISPLAY_NAME = "Chiru-san Bot";

let imported = false;
let flushTimer = null;
let writeQueue = Promise.resolve();
const groupCache = new Map();
const dirtyGroups = new Set();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("group-rankings-json-import-v1", statePath, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
            || !parsed.groups || typeof parsed.groups !== "object" || Array.isArray(parsed.groups)) {
            throw new Error("O arquivo de ranking precisa conter um objeto JSON com grupos.");
        }
        return Object.entries(parsed.groups).map(([groupJid, value]) => ({
            namespace: NAMESPACE, key: groupJid, value
        }));
    });
    imported = true;
}

async function loadGroup(groupJid) {
    ensureImported();
    if (!groupCache.has(groupJid)) {
        const stored = readGachaRecord(NAMESPACE, groupJid);
        groupCache.set(groupJid, stored && typeof stored === "object" ? stored : null);
    }
    return groupCache.get(groupJid);
}

function cleanDisplayName(value) {
    if (typeof value !== "string") return "";
    return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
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
    return String(message?.conversation || message?.extendedTextMessage?.text
        || message?.imageMessage?.caption || message?.videoMessage?.caption || "");
}

function getMessageType(message) {
    if (typeof message?.conversation === "string" || typeof message?.extendedTextMessage?.text === "string") {
        return "text";
    }
    const knownTypes = [
        ["imageMessage", "image"], ["videoMessage", "video"], ["audioMessage", "audio"],
        ["stickerMessage", "sticker"], ["documentMessage", "document"],
        ["contactMessage", "contact"], ["contactsArrayMessage", "contact"],
        ["locationMessage", "location"], ["liveLocationMessage", "location"],
        ["reactionMessage", "reaction"], ["pollCreationMessage", "poll"],
        ["pollCreationMessageV2", "poll"], ["pollCreationMessageV3", "poll"],
        ["pollUpdateMessage", "poll"], ["buttonsResponseMessage", "interactive"],
        ["listResponseMessage", "interactive"], ["templateButtonReplyMessage", "interactive"],
        ["interactiveResponseMessage", "interactive"]
    ];
    for (const [field, type] of knownTypes) if (message?.[field]) return type;
    if (message?.protocolMessage || message?.senderKeyDistributionMessage || message?.messageContextInfo) return null;
    return message && Object.keys(message).length ? "other" : null;
}

function getMessageTime(value) {
    let timestamp = value;
    if (timestamp && typeof timestamp.toNumber === "function") timestamp = timestamp.toNumber();
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric) || numeric <= 0) return new Date().toISOString();
    const milliseconds = numeric < 1e12 ? numeric * 1000 : numeric;
    const date = new Date(milliseconds);
    return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function increment(counter, key) {
    counter[key] = (Number(counter[key]) || 0) + 1;
}

function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushGroupRankings().catch(error => {
            console.error("❌ Não consegui salvar o ranking dos grupos:", error?.message || error);
        });
    }, FLUSH_DELAY_MS);
    flushTimer.unref?.();
}

export async function recordGroupMessage(msg) {
    const groupJid = msg?.key?.remoteJid;
    const isBotMessage = msg?.key?.fromMe === true;
    const participantJid = isBotMessage
        ? BOT_PARTICIPANT_ID
        : msg?.key?.participant || msg?.participant || msg?.key?.participantAlt;

    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")
        || typeof participantJid !== "string" || !participantJid.includes("@")
        || !msg?.message || typeof msg.message !== "object") return false;

    const payload = getMessagePayload(msg.message);
    const messageType = getMessageType(payload);
    if (!messageType) return false;

    const now = getMessageTime(msg.messageTimestamp);
    let group = await loadGroup(groupJid);
    if (!group) {
        group = {
            id: groupJid,
            totalMessages: 0,
            firstMessageAt: now,
            lastMessageAt: now,
            messageTypes: {},
            members: {}
        };
        groupCache.set(groupJid, group);
    }

    if (!group.messageTypes || typeof group.messageTypes !== "object" || Array.isArray(group.messageTypes)) group.messageTypes = {};
    if (!group.members || typeof group.members !== "object" || Array.isArray(group.members)) group.members = {};

    const member = group.members[participantJid] || (group.members[participantJid] = {
        id: participantJid,
        name: "",
        messages: 0,
        commands: 0,
        firstMessageAt: now,
        lastMessageAt: now,
        messageTypes: {},
        isBot: isBotMessage
    });

    if (isBotMessage) {
        member.name = BOT_DISPLAY_NAME;
        member.isBot = true;
    }
    if (!member.messageTypes || typeof member.messageTypes !== "object" || Array.isArray(member.messageTypes)) member.messageTypes = {};

    const name = isBotMessage ? BOT_DISPLAY_NAME : cleanDisplayName(msg.pushName);
    if (name) member.name = name;

    group.totalMessages = (Number(group.totalMessages) || 0) + 1;
    member.messages = (Number(member.messages) || 0) + 1;
    increment(group.messageTypes, messageType);
    increment(member.messageTypes, messageType);
    if (getMessageText(payload).trimStart().startsWith(".")) member.commands = (Number(member.commands) || 0) + 1;

    group.firstMessageAt ||= now;
    group.lastMessageAt = now;
    member.firstMessageAt ||= now;
    member.lastMessageAt = now;

    dirtyGroups.add(groupJid);
    scheduleFlush();
    return true;
}

export async function getGroupRanking(groupJid, limit = 10) {
    const group = await loadGroup(groupJid);
    const requestedLimit = Number(limit);
    const safeLimit = Number.isFinite(requestedLimit)
        ? Math.min(MAX_RANK_LIMIT, Math.max(1, Math.floor(requestedLimit)))
        : 10;

    if (!group || typeof group !== "object") {
        return {
            groupId: groupJid, totalMessages: 0, membersTracked: 0,
            firstMessageAt: null, lastMessageAt: null, messageTypes: {}, members: []
        };
    }

    const members = group.members && typeof group.members === "object" && !Array.isArray(group.members)
        ? Object.entries(group.members)
        : [];
    const allMembers = members
        .filter(([, member]) => member && typeof member === "object")
        .map(([memberJid, member]) => ({
            id: member.id || memberJid,
            name: member.isBot ? BOT_DISPLAY_NAME : (member.name || ""),
            isBot: member.isBot === true || memberJid === BOT_PARTICIPANT_ID,
            messages: Number(member.messages) || 0,
            commands: Number(member.commands) || 0,
            firstMessageAt: member.firstMessageAt || null,
            lastMessageAt: member.lastMessageAt || null,
            messageTypes: { ...(member.messageTypes || {}) }
        }))
        .sort((left, right) => right.messages - left.messages || String(left.id).localeCompare(String(right.id)));

    return {
        groupId: groupJid,
        totalMessages: Number(group.totalMessages) || 0,
        membersTracked: allMembers.length,
        firstMessageAt: group.firstMessageAt || null,
        lastMessageAt: group.lastMessageAt || null,
        messageTypes: { ...(group.messageTypes || {}) },
        members: allMembers.slice(0, safeLimit)
    };
}

export async function flushGroupRankings() {
    ensureImported();
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (!dirtyGroups.size) return false;

    const operation = writeQueue.then(() => {
        const snapshot = [...dirtyGroups].map(groupJid => [groupJid, groupCache.get(groupJid)]);
        transactGachaRecords(tx => {
            for (const [groupJid, group] of snapshot) {
                if (group) tx.set(NAMESPACE, groupJid, group);
            }
        });
        for (const [groupJid] of snapshot) dirtyGroups.delete(groupJid);
        return true;
    });
    writeQueue = operation.catch(() => {});
    operation.finally(() => {
        if (dirtyGroups.size) scheduleFlush();
    }).catch(() => {});
    return operation;
}
