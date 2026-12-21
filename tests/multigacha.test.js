import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-multirpg-"));
process.env.MULTIGACHA_DATA_FILE = path.join(tmp, "multi.json");
const catalog = await import("../src/services/multigachaCatalog.js");
const service = await import("../src/services/multigachaService.js");

test("catálogos têm IDs únicos e personagens em cada universo", () => {
  for (const id of ["zzz", "genshin", "tof"]) {
    const all = catalog.getCharacters(id);
    assert.ok(catalog.getWorld(id));
    assert.ok(all.length >= 40);
    assert.equal(new Set(all.map(c => c.id)).size, all.length);
  }
  assert.ok(catalog.getCharacters("zzz").length >= 60);
  assert.ok(catalog.getCharacters("genshin").length >= 90);
  assert.equal(catalog.getCharacters("zzz").length, 64);
  assert.equal(catalog.getCharacters("genshin").length, 133);
  assert.equal(catalog.getCharacters("tof").length, 79);
  for (const [world, names] of Object.entries({ genshin: ["Yelan", "Nahida", "Sigewinne", "Navia", "Xilonen", "Odette", "Sandrone", "Nicole", "Skirk", "Wonderland Manekin", "Tsaritsa", "Danica"], tof: ["Gefion", "Harly Painter", "Harmopheus", "Lana", "Lyra", "Mimi", "Salidy", "Skull", "Veronika", "Wrenna", "Zoey"] })) {
    for (const name of names) assert.ok(catalog.findCharacter(world, name), `${world}: ${name}`);
  }
});

test("perfis, moedas e coleções são independentes por universo", async () => {
  const user = "5555:4@s.whatsapp.net";
  assert.equal((await service.getProfile("zzz", user)).profile.coins, 300);
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
  const unlocked = await service.unlockCharacter("zzz", user, "Anby Demara");
  assert.equal(unlocked.ok, true);
  assert.equal((await service.getProfile("zzz", user)).profile.coins, 100);
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 300);
  assert.equal((await service.collection("zzz", user)).length, 1);
  assert.equal((await service.collection("genshin", user)).length, 0);
});

test("desbloqueio é garantido, custa valor fixo e impede duplicatas", async () => {
  const user = "6666@s.whatsapp.net";
  const first = await service.unlockCharacter("genshin", user, "Amber");
  assert.equal(first.ok, true);
  assert.equal(first.price, 200);
  const duplicate = await service.unlockCharacter("genshin", user, "Amber");
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.reason, "owned");
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 100);
});

test("venda paga pelo personagem e impede vender a última cópia equipada", async () => {
  const user = "1212@s.whatsapp.net";
  await service.unlockCharacter("genshin", user, "Amber");
  const before = (await service.getProfile("genshin", user)).profile;
  const sold = await service.sellCharacter("genshin", user, "Amber");

  assert.equal(sold.ok, true);
  assert.equal(sold.quantity, 1);
  assert.ok(sold.pricePerUnit > 0);
  assert.equal(sold.remainingCount, 0);
  assert.ok(sold.profile.coins > before.coins);
  assert.equal((await service.collection("genshin", user)).length, 0);

  const equippedUser = "1313@s.whatsapp.net";
  await service.unlockCharacter("tof", equippedUser, "Echo");
  await service.equip("tof", equippedUser, "Echo");
  const blocked = await service.sellCharacter("tof", equippedUser, "Echo");
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "equipped");
  assert.equal((await service.collection("tof", equippedUser)).length, 1);
});

test("comando ZZZ vender remove o personagem e atualiza o saldo", async () => {
  const user = "1414@s.whatsapp.net";
  await service.unlockCharacter("zzz", user, "Anby Demara");
  const command = (await import("../src/commands/member/zzz.js")).default;
  const sent = [];
  const sock = { sendMessage: async (...args) => { sent.push(args); } };
  const msg = { key: { remoteJid: user }, message: {} };

  await command.execute(sock, msg, ["vender", "Anby", "Demara"]);
  assert.match(sent.at(-1)[1].text, /CONFIRMAR VENDA/);
  assert.equal((await service.collection("zzz", user)).length, 1);

  await command.execute(sock, msg, ["vender", "confirmar"]);

  assert.match(sent.at(-1)[1].text, /Anby Demara vendido/);
  assert.equal((await service.collection("zzz", user)).length, 0);
});

