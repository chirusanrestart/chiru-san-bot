import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CONFIG_PATH = path.resolve(
    process.env.CPU_BURST_CONFIG || "data/cpu-burst.json"
);

export const DEFAULT_CPU_BURST_CONFIG = Object.freeze({
    enabled: false,
    cpuLimitPercent: 40,
    minPauseMs: 500
});

function normalizeConfig(value = {}) {
    const cpuLimitPercent = Number(value.cpuLimitPercent);
    const minPauseMs = Number(value.minPauseMs);

    return {
        enabled: value.enabled === true,
        cpuLimitPercent: Number.isFinite(cpuLimitPercent)
            ? Math.min(100, Math.max(1, Math.round(cpuLimitPercent)))
            : DEFAULT_CPU_BURST_CONFIG.cpuLimitPercent,
        minPauseMs: Number.isFinite(minPauseMs)
            ? Math.min(60_000, Math.max(0, Math.round(minPauseMs)))
            : DEFAULT_CPU_BURST_CONFIG.minPauseMs
    };
}

export async function readCpuBurstConfig() {
    try {
        const raw = await fs.readFile(CONFIG_PATH, "utf8");
        return normalizeConfig(JSON.parse(raw));
    } catch (error) {
        if (error?.code === "ENOENT") {
            return { ...DEFAULT_CPU_BURST_CONFIG };
        }
        throw error;
    }
}

export async function writeCpuBurstConfig(value) {
    const config = normalizeConfig(value);
    await fs.mkdir(path.dirname(CONFIG_PATH), { recursive: true });
    const temporaryPath = CONFIG_PATH + ".tmp";
    await fs.writeFile(temporaryPath, JSON.stringify(config, null, 2) + "\n", "utf8");
    await fs.rename(temporaryPath, CONFIG_PATH);
    return config;
}

export function createCpuBurstController({
    readConfig = readCpuBurstConfig,
    cpuUsage = process.cpuUsage,
    sleepFn = sleep,
    log = console.log
} = {}) {
    let queue = Promise.resolve();

    function run(task) {
        if (typeof task !== "function") {
            return Promise.reject(new TypeError("A tarefa precisa ser uma função."));
        }

        const execution = queue.then(async () => {
            const config = await readConfig();
            if (!config.enabled) return task();

            const startedCpu = cpuUsage();

            try {
                return await task();
            } finally {
                const used = cpuUsage(startedCpu);
                const cpuMs = Math.max(0, (used.user + used.system) / 1000);
                const target = Math.min(100, Math.max(1, config.cpuLimitPercent));
                const calculatedPause = cpuMs * ((100 - target) / target);
                const pauseMs = Math.max(config.minPauseMs, Math.ceil(calculatedPause));

                if (pauseMs > 0) {
                    log(
                        `[CPU Burst] tarefa concluída; CPU usada: ${cpuMs.toFixed(1)} ms; ` +
                        `pausa: ${pauseMs} ms; alvo médio: ${target}%.`
                    );
                    await sleepFn(pauseMs);
                }
            }
        });

        queue = execution.then(() => undefined, () => undefined);
        return execution;
    }

    return { run };
}

const MEDIA_FIELDS = ["image", "video", "audio", "document", "sticker", "ptv"];

export function isMediaSendPayload(content) {
    if (!content || typeof content !== "object") return false;
    return MEDIA_FIELDS.some(field => Object.hasOwn(content, field));
}

const SOCKET_WRAPPED = Symbol.for("chiru.cpuBurstWrapped");

export function wrapMediaSendWithCpuBurst(sock, controller = createCpuBurstController()) {
    if (!sock || typeof sock.sendMessage !== "function") {
        throw new TypeError("Socket Baileys inválido para instalar o CPU Burst.");
    }
    if (sock[SOCKET_WRAPPED]) return false;

    const originalSendMessage = sock.sendMessage;

    sock.sendMessage = function (jid, content, options) {
        if (!isMediaSendPayload(content)) {
            return originalSendMessage.call(this, jid, content, options);
        }

        return controller.run(() =>
            originalSendMessage.call(this, jid, content, options)
        );
    };

    Object.defineProperty(sock, SOCKET_WRAPPED, { value: true });
    return true;
}
