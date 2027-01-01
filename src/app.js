// dotenv é opcional: o bot também funciona com variáveis já definidas no ambiente.
try {
    await import("dotenv/config");
} catch (error) {
    if (
        error?.code === "ERR_MODULE_NOT_FOUND" &&
        /dotenv/.test(error.message || "")
    ) {
        console.log("ℹ️ dotenv não instalado; usando as variáveis de ambiente disponíveis.");
    } else {
        throw error;
    }
}

import makeWASocket, {
    fetchLatestBaileysVersion,
    DisconnectReason,
    Browsers,
    makeCacheableSignalKeyStore
} from "@whiskeysockets/baileys";

let fetchLatestWaWebVersion = null;
try {
    const baileysMod = await import("@whiskeysockets/baileys");
    fetchLatestWaWebVersion = baileysMod.fetchLatestWaWebVersion ?? null;
} catch {
    fetchLatestWaWebVersion = null;
}

import P from "pino";
import { Boom } from "@hapi/boom";

import readline from "node:readline";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import CommandHandler from "./handlers/CommandHandler.js";
import { hasInteractiveResponse } from "./services/interactiveResponse.js";
import { recordGroupMessage } from "./services/groupRanking.js";
import { isWelcomeEnabled } from "./services/groupWelcome.js";
import { getMegapackHistory, scanHistoricalMessages, resumeHistoricalScan } from "./services/megapackHistory.js";

import { isEnabled } from "./services/autoSticker.js";
import { importLegacyGachaJsonOnce, readGachaRecords, transactGachaRecords } from "./services/gachaDatabase.js";
import { useSQLiteAuthState } from "./services/baileysAuthStore.js";
import { startWhatsmeowRuntime } from "./services/whatsmeowRuntime.js";
import { buildWhatsAppVideoMediaOptions, prepareWhatsAppVideo } from "./services/whatsappVideo.js";

import { downloadMedia } from "./utils/download.js";

import {
    createSticker,
} from "./services/sticker.js";

import { sendStickerPack } from "./services/stickerPack.js";

import { CPU_CONTROL, RESOURCE_CONTROL } from "../config/performance.js";
import { createCpuLoadController } from "./services/cpuLoadController.js";
import { createResourceController } from "./services/resourceController.js";
import { createPerformanceMonitor } from "./services/performanceMonitor.js";
import { mahoragaEngine } from "./services/mahoragaEngine.js";

let rl = null;

function getReadline() {
    if (!rl || rl.closed) {
        rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout
        });
    }

    return rl;
}

const AUTO_STICKER_WAIT = 2000;

// Cache híbrido: RAM para acesso rápido e disco opcional para metadados de grupos.
// Se o host for read-only ou o disco falhar, a camada RAM continua funcionando.
class BoundedTTLCache {
    constructor({ maxEntries, ttlMs, persistPath = null, persistNamespace = null, persistMaxEntries = 100 }) {
        this.maxEntries = maxEntries;
        this.ttlMs = ttlMs;
        this.entries = new Map();
        this.persistPath = persistPath;
        this.persistNamespace = persistNamespace;
        this.persistImported = false;
        this.persistMaxEntries = persistMaxEntries;
        this.persistEnabled = Boolean(persistPath);
        this.persistTimer = null;
    }

    async loadFromDisk() {
        if (!this.persistEnabled || !this.persistNamespace) return;

        try {
            if (!this.persistImported) {
                importLegacyGachaJsonOnce(
                    "cache-json-import-v1:" + this.persistNamespace,
                    this.persistPath,
                    parsed => {
                        if (!Array.isArray(parsed)) return [];
                        return parsed
                            .filter(item => Array.isArray(item) && item.length === 3
                                && typeof item[0] === "string" && Number.isFinite(item[2]))
                            .map(item => ({
                                namespace: this.persistNamespace,
                                key: item[0],
                                value: { value: item[1], expiresAt: item[2] }
                            }));
                    }
                );
                this.persistImported = true;
            }

            const records = readGachaRecords(this.persistNamespace);
            const now = Date.now();
            for (const [key, item] of Object.entries(records)) {
                if (!item || !Number.isFinite(item.expiresAt) || item.expiresAt <= now) continue;
                this.entries.set(key, {
                    value: item.value,
                    expiresAt: Math.min(item.expiresAt, now + this.ttlMs)
                });
            }

            while (this.entries.size > this.maxEntries) {
                this.entries.delete(this.entries.keys().next().value);
            }
        } catch (error) {
            console.warn("⚠️ Cache SQLite indisponível; usando RAM:", error?.message || error);
        }
    }

    get(key) {
        const entry = this.entries.get(key);
        if (!entry) return undefined;

        if (entry.expiresAt <= Date.now()) {
            this.entries.delete(key);
            this.schedulePersist();
            return undefined;
        }

        this.entries.delete(key);
        this.entries.set(key, entry);
        return entry.value;
    }

    set(key, value) {
        this.entries.delete(key);
        this.entries.set(key, {
            value,
            expiresAt: Date.now() + this.ttlMs
        });

        while (this.entries.size > this.maxEntries) {
            this.entries.delete(this.entries.keys().next().value);
        }

        this.schedulePersist();
    }

    del(key) {
        if (this.entries.delete(key)) this.schedulePersist();
    }

    flushAll() {
        this.entries.clear();
        this.schedulePersist();
    }

