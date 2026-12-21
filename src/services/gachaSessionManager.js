import { randomUUID } from "node:crypto";

export function createGachaSessionId(scope = "session") {
    const prefix = String(scope || "session").trim().replace(/[^a-zA-Z0-9_-]/g, "") || "session";
    return `${prefix}:${randomUUID()}`;
}

export function listGachaSessions(sessions, {
    group,
    world,
    groupField = "groupId",
    worldField = "world"
} = {}) {
    if (!sessions || typeof sessions !== "object" || typeof group !== "string") return [];
    return Object.entries(sessions).filter(([, session]) => {
        if (!session || typeof session !== "object" || session[groupField] !== group) return false;
        if (world !== undefined && world !== null && session[worldField] !== world) return false;
        return true;
    });
}

export function findGachaSession(sessions, options = {}) {
    const {
        player,
        playerFields = [],
        status,
        ...scope
    } = options;
    for (const [key, session] of listGachaSessions(sessions, scope)) {
        if (status && session.status !== status) continue;
        if (player !== undefined && player !== null &&
            !playerFields.some(field => session[field] === player)) continue;
        return { key, session };
    }
    return null;
}
