import { requestDatabase } from "../database/client.js";

function normalizeJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : null;
}

function validGroup(groupJid) {
    return typeof groupJid === "string" && groupJid.endsWith("@g.us");
}

export async function getRelationship(groupJid, userJid) {
    return requestDatabase("relationship.get", { groupJid, userJid });
}

export async function createMarriage(groupJid, firstJid, secondJid) {
    const first = normalizeJid(firstJid);
    const second = normalizeJid(secondJid);
    if (!validGroup(groupJid) || !first || !second || first === second) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return requestDatabase("relationship.marriage.create", {
        groupJid,
        firstJid: first,
        secondJid: second
    });
}

export async function setLover(groupJid, userJid, loverJid) {
    const user = normalizeJid(userJid);
    const lover = normalizeJid(loverJid);
    if (!validGroup(groupJid) || !user || !lover || user === lover) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return requestDatabase("relationship.lover.set", {
        groupJid,
        userJid: user,
        loverJid: lover
    });
}

export async function divorce(groupJid, userJid) {
    const user = normalizeJid(userJid);
    if (!validGroup(groupJid) || !user) {
        return { changed: false, ok: false, reason: "invalid" };
    }
    return requestDatabase("relationship.divorce", {
        groupJid,
        userJid: user
    });
}

export function normalizeRelationshipJid(value) {
    return normalizeJid(value);
}