    schedulePersist() {
        if (!this.persistEnabled) return;

        if (this.persistTimer) clearTimeout(this.persistTimer);
        this.persistTimer = setTimeout(() => {
            this.persistTimer = null;
            this.persistToDisk().catch(error => {
                this.persistEnabled = false;
                console.warn("⚠️ Cache em disco desativado; continuando com RAM:", error?.message || error);
            });
        }, 5000);

        this.persistTimer.unref?.();
    }

    async persistToDisk() {
        if (!this.persistEnabled || !this.persistNamespace) return;

        const now = Date.now();
        const items = [];
        for (const [key, entry] of this.entries) {
            if (entry.expiresAt > now) items.push([key, entry]);
        }
        const boundedItems = items.slice(-this.persistMaxEntries);

        transactGachaRecords(tx => {
            tx.clear(this.persistNamespace);
            for (const [key, entry] of boundedItems) {
                tx.set(this.persistNamespace, key, {
                    value: entry.value,
                    expiresAt: entry.expiresAt
                });
            }
        });
    }
}

const groupMetadataCache = new BoundedTTLCache({
    maxEntries: 300,
    ttlMs: 30 * 60 * 1000,
    persistPath: "./data/cache/group-metadata.json",
    persistNamespace: "cache:group-metadata",
    persistMaxEntries: 100
});
const messageCache = new BoundedTTLCache({
    maxEntries: 500,
    ttlMs: 60 * 60 * 1000
});
const msgRetryCounterCache = new BoundedTTLCache({
    maxEntries: 2000,
    ttlMs: 60 * 60 * 1000
});
const processedMessageCache = new BoundedTTLCache({
    maxEntries: 5000,
    ttlMs: 6 * 60 * 60 * 1000
});

function rememberMessage(msg) {
    const remoteJid = msg.key?.remoteJid;
    const messageId = msg.key?.id;

    if (!remoteJid || !messageId || !msg.message) return;

    messageCache.set(`${remoteJid}:${messageId}`, msg.message);
}

const groupMetadataRefreshes = new Map();

async function refreshGroupMetadata(sock, jid) {
    if (!jid) return;
    if (groupMetadataRefreshes.has(jid)) {
        return groupMetadataRefreshes.get(jid);
    }

    const refreshPromise = (async () => {
        try {
            const metadata = await sock.groupMetadata(jid);
            if (metadata) groupMetadataCache.set(jid, metadata);
        } catch (error) {
            groupMetadataCache.del(jid);
            console.warn(
                `⚠️ Não foi possível atualizar o cache do grupo ${jid}:`,
                error?.message || error
            );
        } finally {
            groupMetadataRefreshes.delete(jid);
        }
    })();

    groupMetadataRefreshes.set(jid, refreshPromise);
    return refreshPromise;
}

const autoStickerBuffers = new Map();
const autoStickerTimers = new Map();
const autoStickerPending = new Map();

let activeSocket = null;
let startPromise = null;

process.on("unhandledRejection", error => {
    console.error("❌ Promise rejeitada sem tratamento:", error);
});

process.on("uncaughtException", error => {
    console.error("💥 Exceção não capturada:", error);
    console.error("🔄 Encerrando para o PM2 reiniciar o bot com estado limpo...");
    setTimeout(() => process.exit(1), 250);
});

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const randomDelay = () =>
    Math.floor(Math.random() * 201) + 500;

const incomingMessages = [];
let activeMessageTasks = 0;

const AUTO_STICKER_CONCURRENCY = 2;
const AUTO_STICKER_QUEUE_LIMIT = 60;
const autoStickerJobs = [];
let activeAutoStickerJobs = 0;

const performanceMonitor = createPerformanceMonitor({ intervalMs: 60_000 });

const cpuController = createCpuLoadController({
    ...CPU_CONTROL,
    onChange: ({ cpuPercent, concurrencyLimit }) => {
        console.log(
            `🧠 CPU do Node: ${cpuPercent.toFixed(1)}% | limite adaptativo: ${concurrencyLimit} tarefa(s).`
        );
        drainIncomingMessages();
        drainAutoStickerJobs();
    }
});

const resourceController = createResourceController({
    cpuController,
    baseMaxConcurrency: CPU_CONTROL.maxConcurrency,
    minConcurrency: CPU_CONTROL.minConcurrency,
    ...RESOURCE_CONTROL,
    onChange: ({ mode, memoryPercent, maxConcurrency }) => {
        console.warn(`🛡️ Proteção de RAM: ${mode} (${memoryPercent.toFixed(1)}%) | máximo de tarefas: ${maxConcurrency}.`);
        drainIncomingMessages();
        drainAutoStickerJobs();
    }
});

mahoragaEngine.setMemoryLimitProvider(() => resourceController.getMemoryLimitBytes() || os.totalmem());

function hasCpuCapacity() {
    return (
        activeMessageTasks + activeAutoStickerJobs <
        cpuController.getConcurrencyLimit()
    );
}

performanceMonitor.start();
console.log("📊 Monitor de desempenho ativo: relatório a cada 60 segundos.");

if (CPU_CONTROL.enabled !== false) {
    cpuController.start();
    console.log(
        `🧠 Controle automático de CPU ativo: alvo ${CPU_CONTROL.targetCpuPercent}% | concorrência inicial ${cpuController.getConcurrencyLimit()} | máximo ${CPU_CONTROL.maxConcurrency}.`
    );
}

