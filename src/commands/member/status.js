import os from "node:os";

function formatDuration(seconds) {
    const total = Math.floor(seconds);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;

    const parts = [];
    if (days) parts.push(`${days}d`);
    if (hours || days) parts.push(`${hours}h`);
    if (minutes || hours || days) parts.push(`${minutes}min`);
    parts.push(`${secs}s`);
    return parts.join(" ");
}

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "indisponível";
    const units = ["B", "KB", "MB", "GB", "TB"];
    let value = bytes;
    let unit = 0;

    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }

    return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function serviceStatus(variableNames) {
    const configured = variableNames.some(name =>
        typeof process.env[name] === "string" &&
        process.env[name].trim().length > 0
    );

    return configured
        ? "🟢 Configurado (conectividade não testada)"
        : "🔴 Desativado: chave não configurada";
}

function getCpuInfo() {
    const cpus = os.cpus();
    const model = cpus[0]?.model?.trim() || "Não identificado";
    const load = os.loadavg();

    return {
        model,
        cores: cpus.length,
        load: os.platform() === "win32"
            ? "indisponível nesta plataforma"
            : load.map(value => value.toFixed(2)).join(" / ")
    };
}

export default {
    name: "status",
    description: "Mostra o estado do bot, memória e informações do sistema",

    async execute(sock, msg) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        const memory = process.memoryUsage();
        const totalMemory = os.totalmem();
        const freeMemory = os.freemem();
        const usedSystemMemory = Math.max(0, totalMemory - freeMemory);
        const cpu = getCpuInfo();

        const connected = Boolean(sock.user?.id);
        const connectionText = connected
            ? "🟢 Conectado ao WhatsApp"
            : "🟠 Conexão não confirmada / reconectando";

        const lines = [
            "🌸 *STATUS • CHIRU SAN BOT*",
            "",
            "📡 *Conexão*",
            `• WhatsApp: ${connectionText}`,
            `• Tempo ativo: ${formatDuration(process.uptime())}`,
            "",
            "🧠 *Memória do processo (Node.js)*",
            `• RAM total do processo (RSS): ${formatBytes(memory.rss)}`,
            `• Heap usado: ${formatBytes(memory.heapUsed)} / ${formatBytes(memory.heapTotal)}`,
            `• Memória externa: ${formatBytes(memory.external)}`,
            `• ArrayBuffers: ${formatBytes(memory.arrayBuffers)}`,
            "",
            "💻 *Memória do sistema*",
            `• Em uso: ${formatBytes(usedSystemMemory)} / ${formatBytes(totalMemory)}`,
            `• Livre: ${formatBytes(freeMemory)}`,
            "",
            "⚙️ *Processador e ambiente*",
            `• CPU: ${cpu.model}`,
            `• Núcleos lógicos: ${cpu.cores}`,
            `• Carga média (1 / 5 / 15 min): ${cpu.load}`,
            `• Sistema: ${os.type()} ${os.release()}`,
            `• Arquitetura: ${process.arch}`,
            `• Node.js: ${process.version}`,
            "",
            "🧩 *Serviços*",
            `• IA (provedores): ${serviceStatus(["GROQ_API_KEY", "PORTKEY_API_KEY"])}`,
            `• Pesquisa web Tavily: ${serviceStatus(["TAVILY_API_KEY"])}`,
            "",
            "ℹ️ *Observação:* RAM do processo e RAM do sistema são medidas diferentes. Carga média não é porcentagem de CPU. Serviços configurados não tiveram sua conexão testada. Nenhuma chave privada é exibida."
        ];

        try {
            await sock.sendMessage(jid, { text: lines.join("\n") }, { quoted: msg });
        } catch (error) {
            console.error("Erro no comando status:", error?.message || error);
        }
    }
};