test("diário, fragmentos, equipamento e treinamento funcionam", async () => {
  const user = "7777@s.whatsapp.net";
  await service.unlockCharacter("tof", user, "Echo");
  const daily = await service.daily("tof", user, 1000);
  assert.equal(daily.reward, 250);
  assert.equal(daily.shards, 10);
  assert.equal((await service.equip("tof", user, "Echo")).ok, true);
  const trained = await service.train("tof", user, "Echo");
  assert.equal(trained.ok, true);
  assert.equal(trained.character.level, 2);
});

test("batalha exige personagens equipados e respeita turno", async () => {
  const a = "8888@s.whatsapp.net", b = "9999@s.whatsapp.net", group = "123@g.us";
  for (const user of [a, b]) {
    await service.unlockCharacter("genshin", user, "Amber");
    await service.equip("genshin", user, "Amber");
  }
  assert.equal((await service.createChallenge("genshin", group, a, b)).ok, true);
  const started = await service.respondChallenge("genshin", group, b, true);
  assert.equal(started.ok, true);
  assert.equal((await service.battleAction("genshin", group, b, "atacar")).reason, "turn");
  const hit = await service.battleAction("genshin", group, a, "atacar");
  assert.equal(hit.ok, true);
  assert.equal(hit.battle.turn, b);
});

test("comandos resolvem o remetente em conversa privada", async () => {
  const command = (await import("../src/commands/member/zzz.js")).default;
  const sent = [];
  const sock = { sendMessage: async (...args) => { sent.push(args); } };
  const msg = { key: { remoteJid: "4444@s.whatsapp.net" }, message: {} };
  await command.execute(sock, msg, []);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1].text, /ZENLESS ZONE ZERO/);
});

test("comandos públicos são distintos e detectáveis", async () => {
  const commands = await Promise.all(["zzz", "genshin", "tof"].map(x => import("../src/commands/member/" + x + ".js")));
  assert.deepEqual(commands.map(x => x.default.name), ["zzz", "genshin", "tof"]);
});

test("concurrent character purchases and sales cannot duplicate coins or inventory", async () => {
  const user = "1515@s.whatsapp.net";
  const purchases = await Promise.all(
    Array.from({ length: 4 }, () => service.unlockCharacter("genshin", user, "Amber"))
  );

  assert.equal(purchases.filter(result => result.ok).length, 1);
  assert.equal(purchases.filter(result => result.reason === "owned").length, 3);
  assert.equal((await service.getProfile("genshin", user)).profile.coins, 100);

  const sales = await Promise.all(
    Array.from({ length: 4 }, () => service.sellCharacter("genshin", user, "Amber"))
  );
  assert.equal(sales.filter(result => result.ok).length, 1);
  assert.equal(sales.filter(result => result.reason === "not_owned").length, 3);

  const finalProfile = (await service.getProfile("genshin", user)).profile;
  assert.equal(finalProfile.characters.amber, undefined);
  assert.equal(finalProfile.coins, 100 + sales.find(result => result.ok).totalPrice);
});


test("supports independent simultaneous battles in one group and world", async () => {
  const group = "123456789@g.us";
  const [a, b, c, d] = [
    "18181@s.whatsapp.net", "18182@s.whatsapp.net",
    "18183@s.whatsapp.net", "18184@s.whatsapp.net"
  ];
  for (const user of [a, b, c, d]) {
    await service.unlockCharacter("genshin", user, "Amber");
    await service.equip("genshin", user, "Amber");
  }

  const first = await service.createChallenge("genshin", group, a, b);
  const second = await service.createChallenge("genshin", group, c, d);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.notEqual(first.sessionId, second.sessionId);

  assert.equal((await service.respondChallenge("genshin", group, d, true)).ok, true);
  assert.equal((await service.respondChallenge("genshin", group, b, true)).ok, true);
  const firstAction = await service.battleAction("genshin", group, a, "atacar");
  const secondAction = await service.battleAction("genshin", group, c, "defender");
  assert.equal(firstAction.ok, true);
  assert.equal(secondAction.ok, true);
  assert.equal(firstAction.battle.turn, b);
  assert.equal(secondAction.battle.turn, d);

  const occupied = await service.createChallenge("genshin", group, a, d);
  assert.equal(occupied.ok, false);
  assert.equal(occupied.reason, "busy");
});

test.after(async () => {
  await service.flush();
  await fs.rm(tmp, { recursive: true, force: true });
});