if (RESOURCE_CONTROL.enabled !== false) {
    resourceController.start()
        .then(() => {
            mahoragaEngine.start(["auto-sticker"]);
            console.log("🧠 Mahoraga carregou o aprendizado persistente do auto-sticker.");
        })
        .catch(error => {
            console.warn("⚠️ Controle adaptativo de RAM indisponível:", error?.message || error);
            mahoragaEngine.start(["auto-sticker"]);
        });
}

async function scheduleAutoSticker(sock, msg) {
    if (resourceController.getMode() === "critical") {
        console.warn("⚠️ Auto-sticker pausado temporariamente por pressão de RAM.");
        return;
    }

    const message = msg.message;
    const jid = msg.key?.remoteJid;
    if (!jid || (!jid.endsWith("@g.us") && !jid.endsWith("@s.whatsapp.net") && !jid.endsWith("@lid"))) return;
    if (!message?.imageMessage && !message?.videoMessage) return;

    if (!(await isEnabled(jid))) return;

    if (autoStickerJobs.length >= AUTO_STICKER_QUEUE_LIMIT) {
        console.warn("⚠️ Fila de auto-sticker cheia; mídia ignorada para proteger a memória.");
        return;
    }

    const oldTimer = autoStickerTimers.get(jid);
    if (oldTimer) {
        clearTimeout(oldTimer);
        autoStickerTimers.delete(jid);
    }

    autoStickerPending.set(jid, (autoStickerPending.get(jid) || 0) + 1);
    autoStickerJobs.push({ sock, msg, jid });
    drainAutoStickerJobs();
}

function scheduleAutoStickerFlush(sock, jid) {
    if ((autoStickerPending.get(jid) || 0) > 0) return;

    const stickers = autoStickerBuffers.get(jid);
    if (!stickers || stickers.length === 0) return;

    const oldTimer = autoStickerTimers.get(jid);
    if (oldTimer) clearTimeout(oldTimer);

    const timer = setTimeout(() => {
        flushAutoSticker(sock, jid).catch(error => {
            console.error("❌ Erro finalizando pack do auto-sticker:", error);
        });
    }, AUTO_STICKER_WAIT);

    autoStickerTimers.set(jid, timer);
}

function drainAutoStickerJobs() {
    while (
        activeAutoStickerJobs < mahoragaEngine.getConcurrency("auto-sticker", AUTO_STICKER_CONCURRENCY) &&
        hasCpuCapacity() &&
        autoStickerJobs.length > 0
    ) {
        const job = autoStickerJobs.shift();
        activeAutoStickerJobs++;

        Promise.resolve()
            .then(() => performanceMonitor.measure("auto-sticker", () =>
                mahoragaEngine.measure("auto-sticker", () => createAutoSticker(job.sock, job.msg))
            ))
            .catch(error => {
                console.error("❌ Erro auto-sticker:", error);
            })
            .finally(() => {
                activeAutoStickerJobs--;

                const jid = job.jid || job.msg.key?.remoteJid;
                if (jid) {
                    const pending = Math.max(0, (autoStickerPending.get(jid) || 1) - 1);
                    if (pending === 0) {
                        autoStickerPending.delete(jid);
                        scheduleAutoStickerFlush(job.sock, jid);
                    } else {
                        autoStickerPending.set(jid, pending);
                    }
                }

                drainAutoStickerJobs();
                drainIncomingMessages();
            });
    }
}

function isRelevantMessage(msg) {
    const message = msg.message;
    if (!message) return false;
    if (hasInteractiveResponse(message)) return true;

    const text =
        message.conversation ||
        message.extendedTextMessage?.text ||
        message.imageMessage?.caption ||
        message.videoMessage?.caption ||
        "";

    if (text.trimStart().startsWith(".")) return true;

    const jid = msg.key?.remoteJid;
    return Boolean(
        (jid?.endsWith("@g.us") || jid?.endsWith("@s.whatsapp.net") || jid?.endsWith("@lid")) &&
        (message.imageMessage || message.videoMessage)
    );
}

function scheduleMessage(sock, commandHandler, msg) {
    if (!isRelevantMessage(msg)) return;

    const remoteJid = msg.key?.remoteJid;
    const messageId = msg.key?.id;
    if (remoteJid && messageId) {
        const cacheKey = `${remoteJid}:${messageId}`;
        if (processedMessageCache.get(cacheKey)) return;
        processedMessageCache.set(cacheKey, true);
    }

    incomingMessages.push({ sock, commandHandler, msg });
    drainIncomingMessages();
}

function drainIncomingMessages() {
    while (
        hasCpuCapacity() &&
        incomingMessages.length > 0
    ) {
        const task = incomingMessages.shift();
        activeMessageTasks++;

        Promise.resolve()
            .then(async () => {
                const { sock, commandHandler, msg } = task;
                const jid = msg.key.remoteJid;

                if (
                    (msg.message?.imageMessage || msg.message?.videoMessage) &&
                    !commandHandler.groupInactivity.isInactive(jid)
                ) {
                    scheduleAutoSticker(sock, msg).catch(error => {
                        console.error("❌ Erro agendando auto-sticker:", error);
                    });
                }

                try {
                    const messageText =
                        msg.message?.conversation ||
                        msg.message?.extendedTextMessage?.text ||
                        msg.message?.imageMessage?.caption ||
                        msg.message?.videoMessage?.caption ||
                        "";

                    if (messageText.trimStart().startsWith(".")) {
                        const delay = randomDelay();
                        await sleep(delay);
                        console.log(`⏱️ Delay do comando: ${delay} ms`);
                    }

                    await performanceMonitor.measure("comandos", () => commandHandler.handle(msg));
                } catch (error) {
                    console.error("❌ Erro executando comando:", error);
                }
            })
            .catch(error => {
                console.error("❌ Erro processando mensagem:", error);
            })
            .finally(() => {
                activeMessageTasks--;
                drainIncomingMessages();
                drainAutoStickerJobs();
            });
    }
}

