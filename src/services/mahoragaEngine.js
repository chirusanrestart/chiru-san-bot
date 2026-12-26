import os from "node:os";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
    getMediaCacheDatabaseStatus,
    readMediaCacheRecord,
    writeMediaCacheRecord
} from "./mediaCacheDatabase.js";

const PROFILE_VERSION = 1;
const PROFILE_PREFIX = "mahoraga:v1:";
const DEFAULT_MAX_CONCURRENCY = 8;
const DEFAULT_MIN_CONCURRENCY = 1;
const DEFAULT_INITIAL_CONCURRENCY = 2;
const DEFAULT_MIN_INTERVAL_MS = 100;
const DEFAULT_MAX_INTERVAL_MS = 3000;
const DEFAULT_INITIAL_INTERVAL_MS = 500;
const DEFAULT_INTERVAL_STEP_MS = 100;

function normalizeTaskType(value) {
    const taskType = String(value || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._:-]{0,79}$/.test(taskType)) {
        throw new TypeError("Tipo de tarefa Mahoraga inválido.");
    }
    return taskType;
}

function clampConcurrency(value, minimum, maximum) {
    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed)) return minimum;
    return Math.min(maximum, Math.max(minimum, parsed));
}

function clampInterval(value, minimum, maximum) {
    const parsed = Math.floor(Number(value));
    if (!Number.isFinite(parsed)) return minimum;
    return Math.min(maximum, Math.max(minimum, parsed));
}

function defaultEnvironment() {
    return {
        platform: process.platform,
        arch: process.arch,
        cpuCount: typeof os.availableParallelism === "function"
            ? os.availableParallelism()
            : os.cpus().length,
        totalMemoryBytes: os.totalmem()
    };
}

function makeEnvironmentKey(environment) {
    return createHash("sha256")
        .update(JSON.stringify(environment))
        .digest("hex")
        .slice(0, 24);
}

function defaultStorage() {
    return {
        read: readMediaCacheRecord,
        write: (key, value) => {
            if (!getMediaCacheDatabaseStatus().persistent) return false;
            writeMediaCacheRecord(key, value);
            return true;
        },
        isPersistent: () => getMediaCacheDatabaseStatus().persistent
    };
}

/**
 * Learns safe per-workload concurrency profiles and stores them in the existing
 * media-cache SQLite database. It never changes process limits or system settings.
 */
