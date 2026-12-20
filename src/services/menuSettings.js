import path from "node:path";
import { importLegacyGachaJsonOnce, readGachaRecord, transactGachaRecords } from "./gachaDatabase.js";

const settingsPath = path.resolve(process.env.MENU_SETTINGS_FILE?.trim() || "data/menu-settings.json");
const NAMESPACE = "menu-settings";
let imported = false;
let writeQueue = Promise.resolve();

function ensureImported() {
    if (imported) return;
    importLegacyGachaJsonOnce("menu-settings-json-import-v1", settingsPath, parsed => [{
        namespace: NAMESPACE,
        key: "main",
        value: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
    }]);
    imported = true;
}

export async function getMenuName() {
    ensureImported();
    const settings = readGachaRecord(NAMESPACE, "main") || {};
    return typeof settings.name === "string" && settings.name.trim() ? settings.name.trim() : "CHIRU-SAN BOT";
}

export async function setMenuName(name) {
    const cleanName = String(name || "").trim();
    if (!cleanName || cleanName.length > 40) throw new Error("O nome precisa ter entre 1 e 40 caracteres.");
    ensureImported();
    const operation = writeQueue.then(() => transactGachaRecords(tx => {
        const settings = tx.get(NAMESPACE, "main") || {};
        tx.set(NAMESPACE, "main", { ...settings, name: cleanName });
    }));
    writeQueue = operation.catch(() => {});
    await operation;
}