async function hidePresence(sock) {
    try {
        await sock.sendPresenceUpdate("unavailable");
    } catch (error) {
        console.error("⚠️ Falha ao ocultar presença:", error?.message || error);
    }
}

async function applyWhatsAppPrivacy(sock) {
    const privacyUpdates = [
        ["visto por último", () => sock.updateLastSeenPrivacy?.("none")],
        ["status online", () => sock.updateOnlinePrivacy?.("match_last_seen")],
        ["confirmações de leitura", () => sock.updateReadReceiptsPrivacy?.("none")]
    ];

    for (const [label, update] of privacyUpdates) {
        try {
            await update();
        } catch (error) {
            console.warn(`⚠️ Não foi possível atualizar a privacidade de ${label}.`);
        }
    }
}

async function flushAutoSticker(sock, jid) {
    const stickers = autoStickerBuffers.get(jid);

    autoStickerBuffers.delete(jid);
    autoStickerTimers.delete(jid);

    if (!stickers || stickers.length === 0) {
        return;
    }

    console.log(
        `📦 Auto-sticker: ${stickers.length} sticker(s) aguardando envio em ${jid}`
    );

    try {
        if (stickers.length === 1) {
            await sock.sendMessage(jid, { sticker: stickers[0] });
            console.log("✅ Sticker individual enviado");
            return;
        }

        await sendStickerPack(sock, jid, stickers, {
            name: "chiru san bot",
            publisher: "Chiru-san Bot",
            description: "🌸 Chiru-san Bot",
            localOnly: true
        });

        console.log(`✅ Sticker pack enviado com ${stickers.length} sticker(s)`);
    } catch (error) {
        console.error("❌ Erro enviando sticker pack:", error);
        console.log("↩️ Enviando stickers individualmente...");

        for (const sticker of stickers) {
            try {
                await sock.sendMessage(jid, { sticker });
            } catch (stickerError) {
                console.error("Erro enviando sticker individual:", stickerError);
            }
        }
    }
}

async function createAutoSticker(sock, msg) {
    const jid = msg.key.remoteJid;
    const image = msg.message?.imageMessage;
    const video = msg.message?.videoMessage;

    if (!image && !video) {
        return;
    }

    console.log(`🖼️ Auto-sticker ativado em: ${jid}`);

    const id = randomUUID();
    const type = video ? "video" : "image";
    const ext = video ? "mp4" : "jpg";
    const input = `./temp/${id}.${ext}`;
    const output = `./temp/${id}.webp`;

    try {
        await fs.mkdir("./temp", { recursive: true });

        const media = await performanceMonitor.measure("download-midia", () => downloadMedia(video || image, type));

        await fs.writeFile(input, media);

        await performanceMonitor.measure("ffmpeg-sticker", () => createSticker(
            input,
            output,
            {
                packname: "chiru san bot",
                author: msg.pushName || "Usuário"
            },
            type
        ));

        const sticker = await fs.readFile(output);

        if (!autoStickerBuffers.has(jid)) {
            autoStickerBuffers.set(jid, []);
        }

        const queue = autoStickerBuffers.get(jid);
        queue.push(sticker);

        console.log(`📥 Sticker colocado na fila: ${queue.length}`);
        return true;
    } catch (error) {
        console.error("❌ Erro auto-sticker:", error);
        return false;
    } finally {
        await fs.unlink(input).catch(() => {});
        await fs.unlink(output).catch(() => {});
    }
}

const WHATSMEOW_DOWNLOAD_FIELDS = {
    imageMessage: "image",
    videoMessage: "video",
    audioMessage: "audio",
    documentMessage: "document",
    stickerMessage: "sticker",
    stickerPackMessage: "sticker_pack"
};

function attachWhatsmeowMediaDownloads(message, runtime, seen = new WeakSet()) {
    if (!message || typeof message !== "object" || seen.has(message)) return;
    seen.add(message);

    for (const [field, mediaKind] of Object.entries(WHATSMEOW_DOWNLOAD_FIELDS)) {
        const media = message[field];
        if (!media || typeof media !== "object") continue;
        Object.defineProperty(media, "__whatsmeowDownload", {
            configurable: true,
            enumerable: false,
            value: () => runtime.downloadMedia(media, mediaKind)
        });
        if (field === "stickerPackMessage") {
            Object.defineProperty(media, "__whatsmeowDownloadThumbnail", {
                configurable: true,
                enumerable: false,
                value: () => runtime.downloadStickerPackThumbnail(media)
            });
        }
    }

    for (const value of Object.values(message)) {
        if (value && typeof value === "object") {
            attachWhatsmeowMediaDownloads(value, runtime, seen);
        }
    }
}

