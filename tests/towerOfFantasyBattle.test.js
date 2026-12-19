import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-tof-battle-"));
process.env.TOF_DATA_FILE = path.join(temporaryDirectory, "tower-of-fantasy.json");

const service = await import("../src/services/towerOfFantasyService.js");
const battle = await import("../src/services/towerOfFantasyBattle.js");

async function preparePair(prefix) {
    const challenger = `${prefix}1@s.whatsapp.net`;
    const target = `${prefix}2@s.whatsapp.net`;
    await service.recruitTofSimulacrum(challenger, "Fenrir");
    await service.equipTofSimulacrum(challenger, "Fenrir");
    await service.recruitTofSimulacrum(target, "Alyss");
    await service.equipTofSimulacrum(target, "Alyss");
    return { challenger, target };
}

async function beginBattle(prefix, group, now = 1000) {
    const players = await preparePair(prefix);
    const created = await battle.createTofChallenge(group, players.challenger, players.target, now);
    assert.equal(created.ok, true);
    const accepted = await battle.respondTofChallenge(group, players.target, true, now + 1);
    assert.equal(accepted.ok, true);
    return { ...players, state: accepted.battle };
}

test("challenge rejects self-play and players without an equipped Simulacrum", async () => {
    const self = "2101@s.whatsapp.net";
    const same = await battle.createTofChallenge("120363000000000001@g.us", self, self, 100);
    assert.equal(same.ok, false);
    assert.equal(same.reason, "self_challenge");

    const missing = await battle.createTofChallenge(
        "120363000000000001@g.us", "2102@s.whatsapp.net", "2103@s.whatsapp.net", 100
    );
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, "challenger_not_equipped");
});

test("only the mentioned target may accept or reject a pending challenge", async () => {
    const { challenger, target } = await preparePair("220");
    const group = "120363000000000002@g.us";
    await battle.createTofChallenge(group, challenger, target, 100);

    const wrongPerson = await battle.respondTofChallenge(group, "2299@s.whatsapp.net", true, 101);
    assert.equal(wrongPerson.ok, false);
    assert.equal(wrongPerson.reason, "not_target");

    const rejected = await battle.respondTofChallenge(group, target, false, 102);
    assert.equal(rejected.ok, true);
    assert.equal(rejected.rejected, true);
    assert.equal(await battle.getTofBattle(group, 103), null);
});

test("basic attack applies the documented damage and enforces turn order", async () => {
    const { challenger, target } = await beginBattle("230", "120363000000000003@g.us");
    const group = "120363000000000003@g.us";
    const first = await battle.performTofBattleAction(group, challenger, "atacar", 1002);

    assert.equal(first.ok, true);
    assert.equal(first.damage, 23);
    assert.equal(first.battle.targetHp, 119);
    assert.equal(first.battle.turn, target);

    const before = first.battle.targetHp;
    const outOfTurn = await battle.performTofBattleAction(group, challenger, "atacar", 1003);
    assert.equal(outOfTurn.ok, false);
    assert.equal(outOfTurn.reason, "not_your_turn");
    assert.equal((await battle.getTofBattle(group, 1004)).targetHp, before);
});

test("skill damage follows its formula and can only be used once per battle", async () => {
    const { challenger, target } = await beginBattle("240", "120363000000000004@g.us");
    const group = "120363000000000004@g.us";

    const skill = await battle.performTofBattleAction(group, challenger, "habilidade", 1002);
    assert.equal(skill.ok, true);
    assert.equal(skill.damage, 26);
    assert.equal(skill.battle.targetHp, 116);

    const guard = await battle.performTofBattleAction(group, target, "defender", 1003);
    assert.equal(guard.ok, true);
    assert.equal(guard.defended, true);

    const repeated = await battle.performTofBattleAction(group, challenger, "habilidade", 1004);
    assert.equal(repeated.ok, false);
    assert.equal(repeated.reason, "skill_used");
    assert.equal((await battle.getTofBattle(group, 1005)).targetHp, 116);
});

test("defending halves the next incoming damage and then clears the guard", async () => {
    const { challenger, target } = await beginBattle("250", "120363000000000005@g.us");
    const group = "120363000000000005@g.us";

    await battle.performTofBattleAction(group, challenger, "atacar", 1002);
    const defended = await battle.performTofBattleAction(group, target, "defender", 1003);
    assert.equal(defended.ok, true);

    const hit = await battle.performTofBattleAction(group, challenger, "atacar", 1004);
    assert.equal(hit.ok, true);
    assert.equal(hit.damage, 11);
    assert.equal(hit.battle.targetHp, 108);
    assert.equal(hit.battle.turn, target);
});

test("fleeing ends the battle once and awards credits and XP to both players", async () => {
    const { challenger, target } = await beginBattle("260", "120363000000000006@g.us");
    const group = "120363000000000006@g.us";

    const result = await battle.performTofBattleAction(group, challenger, "fugir", 1002);
    assert.equal(result.ok, true);
    assert.equal(result.finished, true);
    assert.equal(result.winner, target);
    assert.equal(result.loser, challenger);
    assert.deepEqual(result.winnerReward, { credits: 100, xp: 50 });
    assert.deepEqual(result.loserReward, { credits: 50, xp: 25 });

    const winner = await service.getTofProfile(target);
    const loser = await service.getTofProfile(challenger);
    assert.equal(winner.credits, 600);
    assert.equal(winner.wins, 1);
    assert.equal(winner.simulacra.alyss.xp, 50);
    assert.equal(loser.credits, 550);
    assert.equal(loser.losses, 1);
    assert.equal(loser.simulacra.fenrir.xp, 25);
    assert.equal(await battle.getTofBattle(group, 1003), null);
});

test("pending challenge expires after five minutes without awarding rewards", async () => {
    const { challenger, target } = await preparePair("270");
    const group = "120363000000000007@g.us";
    await battle.createTofChallenge(group, challenger, target, 1000);

    const expired = await battle.respondTofChallenge(group, target, true, 301000);
    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "expired");
    assert.equal(await battle.getTofBattle(group, 301001), null);

    const winner = await service.getTofProfile(challenger);
    assert.equal(winner.wins, 0);
    assert.equal(winner.credits, 500);
});

test("an inactive turn expires after fifteen minutes without applying a reward", async () => {
    const { challenger, target } = await beginBattle("280", "120363000000000008@g.us", 1000);
    const group = "120363000000000008@g.us";

    const expired = await battle.performTofBattleAction(group, challenger, "atacar", 901001);
    assert.equal(expired.ok, false);
    assert.equal(expired.reason, "expired");
    assert.equal(await battle.getTofBattle(group, 901002), null);

    const profile = await service.getTofProfile(target);
    assert.equal(profile.wins, 0);
    assert.equal(profile.credits, 500);
});

test("invalid actions do not modify a running battle", async () => {
    const { challenger } = await beginBattle("290", "120363000000000009@g.us");
    const group = "120363000000000009@g.us";
    const before = await battle.getTofBattle(group, 1002);

    const invalid = await battle.performTofBattleAction(group, challenger, "inventar", 1003);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.reason, "invalid_action");
    assert.deepEqual(await battle.getTofBattle(group, 1004), before);
});

test.after(async () => {
    await service.flushTofState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
