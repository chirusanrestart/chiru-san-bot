import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getWorld, getCharacters, findCharacter, RARITIES } from "./multigachaCatalog.js";
import { calculateCharacterSellPrice, normalizeSellQuantity } from "./characterSellEconomy.js";

const file = path.resolve(process.env.MULTIGACHA_DATA_FILE?.trim() || "data/multigacha.json");
const DAY = 86400000, MAX_LEVEL = 50;
let state, loading, queue = Promise.resolve(), saveQueue = Promise.resolve(), revision = 0, savedRevision = 0, timer;
const empty = () => ({ version: 1, users: {}, battles: {} });
function valid(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? { version: 1, users: raw.users && typeof raw.users === "object" ? raw.users : {}, battles: raw.battles && typeof raw.battles === "object" ? raw.battles : {} }
    : empty();
}
async function load() {
  if (state) return;
  if (!loading) loading = fs.readFile(file, "utf8").then(v => { state = valid(JSON.parse(v)); }).catch(e => {
    if (e.code === "ENOENT" || ["EACCES", "EPERM", "EROFS"].includes(e.code)) { state = empty(); return; }
    loading = null;
    throw e;
  });
  await loading;
}
function flushSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => flush().catch(e => console.error("[MultiRPG] save:", e?.message || e)), 700);
  timer.unref?.();
}
async function persist(snapshot, rev) {
  const op = saveQueue.then(async () => {
    if (rev <= savedRevision) return;
    const tmp = file + "." + process.pid + "." + randomUUID() + ".tmp";
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(tmp, JSON.stringify(snapshot) + "\n");
      await fs.rename(tmp, file);
      savedRevision = rev;
    } catch (e) {
      await fs.unlink(tmp).catch(() => {});
      if (["EACCES", "EPERM", "EROFS", "ENOSPC"].includes(e.code)) return;
      throw e;
    }
  });
  saveQueue = op.catch(() => {});
  return op;
}
async function mutate(fn) {
  const op = queue.then(async () => {
    await load();
    const result = fn(state);
    if (result?.changed !== false) { revision++; flushSoon(); }
    return structuredClone(result);
  });
  queue = op.catch(() => {});
  return op;
}
export async function flush() {
  clearTimeout(timer);
  await queue;
  await load();
  if (revision > savedRevision) await persist(structuredClone(state), revision);
  else await saveQueue;
}
function normalize(jid) {
  if (typeof jid !== "string") return "";
  const m = /^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(jid.trim());
  return m ? m[1].split(":")[0] + "@" + m[2] : "";
}
function profileFor(s, world, user) {
  s.users[world] ||= {};
  return s.users[world][user] ||= { coins: 300, shards: 0, unlocks: 0, wins: 0, losses: 0, dailyAt: null, characters: {}, equipped: null };
}
function stats(c, owned) {
  const level = Math.max(1, Math.min(MAX_LEVEL, Math.floor(owned.level || 1)));
  const growth = level - 1;
  return { ...c, count: owned.count || 1, level, xp: owned.xp || 0, hp: c.hp + 3 * growth, atk: c.atk + 2 * growth, def: c.def + growth };
}
function readProfile(s, world, user) { return structuredClone(profileFor(s, world, user)); }

