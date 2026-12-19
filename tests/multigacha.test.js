import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-multigacha-"));
process.env.MULTIGACHA_DATA_FILE = path.join(tmp, "multi.json");
const catalog = await import("../src/services/multigachaCatalog.js");
const service = await import("../src/services/multigachaService.js");

test("all three catalogs contain unique, unlockable characters", () => {
  assert.equal(catalog.getCharacters("zzz").length, 64);
  assert.equal(catalog.getCharacters("genshin").length, 130);
  assert.equal(catalog.getCharacters("tof").length, 29);
  for (const world of ["zzz", "genshin", "tof"]) {
    const characters = catalog.getCharacters(world);
    const ids = characters.map(character => character.id);
    assert.equal(new Set(ids).size, ids.length, "IDs duplicados em " + world);
    for (const rarity of ["Common", "Rare", "Epic", "Legendary", "Mythic"]) {
      assert.ok(characters.some(character => character.rarity === rarity), world + " sem " + rarity);
    }
  }
});

test("wallets and collections are isolated by game", async () => {
  const user = "5555:4@s.whatsapp.net";
  assert.equal((await service.getProfile("zzz", user)).profile.coins, 300);
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
  const unlocked = await service.unlockCharacter("zzz", user, "Anby Demara");
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.price, 100);
  assert.equal((await service.getProfile("zzz", user)).profile.coins, 200);
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
  assert.equal((await service.collection("zzz", user)).length, 1);
  assert.equal((await service.collection("genshin", user)).length, 0);
});

test("character unlocks are guaranteed and cannot be purchased twice", async () => {
  const user = "6666@s.whatsapp.net";
  const first = await service.unlockCharacter("tof", user, "Bai Ling");
  const second = await service.unlockCharacter("tof", user, "Bai Ling");
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.reason, "owned");
});

test("daily reward, equipment and training work without random rewards", async () => {
  const user = "6667@s.whatsapp.net";
  await service.unlockCharacter("tof", user, "Bai Ling");
  assert.equal((await service.equip("tof", user, "Bai Ling")).ok, true);
  const daily = await service.daily("tof", user, 1000);
  assert.equal(daily.reward, 250);
  assert.equal(daily.shards, 10);
  const trained = await service.train("tof", user, "Bai Ling");
  assert.equal(trained.ok, true);
  assert.equal(trained.character.level, 2);
});

test("PvP requires equipped characters and respects turn order", async () => {
  const a = "7777@s.whatsapp.net", b = "8888@s.whatsapp.net", group = "123@g.us";
  for (const user of [a, b]) {
    await service.unlockCharacter("genshin", user, "Aino");
    await service.equip("genshin", user, "Aino");
  }
  assert.equal((await service.createChallenge("genshin", group, a, b)).ok, true);
  const started = await service.respondChallenge("genshin", group, b, true);
  assert.equal(started.ok, true);
  assert.equal((await service.battleAction("genshin", group, b, "atacar")).reason, "turn");
  const hit = await service.battleAction("genshin", group, a, "atacar");
  assert.equal(hit.ok, true);
  assert.equal(hit.battle.turn, b);
  assert.ok(await service.getBattle("genshin", group));
});

test("game commands are auto-discoverable and distinct", async () => {
  const commands = await Promise.all(["zzz", "genshin", "tof"].map(name => import("../src/commands/member/" + name + ".js")));
  assert.deepEqual(commands.map(command => command.default.name), ["zzz", "genshin", "tof"]);
});

test.after(async () => {
  await service.flush();
  await fs.rm(tmp, { recursive: true, force: true });
});
