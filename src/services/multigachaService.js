import path from "node:path";
import {
  checkpointGachaDatabase,
  importLegacyGachaJsonOnce,
  listGachaRecordNamespaces,
  persistGachaRecordChanges,
  readGachaRecords
} from "./gachaDatabase.js";
import { getWorld, getCharacters, findCharacter, RARITIES } from "./multigachaCatalog.js";
import { calculateCharacterSellPrice, normalizeSellQuantity } from "./characterSellEconomy.js";
import { createGachaSessionId, findGachaSession, listGachaSessions } from "./gachaSessionManager.js";

const file = path.resolve(process.env.MULTIGACHA_DATA_FILE?.trim() || "data/multigacha.json");
const DAY = 86400000, MAX_LEVEL = 50;
const MULTI_BATTLE_NAMESPACE = "multi:battle";
let state, loading, queue = Promise.resolve();
const empty = () => ({ version: 1, users: {}, battles: {} });

function valid(raw) {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? {
        version: 1,
        users: raw.users && typeof raw.users === "object" && !Array.isArray(raw.users) ? raw.users : {},
        battles: raw.battles && typeof raw.battles === "object" && !Array.isArray(raw.battles) ? raw.battles : {}
      }
    : empty();
}

function createTrackedStateView(source, dirtyUsers, dirtyBattles) {
  const draft = {
    ...source,
    users: { ...source.users },
    battles: { ...source.battles }
  };
  const copiedWorlds = new Set();
  const copiedProfiles = new Set();
  const worldViews = new Map();
  const copiedBattles = new Set();

  const users = new Proxy(draft.users, {
    get(target, world, receiver) {
      if (typeof world !== "string") return Reflect.get(target, world, receiver);
      let worldUsers = Reflect.get(target, world, receiver);
      if (!worldUsers || typeof worldUsers !== "object" || Array.isArray(worldUsers)) {
        return worldUsers;
      }

      if (!copiedWorlds.has(world)) {
        worldUsers = { ...worldUsers };
        copiedWorlds.add(world);
        Reflect.set(target, world, worldUsers, receiver);
      }

      const cached = worldViews.get(world);
      if (cached?.target === worldUsers) return cached.proxy;

      const proxy = new Proxy(worldUsers, {
        get(playerMap, user, playerReceiver) {
          if (typeof user !== "string") return Reflect.get(playerMap, user, playerReceiver);
          const key = `${world}\u0000${user}`;
          dirtyUsers.add(key);
          const value = Reflect.get(playerMap, user, playerReceiver);
          if (value === undefined || copiedProfiles.has(key)) return value;

          const copy = structuredClone(value);
          copiedProfiles.add(key);
          Reflect.set(playerMap, user, copy, playerReceiver);
          return copy;
        },
        set(playerMap, user, value, playerReceiver) {
          if (typeof user === "string") {
            dirtyUsers.add(`${world}\u0000${user}`);
            copiedProfiles.add(`${world}\u0000${user}`);
          }
          return Reflect.set(playerMap, user, value, playerReceiver);
        },
        deleteProperty(playerMap, user) {
          if (typeof user === "string") {
            dirtyUsers.add(`${world}\u0000${user}`);
            copiedProfiles.add(`${world}\u0000${user}`);
          }
          return Reflect.deleteProperty(playerMap, user);
        }
      });
      worldViews.set(world, { target: worldUsers, proxy });
      return proxy;
    },
    set(target, world, value, receiver) {
      if (typeof world === "string" && value && typeof value === "object" && !Array.isArray(value)) {
        const copied = { ...value };
        for (const user of Object.keys(copied)) {
          dirtyUsers.add(`${world}\u0000${user}`);
          copiedProfiles.add(`${world}\u0000${user}`);
        }
        copiedWorlds.add(world);
        worldViews.delete(world);
        return Reflect.set(target, world, copied, receiver);
      }
      worldViews.delete(world);
      return Reflect.set(target, world, value, receiver);
    },
    deleteProperty(target, world) {
      const existing = target[world];
      if (typeof world === "string" && existing && typeof existing === "object") {
        for (const user of Object.keys(existing)) dirtyUsers.add(`${world}\u0000${user}`);
      }
      copiedWorlds.delete(world);
      worldViews.delete(world);
      return Reflect.deleteProperty(target, world);
    }
  });

  const battles = new Proxy(draft.battles, {
    get(target, key, receiver) {
      if (typeof key !== "string") return Reflect.get(target, key, receiver);
      dirtyBattles.add(key);
      const value = Reflect.get(target, key, receiver);
      if (value === undefined || copiedBattles.has(key)) return value;

      const copy = structuredClone(value);
      copiedBattles.add(key);
      Reflect.set(target, key, copy, receiver);
      return copy;
    },
    set(target, key, value, receiver) {
      if (typeof key === "string") {
        dirtyBattles.add(key);
        copiedBattles.add(key);
      }
      return Reflect.set(target, key, value, receiver);
    },
    deleteProperty(target, key) {
      if (typeof key === "string") {
        dirtyBattles.add(key);
        copiedBattles.add(key);
      }
      return Reflect.deleteProperty(target, key);
    }
  });

  const view = new Proxy(draft, {
    get(target, property, receiver) {
      if (property === "users") return users;
      if (property === "battles") return battles;
      return Reflect.get(target, property, receiver);
    }
  });
  return { draft, view };
}

