import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const file = path.resolve(process.env.AUTOSTICKER_SETTINGS_FILE?.trim() || "./src/data/autosticker.json");
const NAMESPACE = "auto-sticker";
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("auto-sticker-json-import-v1", file, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
        return Object.entries(parsed).map(([groupId, enabled]) => ({ namespace: NAMESPACE, key: groupId, value: enabled }));
    });
    imported = true;
}

export async function isEnabled(groupId) {
    ensureImported();
    return readGachaRecord(NAMESPACE, groupId) === true;
}

async function setEnabled(groupId, enabled) {
    if (typeof groupId !== "string" || !groupId.trim()) throw new Error("Identificador do grupo inválido.");
    ensureImported();
    const operation = writeQueue.then(() => transactGachaRecords(tx => tx.set(NAMESPACE, groupId, Boolean(enabled))));
    writeQueue = operation.catch(() => {});
    await operation;
}

export async function enable(groupId) {
    return setEnabled(groupId, true);
}

export async function disable(groupId) {
    return setEnabled(groupId, false);
}
