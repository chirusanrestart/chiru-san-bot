import fs from "node:fs/promises";
import path from "node:path";

const CGROUP_ROOT = "/sys/fs/cgroup";

function safeCgroupPath(value) {
    const normalized = path.posix.normalize("/" + String(value || "").replace(/^\/+/, ""));
    return normalized === "/" ? "" : normalized.slice(1);
}

async function readText(file) {
    try {
        return (await fs.readFile(file, "utf8")).trim();
    } catch {
        return null;
    }
}

async function candidateDirectories() {
    const candidates = [CGROUP_ROOT];
    const membership = await readText("/proc/self/cgroup");
    if (membership) {
        for (const line of membership.split("\\n")) {
            const parts = line.split(":");
            if (parts.length !== 3) continue;
            const [hierarchy, controllers, memberPath] = parts;
            const relative = safeCgroupPath(memberPath);
            if (hierarchy === "0" && controllers === "") {
                if (relative) candidates.unshift(path.join(CGROUP_ROOT, relative));
                continue;
            }
            if (controllers.split(",").includes("cpu")) {
                const roots = [
                    path.join(CGROUP_ROOT, "cpu"),
                    path.join(CGROUP_ROOT, "cpu,cpuacct")
                ];
                for (const root of roots) {
                    candidates.unshift(relative ? path.join(root, relative) : root);
                }
            }
        }
    }
    return [...new Set(candidates)];
}

async function readV2(directory) {
    const [cpuMax, stat] = await Promise.all([
        readText(path.join(directory, "cpu.max")),
        readText(path.join(directory, "cpu.stat"))
    ]);
    if (!cpuMax) return null;

    const [quotaRaw, periodRaw] = cpuMax.split(/\s+/);
    const period = Number(periodRaw);
    const quota = quotaRaw === "max" ? null : Number(quotaRaw);
    if (!Number.isFinite(period) || period <= 0) return null;

    const stats = Object.fromEntries(
        (stat || "").split("\n").map(line => {
            const [key, value] = line.trim().split(/\s+/);
            return [key, Number(value)];
        }).filter(([key, value]) => key && Number.isFinite(value))
    );

    return {
        version: 2,
        quotaCores: quota === null ? null : Math.max(0, quota / period),
        periods: stats.nr_periods ?? null,
        throttledPeriods: stats.nr_throttled ?? null,
        throttledUsec: stats.throttled_usec ?? null
    };
}

async function readV1(directory) {
    const [quotaRaw, periodRaw, stat] = await Promise.all([
        readText(path.join(directory, "cpu.cfs_quota_us")),
        readText(path.join(directory, "cpu.cfs_period_us")),
        readText(path.join(directory, "cpu.stat"))
    ]);
    const quota = Number(quotaRaw);
    const period = Number(periodRaw);
    if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
        return null;
    }

    const stats = Object.fromEntries(
        (stat || "").split("\n").map(line => {
            const [key, value] = line.trim().split(/\s+/);
            return [key, Number(value)];
        }).filter(([key, value]) => key && Number.isFinite(value))
    );

    return {
        version: 1,
        quotaCores: quota / period,
        periods: stats.nr_periods ?? null,
        throttledPeriods: stats.nr_throttled ?? null,
        throttledUsec: null
    };
}

export async function readSystemCpuLimits() {
    for (const directory of await candidateDirectories()) {
        const v2 = await readV2(directory);
        if (v2) return { ...v2, source: "cgroup-v2", available: true };

        const v1 = await readV1(directory);
        if (v1) return { ...v1, source: "cgroup-v1", available: true };
    }

    return {
        available: false,
        source: "unavailable",
        version: null,
        quotaCores: null,
        periods: null,
        throttledPeriods: null,
        throttledUsec: null
    };
}

export function getThrottleDelta(previous, current) {
    if (!previous || !current) return 0;
    if (
        Number.isFinite(previous.throttledPeriods) &&
        Number.isFinite(current.throttledPeriods) &&
        Number.isFinite(previous.periods) &&
        Number.isFinite(current.periods)
    ) {
        const periods = Math.max(0, current.periods - previous.periods);
        const throttled = Math.max(0, current.throttledPeriods - previous.throttledPeriods);
        return periods > 0 ? Math.min(1, throttled / periods) : 0;
    }
    return 0;
}
