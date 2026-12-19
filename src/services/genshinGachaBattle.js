import {
    GENSHIN_CHARACTERS
} from "./genshinGachaCatalog.js";
import {
    ensureGenshinProfile,
    calculateGenshinCharacterStats,
    awardGenshinCharacterXp,
    normalizeGenshinUserJid
} from "./genshinGachaService.js";
import { mutateGenshinState } from "./genshinGachaStore.js";

const REACTIONS = new Map();

function addReaction(first, second, name, multiplier) {
    REACTIONS.set([first, second].sort().join(":"), { name, multiplier });
}

addReaction("Pyro", "Hydro", "Vaporizar", 1.5);
addReaction("Pyro", "Cryo", "Fundir", 1.5);
addReaction("Dendro", "Electro", "Aceleração", 1.35);
addReaction("Electro", "Pyro", "Sobrecarga", 1.25);
addReaction("Electro", "Hydro", "Eletricamente carregado", 1.2);
addReaction("Cryo", "Hydro", "Congelamento", 1.1);
addReaction("Dendro", "Hydro", "Florescimento", 1.3);
addReaction("Dendro", "Pyro", "Queimadura", 1.15);

for (const element of ["Pyro", "Hydro", "Cryo", "Electro"]) {
    addReaction("Anemo", element, "Redemoinho", 1.2);
    addReaction("Geo", element, "Cristalização", 1.15);
}

export function getElementalReaction(firstElement, secondElement) {
    if (typeof firstElement !== "string" || typeof secondElement !== "string") return null;
    if (firstElement === secondElement) return null;
    const reaction = REACTIONS.get([firstElement, secondElement].sort().join(":"));
    return reaction ? { ...reaction } : null;
}

function validRandom(random) {
    const value = Number(random());
    if (!Number.isFinite(value) || value < 0 || value >= 1) {
        throw new RangeError("A função aleatória deve retornar um número entre 0 e 1, sem incluir 1.");
    }
    return value;
}

function getCharacter(id) {
    return GENSHIN_CHARACTERS.find(character => character.id === id) || null;
}

function clampDamage(value) {
    return Math.max(1, Math.floor(Number(value) || 0));
}

export async function runGenshinBattle(userJid, options = {}) {
    const normalized = normalizeGenshinUserJid(userJid);
    if (!normalized) return { ok: false, reason: "invalid_user" };
    const random = typeof options.random === "function" ? options.random : Math.random;
    const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();

    return mutateGenshinState(state => {
        const profile = ensureGenshinProfile(state, normalized);
        const snapshot = structuredClone(profile);
        const selected = (snapshot.team || [])
            .map(id => {
                const character = getCharacter(id);
                const owned = character ? snapshot.characters[id] : null;
                return character && owned
                    ? calculateGenshinCharacterStats(character, owned)
                    : null;
            })
            .filter(Boolean);

        if (selected.length !== 4) {
            return { ok: false, reason: "team_incomplete", members: selected.length };
        }

        const elements = ["Anemo", "Cryo", "Dendro", "Electro", "Geo", "Hydro", "Pyro"];
        const enemyElement = elements[Math.floor(validRandom(random) * elements.length)];
        const enemy = {
            name: "Guardião Elemental",
            element: enemyElement,
            hp: 1850,
            maxHp: 1850,
            atk: 70,
            def: 36,
            aura: null
        };
        const party = selected.map(character => ({
            id: character.id,
            name: character.name,
            element: character.element,
            hp: character.hp,
            maxHp: character.hp,
            atk: character.atk,
            def: character.def,
            level: character.level
        }));
        const log = [];
        let rounds = 0;

        for (let round = 1; round <= 8 && enemy.hp > 0; round++) {
            rounds = round;
            log.push(`🌟 Rodada ${round}`);
            for (const member of party) {
                if (member.hp <= 0 || enemy.hp <= 0) continue;
                let multiplier = 1;
                let reactionText = "";
                if (enemy.aura) {
                    const reaction = getElementalReaction(member.element, enemy.aura);
                    if (reaction) {
                        multiplier = reaction.multiplier;
                        reactionText = ` · ${reaction.name}!`;
                        enemy.aura = null;
                    } else if (member.element !== enemy.aura) {
                        enemy.aura = member.element;
                    }
                } else {
                    enemy.aura = member.element;
                }
                const damage = clampDamage((member.atk - enemy.def * 0.35) * multiplier);
                enemy.hp = Math.max(0, enemy.hp - damage);
                log.push(`⚡ ${member.name} (${member.element}) causou ${damage} de dano${reactionText}. Guardião: ${enemy.hp}/${enemy.maxHp} HP.`);
            }

            if (enemy.hp <= 0) break;
            const alive = party.filter(member => member.hp > 0);
            if (!alive.length) break;
            const target = alive[Math.floor(validRandom(random) * alive.length)];
            const enemyDamage = clampDamage(enemy.atk - target.def * 0.4);
            target.hp = Math.max(0, target.hp - enemyDamage);
            log.push(`🛡️ O Guardião atingiu ${target.name}: -${enemyDamage} HP (${target.hp}/${target.maxHp}).`);
        }

        const won = enemy.hp <= 0;
        const rewards = {
            primogems: won ? 40 : 10,
            mora: won ? 1200 : 300,
            xp: won ? 100 : 25
        };
        snapshot.primogems += rewards.primogems;
        snapshot.mora += rewards.mora;
        if (won) snapshot.wins++;
        else snapshot.losses++;
        for (const member of party) {
            awardGenshinCharacterXp(snapshot, member.id, rewards.xp);
        }
        state.users[normalized] = snapshot;
        log.push(won
            ? `🏆 Vitória! +${rewards.primogems} Primogemas, +${rewards.mora} Mora e +${rewards.xp} XP para cada personagem da equipe.`
            : `💫 A equipe recuou. +${rewards.primogems} Primogemas, +${rewards.mora} Mora e +${rewards.xp} XP para cada personagem.`);

        return {
            ok: true,
            won,
            rounds,
            enemy: {
                name: enemy.name,
                element: enemy.element,
                hp: enemy.hp,
                maxHp: enemy.maxHp
            },
            log,
            rewards,
            team: party.map(member => ({
                id: member.id,
                name: member.name,
                hp: member.hp,
                maxHp: member.maxHp,
                level: snapshot.characters[member.id].level
            })),
            profile: structuredClone(snapshot),
            timestamp: now
        };
    }, { shouldPersist: result => result?.ok === true });
}
