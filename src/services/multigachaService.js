import { getWorld, findCharacter } from "./multigachaCatalog.js";
import { normalizeSellQuantity } from "./characterSellEconomy.js";
import { requestDatabase } from "../database/client.js";

const DAY = 86400000;

function normalize(jid) {
    if (typeof jid !== "string") return "";
    const match = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(jid.trim());
    return match ? `${match[1].split(":")[0]}@${match[2]}` : "";
}

function validWorld(world) {
    return typeof world === "string" && getWorld(world) ? world : "";
}

export async function getProfile(world, user) {
    if (!getWorld(world)) throw new Error("Jogo inválido");
    const id = normalize(user);
    if (!id) throw new Error("Jogador inválido");
    return requestDatabase("multirpg.profile.get", { world, user: id });
}

export async function unlockCharacter(world, user, query) {
    const id = normalize(user);
    if (!getWorld(world) || !id || !findCharacter(world, query)) {
        return { ok: false, reason: "unknown" };
    }
    return requestDatabase("multirpg.character.unlock", {
        world,
        user: id,
        query
    });
}

export async function daily(world, user, now = Date.now()) {
    const id = normalize(user);
    if (!getWorld(world) || !id) return { ok: false, reason: "invalid" };
    return requestDatabase("multirpg.daily.claim", {
        world,
        user: id,
        now: Number(now)
    });
}

export async function collection(world, user) {
    const id = normalize(user);
    if (!getWorld(world) || !id) return [];
    return requestDatabase("multirpg.collection.get", {
        world,
        user: id
    });
}

export async function character(world, user, query) {
    const id = normalize(user);
    if (!id || !findCharacter(world, query)) return null;
    return requestDatabase("multirpg.character.get", {
        world,
        user: id,
        query
    });
}

export async function sellCharacter(world, user, query, quantity = 1) {
    const id = normalize(user);
    const amount = normalizeSellQuantity(quantity);
    if (!getWorld(world) || !id || !findCharacter(world, query)) {
        return { ok: false, reason: "unknown" };
    }
    if (!amount) return { ok: false, reason: "invalid_quantity" };

    return requestDatabase("multirpg.character.sell", {
        world,
        user: id,
        query,
        quantity: amount
    });
}

export async function equip(world, user, query) {
    const id = normalize(user);
    if (!id || !findCharacter(world, query)) return { ok: false, reason: "unknown" };
    return requestDatabase("multirpg.character.equip", {
        world,
        user: id,
        query
    });
}

export async function train(world, user, query) {
    const id = normalize(user);
    if (!id || !getWorld(world)) return { ok: false, reason: "invalid" };
    return requestDatabase("multirpg.character.train", {
        world,
        user: id,
        query: typeof query === "string" ? query : ""
    });
}

export async function inventory(world, user) {
    const { profile } = await getProfile(world, user);
    return profile;
}

export async function createChallenge(world, group, from, to) {
    const a = normalize(from);
    const b = normalize(to);
    if (!getWorld(world) || !group || !a || !b || a === b) {
        return { ok: false, reason: "invalid" };
    }
    return requestDatabase("multirpg.battle.create", {
        world,
        group,
        from: a,
        to: b,
        now: Date.now()
    });
}

export async function respondChallenge(world, group, user, accept) {
    const id = normalize(user);
    if (!id) return { ok: false, reason: "invalid" };
    return requestDatabase("multirpg.battle.respond", {
        world,
        group,
        user: id,
        accept: accept === true,
        now: Date.now()
    });
}

export async function battleAction(world, group, user, action) {
    const id = normalize(user);
    if (!id) return { ok: false, reason: "invalid" };
    return requestDatabase("multirpg.battle.action", {
        world,
        group,
        user: id,
        action
    });
}

export async function flush() {
    return requestDatabase("database.barrier");
}

export function normalizeUserJid(jid) {
    return normalize(jid);
}

export { DAY };