async function load() {
  if (state) return;
  if (!loading) {
    loading = Promise.resolve().then(() => {
      const legacyRecords = importLegacyGachaJsonOnce(
        "multigacha-json-import-v1",
        file,
        raw => {
          const legacy = valid(raw);
          const records = [];
          for (const [world, players] of Object.entries(legacy.users)) {
            if (!players || typeof players !== "object" || Array.isArray(players)) continue;
            for (const [user, profile] of Object.entries(players)) {
              records.push({ namespace: `multi:user:${world}`, key: user, value: profile });
            }
          }
          for (const [key, battle] of Object.entries(legacy.battles)) {
            records.push({ namespace: MULTI_BATTLE_NAMESPACE, key, value: battle });
          }
          return records;
        }
      );

      const legacyUsers = {};
      const legacyBattles = {};
      for (const record of legacyRecords) {
        if (record.namespace.startsWith("multi:user:")) {
          const world = record.namespace.slice("multi:user:".length);
          legacyUsers[world] ||= {};
          legacyUsers[world][record.key] = record.value;
        } else if (record.namespace === MULTI_BATTLE_NAMESPACE) {
          legacyBattles[record.key] = record.value;
        }
      }

      const users = { ...legacyUsers };
      for (const namespace of listGachaRecordNamespaces("multi:user:")) {
        const world = namespace.slice("multi:user:".length);
        users[world] = {
          ...(users[world] || {}),
          ...readGachaRecords(namespace)
        };
      }

      state = {
        version: 1,
        users,
        battles: { ...legacyBattles, ...readGachaRecords(MULTI_BATTLE_NAMESPACE) }
      };
    }).catch(error => {
      loading = null;
      throw error;
    });
  }
  await loading;
}

async function mutate(fn) {
  const op = queue.then(async () => {
    await load();

    const dirtyUsers = new Set();
    const dirtyBattles = new Set();
    const { draft, view } = createTrackedStateView(state, dirtyUsers, dirtyBattles);
    const result = fn(view);
    const safeResult = structuredClone(result);

    if (result?.changed !== false) {
      const changes = [
        ...[...dirtyUsers].map(entry => {
          const separator = entry.indexOf("\u0000");
          const world = entry.slice(0, separator);
          const user = entry.slice(separator + 1);
          return {
            namespace: `multi:user:${world}`,
            key: user,
            value: draft.users[world]?.[user]
          };
        }),
        ...[...dirtyBattles].map(key => ({
          namespace: MULTI_BATTLE_NAMESPACE,
          key,
          value: draft.battles[key]
        }))
      ];
      // Só publica o estado em RAM depois que a transação SQLite termina.
      persistGachaRecordChanges(changes);
    }

    state = draft;
    return safeResult;
  });
  queue = op.catch(() => {});
  return op;
}

