// Gacha commands (.invocar10, .batalha, .rankgacha) on a store that already
// holds many players, as on a bot that has been running for a while.
import { beforeAll, describe, test } from "vitest";
import {
    getGachaLeaderboard,
    summonGacha
} from "../src/services/gachaService.js";
import {
    createGachaChallenge,
    performGachaBattleAction,
    respondGachaChallenge
} from "../src/services/gachaBattle.js";
import { mutateGachaState } from "../src/services/gachaStore.js";

const PLAYER_COUNT = 1000;
const GROUP = "120363000000000099@g.us";
const SUMMONER = "5511900000001@s.whatsapp.net";
const CHALLENGER = "5511900000002@s.whatsapp.net";
const TARGET = "5511900000003@s.whatsapp.net";
const CHARACTER_IDS = ["froggit", "whimsun", "loox", "napstablook", "temmie", "undyne", "sans", "frisk"];

// Deterministic PRNG so every iteration rolls the same characters.
function seededRandom(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function playerProfile(index) {
    const characters = {};
    for (let offset = 0; offset < 1 + (index % CHARACTER_IDS.length); offset++) {
        const id = CHARACTER_IDS[(index + offset) % CHARACTER_IDS.length];
        characters[id] = { count: 1 + (index % 3), level: 1 + (index % 20), xp: index % 100 };
    }
    return {
        coins: 500 + index, shards: index % 200, pulls: index % 70,
        wins: index % 37, losses: index % 23, dailyClaimAt: null,
        characters, equippedId: Object.keys(characters)[0]
    };
}

function duelist() {
    return {
        coins: 1000, shards: 0, pulls: 1, wins: 0, losses: 0, dailyClaimAt: null,
        characters: { froggit: { count: 1, level: 10, xp: 0 } },
        equippedId: "froggit"
    };
}

beforeAll(async () => {
    await mutateGachaState(state => {
        for (let index = 0; index < PLAYER_COUNT; index++) {
            state.users[`55219${String(index).padStart(8, "0")}@s.whatsapp.net`] = playerProfile(index);
        }
        state.users[SUMMONER] = { ...duelist(), coins: Number.MAX_SAFE_INTEGER / 2 };
        state.users[CHALLENGER] = duelist();
        state.users[TARGET] = duelist();
    });
});

describe("gacha", () => {
    test("summonGacha", async ({ bench }) => {
        await bench(`ten-pull with ${PLAYER_COUNT} players`, async () => {
            const result = await summonGacha(SUMMONER, 10, { random: seededRandom(42) });
            if (!result.ok) throw new Error(`summon failed: ${result.reason}`);
        }).run();
    });

    test("getGachaLeaderboard", async ({ bench }) => {
        await bench(`top 10 of ${PLAYER_COUNT} players`, async () => {
            await getGachaLeaderboard(10);
        }).run();
    });

    test("battle", async ({ bench }) => {
        // Each battle starts in a new 5-hour window, so the 10-battles-per-4-hours
        // limit never applies.
        let now = 0;
        await bench(`full PvP battle with ${PLAYER_COUNT} players`, async () => {
            now += 5 * 60 * 60 * 1000;
            // Restore both players, so XP from earlier battles doesn't change the fight.
            await mutateGachaState(state => {
                state.users[CHALLENGER] = duelist();
                state.users[TARGET] = duelist();
            });
            await createGachaChallenge(GROUP, CHALLENGER, TARGET, now);
            const accepted = await respondGachaChallenge(GROUP, TARGET, true, now);
            if (!accepted.ok) throw new Error(`battle not accepted: ${accepted.reason}`);
            let actor = CHALLENGER;
            for (let turn = 0; turn < 100; turn++) {
                const result = await performGachaBattleAction(GROUP, actor, "atacar", now);
                if (!result.ok) throw new Error(`attack failed: ${result.reason}`);
                if (result.finished) return;
                actor = actor === CHALLENGER ? TARGET : CHALLENGER;
            }
            throw new Error("battle did not finish");
        }).run();
    });
});