async function prepareWhatsmeowMediaFile(source) {
    let value = source;
    if (value && typeof value === "object" &&
        !Buffer.isBuffer(value) && !(value instanceof Uint8Array)) {
        value = value.url ?? value.data ?? value.buffer ?? value;
    }
    if (value instanceof ArrayBuffer) value = new Uint8Array(value);

    const makeTemporaryFile = async data => {
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-whatsmeow-send-"));
        const mediaPath = path.join(directory, "media.bin");
        try {
            await fs.writeFile(mediaPath, data, { mode: 0o600 });
        } catch (error) {
            await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
            throw error;
        }
        return {
            mediaPath,
            cleanup: () => fs.rm(directory, { recursive: true, force: true })
        };
    };

    if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
        return makeTemporaryFile(value);
    }

    if (typeof value !== "string" || !value.trim()) {
        throw new TypeError("O conteúdo da mídia precisa ser Buffer, Uint8Array, caminho local ou URL HTTP(S).");
    }

    let parsed;
    try {
        parsed = new URL(value);
    } catch {
        parsed = null;
    }

    if (parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")) {
        const response = await fetch(parsed, {
            signal: AbortSignal.timeout(5 * 60_000),
            redirect: "follow"
        });
        if (!response.ok) {
            throw new Error(`Falha ao buscar mídia (${response.status} ${response.statusText}).`);
        }
        return makeTemporaryFile(Buffer.from(await response.arrayBuffer()));
    }

    const mediaPath = path.resolve(value);
    const metadata = await fs.stat(mediaPath);
    if (!metadata.isFile()) throw new Error("O caminho informado não é um arquivo regular.");
    return { mediaPath, cleanup: async () => {} };
}

function uint32Option(...values) {
    for (const value of values) {
        const number = Number(value);
        if (Number.isSafeInteger(number) && number > 0 && number <= 0xffffffff) {
            return number;
        }
    }
    return 0;
}

function base64Option(...values) {
    for (const value of values) {
        if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
            return Buffer.from(value).toString("base64");
        }
    }
    return undefined;
}

