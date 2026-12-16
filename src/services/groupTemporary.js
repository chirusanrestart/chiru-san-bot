import fs from "node:fs/promises";
import path from "node:path";

const statePath = path.resolve(
    process.env.GROUP_TEMPORARY_FILE?.trim() || "data/group-temporary.json"
);
const FLUSH_DELAY_MS = 5000;

let statePromise = null;
let flushTimer = null;
let writeQueue = Promise.resolve();
let revision = 0;
let persistedRevision = 0;

function createEmptyState() {
    return { version: 1, savedAt: null, groups: {} };
}

function validateState(value) {
    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        !value.groups ||
        typeof value.groups !== "object" ||
        Array.isArray(value.groups)
    ) {
        throw new Error("O arquivo de tempo dos grupos contém um formato inválido.");
    }

    return {
        version: 1,
        savedAt: Number.isFinite(Date.parse(value.savedAt)) ? value.savedAt : null,
        groups: value.groups
    };
}

async function loadState() {
    if (!statePromise) {
        statePromise = fs.readFile(statePath, "utf8")
            .then(raw => {
                const state = validateState(JSON.parse(raw));
                persistedRevision = revision;
                return state;
            })
            .catch(error => {
                if (error.code === "ENOENT") return createEmptyState();
                statePromise = null;
                throw error;
            });
    }

    return statePromise;
}

function cleanName(value) {
    return String(value || "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80);
}

function normalizeJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : null;
}

function getGroup(state, groupJid) {
    return state.groups[groupJid] || (state.groups[groupJid] = {
        id: groupJid,
        members: {}
    });
}

function getMember(group, jid, name = "") {
    return group.members[jid] || (group.members[jid] = {
        id: jid,
        name: cleanName(name),
        durationMs: 0,
        active: false,
        activeSince: null
    });
}

function scheduleFlush() {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushGroupTemporary().catch(error => {
            console.error("❌ Não consegui salvar os tempos dos grupos:", error?.message || error);
        });
    }, FLUSH_DELAY_MS);
    flushTimer.unref?.();
}

function markChanged() {
    revision++;
    scheduleFlush();
}

function participantDetails(participant) {
    const id = normalizeJid(participant?.id || participant?.jid || participant?.lid || participant);
    if (!id) return null;
    const name = cleanName(
        participant && typeof participant === "object"
            ? participant.notify || participant.name || participant.verifiedName
            : ""
    );
    return { id, name };
}

export async function initializeGroupTemporary(sock, now = Date.now()) {
    if (typeof sock?.groupFetchAllParticipating !== "function") return false;

    const groups = await sock.groupFetchAllParticipating();
    if (!groups || typeof groups !== "object") return false;

    const state = await loadState();
    const savedAt = Date.parse(state.savedAt);
    const persistedAt = Number.isFinite(savedAt) ? savedAt : now;
    const currentGroups = new Set(Object.keys(groups));

    for (const [groupJid, group] of Object.entries(state.groups)) {
        const current = groups[groupJid];
        const currentMembers = new Map(
            (current?.participants || [])
                .map(participantDetails)
                .filter(Boolean)
                .map(participant => [participant.id, participant])
        );

        for (const [memberJid, member] of Object.entries(group.members || {})) {
            if (!member || typeof member !== "object" || !member.active) continue;

            if (currentMembers.has(memberJid)) {
                const activeSince = Number(member.activeSince) || persistedAt;
                member.durationMs = Math.max(0, Number(member.durationMs) || 0)
                    + Math.max(0, now - activeSince);
                member.activeSince = now;
                member.active = true;
                const details = currentMembers.get(memberJid);
                if (details.name) member.name = details.name;
            } else {
                const activeSince = Number(member.activeSince) || persistedAt;
                member.durationMs = Math.max(0, Number(member.durationMs) || 0)
                    + Math.max(0, persistedAt - activeSince);
                member.active = false;
                member.activeSince = null;
            }
        }
    }

    for (const [groupJid, metadata] of Object.entries(groups)) {
        if (!groupJid.endsWith("@g.us")) continue;
        const group = getGroup(state, groupJid);
        for (const participant of metadata?.participants || []) {
            const details = participantDetails(participant);
            if (!details) continue;
            const member = getMember(group, details.id, details.name);
            if (details.name) member.name = details.name;
            if (!member.active) {
                member.active = true;
                member.activeSince = now;
            }
        }
    }

    state.savedAt = new Date(now).toISOString();
    markChanged();
    await flushGroupTemporary(now);
    return true;
}

export async function recordGroupParticipantUpdate(update, now = Date.now()) {
    const groupJid = update?.id;
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return false;
    if (update.action !== "add" && update.action !== "remove") return false;

    const participants = (update.participants || [])
        .map(participantDetails)
        .filter(Boolean);
    if (!participants.length) return false;

    const state = await loadState();
    const group = getGroup(state, groupJid);

    for (const details of participants) {
        const member = getMember(group, details.id, details.name);
        if (details.name) member.name = details.name;

        if (update.action === "add") {
            if (!member.active) {
                member.active = true;
                member.activeSince = now;
            }
        } else if (member.active) {
            const activeSince = Number(member.activeSince) || now;
            member.durationMs = Math.max(0, Number(member.durationMs) || 0)
                + Math.max(0, now - activeSince);
            member.active = false;
            member.activeSince = null;
        }
    }

    state.savedAt = new Date(now).toISOString();
    markChanged();
    return true;
}

export async function getGroupTemporary(groupJid, now = Date.now()) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return [];
    const state = await loadState();
    const group = state.groups[groupJid];
    if (!group?.members || typeof group.members !== "object") return [];

    return Object.values(group.members)
        .filter(member => member && typeof member === "object" && member.active)
        .map(member => ({
            id: member.id,
            name: cleanName(member.name) || member.id.split("@")[0],
            durationMs: Math.max(0, Number(member.durationMs) || 0)
                + Math.max(0, now - (Number(member.activeSince) || now))
        }))
        .sort((left, right) => right.durationMs - left.durationMs);
}

export async function flushGroupTemporary(now = Date.now()) {
    const state = await loadState();
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }

    state.savedAt = new Date(now).toISOString();
    revision++;
    if (revision === persistedRevision) return false;

    const revisionToPersist = revision;
    const operation = writeQueue.then(async () => {
        if (revisionToPersist === persistedRevision) return;
        await fs.mkdir(path.dirname(statePath), { recursive: true });
        const temporaryPath = `${statePath}.${process.pid}.tmp`;
        try {
            await fs.writeFile(temporaryPath, `${JSON.stringify(state)}\n`, "utf8");
            await fs.rename(temporaryPath, statePath);
            persistedRevision = revisionToPersist;
        } catch (error) {
            await fs.unlink(temporaryPath).catch(() => {});
            throw error;
        }
    });

    writeQueue = operation.catch(() => {});
    operation.finally(() => {
        if (revision !== persistedRevision) scheduleFlush();
    }).catch(() => {});
    return operation;
}
