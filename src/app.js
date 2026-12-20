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
    useMultiFileAuthState,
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
import { randomUUID } from "node:crypto";

import CommandHandler from "./handlers/CommandHandler.js";
import { recordGroupMessage } from "./services/groupRanking.js";
import { isWelcomeEnabled } from "./services/groupWelcome.js";
import { getMegapackHistory, scanHistoricalMessages, resumeHistoricalScan } from "./services/megapackHistory.js";
import { processMedia, isMelissaApiConfigured } from "./services/melissaApi.js";

import { createDatabaseShutdownHandler, startWithDatabase } from "./database/startup.js";
import { isEnabled } from "./services/autoSticker.js";

import { downloadMedia } from "./utils/download.js";

import {
    createSticker,
    addStickerMetadataBuffer
} from "./services/sticker.js";

import { sendStickerPack } from "./services/stickerPack.js";

import { CPU_CONTROL, RESOURCE_CONTROL } from "../config/performance.js";
import { createCpuLoadController } from "./services/cpuLoadController.js";
import { createResourceController } from "./services/resourceController.js";
import { createPerformanceMonitor } from "./services/performanceMonitor.js";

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
    constructor({ maxEntries, ttlMs, persistPath = null, persistMaxEntries = 100 }) {
        this.maxEntries = maxEntries;
        this.ttlMs = ttlMs;
        this.entries = new Map();
        this.persistPath = persistPath;
        this.persistMaxEntries = persistMaxEntries;
        this.persistEnabled = Boolean(persistPath);
        this.persistTimer = null;
    }

    async loadFromDisk() {
        if (!this.persistEnabled) return;

        try {
            const raw = await fs.readFile(this.persistPath, "utf8");
            if (Buffer.byteLength(raw, "utf8") > 1024 * 1024) {
                console.warn("⚠️ Cache em disco acima de 1 MiB; ignorando arquivo antigo.");
                return;
            }

            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return;

            const now = Date.now();
            for (const item of parsed) {
                if (
                    !Array.isArray(item) ||
                    item.length !== 3 ||
                    typeof item[0] !== "string" ||
                    !Number.isFinite(item[2]) ||
                    item[2] <= now
                ) continue;

                this.entries.set(item[0], {
                    value: item[1],
                    expiresAt: Math.min(item[2], now + this.ttlMs)
                });
            }

            while (this.entries.size > this.maxEntries) {
                this.entries.delete(this.entries.keys().next().value);
            }
        } catch (error) {
            if (error?.code !== "ENOENT") {
                console.warn("⚠️ Cache em disco indisponível; usando RAM:", error?.message || error);
            }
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
        if (!this.persistEnabled) return;

        const now = Date.now();
        const items = [];
        for (const [key, entry] of this.entries) {
            if (entry.expiresAt > now) {
                items.push([key, entry.value, entry.expiresAt]);
            }
        }

        const boundedItems = items.slice(-this.persistMaxEntries);
        const serialized = JSON.stringify(boundedItems);

        if (Buffer.byteLength(serialized, "utf8") > 1024 * 1024) {
            throw new Error("limite de 1 MiB do cache persistente excedido");
        }

        await fs.mkdir("./data/cache", { recursive: true });
        const temporaryPath = `${this.persistPath}.${randomUUID()}.tmp`;

        try {
            await fs.writeFile(temporaryPath, serialized, "utf8");
            await fs.rename(temporaryPath, this.persistPath);
        } catch (error) {
            await fs.unlink(temporaryPath).catch(() => {});
            throw error;
        }
    }
}

const groupMetadataCache = new BoundedTTLCache({
    maxEntries: 300,
    ttlMs: 30 * 60 * 1000,
    persistPath: "./data/cache/group-metadata.json",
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
    resourceController.start().catch(error => {
        console.warn("⚠️ Controle adaptativo de RAM indisponível:", error?.message || error);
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
        activeAutoStickerJobs < AUTO_STICKER_CONCURRENCY &&
        hasCpuCapacity() &&
        autoStickerJobs.length > 0
    ) {
        const job = autoStickerJobs.shift();
        activeAutoStickerJobs++;

        Promise.resolve()
            .then(() => performanceMonitor.measure("auto-sticker", () => createAutoSticker(job.sock, job.msg)))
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
            description: "🌸 Chiru-san Bot"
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

        if (isMelissaApiConfigured()) {
            try {
                const remote = await performanceMonitor.measure("api-midia", () => processMedia("sticker", media, {
                    animated: type === "video",
                    packname: "chiru san bot",
                    publisher: msg.pushName || "Usuário"
                }));
                const sticker = await addStickerMetadataBuffer(
                    remote.data,
                    "chiru san bot",
                    msg.pushName || "Usuário"
                );

                if (!autoStickerBuffers.has(jid)) {
                    autoStickerBuffers.set(jid, []);
                }

                const queue = autoStickerBuffers.get(jid);
                queue.push(sticker);
                console.log(`☁️ Auto-sticker processado na nuvem; fila: ${queue.length}`);
                return true;
            } catch (remoteError) {
                console.warn(
                    "[Melissa API/auto-sticker] Falhou; usando conversão local:",
                    remoteError.message
                );
            }
        }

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

async function startBotAfterDatabase() {
    try {
        const initialPacks = await getMegapackHistory();
        console.log(`📚 Catálogo do megapack carregado: ${initialPacks.length} nomes.`);
    } catch (error) {
        console.error("❌ Não consegui carregar o catálogo inicial do megapack:", error);
    }

    await groupMetadataCache.loadFromDisk();
    console.log("💾 Cache de metadados carregado (RAM + disco quando disponível).");

    const { state, saveCreds } = await useMultiFileAuthState("./auth");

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

                        const shutdownDatabase = createDatabaseShutdownHandler();

const handleStartupFailure = (error, message) => {
    console.error(message, error);
    shutdownDatabase("STARTUP_FAILURE").catch(shutdownError => {
        console.error("❌ Falha ao encerrar após erro de inicialização:", shutdownError?.message || shutdownError);
    });
};

process.once("SIGINT", () => {
    shutdownDatabase("SIGINT").catch(error => {
        console.error("❌ Falha ao encerrar o banco:", error?.message || error);
    });
});

process.once("SIGTERM", () => {
    shutdownDatabase("SIGTERM").catch(error => {
        console.error("❌ Falha ao encerrar o banco:", error?.message || error);
    });
});

startBot().catch(error => {
                            handleStartupFailure(error, "❌ Falha na reconexão:");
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

async function startBotInternal() {
    return startWithDatabase(startBotAfterDatabase);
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
    handleStartupFailure(error, "❌ Falha ao iniciar o bot:");
});
