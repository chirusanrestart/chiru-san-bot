import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
    BufferJSON,
    initAuthCreds,
    proto
} from "@whiskeysockets/baileys";
import {
    clearBaileysAuthKeys,
    getGachaDatabaseStatus,
    readBaileysAuthRecord,
    readBaileysAuthRecords,
    writeBaileysAuthRecords
} from "./gachaDatabase.js";

const LEGACY_KEY_TYPES = [
    "app-state-sync-version",
    "app-state-sync-key",
    "sender-key-memory",
    "sender-key",
    "pre-key",
    "session",
    "lid-mapping",
    "device-list",
    "tctoken",
    "identity-key"
].sort((a, b) => b.length - a.length);

function fixFileName(value) {
    return String(value).replace(/\//g, "__").replace(/:/g, "-");
}

function readLegacyAuthDirectory(directory) {
    let entries;
    try {
        entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw error;
    }

    const credsPath = path.join(directory, "creds.json");
    let creds;
    try {
        creds = JSON.parse(readFileSync(credsPath, "utf8"), BufferJSON.reviver);
    } catch (error) {
        if (error?.code === "ENOENT") return null;
        throw new Error("Não foi possível ler auth/creds.json para migrar a sessão Baileys: " + error.message);
    }

    const changes = [{ type: "creds", id: "main", value: creds }];
    for (const entry of entries) {
        if (!entry.isFile() || entry.name === "creds.json" || !entry.name.endsWith(".json")) continue;

        const keyType = LEGACY_KEY_TYPES.find(type => entry.name.startsWith(type + "-"));
        if (!keyType) continue;

        const id = entry.name.slice(keyType.length + 1, -5);
        if (!id) continue;

        const filePath = path.join(directory, entry.name);
        let value;
        try {
            value = JSON.parse(readFileSync(filePath, "utf8"), BufferJSON.reviver);
        } catch (error) {
            throw new Error("Não foi possível ler a chave legada " + entry.name + ": " + error.message);
        }
        changes.push({ type: keyType, id, value });
    }

    return changes;
}

export async function useSQLiteAuthState(options = {}) {
    const sessionId = String(
        options.sessionId ?? process.env.BAILEYS_AUTH_SESSION_ID ?? "default"
    ).trim();
    if (!sessionId) throw new TypeError("O identificador da sessão Baileys não pode ficar vazio.");

    const databaseStatus = getGachaDatabaseStatus();
    if (!databaseStatus.persistent || !databaseStatus.writable) {
        throw new Error(
            "A autenticação do WhatsApp exige o SQLite em disco gravável; não vou iniciar com chaves apenas em RAM."
        );
    }

    let creds = readBaileysAuthRecord(sessionId, "creds", "main");
    if (!creds) {
        const legacyDirectory = path.resolve(
            options.legacyDirectory ?? process.env.BAILEYS_LEGACY_AUTH_DIR ?? "./auth"
        );
        const legacyChanges = readLegacyAuthDirectory(legacyDirectory);
        if (legacyChanges?.length) {
            writeBaileysAuthRecords(sessionId, legacyChanges);
            creds = legacyChanges[0].value;
            console.log(
                "💾 Autenticação Baileys migrada para SQLite (" +
                (legacyChanges.length - 1) +
                " chave(s)); a pasta auth/ foi mantida como backup."
            );
        }
    }

    creds ||= initAuthCreds();

    const keys = {
        get: async (type, ids) => {
            const normalizedIds = ids.map(fixFileName);
            const stored = readBaileysAuthRecords(sessionId, type, normalizedIds);
            const result = {};
            for (let index = 0; index < ids.length; index++) {
                const value = stored[normalizedIds[index]];
                if (value === undefined || value === null) continue;
                result[ids[index]] = type === "app-state-sync-key"
                    ? proto.Message.AppStateSyncKeyData.create(value)
                    : value;
            }
            return result;
        },

        set: async data => {
            const changes = [];
            for (const type of Object.keys(data)) {
                const records = data[type];
                if (!records || typeof records !== "object") continue;
                for (const [id, value] of Object.entries(records)) {
                    changes.push({
                        type,
                        id: fixFileName(id),
                        value: value ?? null
                    });
                }
            }
            writeBaileysAuthRecords(sessionId, changes);
        },

        clear: async () => {
            clearBaileysAuthKeys(sessionId);
        }
    };

    return {
        state: { creds, keys },
        saveCreds: async () => {
            writeBaileysAuthRecords(sessionId, [
                { type: "creds", id: "main", value: creds }
            ]);
        }
    };
}
