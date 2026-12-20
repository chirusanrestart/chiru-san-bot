import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import {
    importLegacyGachaJsonOnce,
    importLegacyGachaRecordsOnce,
    readGachaRecord,
    readGachaRecords,
    transactGachaRecords
} from "./gachaDatabase.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(process.env.MEGAPACK_DATA_DIR?.trim() || path.resolve(__dirname, "../../data"));
const HISTORY_FILE = path.join(DATA_DIR, "megapack-history.json");
const SCAN_STATE_FILE = path.join(DATA_DIR, "megapack-history-scan.json");
const PENDING_DIR = path.join(DATA_DIR, "megapack-history-pending");

const HISTORY = "megapack:history";
const SCAN_STATE = "megapack:scan-state";
const PENDING = "megapack:pending";
const DEFAULT_SCAN_STATE = Object.freeze({ batches: 0, messagesScanned: 0, commandsFound: 0, uniqueNamesAdded: 0 });

let historyImported = false;
let scanImported = false;
let scanChain = Promise.resolve();
let pendingWriteChain = Promise.resolve();

function normalizePackName(value) {
    return String(value || "").trim().toLocaleLowerCase("pt-BR");
}

function extractLegacyPacks(parsed) {
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.packs)) return parsed.packs;
    const packs = [];
    for (const entry of Object.values(parsed || {})) {
        if (Array.isArray(entry?.packs)) packs.push(...entry.packs);
    }
    return packs;
}

function ensureHistoryImported() {
    if (historyImported) return;
    importLegacyGachaJsonOnce("megapack-history-json-import-v1", HISTORY_FILE, parsed => {
        const byName = new Map();
        for (const pack of extractLegacyPacks(parsed)) {
            const name = String(pack?.name || "").trim();
            const key = normalizePackName(name);
            if (!key) continue;
            const previous = byName.get(key);
            byName.set(key, previous ? {
                ...previous,
                ...pack,
                requestCount: Math.max(Number(previous.requestCount) || 1, Number(pack.requestCount) || 1)
            } : { ...pack, name });
        }
        return [...byName.entries()].map(([key, value]) => ({ namespace: HISTORY, key, value }));
    });
    historyImported = true;
}

function ensureScanImported() {
    if (scanImported) return;
    importLegacyGachaJsonOnce("megapack-scan-state-json-import-v1", SCAN_STATE_FILE, parsed => [{
        namespace: SCAN_STATE,
        key: "main",
        value: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { ...DEFAULT_SCAN_STATE }
    }]);
    scanImported = true;
}

function importPendingFile(fileName) {
    const filePath = path.join(PENDING_DIR, fileName);
    importLegacyGachaRecordsOnce("megapack-pending-file-json-import-v1:" + fileName, () => {
        let parsed;
        try {
            parsed = JSON.parse(readFileSync(filePath, "utf8"));
        } catch (error) {
            if (error?.code === "ENOENT") return [];
            throw error;
        }
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.messages)) {
            throw new Error("Lote pendente do histórico do Megapack inválido: " + fileName);
        }
        return [{ namespace: PENDING, key: fileName, value: parsed }];
    });
}

async function importPendingFiles() {
    let files;
    try {
        files = await fs.readdir(PENDING_DIR);
    } catch (error) {
        if (error.code === "ENOENT") return;
        throw error;
    }
    for (const fileName of files.filter(name => name.endsWith(".json")).sort()) importPendingFile(fileName);
}

function readScanState() {
    ensureScanImported();
    return readGachaRecord(SCAN_STATE, "main") || { ...DEFAULT_SCAN_STATE };
}

function writeScanState(state) {
    ensureScanImported();
    transactGachaRecords(tx => tx.set(SCAN_STATE, "main", state));
}

export async function rememberMegapack({ query }) {
    const name = String(query || "").trim();
    const key = normalizePackName(name);
    if (!key) return;
    ensureHistoryImported();
    transactGachaRecords(tx => {
        const existing = tx.get(HISTORY, key);
        const now = new Date().toISOString();
        if (existing) {
            tx.set(HISTORY, key, {
                ...existing,
                lastRequestedAt: now,
                requestCount: (Number(existing.requestCount) || 1) + 1
            });
        } else {
            tx.set(HISTORY, key, { name, firstRequestedAt: now, lastRequestedAt: now, requestCount: 1 });
        }
    });
}

function getMessageText(msg) {
    let message = msg?.message;
    for (let i = 0; i < 5 && message; i++) {
        const wrapped = message.ephemeralMessage?.message || message.viewOnceMessage?.message
            || message.viewOnceMessageV2?.message || message.documentWithCaptionMessage?.message;
        if (!wrapped) break;
        message = wrapped;
    }
    return String(message?.conversation || message?.extendedTextMessage?.text
        || message?.imageMessage?.caption || message?.videoMessage?.caption || message?.documentMessage?.caption || "");
}