export async function flush() {
  await queue;
  checkpointGachaDatabase();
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
    let cleaned = false;
    for (const [key, battle] of listGachaSessions(s.battles, { world, group, scope: "multi", groupField: "group" })) {
      if (battle.status === "pending" && Date.now() - Number(battle.created) > 300000) {
        delete s.battles[key];
        cleaned = true;
      }
    }

    const occupied = listGachaSessions(s.battles, { world, group, scope: "multi", groupField: "group" }).some(([, battle]) =>
      battle.from === a || battle.to === a || battle.from === b || battle.to === b
    );
    if (occupied) return { ok: false, reason: "busy", changed: cleaned };

    const pa = profileFor(s, world, a), ca = pa.equipped && findCharacter(world, pa.equipped);
    if (!ca) return { ok: false, reason: "equip", changed: cleaned };

    const sessionId = createGachaSessionId("multi", group, world);
    s.battles[sessionId] = {
      sessionId, world, group, from: a, to: b, fromChar: ca.id,
      status: "pending", created: Date.now()
    };
    return { ok: true, sessionId };
  });
}

export async function respondChallenge(world, group, user, accept) {
  const id = normalize(user);
  if (!getWorld(world) || !group || !id) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const entry = findGachaSession(s.battles, {
      world, group, scope: "multi", groupField: "group", player: id, playerFields: ["to"], status: "pending"
    });
    if (!entry) {
      const sentByPlayer = findGachaSession(s.battles, {
        world, group, scope: "multi", groupField: "group", player: id, playerFields: ["from"], status: "pending"
      });
      return { ok: false, reason: sentByPlayer ? "target" : "none", changed: false };
    }

    const { key, session: b } = entry;
    if (Date.now() - b.created > 300000) {
      delete s.battles[key];
      return { ok: false, reason: "expired" };
    }
    if (!accept) {
      delete s.battles[key];
      return { ok: true, rejected: true };
    }

    const p = profileFor(s, world, id), c = p.equipped && findCharacter(world, p.equipped);
    if (!c) return { ok: false, reason: "equip", changed: false };
    const a = profileFor(s, world, b.from), ac = findCharacter(world, b.fromChar);
    if (!ac || !a.characters[ac.id]) return { ok: false, reason: "character_missing", changed: false };
    b.status = "active"; b.toChar = c.id;
    b.hpA = stats(ac, a.characters[ac.id]).hp; b.hpB = stats(c, p.characters[c.id]).hp;
    b.turn = b.from; b.guardA = false; b.guardB = false; b.skillA = false; b.skillB = false;
    return { ok: true, battle: b };
  });
}

export async function battleAction(world, group, user, action) {
  const id = normalize(user);
  if (!getWorld(world) || !group || !id) return { ok: false, reason: "invalid" };
  return mutate(s => {
    const entry = findGachaSession(s.battles, {
      world, group, scope: "multi", groupField: "group", player: id,
      playerFields: ["from", "to"], status: "active"
    });
    if (!entry) return { ok: false, reason: "none", changed: false };
    const { key, session: b } = entry;
    if (b.turn !== id) return { ok: false, reason: "turn", changed: false };

    const isA = id === b.from, own = profileFor(s, world, id), other = profileFor(s, world, isA ? b.to : b.from);
    const cid = isA ? b.fromChar : b.toChar, oid = isA ? b.toChar : b.fromChar;
    const c = findCharacter(world, cid), oc = findCharacter(world, oid);
    const cs = stats(c, own.characters[cid]), os = stats(oc, other.characters[oid]);
    if (action === "fugir") {
      const winner = isA ? b.to : b.from, loser = winner === b.from ? b.to : b.from;
      delete s.battles[key]; profileFor(s, world, winner).wins++; profileFor(s, world, loser).losses++;
      profileFor(s, world, winner).coins += 100; profileFor(s, world, loser).coins += 25;
      return { ok: true, finished: true, winner, loser };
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
        return { ok: true, finished: true, winner, loser, damage };
      }
    }
    b.turn = isA ? b.to : b.from;
    return { ok: true, battle: b, damage: action === "defender" ? 0 : undefined, defended: action === "defender" };
  });
}

export function normalizeUserJid(jid) { return normalize(jid); }
