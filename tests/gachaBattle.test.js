import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temp = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-gacha-battle-"));
process.env.GACHA_DATA_FILE = path.join(temp, "gacha.json");
const service = await import("../src/services/gachaService.js");
const battle = await import("../src/services/gachaBattle.js");
let fixture = 0;

async function players() {
    fixture++;
    const group = `12036300000000000${fixture}@g.us`;
    const challenger = `${2000 + fixture * 2 + 1}@s.whatsapp.net`;
    const target = `${2000 + fixture * 2 + 2}@s.whatsapp.net`;
    for (const user of [challenger, target]) {
        await service.summonGacha(user, 1, { random: () => 0 });
        await service.equipGachaCharacter(user, "froggit");
    }
    return { group, challenger, target };
}

test("creates a challenge and only its target can accept it", async () => {
    const { group, challenger, target } = await players();
    assert.equal((await battle.createGachaChallenge(group, challenger, target, 1000)).ok, true);
    const wrong = await battle.respondGachaChallenge(group, challenger, true, 1100);
    assert.equal(wrong.reason, "not_target");
    const accepted = await battle.respondGachaChallenge(group, target, true, 1200);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.battle.turn, challenger);
});

test("turns alternate and basic attack follows the damage formula", async () => {
    const { group, challenger, target } = await players();
    await battle.createGachaChallenge(group, challenger, target, 2000);
    await battle.respondGachaChallenge(group, target, true, 2100);
    const attack = await battle.performGachaBattleAction(group, challenger, "atacar", 2200);
    assert.equal(attack.damage, 8);
    assert.equal(attack.battle.targetHp, 87);
    assert.equal(attack.battle.turn, target);
    const outOfTurn = await battle.performGachaBattleAction(group, challenger, "atacar", 2300);
    assert.equal(outOfTurn.reason, "not_your_turn");
});

test("skill is once per duel and defense halves the next incoming hit", async () => {
    const { group, challenger, target } = await players();
    await battle.createGachaChallenge(group, challenger, target, 3000);
    await battle.respondGachaChallenge(group, target, true, 3100);
    const skill = await battle.performGachaBattleAction(group, challenger, "habilidade", 3200);
    assert.equal(skill.damage, 10);
    const defend = await battle.performGachaBattleAction(group, target, "defender", 3300);
    assert.equal(defend.ok, true);
    const reduced = await battle.performGachaBattleAction(group, challenger, "atacar", 3400);
    assert.equal(reduced.damage, 4);
    await battle.performGachaBattleAction(group, target, "habilidade", 3500);
    await battle.performGachaBattleAction(group, challenger, "atacar", 3600);
    const twice = await battle.performGachaBattleAction(group, target, "habilidade", 3700);
    assert.equal(twice.reason, "skill_used");
});

test("rejects self challenges and expires unanswered challenges", async () => {
    const { group, challenger, target } = await players();
    assert.equal((await battle.createGachaChallenge(group, challenger, challenger, 4000)).reason, "self_challenge");
    await battle.createGachaChallenge(group, challenger, target, 5000);
    assert.equal((await battle.respondGachaChallenge(group, target, true, 5000 + 5 * 60 * 1000)).reason, "expired");
});

test("fleeing awards the opponent and removes the duel", async () => {
    const { group, challenger, target } = await players();
    await battle.createGachaChallenge(group, challenger, target, 6000);
    await battle.respondGachaChallenge(group, target, true, 6100);
    const result = await battle.performGachaBattleAction(group, challenger, "fugir", 6200);
    assert.equal(result.winner, target);
    assert.equal(result.loser, challenger);
    assert.equal((await service.getGachaProfile(target)).coins, 300);
    assert.equal((await service.getGachaProfile(challenger)).coins, 225);
    assert.equal((await service.getGachaCharacterStats(target, "froggit")).xp, 50);
    assert.equal((await service.getGachaCharacterStats(challenger, "froggit")).xp, 20);
    assert.equal(await battle.getGachaBattle(group, 6300), null);
});

test("turn timeout clears the duel without granting rewards", async () => {
    const { group, challenger, target } = await players();
    await battle.createGachaChallenge(group, challenger, target, 7000);
    await battle.respondGachaChallenge(group, target, true, 7100);
    const expired = await battle.performGachaBattleAction(group, challenger, "atacar", 7100 + 15 * 60 * 1000);
    assert.equal(expired.reason, "expired");
    assert.equal((await service.getGachaProfile(challenger)).wins, 0);
    assert.equal((await service.getGachaProfile(target)).wins, 0);
});

test("rejecting a pending challenge gives neither player a reward", async () => {
    const { group, challenger, target } = await players();
    await battle.createGachaChallenge(group, challenger, target, 8000);
    const rejected = await battle.respondGachaChallenge(group, target, false, 8100);
    assert.equal(rejected.rejected, true);
    assert.equal(await battle.getGachaBattle(group, 8200), null);
    assert.equal((await service.getGachaProfile(challenger)).wins, 0);
    assert.equal((await service.getGachaProfile(target)).losses, 0);
});


test("supports independent simultaneous battles in the same group", async () => {
    const group = "120363000000009999@g.us";
    const [a, b, c, d] = [
        "30991@s.whatsapp.net", "30992@s.whatsapp.net",
        "30993@s.whatsapp.net", "30994@s.whatsapp.net"
    ];
    for (const user of [a, b, c, d]) {
        await service.summonGacha(user, 1, { random: () => 0 });
        await service.equipGachaCharacter(user, "froggit");
    }

    const first = await battle.createGachaChallenge(group, a, b, 9000);
    const second = await battle.createGachaChallenge(group, c, d, 9100);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.notEqual(first.battle.sessionId, second.battle.sessionId);

    assert.equal((await battle.respondGachaChallenge(group, d, true, 9200)).ok, true);
    assert.equal((await battle.respondGachaChallenge(group, b, true, 9300)).ok, true);

    const firstHit = await battle.performGachaBattleAction(group, a, "atacar", 9400);
    const secondGuard = await battle.performGachaBattleAction(group, c, "defender", 9500);
    assert.equal(firstHit.ok, true);
    assert.equal(secondGuard.ok, true);

    const firstState = await battle.getGachaBattle(group, a, 9600);
    const secondState = await battle.getGachaBattle(group, c, 9600);
    assert.equal(firstState.sessionId, first.battle.sessionId);
    assert.equal(secondState.sessionId, second.battle.sessionId);
    assert.equal(firstState.targetHp, 87);
    assert.equal(secondState.targetHp, 95);
    assert.equal(firstState.turn, b);
    assert.equal(secondState.turn, d);

    const occupied = await battle.createGachaChallenge(group, a, d, 9700);
    assert.equal(occupied.ok, false);
    assert.equal(occupied.reason, "player_busy");
});

test.after(async () => {
    await service.flushGachaState();
    await fs.rm(temp, { recursive: true, force: true });
});