async function startWhatsmeowBotInternal() {
    let runtime = null;
    let pairingPromptActive = false;
    let pairingPromptPending = false;
    let shuttingDown = false;

    const sock = {
        async sendCachedMedia(jid, mediaKind, cacheReferenceKey, mediaOptions = {}) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendCachedMedia(jid, mediaKind, cacheReferenceKey, mediaOptions);
        },

        async sendStickerPackPayload(jid, stickerPack) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendStickerPackPayload(jid, stickerPack);
        },

        async sendRawMessage(jid, message) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendRawMessage(jid, message);
        },

        async sendPresenceUpdate(state) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendPresence(state);
        },

        async sendChatPresenceUpdate(jid, state, media = "") {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendChatPresence(jid, state, media);
        },

        async groupMetadata(jid) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.getGroupInfo(jid);
        },

        async groupFetchAllParticipating() {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            const groups = await runtime.getJoinedGroups();
            return Object.fromEntries((groups || []).filter(group => group?.id).map(group => [group.id, group]));
        },

        async sendPollCreation(jid, name, options, selectableCount = 1) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendPollCreation(jid, name, options, selectableCount);
        },

        async sendCachedAudioSticker(jid, cacheStickerReferenceKey, cacheAudioReferenceKey) {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            return runtime.sendCachedAudioSticker(jid, cacheStickerReferenceKey, cacheAudioReferenceKey);
        },

        async sendAudioSticker(jid, sticker, audio, cacheStickerReferenceKey = "", cacheAudioReferenceKey = "") {
            if (!runtime) {
                throw new Error("O runtime Whatsmeow ainda não está inicializado.");
            }
            const preparedSticker = await prepareWhatsmeowMediaFile(sticker);
            let preparedAudio = null;
            try {
                preparedAudio = await prepareWhatsmeowMediaFile(audio);
                return await runtime.sendAudioSticker(
                    jid,
                    preparedSticker.mediaPath,
                    preparedAudio.mediaPath,
                    cacheStickerReferenceKey,
                    cacheAudioReferenceKey
                );
            } finally {
                await preparedAudio?.cleanup().catch(() => {});
                await preparedSticker.cleanup().catch(() => {});
            }
        },

        async sendMessage(jid, content, options = {}) {
            if (!content || typeof content !== "object") {
                throw new TypeError("Conteúdo de mensagem Whatsmeow inválido.");
            }

            const mediaFields = ["image", "video", "audio", "document", "sticker"];
            const selectedMedia = mediaFields.filter(field => content[field] != null);

            let result;
            if (content.react != null) {
                const reaction = content.react;
                if (!reaction?.key?.id || typeof reaction.text !== "string") {
                    throw new TypeError("A reação Whatsmeow precisa de texto e da chave da mensagem original.");
                }
                result = await runtime.sendReaction(
                    reaction.key.remoteJid || jid,
                    reaction.text,
                    reaction.key
                );
            } else if (selectedMedia.length === 0) {
                if (typeof content.text !== "string") {
                    throw new Error("O conteúdo Whatsmeow precisa ser texto, uma reação ou uma mídia suportada.");
                }
                if (content.edit != null) {
                    const editId = typeof content.edit === "string" ? content.edit : content.edit.id;
                    if (!editId) throw new TypeError("A edição Whatsmeow precisa do ID da mensagem original.");
                    if (typeof content.edit === "object" && content.edit.fromMe === false) {
                        throw new Error("O Whatsmeow só pode editar mensagens enviadas pelo próprio bot.");
                    }
                    result = await runtime.editText(jid, content.text, editId);
                } else {
                    const quoted = options?.quoted;
                    const quotedKey = quoted?.key;
                    const mentions = Array.isArray(content.mentions)
                        ? content.mentions.filter(value => typeof value === "string" && value.trim())
                        : [];
                    if ((quotedKey?.id && quoted?.message) || mentions.length > 0) {
                        const contextInfo = {};
                        if (quotedKey?.id && quoted?.message) {
                            contextInfo.stanzaID = quotedKey.id;
                            contextInfo.remoteJID = quotedKey.remoteJid || jid;
                            contextInfo.quotedMessage = quoted.message;
                            if (quotedKey.participant) contextInfo.participant = quotedKey.participant;
                        }
                        if (mentions.length) contextInfo.mentionedJID = mentions;
                        result = await runtime.sendRawMessage(jid, {
                            extendedTextMessage: {
                                text: content.text,
                                contextInfo
                            }
                        });
                    } else {
                        result = await runtime.sendText(jid, content.text);
                    }
                }
            } else {
                if (selectedMedia.length !== 1) {
                    throw new Error("Envie somente um tipo de mídia por mensagem Whatsmeow.");
                }

                const mediaKind = selectedMedia[0];
                const media = content[mediaKind];
                const prepared = await prepareWhatsmeowMediaFile(media);
                let preparedVideo = null;
                let mediaPath = prepared.mediaPath;
                let videoMediaOptions = null;
                try {
                    if (mediaKind === "video") {
                        preparedVideo = await prepareWhatsAppVideo(prepared.mediaPath);
                        mediaPath = preparedVideo.mediaPath;
                        videoMediaOptions = buildWhatsAppVideoMediaOptions(content, media, preparedVideo.metadata);
                        console.info("[Whatsmeow] Vídeo preparado:", {
                            mode: preparedVideo.mode,
                            ...preparedVideo.metadata
                        });
                    }

                    const defaults = {
                        image: "image/jpeg",
                        video: "video/mp4",
                        audio: "audio/mpeg",
                        document: "application/octet-stream",
                        sticker: "image/webp"
                    };
                    const mediaOptions = {
                        Mimetype: videoMediaOptions?.Mimetype ?? String(content.mimetype || media?.mimetype || defaults[mediaKind]),
                        Caption: typeof content.caption === "string"
                            ? content.caption
                            : (typeof content.text === "string" ? content.text : ""),
                        Seconds: videoMediaOptions?.Seconds ?? uint32Option(content.seconds, media?.seconds),
                        Width: videoMediaOptions?.Width ?? uint32Option(content.width, media?.width),
                        Height: videoMediaOptions?.Height ?? uint32Option(content.height, media?.height),
                        GIFPlayback: Boolean(content.gifPlayback),
                        PushToTalk: Boolean(content.ptt),
                        Title: String(content.title || media?.title || ""),
                        FileName: videoMediaOptions?.FileName ?? String(content.fileName || media?.fileName || media?.filename || ""),
                        PageCount: uint32Option(content.pageCount, media?.pageCount),
                        StickerAnimated: Boolean(content.isAnimated || media?.isAnimated),
                        StickerAvatar: Boolean(content.isAvatar || media?.isAvatar),
                        StickerAI: Boolean(content.isAiSticker || media?.isAiSticker),
                        StickerLottie: Boolean(content.isLottie || media?.isLottie),
                        StickerEmojis: String(content.emojis || media?.emojis || "")
                    };

                    const jpegThumbnail = base64Option(content.jpegThumbnail, media?.jpegThumbnail);
                    const waveform = base64Option(content.waveform, media?.waveform);
                    const firstFrameSidecar = base64Option(content.firstFrameSidecar, media?.firstFrameSidecar);
                    const pngThumbnail = base64Option(content.pngThumbnail, media?.pngThumbnail);
                    if (jpegThumbnail) mediaOptions.JPEGThumbnail = jpegThumbnail;
                    if (waveform) mediaOptions.Waveform = waveform;
                    if (firstFrameSidecar) mediaOptions.StickerFirstFrameSidecar = firstFrameSidecar;
                    if (pngThumbnail) mediaOptions.StickerPNGThumbnail = pngThumbnail;
                    mediaOptions.StickerFirstFrameLength = uint32Option(
                        content.firstFrameLength,
                        media?.firstFrameLength
                    );

                    result = await runtime.sendMedia(
                        jid,
                        mediaPath,
                        mediaKind,
                        mediaOptions,
                        typeof content.mediaCacheKey === "string" ? content.mediaCacheKey : ""
                    );
                } finally {
                    if (preparedVideo) await preparedVideo.cleanup().catch(() => {});
                    await prepared.cleanup().catch(() => {});
                }
            }

            return {
                key: {
                    remoteJid: jid,
                    id: result?.messageId || randomUUID(),
                    fromMe: true
                }
            };
        }
    };

    const commandHandler = new CommandHandler(sock);
    await commandHandler.loadCommands();

    const askForPairingPhone = () => {
        if (pairingPromptActive || shuttingDown) return;
        if (!runtime) {
            pairingPromptPending = true;
            return;
        }

        pairingPromptActive = true;
        getReadline().question(
            "Digite o número do WhatsApp com código do país e DDD (somente dígitos): ",
            async phoneNumber => {
                pairingPromptActive = false;
                if (shuttingDown) return;
                try {
                    await runtime.pairPhone(phoneNumber);
                } catch (error) {
                    console.error("❌ Não foi possível solicitar o código de pareamento:", error?.message || error);
                    askForPairingPhone();
                }
            }
        );
    };

    runtime = await startWhatsmeowRuntime({
        onEvent: event => {
            switch (event.event) {
                case "pairing_required":
                    console.log("📱 Whatsmeow conectado. É necessário vincular o aparelho pelo código.");
                    askForPairingPhone();
                    break;
                case "pairing_code":
                    console.log("\n🔐 Código de pareamento WhatsApp:");
                    console.log(event.code);
                    console.log("No celular: Dispositivos conectados > Conectar dispositivo > Conectar com número.");
                    console.log("O código é temporário. Use-o logo após aparecer.\n");
                    break;
                case "pairing_code_refresh_required":
                    runtime?.refreshPairingCode().catch(error => {
                        console.error("❌ Falha atualizando o código de pareamento:", error?.message || error);
                    });
                    break;
                case "pairing_success":
                    console.log("✅ Pareamento aceito pelo WhatsApp. Aguardando a conexão autenticada...");
                    break;
                case "connected":
                    console.log("🟢 Whatsmeow conectado!" + (event.jid ? " Conta: " + event.jid : ""));
                    break;
                case "disconnected":
                    console.warn("⚠️ Whatsmeow desconectado. A biblioteca tentará reconectar.");
                    break;
                case "pairing_timeout":
                    console.warn("⌛ A janela de pareamento expirou. Reinicie o processo para tentar novamente.");
                    break;
                case "pairing_error":
                    console.error("❌ Erro no pareamento WhatsApp:", event.error || "erro desconhecido");
                    break;
                case "fatal":
                    console.error("💥 Falha fatal no runtime Whatsmeow:", event.error || "erro desconhecido");
                    break;
                default:
                    console.log("ℹ️ Evento Whatsmeow:", event.event || "desconhecido");
            }
        },
        onMessage: async incoming => {
            const msg = {
                key: incoming.key,
                message: incoming.message,
                pushName: incoming.pushName || "",
                messageTimestamp: incoming.messageTimestamp || 0
            };
            attachWhatsmeowMediaDownloads(msg.message, runtime);
            const text = msg.message?.conversation ||
                msg.message?.extendedTextMessage?.text ||
                "";
            const hasMedia = Object.keys(WHATSMEOW_DOWNLOAD_FIELDS)
                .some(field => Boolean(msg.message?.[field]));
            const hasInteraction = hasInteractiveResponse(msg.message);
            if ((!text || !text.trim()) && !hasMedia && !hasInteraction) return;

            rememberMessage(msg);
            performanceMonitor.measure("ranking", () => recordGroupMessage(msg)).catch(error => {
                console.error("❌ Falha registrando mensagem no ranking:", error);
            });
            scheduleMessage(sock, commandHandler, msg);
        },
        onExit: ({ code, signal }) => {
            const unexpectedExit = !shuttingDown;
            shuttingDown = true;
            if (activeSocket === sock) activeSocket = null;
            commandHandler.groupInactivity.clear();
            if (unexpectedExit) {
                console.error("❌ Processo Whatsmeow encerrado (código " + (code ?? "null") +
                    ", sinal " + (signal ?? "null") + ").");
            }
        }
    });

    activeSocket = sock;
    process.once("exit", () => {
        if (runtime?.child && runtime.child.exitCode === null) {
            runtime.child.kill("SIGTERM");
        }
    });

    if (pairingPromptPending) {
        pairingPromptPending = false;
        askForPairingPhone();
    }

    console.log("🚀 Runtime Whatsmeow iniciado. Baileys permanece inalterado e é o padrão.");
    return runtime;
}

