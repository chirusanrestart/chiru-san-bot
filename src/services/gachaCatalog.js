export const GACHA_RARITIES = Object.freeze([
    { name: "Common", weight: 55, shards: 5, label: "Comum" },
    { name: "Rare", weight: 25, shards: 10, label: "Raro" },
    { name: "Epic", weight: 13, shards: 20, label: "Épico" },
    { name: "Legendary", weight: 6, shards: 50, label: "Lendário" },
    { name: "Mythic", weight: 1, shards: 100, label: "Mítico" }
]);

const characters = [
    { id: "froggit", name: "Froggit", rarity: "Common", hp: 95, atk: 12, def: 8, skill: "Croac Crescente", skillDescription: "Um golpe certeiro que supera parte da defesa." },
    { id: "whimsun", name: "Whimsun", rarity: "Common", hp: 88, atk: 13, def: 7, skill: "Brisa Gentil", skillDescription: "Um ataque leve com força concentrada." },
    { id: "loox", name: "Loox", rarity: "Common", hp: 100, atk: 11, def: 10, skill: "Olhar Firme", skillDescription: "Um impacto direto e preciso." },
    { id: "snowdrake", name: "Snowdrake", rarity: "Common", hp: 92, atk: 13, def: 8, skill: "Floco Cortante", skillDescription: "Uma rajada gelada de curta distância." },
    { id: "moldsmal", name: "Moldsmal", rarity: "Common", hp: 105, atk: 10, def: 11, skill: "Gelatina Sísmica", skillDescription: "Um salto pesado que pressiona a guarda." },
    { id: "napstablook", name: "Napstablook", rarity: "Rare", hp: 118, atk: 17, def: 12, skill: "Eco Sombrio", skillDescription: "Uma onda espectral concentrada." },
    { id: "temmie", name: "Temmie", rarity: "Rare", hp: 112, atk: 18, def: 11, skill: "Tem Ataque", skillDescription: "Uma investida imprevisível." },
    { id: "monster-kid", name: "Monster Kid", rarity: "Rare", hp: 125, atk: 16, def: 14, skill: "Coragem de Monstro", skillDescription: "Um golpe firme que abre espaço." },
    { id: "mad-dummy", name: "Mad Dummy", rarity: "Rare", hp: 115, atk: 19, def: 10, skill: "Rajada de Bonecos", skillDescription: "Uma sequência rápida de impactos." },
    { id: "undyne", name: "Undyne", rarity: "Epic", hp: 155, atk: 25, def: 19, skill: "Lança Determinada", skillDescription: "Um ataque focado que atravessa a defesa." },
    { id: "alphys", name: "Alphys", rarity: "Epic", hp: 145, atk: 23, def: 22, skill: "Pulso Tecnológico", skillDescription: "Uma descarga calculada de energia." },
    { id: "mettaton", name: "Mettaton", rarity: "Epic", hp: 150, atk: 27, def: 17, skill: "Show de Luzes", skillDescription: "Um golpe de alto impacto." },
    { id: "muffet", name: "Muffet", rarity: "Epic", hp: 148, atk: 24, def: 21, skill: "Teia Real", skillDescription: "Um ataque preciso e difícil de evitar." },
    { id: "sans", name: "Sans", rarity: "Legendary", hp: 175, atk: 34, def: 25, skill: "Julgamento Azul", skillDescription: "Uma técnica especial de energia concentrada." },
    { id: "papyrus", name: "Papyrus", rarity: "Legendary", hp: 190, atk: 32, def: 29, skill: "Formação Óssea", skillDescription: "Uma sequência de ataques com grande alcance." },
    { id: "toriel", name: "Toriel", rarity: "Legendary", hp: 205, atk: 30, def: 33, skill: "Chama Protetora", skillDescription: "Uma chama intensa que rompe a guarda." },
    { id: "asgore", name: "Asgore", rarity: "Legendary", hp: 215, atk: 36, def: 30, skill: "Tridente Real", skillDescription: "Um golpe pesado e preciso." },
    { id: "frisk", name: "Frisk", rarity: "Mythic", hp: 245, atk: 41, def: 38, skill: "Determinação", skillDescription: "Uma técnica poderosa impulsionada pela determinação." },
    { id: "chara", name: "Chara", rarity: "Mythic", hp: 235, atk: 45, def: 34, skill: "Corte Final", skillDescription: "Um golpe raro de força extraordinária." },
    { id: "asriel", name: "Asriel", rarity: "Mythic", hp: 255, atk: 43, def: 39, skill: "Chuva de Meteoro", skillDescription: "Uma chuva de meteoros que causa dano crítico." },

    // Elenco de Deltarune integrado ao catálogo clássico do Undertale Gacha.
    { id: "lancer", name: "Lancer", rarity: "Common", hp: 102, atk: 14, def: 9, skill: "Ataque de Cartas", skillDescription: "Uma investida atrapalhada, mas surpreendentemente eficaz." },
    { id: "berdly", name: "Berdly", rarity: "Rare", hp: 128, atk: 19, def: 13, skill: "Golpe do Gênio", skillDescription: "Um ataque calculado com precisão." },
    { id: "kris", name: "Kris", rarity: "Epic", hp: 158, atk: 26, def: 20, skill: "Corte Determinado", skillDescription: "Um golpe firme guiado pela determinação." },
    { id: "susie", name: "Susie", rarity: "Epic", hp: 170, atk: 29, def: 17, skill: "Rude Buster", skillDescription: "Um ataque físico de grande impacto." },
    { id: "ralsei", name: "Ralsei", rarity: "Epic", hp: 160, atk: 22, def: 25, skill: "Magia de Cura", skillDescription: "Uma magia que combina energia e proteção." },
    { id: "noelle", name: "Noelle", rarity: "Epic", hp: 150, atk: 27, def: 19, skill: "Magia de Gelo", skillDescription: "Uma rajada congelante concentrada." },
    { id: "king", name: "King", rarity: "Legendary", hp: 215, atk: 37, def: 31, skill: "Golpe do Rei", skillDescription: "Um ataque poderoso com a força do rei." },
    { id: "queen", name: "Queen", rarity: "Legendary", hp: 205, atk: 35, def: 34, skill: "Laser da Rainha", skillDescription: "Um disparo tecnológico de alta potência." },
    { id: "jevil", name: "Jevil", rarity: "Mythic", hp: 240, atk: 44, def: 35, skill: "Ataque Caótico", skillDescription: "Uma sequência imprevisível de golpes." },
    { id: "spamton-neo", name: "Spamton NEO", rarity: "Mythic", hp: 250, atk: 46, def: 36, skill: "Fio Gigante", skillDescription: "Um ataque devastador com força máxima." }
];

export const GACHA_CHARACTERS = Object.freeze(characters.map(character => Object.freeze(character)));

export function getGachaCatalog() {
    return GACHA_CHARACTERS.map(character => ({ ...character }));
}

export function findGachaCharacter(query) {
    if (typeof query !== "string" || !query.trim()) return null;
    const normalized = query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
    const character = GACHA_CHARACTERS.find(item =>
        item.id === normalized ||
        item.name.toLowerCase() === normalized ||
        item.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === normalized
    );
    return character ? { ...character } : null;
}

export function rollGachaRarity(random = Math.random) {
    const roll = Number(random());
    if (!Number.isFinite(roll) || roll < 0 || roll >= 1) {
        throw new RangeError("A função aleatória deve retornar um número entre 0 e 1, sem incluir 1.");
    }
    let cumulative = 0;
    for (const rarity of GACHA_RARITIES) {
        cumulative += rarity.weight / 100;
        if (roll < cumulative) return rarity.name;
    }
    return "Mythic";
}

export function getGachaRarity(rarityName) {
    const rarity = GACHA_RARITIES.find(item => item.name === rarityName);
    return rarity ? { ...rarity } : null;
}