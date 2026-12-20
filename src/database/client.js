import path from "node:path";
import { Worker } from "node:worker_threads";

let current = null;

function makeError(details, fallback = "SQLite worker failed.") {
    const error = new Error(details?.message || fallback);
    if (details?.name) error.name = details.name;
    if (details?.code) error.code = details.code;
    if (details?.stack) error.stack = details.stack;
    return error;
}

function rejectPending(state, error) {
    for (const request of state.pending.values()) request.reject(error);
    state.pending.clear();
}

function detach(state) {
    if (current === state) current = null;
}

export async function openDatabase(options = {}) {
    if (current?.ready) return;
    if (current?.opening) return current.opening;
    if (current) throw new Error("SQLite database is already changing state.");

    const configuredPath = typeof options.path === "string" && options.path.trim()
        ? options.path.trim()
        : process.env.CHIRU_DB_PATH?.trim() || "data/chiru.sqlite";
    const databasePath = configuredPath === ":memory:"
        ? configuredPath
        : path.resolve(configuredPath);
    const requestedTimeout = Number(options.busyTimeoutMs ?? 5000);
    const busyTimeoutMs = Number.isFinite(requestedTimeout)
        ? Math.min(30000, Math.max(0, Math.floor(requestedTimeout)))
        : 5000;

    const state = {
        worker: null,
        ready: false,
        closing: false,
        opening: null,
        closePromise: null,
        resolveOpen: null,
        rejectOpen: null,
        resolveClose: null,
        rejectClose: null,
        nextRequestId: 1,
        pending: new Map()
    };
    current = state;

    state.opening = new Promise((resolve, reject) => {
        state.resolveOpen = resolve;
        state.rejectOpen = reject;

        const worker = new Worker(new URL("./worker.js", import.meta.url), {
            workerData: { path: databasePath, busyTimeoutMs }
        });
        state.worker = worker;

        const fail = error => {
            if (current !== state) return;
            state.ready = false;
            rejectPending(state, error);
            if (state.rejectOpen) {
                state.rejectOpen(error);
                state.rejectOpen = null;
            }
            if (state.rejectClose) {
                state.rejectClose(error);
                state.rejectClose = null;
            }
            detach(state);
            worker.terminate().catch(() => {});
        };

        worker.on("message", message => {
            if (message?.type === "ready") {
                state.ready = true;
                state.resolveOpen?.();
                state.resolveOpen = null;
                state.rejectOpen = null;
                return;
            }

            if (message?.type === "fatal") {
                fail(makeError(message.error, "SQLite database initialization failed."));
                return;
            }

            if (message?.type === "response") {
                const request = state.pending.get(message.id);
                if (!request) return;
                state.pending.delete(message.id);
                if (message.ok) request.resolve(message.result);
                else request.reject(makeError(message.error));
            }
        });

        worker.on("error", error => fail(error));

        worker.on("exit", code => {
            if (current !== state) return;

            if (state.closing) {
                detach(state);
                if (code === 0) state.resolveClose?.();
                else state.rejectClose?.(new Error("SQLite worker exited with code " + code + "."));
                state.resolveClose = null;
                state.rejectClose = null;
                return;
            }

            const error = new Error("SQLite worker exited unexpectedly with code " + code + ".");
            state.ready = false;
            rejectPending(state, error);
            if (state.rejectOpen) {
                state.rejectOpen(error);
                state.rejectOpen = null;
            }
            detach(state);
        });
    });

    try {
        await state.opening;
    } finally {
        state.opening = null;
    }
}

export function requestDatabase(operation, payload = {}) {
    const state = current;
    if (!state?.ready || state.closing) {
        return Promise.reject(new Error("SQLite database is not open."));
    }
    if (typeof operation !== "string" || !operation.trim()) {
        return Promise.reject(new TypeError("Database operation must be a non-empty string."));
    }

    const id = state.nextRequestId++;
    return new Promise((resolve, reject) => {
        state.pending.set(id, { resolve, reject });
        try {
            state.worker.postMessage({ type: "request", id, operation, payload });
        } catch (error) {
            state.pending.delete(id);
            reject(error);
        }
    });
}

export async function closeDatabase() {
    const state = current;
    if (!state) return;
    if (state.opening) await state.opening;
    if (state.closePromise) return state.closePromise;
    if (!state.ready) {
        detach(state);
        await state.worker?.terminate();
        return;
    }

    state.closing = true;
    state.closePromise = new Promise((resolve, reject) => {
        state.resolveClose = resolve;
        state.rejectClose = reject;
    });

    try {
        state.worker.postMessage({ type: "close" });
    } catch (error) {
        state.rejectClose?.(error);
    }

    return state.closePromise;
}
