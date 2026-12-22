import { readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import {
    clearBaileysAuthSession,
    getGachaDatabaseStatus
} from "../src/services/gachaDatabase.js";

const sessionId = String(
    process.env.BAILEYS_AUTH_SESSION_ID ?? "default"
).trim();

// These are the exact legacy filenames recognized by baileysAuthStore.js.
const legacyKeyTypes = [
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
];

function removeLegacyBaileysFiles(directory) {
    let entries;
    try {
        entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
        if (error?.code === "ENOENT") return 0;
        throw error;
    }

    let removed = 0;
    for (const entry of entries) {
        if (!entry.isFile()) continue;
        const isCreds = entry.name === "creds.json";
        const isBaileysKey = entry.name.endsWith(".json") &&
            legacyKeyTypes.some(type => entry.name.startsWith(type + "-"));
        if (!isCreds && !isBaileysKey) continue;
        unlinkSync(path.join(directory, entry.name));
        removed++;
    }
    return removed;
}

const legacyDirectory = path.resolve("./auth");

if (!sessionId) {
    console.error("❌ BAILEYS_AUTH_SESSION_ID não pode ficar vazio.");
    process.exitCode = 1;
} else if (!process.argv.includes("--confirm")) {
    const status = getGachaDatabaseStatus();
    console.log("Reset de autenticação Baileys");
    console.log("Banco:", status.path);
    console.log("Sessão SQLite:", sessionId);
    console.log("Backup legado:", legacyDirectory);
    console.log("");
    console.log("Remove somente os registros desta sessão e os arquivos de login Baileys reconhecidos em auth/.");
    console.log("Os dados dos gachas e as demais tabelas/arquivos ficam intactos.");
    console.log("");
    console.log("Pare o bot antes de continuar e execute:");
    console.log("node reset --confirm");
} else {
    try {
        const status = getGachaDatabaseStatus();
        if (!status.persistent || !status.writable) {
            throw new Error("SQLite não está aberto em disco com permissão de escrita.");
        }

        const deletedRecords = clearBaileysAuthSession(sessionId);
        const deletedLegacyFiles = removeLegacyBaileysFiles(legacyDirectory);

        console.log("✅ Login Baileys removido.");
        console.log("Banco:", status.path);
        console.log("Sessão SQLite:", sessionId);
        console.log("Registros SQLite removidos:", deletedRecords);
        console.log("Arquivos de autenticação antigos removidos:", deletedLegacyFiles);
        console.log("Os dados dos gachas e os demais arquivos foram preservados.");
    } catch (error) {
        console.error("❌ Não foi possível concluir o reset Baileys:", error.message);
        process.exitCode = 1;
    }
}
