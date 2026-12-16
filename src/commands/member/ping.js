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

export default {
    name: "ping",
    description: "Mostra a latência de envio, memória e tempo ativo",

    async execute(sock, msg) {
        const jid = msg.key?.remoteJid;
        if (!jid) return;

        const start = Date.now();

        await sock.sendMessage(
            jid,
            { text: "🏓 Ping..." },
            { quoted: msg }
        );

        const latency = Date.now() - start;
        const memory = process.memoryUsage();
        const totalMemory = os.totalmem();
        const freeMemory = os.freemem();
        const usedSystemMemory = Math.max(0, totalMemory - freeMemory);

        const lines = [
            "🏓 *PONG • CHIRU SAN BOT*",
            `⚡ Tempo de envio: ${latency} ms`,
            `⏱️ Tempo ativo: ${formatDuration(process.uptime())}`,
            "",
            "🧠 *Memória do bot*",
            `• RAM do processo (RSS): ${formatBytes(memory.rss)}`,
            `• Heap usado: ${formatBytes(memory.heapUsed)} / ${formatBytes(memory.heapTotal)}`,
            "",
            "💻 *Memória do sistema*",
            `• Em uso: ${formatBytes(usedSystemMemory)} / ${formatBytes(totalMemory)}`,
            `• Livre: ${formatBytes(freeMemory)}`
        ];

        await sock.sendMessage(
            jid,
            { text: lines.join("\n") },
            { quoted: msg }
        );
    }
};
