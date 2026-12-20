import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const statePath = path.resolve(process.env.GROUP_STATES_FILE?.trim() || "data/group-states.json");
const NAMESPACE = "group-enabled";
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("group-states-json-import-v1", statePath, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
        return Object.entries(parsed).map(([groupJid, enabled]) => ({ namespace: NAMESPACE, key: groupJid, value: enabled }));
    });
    imported = true;
}

export async function isGroupEnabled(groupJid) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return true;
    ensureImported();
    return readGachaRecord(NAMESPACE, groupJid) !== false;
}

export async function setGroupEnabled(groupJid, enabled) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) {
        throw new Error("O estado só pode ser alterado dentro de um grupo.");
    }
    ensureImported();
    const operation = writeQueue.then(() => transactGachaRecords(tx => tx.set(NAMESPACE, groupJid, Boolean(enabled))));
    writeQueue = operation.catch(() => {});
    await operation;
}