async function startBotInternal() {
    try {
        const initialPacks = await getMegapackHistory();
        console.log(`📚 Catálogo do megapack carregado: ${initialPacks.length} nomes.`);
    } catch (error) {
        console.error("❌ Não consegui carregar o catálogo inicial do megapack:", error);
    }

    await groupMetadataCache.loadFromDisk();
    console.log("💾 Cache de metadados carregado (RAM + disco quando disponível).");

    if (String(process.env.WHATSAPP_ENGINE || "baileys").trim().toLowerCase() === "whatsmeow") {
        await startWhatsmeowBotInternal();
        return;
    }

    const { state, saveCreds } = await useSQLiteAuthState({ legacyDirectory: "./auth" });

    let version;
    try {
        if (typeof fetchLatestWaWebVersion === "function") {
            const result = await fetchLatestWaWebVersion();
            version = result.version;
            console.log("📌 Versão WA Web:", version?.join?.(".") ?? version);
        } else {
            const result = await fetchLatestBaileysVersion();
            version = result.version;
            console.log("📌 Versão Baileys:", version?.join?.(".") ?? version);
        }
    } catch (versionError) {
        console.warn(
            "⚠️ Falha ao buscar versão; usando fallback do Baileys:",
            versionError?.message || versionError
        );
        const result = await fetchLatestBaileysVersion();
        version = result.version;
    }

    await sleep(1500 + Math.floor(Math.random() * 2000));

    const logger = P({ level: "error" });

    const sock = makeWASocket({
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        version,
        browser: Browsers.ubuntu("Chrome"),
        connectTimeoutMs: 24 * 60 * 60 * 1000,
        markOnlineOnConnect: false,
        keepAliveIntervalMs: 30000,
        logger,
        msgRetryCounterCache,
        shouldIgnoreJid: jid =>
            jid === "status@broadcast" ||
            jid.endsWith("@newsletter") ||
            jid.endsWith("@broadcast"),
        getMessage: async key => {
            if (!key?.remoteJid || !key?.id) return undefined;
            return messageCache.get(`${key.remoteJid}:${key.id}`);
        },
        cachedGroupMetadata: async jid => groupMetadataCache.get(jid)
    });

    activeSocket = sock;

    const commandHandler = new CommandHandler(sock);

    sock.ev.on("groups.upsert", groups => {
        for (const metadata of groups) {
            if (metadata?.id) groupMetadataCache.set(metadata.id, metadata);
        }
    });

    sock.ev.on("groups.update", updates => {
        for (const update of updates) {
            if (update?.id) refreshGroupMetadata(sock, update.id);
        }
    });

    sock.ev.on("group-participants.update", event => {
        refreshGroupMetadata(sock, event?.id);
    });

    sock.ev.on("messaging-history.set", ({ messages, isLatest }) => {
        scanHistoricalMessages(messages, isLatest).catch(error => {
            console.error("❌ Falha na varredura do histórico para o megapack:", error);
        });
    });

    resumeHistoricalScan().catch(error => {
        console.error("❌ Falha ao retomar varredura histórica:", error);
    });

    sock.ev.on("messages.upsert", ({ messages }) => {
        for (const msg of messages) {
            rememberMessage(msg);

            performanceMonitor.measure("ranking", () => recordGroupMessage(msg)).catch(error => {
                console.error("❌ Falha registrando mensagem no ranking:", error);
            });

            scheduleMessage(sock, commandHandler, msg);
        }
    });

    sock.ev.on("creds.update", saveCreds);

    const commandsLoadPromise = commandHandler.loadCommands();

    let pairingPromptActive = false;
    let pairingCodeRequested = false;

    sock.ev.on(
        "connection.update",
        async ({ connection, lastDisconnect }) => {
            if (sock !== activeSocket) return;

            if (
                !state.creds.registered &&
                !pairingPromptActive &&
                !pairingCodeRequested &&
                connection === "connecting"
            ) {
                pairingPromptActive = true;

                getReadline().question(
                    "Digite seu número com código do país (ex: 5598999999999): ",
                    async numero => {
                        try {
                            const phoneNumber = String(numero || "").replace(/\D/g, "");

                            if (phoneNumber.length < 8 || phoneNumber.length > 15) {
                                console.error(
                                    "Número inválido. Informe o código do país e tente iniciar o bot novamente."
                                );
                                return;
                            }

                            await sleep(5000);

                            if (sock !== activeSocket || state.creds.registered) return;

                            pairingCodeRequested = true;

                            const codigo = await sock.requestPairingCode(phoneNumber);

                            console.log("\nCódigo de pareamento:");
                            console.log(codigo);
                            console.log(
                                "No WhatsApp, escolha Dispositivos conectados > Conectar dispositivo > Conectar com número."
                            );
                        } catch (error) {
                            pairingCodeRequested = true;

                            const statusCode =
                                error?.output?.statusCode ??
                                error?.statusCode ??
                                error?.data?.statusCode;

                            if (Number(statusCode) === 428) {
                                console.error(
                                    "O WhatsApp fechou a conexão antes de gerar o código (428). " +
                                    "Esta tentativa foi interrompida; reinicie o bot para criar um socket novo."
                                );
                            } else {
                                console.error(
                                    "Erro ao gerar código de pareamento:",
                                    error?.message || error
                                );
                            }
                        } finally {
                            pairingPromptActive = false;
                        }
                    }
                );
            }

            if (connection === "open") {
                console.log("🟢 Bot conectado!");
                await applyWhatsAppPrivacy(sock);
                await hidePresence(sock);
            }

            if (connection === "close") {
                if (sock === activeSocket) activeSocket = null;

                try {
                    const status =
                        lastDisconnect?.error instanceof Boom
                            ? lastDisconnect.error.output.statusCode
                            : 0;

                    const disconnectError = lastDisconnect?.error;

                    console.error("❌ Detalhes do fechamento do socket:", {
                        statusCode:
                            status ||
                            disconnectError?.output?.statusCode ||
                            disconnectError?.statusCode ||
                            null,
                        errorName: disconnectError?.name ?? null,
                        errorMessage: disconnectError?.message ?? null,
                        errorData: disconnectError?.data ?? null,
                        errorOutput: disconnectError?.output ?? null,
                        errorCause: disconnectError?.cause ?? null,
                        errorStack: disconnectError?.stack ?? null,
                        disconnectDate: lastDisconnect?.date ?? null
                    });

                    console.error("❌ Objeto original do erro:", disconnectError);

                    if (status === DisconnectReason.loggedOut) {
                        console.log("❌ Sessão encerrada. Faça o pareamento novamente.");
                        return;
                    }

                    if (!state.creds.registered) {
                        console.log(
                            "⚠️ Conexão encerrada durante o pareamento. Não vou reconectar em loop."
                        );
                        return;
                    }

                    console.log("🔄 Conexão encerrada; tentando reconectar...");

                    const reconnectDelay = 5000 + Math.floor(Math.random() * 10000);
                    console.log(
                        `⏳ Aguardando ${reconnectDelay}ms antes de reconectar...`
                    );

                    setTimeout(() => {
                        if (sock === activeSocket) return;

                        startBot().catch(error => {
                            console.error("❌ Falha na reconexão:", error);
                        });
                    }, reconnectDelay);
                } catch (error) {
                    console.error("❌ Erro tratando desconexão:", error);
                }
            }
        }
    );

    await commandsLoadPromise;
}

async function startBot() {
    if (startPromise) return startPromise;

    startPromise = startBotInternal();

    try {
        return await startPromise;
    } finally {
        startPromise = null;
    }
}

startBot().catch(error => {
    console.error("❌ Falha ao iniciar o bot:", error);
});
