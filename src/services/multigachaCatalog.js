const slug = value => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const rows = (names, high = new Set(), mid = new Set()) => names.map((name, i) => {
  const rarity = high.has(name) ? "Legendary" : mid.has(name) ? "Epic" : "Rare";
  return { id: slug(name), name, rarity, hp: 110 + (i % 9) * 5, atk: 18 + (i % 11) * 2, def: 10 + (i % 7) * 2, skill: "Técnica especial: " + name };
});

const zzzNames = [
  "Robin","Sunbringer","Severian Lowell","Phoenix Reffaella","Roxy Ifrita Pryce","Claret Flint","Sigrid de L'Azur","Remielle Dan","Norma Hollowell","Pyrois","Velina Airgid","Starlight - Billy Kid","Promeia","Cissia","Nangong Yu","Aria","Sunna","Ye Shunguang","Zhao","Banyue","Dialyn","Yidhari Murphy","Komano Manato","Lucia Elowen","Orphie Magnusson & Magus","Seed","Alice Thymefield","Ukinami Yuzuha","Ju Fufu","Pan Yinhu","Yixuan","Hugo Vlad","Vivian Banshee","Trigger","Pulchra Fellini","Soldier 0 - Anby","Evelyn Chevalier","Astra Yao","Asaba Harumasa","Hoshimi Miyabi","Lighter","Tsukishiro Yanagi","Burnice White","Caesar King","Jane Doe","Seth Lowell","Qingyi","Zhu Yuan","Alexandrina Sebastiane","Anby Demara","Anton Ivanov","Ben Bigger","Billy Kid","Corin Wickes","Ellen Joe","Grace Howard","Koleda Belobog","Luciana de Montefio","Nekomiya Mana","Nicole Demara","Piper Wheel","Soldier 11","Soukaku","Von Lycaon"
];
const zzzS = new Set(zzzNames.filter(n => !["Komano Manato","Pulchra Fellini","Seth Lowell","Anby Demara","Anton Ivanov","Ben Bigger","Billy Kid","Corin Wickes","Luciana de Montefio","Nicole Demara","Piper Wheel","Soukaku"].includes(n)));
const genshinFive = [
  "Albedo","Alhaitham","Aloy","Anemo Traveler","Arataki Itto","Arlecchino","Baizhu","Chasca","Childe","Chiori","Citlali","Clorinde","Columbina","Cyno","Dehya","Dendro Traveler","Diluc","Durin","Electro Traveler","Emilie","Escoffier","Eula","Flins","Furina","Ganyu","Geo Traveler","Hu Tao","Hydro Traveler","Ineffa","Jean","Kaedehara Kazuha","Kamisato Ayaka","Kamisato Ayato","Keqing","Kinich","Klee","Lauma","Linnea","Lohen","Lyney","Mavuika","Mizuki","Mona","Mualani","Nefer","Neuvillette","Nilou","Qiqi","Raiden Shogun","Sangonomiya Kokomi","Shenhe","Tartaglia","Tighnari","Varesa","Varka","Venti","Wanderer","Wriothesley","Xianyun","Xiao","Yae Miko","Yoimiya","Zhongli","Vesna","Vodyanitsa","Zibai","Mitya","Valeriy","Yelan","Yumemizuki Mizuki","Nahida","Navia","Sigewinne","Xilonen","Odette","Sandrone","Nicole","Skirk","Traveler","Wonderland Manekin","Tsaritsa","Danica"
];
const genshinFour = [
  "Aino","Aloy","Amber","Barbara","Beidou","Bennett","Candace","Charlotte","Chevreuse","Chongyun","Collei","Dahlia","Diona","Dori","Faruzan","Fischl","Freminet","Gaming","Gorou","Iansan","Ifa","Illuga","Jahoda","Kaeya","Kachina","Kaveh","Kirara","Kujou Sara","Kuki Shinobu","Lan Yan","Layla","Lisa","Lynette","Mika","Ningguang","Noelle","Ororon","Prune","Razor","Rosaria","Sayu","Sethos","Shikanoin Heizou","Sucrose","Thoma","Xiangling","Xingqiu","Xinyan","Yanfei","Yaoyao","Yun Jin","Alyosha","Valeriy"
];
const tofSSR = [
  "Agleia","Alyss","Anka","Annabella","Antoria","Aster","Asuka","Asurada","Bai Yuekui","Berry","Brevey","Carrot","Claudia","Claudia: Eye of the Storm","Cobalt-B","Cocoritter","Crow","Fei Se","Fenrir","Fiona","Frigg","Gnonno","Helene","Hipper","Huang","Huma","Icarus","Ji Yu","KING","Lan","Lechesis","Lin","Ling Han","Liu Huo","Lyncis","Mark","Meryl","Meryl: Ironheart","Ming Jing","Molinia","Nan Yin","Nanto","Nemesis","Nola","Plotti","Grey Fox","Rei Ayanami","Voidbreaker Nemesis","Roslyn","Rubilia","Ruby","Saki Fuwa","Samir","Shiro","Tian Lang","Tsubasa","Umi","Yan Miao","Yanuo","Yu Lan","Zero","Meryl: Heart of Iron","Nêmesis: Rompevazio","Gefion","Harly Painter","Harmopheus","Lana","Lyra","Mimi","Salidy","Skull","Veronika","Wrenna","Zoey"
];
const tofSR = ["Bai Ling","Echo","Ene","Hilda","Pepper"];
const zzz = rows(zzzNames, zzzS);
const genshin = rows([...new Set([...genshinFive, ...genshinFour])], new Set(genshinFive));
const tof = rows([...tofSSR, ...tofSR], new Set(tofSSR));
export const WORLDS = Object.freeze({
  zzz: { name: "Zenless Zone Zero", short: "ZZZ", currency: "Moedas", characters: zzz },
  genshin: { name: "Genshin Impact", short: "GI", currency: "Moedas", characters: genshin },
  tof: { name: "Tower of Fantasy", short: "ToF", currency: "Moedas", characters: tof }
});
export const RARITIES = Object.freeze([
  { name: "Common", label: "Comum", price: 100 },
  { name: "Rare", label: "Raro", price: 200 },
  { name: "Epic", label: "Épico", price: 350 },
  { name: "Legendary", label: "Lendário", price: 600 },
  { name: "Mythic", label: "Mítico", price: 900 }
]);
export function getWorld(id) { return WORLDS[String(id || "").toLowerCase()] || null; }
export function getCharacters(world) { return getWorld(world)?.characters || []; }
export function findCharacter(world, query) {
  if (typeof query !== "string" || !query.trim()) return null;
  const normalized = slug(query);
  return getCharacters(world).find(c => c.id === normalized || slug(c.name) === normalized) || null;
}