export async function getProfile(world, user) {
  if (!getWorld(world)) throw new Error("Jogo inválido");
  const id = normalize(user);
  if (!id) throw new Error("Jogador inválido");
  return mutate(s => ({ profile: readProfile(s, world, id) }));
}
export async function unlockCharacter(world, user, query) {
  const id = normalize(user), character = findCharacter(world, query);
  if (!getWorld(world) || !id || !character) return { ok: false, reason: "unknown" };
  const rarity = RARITIES.find(r => r.name === character.rarity);
  const price = rarity?.price ?? 200;
  return mutate(s => {
    const profile = profileFor(s, world, id);
    if (profile.characters[character.id]) return { ok: false, reason: "owned", changed: false, profile };
    if (profile.coins < price) return { ok: false, reason: "coins", changed: false, price, profile };
    profile.coins -= price;
    profile.characters[character.id] = { count: 1, level: 1, xp: 0 };
    profile.unlocks++;
    return { ok: true, character: stats(character, profile.characters[character.id]), price, profile };
  });
}
export async function daily(world, user, now = Date.now()) {
  const id = normalize(user);
  if (!getWorld(world) || !id) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const p = profileFor(s, world, id);
    if (p.dailyAt !== null && now - p.dailyAt < DAY) return { ok: false, reason: "cooldown", resetAt: p.dailyAt + DAY, changed: false };
    p.dailyAt = now;
    p.coins += 250;
    p.shards += 10;
    return { ok: true, reward: 250, shards: 10, profile: p };
  });
}
export async function collection(world, user) {
  const id = normalize(user);
  if (!getWorld(world) || !id) return [];
  await load(); await queue;
  const p = state.users[world]?.[id];
  if (!p) return [];
  return Object.entries(p.characters).map(([key, owned]) => {
    const c = findCharacter(world, key);
    return c ? stats(c, owned) : null;
  }).filter(Boolean).sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, "pt-BR"));
}
export async function character(world, user, query) {
  const id = normalize(user), c = findCharacter(world, query);
  if (!id || !c) return null;
  await load(); await queue;
  const owned = state.users[world]?.[id]?.characters?.[c.id];
  return owned ? stats(c, owned) : { ...c, owned: false };
}
export async function sellCharacter(world, user, query, quantity = 1) {
  const id = normalize(user), c = findCharacter(world, query);
  const amount = normalizeSellQuantity(quantity);
  if (!getWorld(world) || !id || !c) return { ok: false, reason: "unknown" };
  if (!amount) return { ok: false, reason: "invalid_quantity" };

  return mutate(s => {
    const p = profileFor(s, world, id), owned = p.characters[c.id];
    if (!owned) return { ok: false, reason: "not_owned", changed: false };

    const ownedCount = Math.max(1, Math.floor(Number(owned.count) || 1));
    if (amount > ownedCount) return { ok: false, reason: "insufficient_count", available: ownedCount, changed: false };
    if (p.equipped === c.id && amount >= ownedCount) {
      return { ok: false, reason: "equipped", available: ownedCount, changed: false };
    }

    const soldCharacter = stats(c, owned);
    const pricePerUnit = calculateCharacterSellPrice(c, owned);
    const totalPrice = pricePerUnit * amount;
    if (!Number.isSafeInteger(totalPrice)) return { ok: false, reason: "invalid_value", changed: false };

    if (amount === ownedCount) delete p.characters[c.id];
    else p.characters[c.id].count = ownedCount - amount;
    p.coins = (Number(p.coins) || 0) + totalPrice;

    return {
      ok: true,
      character: soldCharacter,
      quantity: amount,
      pricePerUnit,
      totalPrice,
      remainingCount: ownedCount - amount,
      profile: readProfile(s, world, id)
    };
  });
}

