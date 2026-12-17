// Controle adaptativo da concorrência com base no uso real de CPU deste processo Node.js.
// Não consulta nem altera limites do sistema operacional: apenas regula quantas tarefas
// o próprio bot inicia em paralelo.
export function createCpuLoadController({
    minConcurrency = 1,
    maxConcurrency = 32,
    initialConcurrency = 2,
    targetCpuPercent = 70,
    sampleIntervalMs = 1000,
    cpuUsage = () => process.cpuUsage(),
    now = () => process.hrtime.bigint(),
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval,
    onChange = () => {}
} = {}) {
    const minimum = Math.max(1, Math.floor(Number(minConcurrency) || 1));
    let maximum = Math.max(minimum, Math.floor(Number(maxConcurrency) || minimum));
    const target = Math.max(1, Number(targetCpuPercent) || 70);
    const interval = Math.max(250, Number(sampleIntervalMs) || 1000);

    let concurrency = Math.min(
        maximum,
        Math.max(minimum, Math.floor(Number(initialConcurrency) || minimum))
    );
    let previousCpu = cpuUsage();
    let previousTime = now();
    let timer = null;

    function sample() {
        const currentTime = now();
        const currentCpu = cpuUsage();
        const elapsedNs = Number(currentTime - previousTime);
        const elapsedMs = elapsedNs / 1e6;

        const cpuDeltaUs =
            Math.max(0, currentCpu.user - previousCpu.user) +
            Math.max(0, currentCpu.system - previousCpu.system);

        previousCpu = currentCpu;
        previousTime = currentTime;

        if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
            return { cpuPercent: null, concurrencyLimit: concurrency };
        }

        // 100% equivale a consumir aproximadamente um núcleo inteiro.
        // O valor pode passar de 100% se o processo usar mais de um núcleo.
        const cpuPercent = (cpuDeltaUs / (elapsedMs * 1000)) * 100;
        const previousLimit = concurrency;

        if (cpuPercent > target * 1.1) {
            // Redução rápida quando há pressão de CPU.
            concurrency = Math.max(minimum, Math.floor(concurrency * 0.75));
            if (concurrency === previousLimit && concurrency > minimum) {
                concurrency--;
            }
        } else if (cpuPercent < target * 0.75) {
            // Recuperação gradual para evitar oscilações e novos picos.
            concurrency = Math.min(maximum, concurrency + 1);
        }

        if (concurrency !== previousLimit) {
            onChange({
                cpuPercent,
                previousLimit,
                concurrencyLimit: concurrency
            });
        }

        return { cpuPercent, concurrencyLimit: concurrency };
    }

    function start() {
        if (timer) return;
        previousCpu = cpuUsage();
        previousTime = now();
        timer = setIntervalFn(sample, interval);
        timer?.unref?.();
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
        setMaxConcurrency: nextMaximum => {
            const requested = Math.floor(Number(nextMaximum));
            if (!Number.isFinite(requested)) return maximum;
            maximum = Math.max(minimum, requested);
            if (concurrency > maximum) concurrency = maximum;
            return maximum;
        },
        getConcurrencyLimit: () => concurrency,
        getMaxConcurrency: () => maximum
    };
}