function extractPackQueryFromText(text) {
    const match = String(text || "").match(/^\s*\.pack\s+([\s\S]*?)\s*$/i);
    return match?.[1]?.trim() || null;
}

function rememberHistoricalPacks(queries) {
    const normalized = [...new Set(queries.map(query => String(query || "").trim()).filter(Boolean))];
    if (!normalized.length) return 0;
    ensureHistoryImported();
    return transactGachaRecords(tx => {
        const now = new Date().toISOString();
        let added = 0;
        for (const name of normalized) {
            const key = normalizePackName(name);
            if (tx.get(HISTORY, key)) continue;
            tx.set(HISTORY, key, {
                name,
                firstRequestedAt: now,
                lastRequestedAt: now,
                requestCount: 1,
                discoveredFrom: "historical-scan"
            });
            added++;
        }
        return added;
    });
}

async function drainPendingHistory() {
    await pendingWriteChain;
    await importPendingFiles();
    ensureScanImported();

    while (true) {
        const pendingRecords = readGachaRecords(PENDING);
        const fileNames = Object.keys(pendingRecords).sort();
        if (!fileNames.length) {
            const state = readScanState();
            delete state.activeBatchFile;
            delete state.activeBatchNextIndex;
            writeScanState(state);
            return;
        }

        const state = readScanState();
        const fileName = state.activeBatchFile && pendingRecords[state.activeBatchFile] ? state.activeBatchFile : fileNames[0];
        const pending = pendingRecords[fileName];
        if (!Array.isArray(pending?.messages)) throw new Error("Lote pendente do histórico do Megapack inválido: " + fileName);

        let nextIndex = state.activeBatchFile === fileName
            ? Math.min(Number(state.activeBatchNextIndex) || 0, pending.messages.length)
            : 0;
        state.activeBatchFile = fileName;
        state.activeBatchNextIndex = nextIndex;
        writeScanState(state);

        console.log("🔎 Megapack: retomando varredura de " + pending.messages.length + " mensagens históricas (posição " + nextIndex + ").");

        while (nextIndex < pending.messages.length) {
            const end = Math.min(nextIndex + 100, pending.messages.length);
            const chunk = pending.messages.slice(nextIndex, end);
            const found = [];
            for (const text of chunk) {
                const query = extractPackQueryFromText(text);
                if (query) found.push(query);
            }

            const added = rememberHistoricalPacks(found);
            state.messagesScanned = (Number(state.messagesScanned) || 0) + chunk.length;
            state.commandsFound = (Number(state.commandsFound) || 0) + found.length;
            state.uniqueNamesAdded = (Number(state.uniqueNamesAdded) || 0) + added;
            state.lastBatchAt = new Date().toISOString();
            state.isLatestHistoryBatch = Boolean(pending.isLatest);
            state.lastBatchSize = pending.messages.length;
            state.activeBatchNextIndex = end;
            nextIndex = end;
            writeScanState(state);
            await new Promise(resolve => setTimeout(resolve, 0));
        }

        const allFound = pending.messages.reduce((count, text) => count + (extractPackQueryFromText(text) ? 1 : 0), 0);
        state.batches = (Number(state.batches) || 0) + 1;
        state.lastBatchProcessed = pending.messages.length;
        state.lastBatchUniqueCommands = allFound;
        state.lastCompletedAt = new Date().toISOString();
        delete state.activeBatchFile;
        delete state.activeBatchNextIndex;

        transactGachaRecords(tx => {
            tx.delete(PENDING, fileName);
            tx.set(SCAN_STATE, "main", state);
        });
        console.log("✅ Megapack: " + pending.messages.length + " mensagens analisadas; " + allFound + " comandos .pack encontrados neste lote.");
    }
}

export function scanHistoricalMessages(messages, isLatest = false) {
    const batch = Array.isArray(messages) ? messages : [];
    if (!batch.length) return Promise.resolve();

    const persist = pendingWriteChain.then(async () => {
        await importPendingFiles();
        ensureScanImported();
        const fileName = Date.now() + "-" + randomUUID() + ".json";
        const snapshot = { isLatest: Boolean(isLatest), messages: batch.map(getMessageText) };
        transactGachaRecords(tx => tx.set(PENDING, fileName, snapshot));
        return fileName;
    });
    pendingWriteChain = persist.catch(() => {});

    const operation = scanChain.then(async () => {
        await persist;
        await drainPendingHistory();
    });
    scanChain = operation.catch(error => console.error("❌ Erro varrendo histórico para o Megapack:", error));
    return operation;
}

export function resumeHistoricalScan() {
    const operation = scanChain.then(async () => {
        await pendingWriteChain;
        await drainPendingHistory();
    });
    scanChain = operation.catch(error => console.error("❌ Erro retomando varredura do histórico para o Megapack:", error));
    return operation;
}

export async function getMegapackScanStatus() {
    await scanChain;
    return readScanState();
}

export async function getMegapackHistory() {
    ensureHistoryImported();
    const records = readGachaRecords(HISTORY);
    return Object.values(records).sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR"));
}
