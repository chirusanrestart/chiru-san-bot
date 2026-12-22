import {
    clearBaileysAuthSession,
    getGachaDatabaseStatus
} from "../src/services/gachaDatabase.js";

const sessionId = String(
    process.env.BAILEYS_AUTH_SESSION_ID ?? "default"
).trim();

if (!sessionId) {
    console.error("❌ BAILEYS_AUTH_SESSION_ID não pode ficar vazio.");
    process.exitCode = 1;
} else if (!process.argv.includes("--confirm")) {
    const status = getGachaDatabaseStatus();
    console.log("Reset de autenticação Baileys");
    console.log("Banco:", status.path);
    console.log("Sessão:", sessionId);
    console.log("");
    console.log("Este script apaga somente os registros desta sessão na tabela");
    console.log("baileys_auth_records. Os dados dos gachas e demais tabelas ficam intactos.");
    console.log("");
    console.log("Pare o bot antes de continuar e execute:");
    console.log("node --env-file-if-exists=.env scripts/reset-baileys-auth.js --confirm");
} else {
    try {
        const status = getGachaDatabaseStatus();
        if (!status.persistent || !status.writable) {
            throw new Error("SQLite não está aberto em disco com permissão de escrita.");
        }

        const deleted = clearBaileysAuthSession(sessionId);
        console.log("✅ Sessão Baileys apagada do SQLite.");
        console.log("Banco:", status.path);
        console.log("Sessão:", sessionId);
        console.log("Registros removidos:", deleted);
        console.log("Os demais dados do banco foram preservados.");
    } catch (error) {
        console.error("❌ Não foi possível apagar a sessão Baileys:", error.message);
        process.exitCode = 1;
    }
}
