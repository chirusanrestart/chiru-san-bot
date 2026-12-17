import os from "node:os";
import fs from "node:fs/promises";

// Limita a concorrência quando a memória do processo se aproxima do limite disponível.
// Não encerra tarefas em andamento: apenas restringe novos trabalhos.
export function createResourceController({
    cpuController,
    baseMaxConcurrency = 8,
    minConcurrency = 1,
    softMemoryPercent = 0.78,
    hardMemoryPercent = 0.88,
    recoveryMemoryPercent = 0.68,
    sampleIntervalMs = 10_000,
    memoryLimitBytes = 0,
    memoryUsage = () => process.memoryUsage(),
    detectMemoryLimit = async () => {
        for (const path of [
            "/sys/fs/cgroup/memory.max",
            "/sys/fs/cgroup/memory/memory.limit_in_bytes"
        ]) {
            try {
                const raw = (await fs.readFile(path, "utf8")).trim();
                if (raw === "max") continue;
                const value = Number(raw);
                if (Number.isFinite(value) && value > 0 && value < 2 ** 60) {
                    return value;
                }
            } catch {
                // Tenta o próximo formato de cgroup.
            }
        }

        return os.totalmem();
    },
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    onChange = () => {}
} = {}) {
    if (!cpuController || typeof cpuController.setMaxConcurrency !== "function") {
        throw new TypeError("cpuController precisa oferecer setMaxConcurrency().");
    }

    const minimum = Math.max(1, Math.floor(Number(minConcurrency) || 1));
    const maximum = Math.max(minimum, Math.floor(Number(baseMaxConcurrency) || minimum));
    const soft = Math.min(0.99, Math.max(0.1, Number(softMemoryPercent) || 0.78));
    const hard = Math.min(0.99, Math.max(soft + 0.01, Number(hardMemoryPercent) || 0.88));
    const recovery = Math.min(soft - 0.01, Math.max(0.05, Number(recoveryMemoryPercent) || 0.68));
    const interval = Math.max(5_000, Number(sampleIntervalMs) || 10_000);

    let limitBytes = Number(memoryLimitBytes) > 0 ? Number(memoryLimitBytes) : 0;
    let timer = null;
    let starting = null;
    let mode = "normal";
    let currentMax = maximum;

    function sample() {
        if (!limitBytes) return null;

        const rss = Number(memoryUsage()?.rss) || 0;
        const ratio = rss / limitBytes;
        let nextMode = mode;

        if (ratio >= hard) nextMode = "critical";
        else if (ratio >= soft && mode !== "critical") nextMode = "constrained";
        else if (ratio <= recovery) nextMode = "normal";

        if (nextMode !== mode) {
            mode = nextMode;
            const nextMax = mode === "critical"
                ? minimum
                : mode === "constrained"
                    ? Math.max(minimum, Math.ceil(maximum / 2))
                    : maximum;

            if (nextMax !== currentMax) {
                const previousMax = currentMax;
                currentMax = nextMax;
                cpuController.setMaxConcurrency(currentMax);
                onChange({
                    mode,
                    rssBytes: rss,
                    memoryLimitBytes: limitBytes,
                    memoryPercent: ratio * 100,
                    previousMaxConcurrency: previousMax,
                    maxConcurrency: currentMax
                });
            }
        }

        return {
            mode,
            rssBytes: rss,
            memoryLimitBytes: limitBytes,
            memoryPercent: ratio * 100,
            maxConcurrency: currentMax
        };
    }

    async function start() {
        if (timer) return;
        if (starting) return starting;

        starting = (async () => {
            if (!limitBytes) {
                try {
                    limitBytes = await detectMemoryLimit();
                } catch {
                    limitBytes = 0;
                }
            }

            if (!Number.isFinite(limitBytes) || limitBytes <= 0) {
                console.warn("⚠️ Limite de memória não detectado; controle adaptativo de RAM desativado.");
                return;
            }

            console.log(
                `🧠 Controle de RAM ativo: limite detectado de ${Math.round(limitBytes / 1024 / 1024)} MiB.`
            );

            sample();
            timer = setIntervalFn(sample, interval);
            timer?.unref?.();
        })();

        try {
            await starting;
        } finally {
            starting = null;
        }
    }

    function stop() {
        if (!timer) return;
        clearIntervalFn(timer);
        timer = null;
    }

    return {
        start,
        stop,
        sample,
        getMode: () => mode,
        getMemoryLimitBytes: () => limitBytes,
        getMaxConcurrency: () => currentMax
    };
}
