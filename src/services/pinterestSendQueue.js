import { mahoragaEngine } from "./mahoragaEngine.js";

const TASK_TYPE = "pinterest-send";
const DEFAULT_INTERVAL_MS = 500;

function defaultSleep(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/**
 * Serializes Pinterest batches process-wide and adapts the pause between sends.
 * Network operations remain asynchronous; the queue only awaits their promises.
 */
export function createPinterestSendQueue({
    engine = mahoragaEngine,
    now = () => Date.now(),
    sleep = defaultSleep
} = {}) {
    if (!engine || typeof engine.getInterval !== "function" || typeof engine.measure !== "function") {
        throw new TypeError("Pinterest send queue requires a Mahoraga-compatible engine.");
    }
    if (typeof now !== "function" || typeof sleep !== "function") {
        throw new TypeError("Pinterest send queue clock and sleep must be functions.");
    }

    let tail = Promise.resolve();
    let lastSendAt = null;
    let pending = 0;

    async function send(operation) {
        if (typeof operation !== "function") {
            throw new TypeError("Pinterest send expects an operation function.");
        }

        const recommendedInterval = Math.max(
            0,
            Number(engine.getInterval(TASK_TYPE, DEFAULT_INTERVAL_MS)) || DEFAULT_INTERVAL_MS
        );

        if (lastSendAt !== null) {
            const elapsed = Math.max(0, Number(now()) - lastSendAt);
            const remaining = Math.max(0, recommendedInterval - elapsed);
            if (remaining > 0) await sleep(remaining);
        }

        return engine.measure(TASK_TYPE, async () => {
            try {
                return await operation();
            } finally {
                lastSendAt = Number(now());
            }
        });
    }

    function enqueue(work) {
        if (typeof work !== "function") {
            throw new TypeError("Pinterest queue expects a work function.");
        }

        pending++;
        const result = tail.then(() => work({ send }));
        const tracked = result.finally(() => {
            pending = Math.max(0, pending - 1);
        });

        // A failed batch must not poison the promise chain for later batches.
        tail = tracked.catch(() => undefined);
        return tracked;
    }

    function getStatus() {
        return { pending, lastSendAt };
    }

    return { enqueue, getStatus };
}

export const pinterestSendQueue = createPinterestSendQueue();