export function createMahoragaEngine({
    minConcurrency = DEFAULT_MIN_CONCURRENCY,
    maxConcurrency = DEFAULT_MAX_CONCURRENCY,
    initialConcurrency = DEFAULT_INITIAL_CONCURRENCY,
    minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
    maxIntervalMs = DEFAULT_MAX_INTERVAL_MS,
    initialIntervalMs = DEFAULT_INITIAL_INTERVAL_MS,
    intervalStepMs = DEFAULT_INTERVAL_STEP_MS,
    targetCpuPercent = 85,
    softMemoryPercent = 0.78,
    hardMemoryPercent = 0.88,
    memoryLimitBytes = 0,
    getMemoryLimitBytes = null,
    memoryUsage = () => process.memoryUsage(),
    cpuUsage = () => process.cpuUsage(),
    now = () => performance.now(),
    wallNow = () => Date.now(),
    environment = defaultEnvironment(),
    storage = defaultStorage(),
    onChange = change => {
        const updates = [];
        if (change.previousConcurrency !== change.concurrency) {
            updates.push("concorrência " + change.previousConcurrency + " → " + change.concurrency);
        }
        if (change.previousIntervalMs !== change.intervalMs) {
            updates.push("intervalo " + change.previousIntervalMs + "ms → " + change.intervalMs + "ms");
        }
        console.log("[Mahoraga] " + change.taskType + ": " + updates.join(" | ") + " (" + change.reason + ").");
    }
} = {}) {
    const minimum = Math.max(1, Math.floor(Number(minConcurrency) || 1));
    const maximum = Math.max(minimum, Math.floor(Number(maxConcurrency) || minimum));
    const initial = clampConcurrency(initialConcurrency, minimum, maximum);
    const minimumInterval = Math.max(1, Math.floor(Number(minIntervalMs) || DEFAULT_MIN_INTERVAL_MS));
    const maximumInterval = Math.max(minimumInterval, Math.floor(Number(maxIntervalMs) || DEFAULT_MAX_INTERVAL_MS));
    const initialInterval = clampInterval(initialIntervalMs, minimumInterval, maximumInterval);
    const intervalStep = Math.max(1, Math.floor(Number(intervalStepMs) || DEFAULT_INTERVAL_STEP_MS));
    const targetCpu = Math.max(1, Number(targetCpuPercent) || 85);
    const softMemory = Math.min(0.99, Math.max(0.1, Number(softMemoryPercent) || 0.78));
    const hardMemory = Math.min(0.99, Math.max(softMemory + 0.01, Number(hardMemoryPercent) || 0.88));
    const profiles = new Map();
    const activeTasks = new Map();
    const intervalEnabledTasks = new Set();
    const environmentKey = makeEnvironmentKey(environment);

    let memoryLimitProvider = typeof getMemoryLimitBytes === "function"
        ? getMemoryLimitBytes
        : () => Number(memoryLimitBytes) > 0 ? Number(memoryLimitBytes) : os.totalmem();
    let started = false;
    let persistenceAvailable = null;
    let persistenceWarningShown = false;

    function currentMemoryLimit() {
        try {
            const value = Number(memoryLimitProvider());
            return Number.isFinite(value) && value > 0 ? value : os.totalmem();
        } catch {
            return os.totalmem();
        }
    }

    function profileKey(taskType) {
        return PROFILE_PREFIX + environmentKey + ":" + taskType;
    }

    function createEmptyProfile(taskType) {
        return {
            version: PROFILE_VERSION,
            environmentKey,
            environment,
            taskType,
            memoryLimitBytes: currentMemoryLimit(),
            recommendedConcurrency: initial,
            recommendedIntervalMs: initialInterval,
            intervalSuccessStreak: 0,
            sampleCount: 0,
            successCount: 0,
            failureCount: 0,
            successStreak: 0,
            averageDurationMs: 0,
            averageRssBytes: 0,
            peakRssBytes: 0,
            lastDurationMs: 0,
            lastRssBytes: 0,
            lastCpuPercent: 0,
            updatedAt: wallNow()
        };
    }

    function isCompatibleProfile(profile) {
        if (!profile || profile.version !== PROFILE_VERSION) return false;
        if (profile.environmentKey !== environmentKey) return false;
        if (profile.taskType === undefined) return false;
        if (!Number.isInteger(profile.recommendedConcurrency)) return false;

        const previousLimit = Number(profile.memoryLimitBytes);
        const currentLimit = currentMemoryLimit();
        if (previousLimit > 0) {
            const drift = Math.abs(currentLimit - previousLimit) / previousLimit;
            if (drift > 0.2) return false;
        }
        return true;
    }

    function loadProfile(taskType) {
        if (profiles.has(taskType)) return profiles.get(taskType);

        let profile = null;
        try {
            profile = storage.read(profileKey(taskType));
        } catch (error) {
            if (!persistenceWarningShown) {
                persistenceWarningShown = true;
                console.warn("[Mahoraga] Não foi possível ler o aprendizado persistido:", error?.message || error);
            }
        }

        if (!isCompatibleProfile(profile) || profile.taskType !== taskType) {
            profile = createEmptyProfile(taskType);
        } else {
            profile = {
                ...createEmptyProfile(taskType),
                ...profile,
                recommendedConcurrency: clampConcurrency(
                    profile.recommendedConcurrency,
                    minimum,
                    maximum
                ),
                recommendedIntervalMs: clampInterval(
                    profile.recommendedIntervalMs ?? initialInterval,
                    minimumInterval,
                    maximumInterval
                ),
                intervalSuccessStreak: Math.max(0, Math.floor(Number(profile.intervalSuccessStreak) || 0))
            };
        }

        profiles.set(taskType, profile);
        return profile;
    }

    function persistProfile(profile) {
        try {
            const persistent = typeof storage.isPersistent === "function"
                ? storage.isPersistent()
                : true;
            persistenceAvailable = Boolean(persistent);
            if (!persistenceAvailable) return false;
            storage.write(profileKey(profile.taskType), profile);
            return true;
        } catch (error) {
            persistenceAvailable = false;
            if (!persistenceWarningShown) {
                persistenceWarningShown = true;
                console.warn("[Mahoraga] Aprendizado mantido apenas na RAM; SQLite indisponível:", error?.message || error);
            }
            return false;
        }
    }

    function observe(taskTypeValue, sample = {}) {
        const taskType = normalizeTaskType(taskTypeValue);
        const profile = loadProfile(taskType);
        const success = sample.success !== false;
        const durationMs = Math.max(0, Number(sample.durationMs) || 0);
        const rssBytes = Math.max(0, Number(sample.rssBytes) || 0);
        const cpuPercent = Math.max(0, Number(sample.cpuPercent) || 0);
        const activeAtStart = Math.max(1, Math.floor(Number(sample.activeAtStart) || 1));
        const memoryLimit = Math.max(1, Number(sample.memoryLimitBytes) || currentMemoryLimit());
        const memoryRatio = rssBytes / memoryLimit;
        const previousAverage = profile.averageDurationMs;
        const previousConcurrency = profile.recommendedConcurrency;
        const previousIntervalMs = profile.recommendedIntervalMs;
        const adaptiveIntervalEnabled = intervalEnabledTasks.has(taskType);
        let reason = "observação";
        let intervalReason = "estabilidade ainda sendo observada";

        profile.sampleCount++;
        if (success) profile.successCount++;
        else profile.failureCount++;

        if (!success) {
            profile.recommendedConcurrency = Math.max(
                minimum,
                Math.floor(profile.recommendedConcurrency * 0.75)
            );
            profile.successStreak = 0;
            reason = "falha";
        } else if (memoryRatio >= hardMemory) {
            profile.recommendedConcurrency = Math.max(
                minimum,
                Math.floor(profile.recommendedConcurrency * 0.75)
            );
            profile.successStreak = 0;
            reason = "pressão crítica de memória";
        } else if (
            memoryRatio >= softMemory ||
            cpuPercent > targetCpu * 1.2 ||
            (previousAverage > 0 && durationMs > previousAverage * 1.5)
        ) {
            profile.recommendedConcurrency = Math.max(
                minimum,
                profile.recommendedConcurrency - 1
            );
            profile.successStreak = 0;
            reason = memoryRatio >= softMemory
                ? "pressão de memória"
                : cpuPercent > targetCpu * 1.2
                    ? "pressão de CPU"
                    : "latência aumentou";
        } else if (
            activeAtStart >= profile.recommendedConcurrency &&
            memoryRatio < softMemory &&
            cpuPercent <= targetCpu
        ) {
            profile.successStreak++;
            if (profile.successStreak >= 4) {
                profile.recommendedConcurrency = Math.min(
                    maximum,
                    profile.recommendedConcurrency + 1
                );
                profile.successStreak = 0;
                reason = "carga estável";
            }
        } else {
            profile.successStreak = 0;
        }

        if (adaptiveIntervalEnabled) {
            const intervalPressure =
                memoryRatio >= softMemory ||
                cpuPercent > targetCpu ||
                (previousAverage > 0 && durationMs > previousAverage * 1.5);

            if (!success) {
                profile.recommendedIntervalMs = clampInterval(
                    Math.max(
                        profile.recommendedIntervalMs + intervalStep,
                        Math.ceil(profile.recommendedIntervalMs * 1.5)
                    ),
                    minimumInterval,
                    maximumInterval
                );
                profile.intervalSuccessStreak = 0;
                intervalReason = "falha na operação";
            } else if (intervalPressure) {
                profile.recommendedIntervalMs = clampInterval(
                    profile.recommendedIntervalMs + intervalStep,
                    minimumInterval,
                    maximumInterval
                );
                profile.intervalSuccessStreak = 0;
                intervalReason = memoryRatio >= softMemory
                    ? "pressão de memória"
                    : cpuPercent > targetCpu
                        ? "pressão de CPU"
                        : "latência aumentou";
            } else {
                profile.intervalSuccessStreak++;
                if (profile.intervalSuccessStreak >= 4) {
                    profile.recommendedIntervalMs = clampInterval(
                        profile.recommendedIntervalMs - intervalStep,
                        minimumInterval,
                        maximumInterval
                    );
                    profile.intervalSuccessStreak = 0;
                    intervalReason = "quatro operações estáveis";
                }
            }
        }

        const alpha = profile.sampleCount === 1 ? 1 : 0.2;
        profile.averageDurationMs = profile.averageDurationMs === 0
            ? durationMs
            : profile.averageDurationMs + alpha * (durationMs - profile.averageDurationMs);
        profile.averageRssBytes = profile.averageRssBytes === 0
            ? rssBytes
            : profile.averageRssBytes + alpha * (rssBytes - profile.averageRssBytes);
        profile.peakRssBytes = Math.max(profile.peakRssBytes, rssBytes);
        profile.lastDurationMs = durationMs;
        profile.lastRssBytes = rssBytes;
        profile.lastCpuPercent = cpuPercent;
        profile.memoryLimitBytes = memoryLimit;
        profile.updatedAt = wallNow();

        const concurrencyChanged = profile.recommendedConcurrency !== previousConcurrency;
        const intervalChanged = profile.recommendedIntervalMs !== previousIntervalMs;

        // Pinterest sends are frequent. Persist learned pacing changes, not every
        // successful image, because the existing SQLite backend uses DatabaseSync.
        if (!adaptiveIntervalEnabled || concurrencyChanged || intervalChanged) {
            persistProfile(profile);
        }

        if (concurrencyChanged || intervalChanged) {
            onChange({
                taskType,
                previousConcurrency,
                concurrency: profile.recommendedConcurrency,
                previousIntervalMs,
                intervalMs: profile.recommendedIntervalMs,
                reason: intervalChanged ? intervalReason : reason,
                sampleCount: profile.sampleCount,
                memoryPercent: memoryRatio * 100,
                cpuPercent
            });
        }

        return { ...profile };
    }

    async function measure(taskTypeValue, operation) {
        const taskType = normalizeTaskType(taskTypeValue);
        if (typeof operation !== "function") {
            throw new TypeError("Mahoraga.measure espera uma função.");
        }

        const activeAtStart = (activeTasks.get(taskType) || 0) + 1;
        activeTasks.set(taskType, activeAtStart);
        const startedAt = now();
        const cpuBefore = cpuUsage();
        const rssBefore = Number(memoryUsage()?.rss) || 0;
        let success = false;

        try {
            const result = await operation();
            success = true;
            return result;
        } finally {
            const elapsedMs = Math.max(0, now() - startedAt);
            const cpuAfter = cpuUsage();
            const cpuDeltaUs =
                Math.max(0, Number(cpuAfter.user) - Number(cpuBefore.user)) +
                Math.max(0, Number(cpuAfter.system) - Number(cpuBefore.system));
            const cpuPercent = elapsedMs > 0
                ? (cpuDeltaUs / (elapsedMs * 1000)) * 100
                : 0;
            const rssAfter = Number(memoryUsage()?.rss) || rssBefore;

            const active = Math.max(0, (activeTasks.get(taskType) || 1) - 1);
            if (active === 0) activeTasks.delete(taskType);
            else activeTasks.set(taskType, active);

            observe(taskType, {
                success,
                durationMs: elapsedMs,
                rssBytes: Math.max(rssBefore, rssAfter),
                cpuPercent,
                activeAtStart,
                memoryLimitBytes: currentMemoryLimit()
            });
        }
    }

    function start(taskTypes = []) {
        if (!Array.isArray(taskTypes)) {
            throw new TypeError("A lista de tarefas Mahoraga precisa ser um array.");
        }
        for (const taskType of taskTypes) {
            loadProfile(normalizeTaskType(taskType));
        }
        started = true;
        return getStatus();
    }

    function setMemoryLimitProvider(provider) {
        if (typeof provider !== "function") {
            throw new TypeError("O provedor de limite de memória precisa ser uma função.");
        }
        memoryLimitProvider = provider;
    }

    function getConcurrency(taskTypeValue, fallback = initial) {
        const taskType = normalizeTaskType(taskTypeValue);
        const profile = loadProfile(taskType);
        return clampConcurrency(
            profile.recommendedConcurrency || fallback,
            minimum,
            maximum
        );
    }

    function getInterval(taskTypeValue, fallback = initialInterval) {
        const taskType = normalizeTaskType(taskTypeValue);
        intervalEnabledTasks.add(taskType);
        const profile = loadProfile(taskType);
        return clampInterval(
            profile.recommendedIntervalMs ?? fallback,
            minimumInterval,
            maximumInterval
        );
    }

    function getProfile(taskTypeValue) {
        const taskType = normalizeTaskType(taskTypeValue);
        return { ...loadProfile(taskType) };
    }

    function getStatus() {
        return {
            started,
            environmentKey,
            loadedProfiles: profiles.size,
            activeTasks: Object.fromEntries(activeTasks),
            persistenceAvailable,
            minConcurrency: minimum,
            maxConcurrency: maximum
        };
    }

    return {
        start,
        measure,
        observe,
        getConcurrency,
        getInterval,
        getProfile,
        getStatus,
        setMemoryLimitProvider
    };
}

export const mahoragaEngine = createMahoragaEngine({
    maxConcurrency: 8,
    initialConcurrency: 2
});
