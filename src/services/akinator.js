export const AKINATOR_REQUEST_INTERVAL_MS = 500;
export const AKINATOR_SESSION_TTL_MS = 30 * 60 * 1000;

const ANSWERS = new Map([
    ["1", 0], ["sim", 0], ["s", 0],
    ["2", 1], ["nao", 1], ["n", 1],
    ["3", 2], ["nao sei", 2], ["talvez", 2],
    ["4", 3], ["provavelmente", 3], ["provavelmente sim", 3],
    ["5", 4], ["provavelmente nao", 4], ["provavelmente negativo", 4]
]);

export function normalizeAkinatorInput(value) {
    return String(value || "").trim().toLocaleLowerCase("pt-BR")
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ");
}

export function parseAkinatorAnswer(value) {
    const normalized = normalizeAkinatorInput(value);
    return ANSWERS.has(normalized) ? ANSWERS.get(normalized) : null;
}

async function createClient() {
    const { AkinatorClient, Languages, Themes } = await import("akinator-client");
    return new AkinatorClient({
        language: Languages.Portuguese,
        theme: Themes.Character,
        childMode: false,
        retries: 1
    });
}

function statusCode(value) {
    return Number(value?.statusCode ?? value?.status ??
        value?.response?.statusCode ?? value?.response?.status ?? 0);
}

function retryAfterMs(value, now) {
    const headers = value?.headers ?? value?.response?.headers;
    const header = headers?.["retry-after"] ?? headers?.get?.("retry-after") ?? value?.retryAfter;
    if (header == null) return 5000;
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(String(header));
    return Number.isFinite(date) ? Math.max(0, date - now) : 5000;
}

export function createAkinatorService({
    clientFactory = createClient,
    minimumIntervalMs = AKINATOR_REQUEST_INTERVAL_MS,
    sessionTtlMs = AKINATOR_SESSION_TTL_MS,
    now = Date.now,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
    if (typeof clientFactory !== "function") throw new TypeError("clientFactory precisa ser uma função.");
    if (!Number.isFinite(minimumIntervalMs) || minimumIntervalMs < 0) {
        throw new TypeError("minimumIntervalMs precisa ser não negativo.");
    }

    const sessions = new Map();
    let queue = Promise.resolve();
    let nextRequestAt = 0;
    let cooldownUntil = 0;

    const keyOf = (chatJid, playerJid) => String(chatJid) + "\u0000" + String(playerJid);

    function prune() {
        const timestamp = now();
        for (const [key, session] of sessions) {
            if (!session.busy && timestamp - session.updatedAt >= sessionTtlMs) {
                sessions.delete(key);
            }
        }
    }

    function requestWithLimit(request) {
        const task = queue.then(async () => {
            const wait = Math.max(0, nextRequestAt - now(), cooldownUntil - now());
            if (wait > 0) await sleep(wait);
            try {
                const response = await request();
                if (statusCode(response) === 429) {
                    cooldownUntil = Math.max(cooldownUntil, now() + retryAfterMs(response, now()));
                }
                return response;
            } catch (error) {
                if (statusCode(error) === 429) {
                    cooldownUntil = Math.max(cooldownUntil, now() + retryAfterMs(error, now()));
                }
                throw error;
            } finally {
                nextRequestAt = Math.max(nextRequestAt, now() + minimumIntervalMs);
            }
        });
        queue = task.then(() => undefined, () => undefined);
        return task;
    }

    function installRequestLimiter(client) {
        // A versão 1.4.0 expõe _init/_got no runtime. O pacote fica fixado
        // nessa versão para limitar cada GET/POST, inclusive GET / e POST /game.
        if (typeof client?._init !== "function") return false;
        const originalInit = client._init;
        let wrapped = false;
        client._init = async function (...args) {
            const result = await originalInit.apply(this, args);
            if (!wrapped && typeof this._got === "function") {
                const originalRequest = this._got;
                this._got = (...requestArgs) => requestWithLimit(
                    () => Reflect.apply(originalRequest, this, requestArgs)
                );
                wrapped = true;
            }
            return result;
        };
        return true;
    }

    function getSession(chatJid, playerJid) {
        if (!chatJid || !playerJid) return null;
        prune();
        return sessions.get(keyOf(chatJid, playerJid)) || null;
    }

    async function runOperation(session, operation) {
        if (session.transportLimited) return operation(session.client);
        return requestWithLimit(() => operation(session.client));
    }

    async function start(chatJid, playerJid) {
        if (!chatJid || !playerJid) return { status: "invalid_key" };
        prune();
        const key = keyOf(chatJid, playerJid);
        const existing = sessions.get(key);
        if (existing) return { status: existing.busy ? "busy" : "exists", session: existing };

        const session = { client: null, transportLimited: false, busy: true, updatedAt: now() };
        sessions.set(key, session);
        try {
            session.client = await clientFactory();
            session.transportLimited = installRequestLimiter(session.client);
            const result = await runOperation(session, client => client.start());
            session.updatedAt = now();
            if (result?.ko || session.client.ko) sessions.delete(key);
            return { status: "ok", result, session };
        } catch (error) {
            if (sessions.get(key) === session) sessions.delete(key);
            return { status: "error", error };
        } finally {
            session.busy = false;
        }
    }

    async function operate(chatJid, playerJid, operation, finish = false) {
        const session = getSession(chatJid, playerJid);
        if (!session) return { status: "missing" };
        if (session.busy) return { status: "busy", session };
        if (!session.client) return { status: "invalid_session", session };

        session.busy = true;
        try {
            const result = await runOperation(session, operation);
            session.updatedAt = now();
            if (finish || result?.ko || session.client.ko) {
                sessions.delete(keyOf(chatJid, playerJid));
            }
            return { status: "ok", result, session };
        } catch (error) {
            session.updatedAt = now();
            return { status: "error", error, session };
        } finally {
            session.busy = false;
        }
    }

    function answer(chatJid, playerJid, answer) {
        return operate(chatJid, playerJid, client => client.answer(answer));
    }
    function back(chatJid, playerJid) {
        return operate(chatJid, playerJid, client => client.back());
    }
    function continueAfterWrongGuess(chatJid, playerJid) {
        return operate(chatJid, playerJid, client => client.continue());
    }
    function confirmWin(chatJid, playerJid) {
        return operate(chatJid, playerJid, client => client.submitWin(), true);
    }
    function cancel(chatJid, playerJid) {
        const session = getSession(chatJid, playerJid);
        if (!session) return { status: "missing" };
        if (session.busy) return { status: "busy", session };
        sessions.delete(keyOf(chatJid, playerJid));
        return { status: "cancelled" };
    }
    function getActiveCount() {
        prune();
        return sessions.size;
    }

    return { start, answer, back, continueAfterWrongGuess, confirmWin, cancel, getSession, getActiveCount };
}

export const akinatorService = createAkinatorService();