export async function equip(world, user, query) {
  const id = normalize(user), c = findCharacter(world, query);
  if (!id || !c) return { ok: false, reason: "unknown" };
  return mutate(s => {
    const p = profileFor(s, world, id), owned = p.characters[c.id];
    if (!owned) return { ok: false, reason: "not_owned", changed: false };
    p.equipped = c.id;
    return { ok: true, character: stats(c, owned) };
  });
}
export async function train(world, user, query) {
  const id = normalize(user);
  if (!id || !getWorld(world)) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const p = profileFor(s, world, id), c = findCharacter(world, query || p.equipped), owned = c && p.characters[c.id];
    if (!owned) return { ok: false, reason: "not_owned", changed: false };
    if (owned.level >= MAX_LEVEL) return { ok: false, reason: "max", changed: false };
    if (p.coins < 50 || p.shards < 10) return { ok: false, reason: "resources", changed: false };
    p.coins -= 50; p.shards -= 10; owned.xp += 100;
    while (owned.xp >= 100 && owned.level < MAX_LEVEL) { owned.xp -= 100; owned.level++; }
    return { ok: true, character: stats(c, owned), profile: p };
  });
}
export async function inventory(world, user) {
  const { profile } = await getProfile(world, user);
  return profile;
}
export async function createChallenge(world, group, from, to) {
  const a = normalize(from), b = normalize(to);
  if (!getWorld(world) || !group || !a || !b || a === b) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const key = world + ":" + group;
    if (s.battles[key]) return { ok: false, reason: "exists", changed: false };
    const pa = profileFor(s, world, a), ca = pa.equipped && findCharacter(world, pa.equipped);
    if (!ca) return { ok: false, reason: "equip", changed: false };
    s.battles[key] = { world, group, from: a, to: b, fromChar: ca.id, status: "pending", created: Date.now() };
    return { ok: true };
  });
}
export async function respondChallenge(world, group, user, accept) {
  const id = normalize(user), key = world + ":" + group;
  if (!id) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const b = s.battles[key];
    if (!b || b.status !== "pending") return { ok: false, reason: "none", changed: false };
    if (b.to !== id) return { ok: false, reason: "target", changed: false };
    if (Date.now() - b.created > 300000) { delete s.battles[key]; return { ok: false, reason: "expired" }; }
    if (!accept) { delete s.battles[key]; return { ok: true, rejected: true }; }
    const p = profileFor(s, world, id), c = p.equipped && findCharacter(world, p.equipped);
    if (!c) return { ok: false, reason: "equip", changed: false };
    const a = profileFor(s, world, b.from), ac = findCharacter(world, b.fromChar);
    b.status = "active"; b.toChar = c.id;
    b.hpA = stats(ac, a.characters[ac.id]).hp; b.hpB = stats(c, p.characters[c.id]).hp;
    b.turn = b.from; b.guardA = false; b.guardB = false; b.skillA = false; b.skillB = false;
    return { ok: true, battle: b };
  });
}
export async function battleAction(world, group, user, action) {
  const id = normalize(user), key = world + ":" + group;
  if (!id) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const b = s.battles[key];
    if (!b || b.status !== "active") return { ok: false, reason: "none", changed: false };
    if (id !== b.from && id !== b.to) return { ok: false, reason: "player", changed: false };
    if (b.turn !== id) return { ok: false, reason: "turn", changed: false };
    const isA = id === b.from, own = profileFor(s, world, id), other = profileFor(s, world, isA ? b.to : b.from);
    const cid = isA ? b.fromChar : b.toChar, oid = isA ? b.toChar : b.fromChar;
    const c = findCharacter(world, cid), oc = findCharacter(world, oid);
    const cs = stats(c, own.characters[cid]), os = stats(oc, other.characters[oid]);
    if (action === "fugir") {
      const winner = isA ? b.to : b.from, loser = winner === b.from ? b.to : b.from;
      delete s.battles[key]; profileFor(s, world, winner).wins++; profileFor(s, world, loser).losses++;
      profileFor(s, world, winner).coins += 100; profileFor(s, world, loser).coins += 25;
      return { ok: true, finished: true, winner };
    }
    if (!["atacar", "habilidade", "defender"].includes(action)) return { ok: false, reason: "action", changed: false };
    if (action === "habilidade" && (isA ? b.skillA : b.skillB)) return { ok: false, reason: "skill", changed: false };
    if (action === "defender") {
      if (isA) b.guardA = true; else b.guardB = true;
    } else {
      let damage = action === "habilidade" ? Math.max(1, Math.floor(cs.atk * 1.5) - os.def) : Math.max(1, cs.atk - Math.floor(os.def / 2));
      const guarded = isA ? b.guardB : b.guardA;
      if (guarded) { damage = Math.max(1, Math.floor(damage / 2)); if (isA) b.guardB = false; else b.guardA = false; }
      if (action === "habilidade") { if (isA) b.skillA = true; else b.skillB = true; }
      if (isA) b.hpB = Math.max(0, b.hpB - damage); else b.hpA = Math.max(0, b.hpA - damage);
      if (b.hpA === 0 || b.hpB === 0) {
        const winner = b.hpA === 0 ? b.to : b.from, loser = winner === b.from ? b.to : b.from;
        profileFor(s, world, winner).wins++; profileFor(s, world, loser).losses++;
        profileFor(s, world, winner).coins += 100; profileFor(s, world, loser).coins += 25;
        delete s.battles[key];
        return { ok: true, finished: true, winner, damage };
      }
    }
    b.turn = isA ? b.to : b.from;
    return { ok: true, battle: b, damage: action === "defender" ? 0 : undefined, defended: action === "defender" };
  });
}
export function normalizeUserJid(jid) { return normalize(jid); }
