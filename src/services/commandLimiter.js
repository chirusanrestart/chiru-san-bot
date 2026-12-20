import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const statePath = path.resolve(process.env.COMMAND_LIMITS_FILE?.trim() || "data/command-limits.json");
const NAMESPACE = "command-limits";
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("command-limits-json-import-v1", statePath, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw new Error("O arquivo de limites precisa conter um objeto JSON.");
        }
        return Object.entries(parsed).map(([groupJid, value]) => ({
            namespace: NAMESPACE, key: groupJid, value
        }));
    });
    imported = true;
}

function normalizeCommandName(commandName) {
    if (typeof commandName !== "string") return "";
    return commandName.trim().replace(/^\./, "").toLowerCase();
}

export async function isCommandEnabled(groupJid, commandName) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return true;
    const normalizedName = normalizeCommandName(commandName);
    if (!normalizedName) return true;
    ensureImported();
    const groupLimits = readGachaRecord(NAMESPACE, groupJid);
    if (!groupLimits || typeof groupLimits !== "object" || Array.isArray(groupLimits)) return true;
    return groupLimits[normalizedName] !== false;
}

export async function setCommandEnabled(groupJid, commandName, enabled) {
    if (typeof groupJid !== "string" || !/^\d+(?:-\d+)?@g\.us$/.test(groupJid)) {
        throw new Error("O identificador informado não é um JID de grupo.");
    }
    const normalizedName = normalizeCommandName(commandName);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(normalizedName)) throw new Error("Nome do comando inválido.");
    ensureImported();
    const operation = writeQueue.then(() => transactGachaRecords(tx => {
        const current = tx.get(NAMESPACE, groupJid);
        const groupLimits = current && typeof current === "object" && !Array.isArray(current) ? current : {};
        tx.set(NAMESPACE, groupJid, { ...groupLimits, [normalizedName]: Boolean(enabled) });
    }));
    writeQueue = operation.catch(() => {});
    await operation;
}

export async function getGroupCommandLimits(groupJid) {
    ensureImported();
    await writeQueue;
    const groupLimits = readGachaRecord(NAMESPACE, groupJid);
    return groupLimits && typeof groupLimits === "object" && !Array.isArray(groupLimits)
        ? { ...groupLimits }
        : {};
}
