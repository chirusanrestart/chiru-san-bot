import { randomUUID } from "node:crypto";

const encodePart = value => encodeURIComponent(String(value));

export function createGachaSessionId(scope = "session", group, world) {
    const prefix = String(scope || "session").trim().replace(/[^a-zA-Z0-9_-]/g, "") || "session";
    const scopePart = prefix === "multi" && world
        ? `${encodePart(world)}:${encodePart(group)}`
        : encodePart(group);
    return `${prefix}:${scopePart}:${randomUUID()}`;
}

export function listGachaSessions(sessions, {
    group,
    world,
    scope = world ? "multi" : "classic",
    groupField = "groupId",
    worldField = "world"
} = {}) {
    if (!sessions || typeof sessions !== "object" || typeof group !== "string") return [];

    const scopeTag = `${scope}:`;
    const prefix = scope === "multi"
        ? `${scopeTag}${encodePart(world)}:${encodePart(group)}:`
        : `${scopeTag}${encodePart(group)}:`;
    const keys = Object.keys(sessions);
    // Novas sessões carregam grupo/mundo na chave; só registros legados exigem fallback.
    const candidates = keys.filter(key => key.startsWith(prefix) || !key.startsWith(scopeTag));
    const matches = [];

    for (const key of candidates) {
        const session = sessions[key];
        if (!session || typeof session !== "object" || session[groupField] !== group) continue;
        if (world !== undefined && world !== null && session[worldField] !== world) continue;
        matches.push([key, session]);
    }
    return matches;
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
