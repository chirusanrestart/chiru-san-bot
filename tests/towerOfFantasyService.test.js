import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-tof-service-"));
process.env.TOF_DATA_FILE = path.join(temporaryDirectory, "tower-of-fantasy.json");

const catalog = await import("../src/services/towerOfFantasyCatalog.js");
const service = await import("../src/services/towerOfFantasyService.js");

test("catalog has unique Simulacra and valid SR/SSR combat profiles", () => {
    const entries = catalog.getTofCatalog();
    assert.ok(entries.length >= 30);
    assert.equal(new Set(entries.map(item => item.id)).size, entries.length);
    assert.equal(new Set(entries.map(item => item.name)).size, entries.length);

    for (const item of entries) {
        assert.ok(["SR", "SSR"].includes(item.rarity));
        assert.ok(["Fogo", "Gelo", "Volt", "Físico", "Alterado", "Gelo/Volt", "Volt/Gelo", "Físico/Fogo", "Fogo/Físico"].includes(item.element));
        assert.ok(["DPS", "Tanque", "Suporte"].includes(item.role));
        assert.ok(Number.isInteger(item.hp) && item.hp > 0);
        assert.ok(Number.isInteger(item.atk) && item.atk > 0);
        assert.ok(Number.isInteger(item.def) && item.def >= 0);
        assert.ok(item.skill && item.skillDescription);
    }
});

test("new accounts receive 1,500 credits and can recruit a chosen SSR and SR directly", async () => {
    const user = "1101@s.whatsapp.net";
    const initial = await service.getTofProfile(user);
    assert.equal(initial.credits, 1500);

    const ssr = await service.recruitTofSimulacrum(user, "Nan Yin");
    assert.equal(ssr.ok, true);
    assert.equal(ssr.character.id, "nan-yin");
    assert.equal(ssr.spentCredits, 1000);
    assert.equal(ssr.profile.credits, 500);

    const sr = await service.recruitTofSimulacrum(user, "Echo");
    assert.equal(sr.ok, true);
    assert.equal(sr.character.id, "echo");
    assert.equal(sr.spentCredits, 300);
    assert.equal(sr.profile.credits, 200);
});

test("recruiting an owned Simulacrum again is free and does not create duplicates", async () => {
    const user = "1102@s.whatsapp.net";
    const first = await service.recruitTofSimulacrum(user, "Fenrir");
    const duplicate = await service.recruitTofSimulacrum(user, "Fenrir");

    assert.equal(first.ok, true);
    assert.equal(duplicate.ok, false);
    assert.equal(duplicate.reason, "already_owned");
    assert.equal(duplicate.profile.credits, 500);
    assert.equal(Object.keys(duplicate.profile.simulacra).length, 1);
});

test("unknown and unaffordable recruitment do not spend credits or add characters", async () => {
    const user = "1103@s.whatsapp.net";
    const unknown = await service.recruitTofSimulacrum(user, "not a Simulacrum");
    assert.equal(unknown.ok, false);
    assert.equal(unknown.reason, "unknown_character");

    await service.recruitTofSimulacrum(user, "Nan Yin");
    await service.recruitTofSimulacrum(user, "Echo");
    const before = await service.getTofProfile(user);
    const denied = await service.recruitTofSimulacrum(user, "Fenrir");
    const after = await service.getTofProfile(user);

    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "insufficient_credits");
    assert.equal(after.credits, 200);
    assert.deepEqual(after.simulacra, before.simulacra);
});

test("concurrent SSR recruitment cannot spend the same balance more than once", async () => {
    const user = "1104@s.whatsapp.net";
    const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
            service.recruitTofSimulacrum(user, ["Fenrir", "Alyss", "Fiona", "Claudia", "Frigg"][index])
        )
    );

    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(results.filter(result => result.reason === "insufficient_credits").length, 4);

    const profile = await service.getTofProfile(user);
    assert.equal(profile.credits, 500);
    assert.equal(Object.keys(profile.simulacra).length, 1);
});

test("daily credits use a rolling 24-hour cooldown", async () => {
    const user = "1105@s.whatsapp.net";
    const day = 24 * 60 * 60 * 1000;
    const first = await service.claimTofDaily(user, 0);
    assert.equal(first.ok, true);
    assert.equal(first.reward, 500);
    assert.equal(first.profile.credits, 2000);

    const early = await service.claimTofDaily(user, day - 1);
    assert.equal(early.ok, false);
    assert.equal(early.reason, "cooldown");

    const ready = await service.claimTofDaily(user, day);
    assert.equal(ready.ok, true);
    assert.equal(ready.profile.credits, 2500);

    const invalid = await service.claimTofDaily(user, Number.NaN);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.reason, "invalid_time");
});

test("collection is paginated and equipment is restricted to owned Simulacra", async () => {
    const user = "1106@s.whatsapp.net";
    const day = 24 * 60 * 60 * 1000;
    for (let index = 0; index < 12; index++) {
        const reward = await service.claimTofDaily(user, index * day);
        assert.equal(reward.ok, true);
    }

    const sr = catalog.getTofCatalog().filter(item => item.rarity === "SR");
    const ssr = catalog.getTofCatalog().filter(item => item.rarity === "SSR");
    for (const item of sr) assert.equal((await service.recruitTofSimulacrum(user, item.id)).ok, true);
    for (const item of ssr.slice(0, 6)) assert.equal((await service.recruitTofSimulacrum(user, item.id)).ok, true);

    const firstPage = await service.getTofCollection(user, 1);
    const secondPage = await service.getTofCollection(user, 2);
    assert.equal(firstPage.totalOwned, 11);
    assert.equal(firstPage.entries.length, 10);
    assert.equal(firstPage.totalPages, 2);
    assert.equal(secondPage.entries.length, 1);
    assert.equal(secondPage.page, 2);

    const equipped = await service.equipTofSimulacrum(user, "Fenrir");
    assert.equal(equipped.ok, true);
    assert.equal(equipped.profile.equippedId, "fenrir");

    const denied = await service.equipTofSimulacrum(user, "Lin");
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, "not_owned");
});

test("battle XP increases stats by the documented level bonus and stops at level 50", async () => {
    const user = "1107@s.whatsapp.net";
    await service.recruitTofSimulacrum(user, "Fenrir");
    await service.equipTofSimulacrum(user, "Fenrir");

    const gained = await service.awardTofBattleXp(user, "fenrir", 100);
    assert.equal(gained.level, 2);
    assert.equal(gained.xp, 0);
    assert.equal(gained.hp, 154);
    assert.equal(gained.atk, 34);
    assert.equal(gained.def, 21);

    const profile = { simulacra: { fenrir: { level: 49, xp: 90 } } };
    const maxed = service.awardTofXp(profile, "fenrir", 5000);
    assert.equal(maxed.level, 50);
    assert.ok(maxed.xp <= 99);
});

test("ToF state persists separately as JSON", async () => {
    const user = "1101@s.whatsapp.net";
    await service.flushTofState();

    const saved = JSON.parse(await fs.readFile(process.env.TOF_DATA_FILE, "utf8"));
    assert.equal(saved.version, 1);
    assert.equal(saved.users[user].credits, 200);
    assert.equal(saved.users[user].simulacra["nan-yin"].level, 1);
    assert.ok(!Object.hasOwn(saved, "gacha"));
});

test.after(async () => {
    await service.flushTofState();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
});
