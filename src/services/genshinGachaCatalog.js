const roster = String.raw`
Danica|5★|Electro
Anastasya|5★|Cryo
Mitya|5★|Electro
Valeriy|4★|Electro
Vesna|5★|Anemo
Vodyanitsa|5★|Hydro
Alyosha|4★|Electro
Odette|5★|Cryo
Traveler (Cryo)|5★|Cryo
Sandrone|5★|Cryo
Lohen|5★|Cryo
Nicole|5★|Pyro
Prune|4★|Anemo
Linnea|5★|Geo
Varka|5★|Anemo
Zibai|5★|Geo
Columbina|5★|Hydro
Illuga|4★|Geo
Durin|5★|Pyro
Jahoda|4★|Anemo
Nefer|5★|Dendro
Flins|5★|Electro
Lauma|5★|Dendro
Aino|4★|Hydro
Ineffa|5★|Electro
Dahlia|4★|Hydro
Skirk|5★|Cryo
Escoffier|5★|Cryo
Ifa|4★|Anemo
Iansan|4★|Electro
Varesa|5★|Electro
Yumemizuki Mizuki|5★|Anemo
Lan Yan|4★|Anemo
Citlali|5★|Cryo
Mavuika|5★|Pyro
Chasca|5★|Anemo
Ororon|4★|Electro
Xilonen|5★|Geo
Kinich|5★|Dendro
Kachina|4★|Geo
Mualani|5★|Hydro
Traveler (Pyro)|5★|Pyro
Emilie|5★|Dendro
Sigewinne|5★|Hydro
Clorinde|5★|Electro
Sethos|4★|Electro
Arlecchino|5★|Pyro
Chiori|5★|Geo
Gaming|4★|Pyro
Xianyun|5★|Anemo
Chevreuse|4★|Pyro
Navia|5★|Geo
Charlotte|4★|Cryo
Furina|5★|Hydro
Wriothesley|5★|Cryo
Neuvillette|5★|Hydro
Freminet|4★|Cryo
Lynette|4★|Anemo
Lyney|5★|Pyro
Traveler (Hydro)|5★|Hydro
Kirara|4★|Dendro
Baizhu|5★|Dendro
Kaveh|4★|Dendro
Mika|4★|Cryo
Dehya|5★|Pyro
Alhaitham|5★|Dendro
Yaoyao|4★|Dendro
Faruzan|4★|Anemo
Wanderer|5★|Anemo
Layla|4★|Cryo
Nahida|5★|Dendro
Nilou|5★|Hydro
Candace|4★|Hydro
Cyno|5★|Electro
Dori|4★|Electro
Collei|4★|Dendro
Tighnari|5★|Dendro
Traveler (Dendro)|5★|Dendro
Shikanoin Heizou|4★|Anemo
Kuki Shinobu|4★|Electro
Yelan|5★|Hydro
Kamisato Ayato|5★|Hydro
Yae Miko|5★|Electro
Shenhe|5★|Cryo
Yun Jin|4★|Geo
Arataki Itto|5★|Geo
Gorou|4★|Geo
Thoma|4★|Pyro
Sangonomiya Kokomi|5★|Hydro
Kujou Sara|4★|Electro
Raiden Shogun|5★|Electro
Aloy|5★|Cryo
Sayu|4★|Anemo
Yoimiya|5★|Pyro
Kamisato Ayaka|5★|Cryo
Traveler (Electro)|5★|Electro
Kaedehara Kazuha|5★|Anemo
Eula|5★|Cryo
Yanfei|4★|Pyro
Rosaria|4★|Cryo
Hu Tao|5★|Pyro
Xiao|5★|Anemo
Ganyu|5★|Cryo
Albedo|5★|Geo
Xinyan|4★|Pyro
Zhongli|5★|Geo
Diona|4★|Cryo
Tartaglia|5★|Hydro
Klee|5★|Pyro
Amber|4★|Pyro
Barbara|4★|Hydro
Beidou|4★|Electro
Bennett|4★|Pyro
Chongyun|4★|Cryo
Diluc|5★|Pyro
Fischl|4★|Electro
Jean|5★|Anemo
Kaeya|4★|Cryo
Keqing|5★|Electro
Lisa|4★|Electro
Mona|5★|Hydro
Ningguang|4★|Geo
Noelle|4★|Geo
Qiqi|5★|Cryo
Razor|4★|Electro
Sucrose|4★|Anemo
Traveler (Anemo)|5★|Anemo
Traveler (Geo)|5★|Geo
Venti|5★|Anemo
Xiangling|4★|Pyro
Xingqiu|4★|Hydro
`.trim().split("\n").map(line => line.split("|"));

export const GENSHIN_ELEMENTS = Object.freeze([
    "Anemo", "Cryo", "Dendro", "Electro", "Geo", "Hydro", "Pyro"
]);

const skillNames = Object.freeze({
    Anemo: "Turbilhão dos Ventos",
    Cryo: "Lança Glacial",
    Dendro: "Ressonância Verdejante",
    Electro: "Descarga Elemental",
    Geo: "Impacto Geo",
    Hydro: "Maré Ascendente",
    Pyro: "Chama Ardente"
});

function slugify(value) {
    return value.normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/traveler \(([^)]+)\)/g, "traveler-$1")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
}

const characters = roster.map(([name, rarity, element]) => {
    const fiveStar = rarity === "5★";
    return Object.freeze({
        id: slugify(name),
        name,
        rarity,
        element,
        hp: fiveStar ? 1100 : 950,
        atk: fiveStar ? 90 : 75,
        def: fiveStar ? 65 : 50,
        skill: skillNames[element],
        skillDescription: `Técnica elemental de ${element}.`
    });
});

export const GENSHIN_CHARACTERS = Object.freeze(characters);

export function getGenshinCatalog() {
    return GENSHIN_CHARACTERS.map(character => ({ ...character }));
}

function normalizeQuery(value) {
    return value.normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}

export function findGenshinCharacter(query) {
    if (typeof query !== "string" || !query.trim()) return null;
    const normalized = normalizeQuery(query);
    const match = GENSHIN_CHARACTERS.find(character =>
        character.id === normalized || normalizeQuery(character.name) === normalized
    );
    return match ? { ...match } : null;
}
