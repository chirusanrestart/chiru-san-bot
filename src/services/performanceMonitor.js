import { performance } from "node:perf_hooks";

// Mede duração das tarefas sem registrar cada execução individualmente.
export function createPerformanceMonitor({
    intervalMs = 60_000,
    onReport = report => console.log(
        `📊 Desempenho | CPU: ${report.cpuPercent.toFixed(1)}% | RAM: ${report.rssMb} MiB | Heap: ${report.heapMb} MiB | ${report.tasks}`
    ),
    cpuUsage = () => process.cpuUsage(),
    memoryUsage = () => process.memoryUsage(),
    now = () => performance.now(),
    setIntervalFn = setInterval,
    clearIntervalFn = clearInterval
} = {}) {
    const metrics = new Map();
    let timer = null;
    let previousCpu = cpuUsage();
    let previousTime = now();

    async function measure(name, operation) {
        const startedAt = now();
        let metric = metrics.get(name);

        if (!metric) {
            metric = { count: 0, totalMs: 0, maxMs: 0, active: 0, errors: 0 };
            metrics.set(name, metric);
        }

        metric.active++;
        try {
            return await operation();
        } catch (error) {
            metric.errors++;
            throw error;
        } finally {
            const elapsed = Math.max(0, now() - startedAt);
            metric.active = Math.max(0, metric.active - 1);
            metric.count++;
            metric.totalMs += elapsed;
            metric.maxMs = Math.max(metric.maxMs, elapsed);
        }
    }

    function snapshot() {
        const currentTime = now();
        const currentCpu = cpuUsage();
        const elapsedMs = Math.max(0, currentTime - previousTime);
        const cpuDeltaUs =
            Math.max(0, currentCpu.user - previousCpu.user) +
            Math.max(0, currentCpu.system - previousCpu.system);

        previousCpu = currentCpu;
        previousTime = currentTime;

        const memory = memoryUsage();
        const tasks = [...metrics.entries()]
            .map(([name, metric]) => ({
                name,
                count: metric.count,
                averageMs: metric.count ? metric.totalMs / metric.count : 0,
                maxMs: metric.maxMs,
                active: metric.active,
                errors: metric.errors
            }))
            .sort((a, b) => b.totalMs - a.totalMs)
            .slice(0, 6);

        return {
            cpuPercent: elapsedMs > 0 ? (cpuDeltaUs / (elapsedMs * 1000)) * 100 : 0,
            rssMb: Math.round(memory.rss / 1024 / 1024),
            heapMb: Math.round(memory.heapUsed / 1024 / 1024),
            tasks: tasks.map(task =>
                `${task.name}: ${task.count}x, média ${task.averageMs.toFixed(0)}ms, máx ${task.maxMs.toFixed(0)}ms, ativas ${task.active}, erros ${task.errors}`
            ).join(" | ") || "sem tarefas medidas"
        };
    }

    function report() {
        try {
            onReport(snapshot());
        } catch (error) {
            console.warn("⚠️ Falha ao gerar relatório de desempenho:", error?.message || error);
        }
    }

    function start() {
        if (timer) return;
        previousCpu = cpuUsage();
        previousTime = now();
        timer = setIntervalFn(report, Math.max(10_000, intervalMs));
        timer?.unref?.();
    }

    function stop() {
        if (!timer) return;
        clearIntervalFn(timer);
        timer = null;
    }

    return { measure, snapshot, report, start, stop };
}
