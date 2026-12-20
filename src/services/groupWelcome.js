import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const settingsPath = path.resolve(process.env.WELCOME_SETTINGS_FILE || "data/group-welcome.json");
const NAMESPACE = "group-welcome";
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("group-welcome-json-import-v1", settingsPath, parsed => {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
        return Object.entries(parsed).map(([groupJid, enabled]) => ({ namespace: NAMESPACE, key: groupJid, value: enabled }));
    });
    imported = true;
}

export async function isWelcomeEnabled(groupJid) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return false;
    ensureImported();
    return readGachaRecord(NAMESPACE, groupJid) === true;
}

export async function setWelcomeEnabled(groupJid, enabled) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) {
        throw new Error("As boas-vindas só podem ser configuradas em grupos.");
    }
    ensureImported();
    const operation = writeQueue.then(() => transactGachaRecords(tx => tx.set(NAMESPACE, groupJid, Boolean(enabled))));
    writeQueue = operation.catch(() => {});
    await operation;
}
