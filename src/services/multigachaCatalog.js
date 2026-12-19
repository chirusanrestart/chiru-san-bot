const makeRoster = (rows, world) => rows.map(([name, rank], index) => {
  const slug = name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
  const rarity = rank === "S" ? (index % 7 === 0 ? "Mythic" : "Legendary")
    : rank === "A" ? (index % 4 === 0 ? "Epic" : "Rare")
    : rank === "SSR" ? (index % 6 === 0 ? "Mythic" : "Legendary")
    : (index % 3 === 0 ? "Rare" : "Common");
  const base = { Common:[95,15,8], Rare:[112,20,12], Epic:[135,27,17], Legendary:[165,37,24], Mythic:[195,45,30] }[rarity];
  return [stableIds[name] || slug, name, rarity, base[0]+(index%5)*3, base[1]+(index%4)*2, base[2]+(index%3)*2, "Técnica especial: "+name];
});
const zzzRows = [
["Anby Demara","A"],["Billy Kid","A"],["Nicole Demara","A"],["Nekomiya Mana","S"],["Soldier 11","S"],["Koleda Belobog","S"],["Grace Howard","S"],["Von Lycaon","S"],["Alexandrina Sebastiane","S"],["Ellen Joe","S"],["Zhu Yuan","S"],["Qingyi","S"],["Jane Doe","S"],["Seth Lowell","A"],["Burnice White","S"],["Caesar King","S"],["Tsukishiro Yanagi","S"],["Lighter","S"],["Hoshimi Miyabi","S"],["Asaba Harumasa","S"],["Astra Yao","S"],["Evelyn Chevalier","S"],["Hugo Vlad","S"],["Vivian Banshee","S"],["Trigger","S"],["Pulchra Fellini","A"],["Alice Thymefield","S"],["Ukinami Yuzuha","S"],["Yixuan","S"],["Ju Fufu","S"],["Pan Yinhu","A"],["Ye Shunguang","S"],["Zhao","S"],["Banyue","S"],["Dialyn","S"],["Yidhari","S"],["Komano Manato","A"],["Orphie & Magus","S"],["Seed","S"],["Aria","S"],["Sunna","S"],["Nangong Yu","S"],["Cissia","S"],["Promeia","S"],["Starlight - Billy","S"],["Pyrois","S"],["Velina","S"],["Norma","S"],["Remielle","S"],["Sigrid","S"],["Claret","S"],["Roxy Ifrita Pryce","S"],["Phoenix Reffaella","S"],["Severian Lowell","S"],["Sunbringer","S"],["Robin","S"],["Lucia","S"],["Lucy","A"],["Piper Wheel","A"],["Corin Wickes","A"],["Ben Bigger","A"],["Anton Ivanov","A"],["Soukaku","A"],["Soldier 0 - Anby","S"]
];
const genshinRows = [
["Aino","A"],["Albedo","S"],["Alhaitham","S"],["Aloy","S"],["Alyosha","A"],["Amber","A"],["Anastasya","S"],["Arataki Itto","S"],["Arlecchino","S"],["Baizhu","S"],["Barbara","A"],["Beidou","A"],["Bennett","A"],["Candace","A"],["Charlotte","A"],["Chasca","S"],["Chevreuse","A"],["Chiori","S"],["Chongyun","A"],["Citlali","S"],["Clorinde","S"],["Collei","A"],["Columbina","S"],["Cyno","S"],["Dahlia","A"],["Danica","S"],["Dehya","S"],["Diluc","S"],["Diona","A"],["Dori","A"],["Durin","S"],["Emilie","S"],["Escoffier","S"],["Faruzan","A"],["Fischl","A"],["Flins","S"],["Freminet","A"],["Furina","S"],["Gaming","A"],["Ganyu","S"],["Gorou","A"],["Hu Tao","S"],["Iansan","A"],["Ifa","A"],["Illuga","A"],["Ineffa","S"],["Jahoda","A"],["Jean","S"],["Kaedehara Kazuha","S"],["Kaeya","A"],["Kamisato Ayaka","S"],["Kamisato Ayato","S"],["Kaveh","A"],["Kachina","A"],["Keqing","S"],["Kinich","S"],["Kirara","A"],["Klee","S"],["Kujou Sara","A"],["Kuki Shinobu","A"],["Layla","A"],["Lan Yan","A"],["Lauma","S"],["Lisa","A"],["Lohen","S"],["Lyney","S"],["Lynette","A"],["Mavuika","S"],["Mika","A"],["Mona","S"],["Mualani","S"],["Mitya","S"],["Nahida","S"],["Navia","S"],["Nefer","S"],["Neuvillette","S"],["Nilou","S"],["Nicole","S"],["Ningguang","A"],["Noelle","A"],["Odette","S"],["Ororon","A"],["Prune","A"],["Qiqi","S"],["Raiden Shogun","S"],["Razor","A"],["Rosaria","A"],["Sandrone","S"],["Sangonomiya Kokomi","S"],["Sayu","A"],["Sethos","A"],["Shenhe","S"],["Shikanoin Heizou","A"],["Sigewinne","S"],["Skirk","S"],["Sucrose","A"],["Tartaglia","S"],["Thoma","A"],["Tighnari","S"],["Varesa","S"],["Valeriy","A"],["Varka","S"],["Venti","S"],["Vesna","S"],["Vodyanitsa","S"],["Wanderer","S"],["Wriothesley","S"],["Xiangling","A"],["Xianyun","S"],["Xiao","S"],["Xilonen","S"],["Xingqiu","A"],["Xinyan","A"],["Yae Miko","S"],["Yanfei","A"],["Yaoyao","A"],["Yelan","S"],["Yoimiya","S"],["Yumemizuki Mizuki","S"],["Yun Jin","A"],["Zhongli","S"],["Zibai","S"],["Beidou","A"],["Collei","A"],["Gorou","A"],["Kujou Sara","A"],["Mona","S"],["Thoma","A"],["Traveler (Anemo)","S"],["Traveler (Geo)","S"],["Traveler (Electro)","S"],["Traveler (Dendro)","S"],["Traveler (Hydro)","S"],["Traveler (Pyro)","S"],["Traveler (Cryo)","S"]
];
const tofRows = [
["Bai Ling","SR"],["Echo","SR"],["Ene","SR"],["Hilda","SR"],["Pepper","SR"],["Claudia","SSR"],["Cobalt-B","SSR"],["Coco Ritter","SSR"],["Crow","SSR"],["Frigg","SSR"],["Huma","SSR"],["KING","SSR"],["Meryl","SSR"],["Nemesis","SSR"],["Samir","SSR"],["Shiro","SSR"],["Tsubasa","SSR"],["Zero","SSR"],["Ruby","SSR"],["Saki Fuwa","SSR"],["Lin","SSR"],["Fenrir","SSR"],["Umi","SSR"],["Alyss","SSR"],["Annabella","SSR"],["Tian Lang","SSR"],["Lyra","SSR"],["Marc","SSR"],["Baiyuekui","SSR"]
];
const stableIds = { "Anby Demara":"anby", "Billy Kid":"billy", "Nicole Demara":"nicole", "Corin Wickes":"corin", "Ben Bigger":"ben", "Anton Ivanov":"anton", "Koleda Belobog":"koleda", "Grace Howard":"grace", "Von Lycaon":"lycaon", "Alexandrina Sebastiane":"rina", "Ellen Joe":"ellen", "Soldier 11":"soldier11", "Zhu Yuan":"zhuyuan", "Hoshimi Miyabi":"miyabi", "Amber":"amber", "Kaeya":"kaeya", "Lisa":"lisa", "Barbara":"barbara", "Xiangling":"xiangling", "Noelle":"noelle", "Razor":"razor", "Xingqiu":"xingqiu", "Sucrose":"sucrose", "Bennett":"bennett", "Diluc":"diluc", "Keqing":"keqing", "Zhongli":"zhongli", "Raiden Shogun":"raiden", "Nahida":"nahida", "Furina":"furina", "Bai Ling":"bai ling", "Coco Ritter":"cocoritter" };
export const WORLDS = Object.freeze({
  zzz: { name:"Zenless Zone Zero", short:"ZZZ", currency:"Policromos", characters:makeRoster(zzzRows,"zzz") },
  genshin: { name:"Genshin Impact", short:"GI", currency:"Primogemas", characters:makeRoster(genshinRows,"genshin") },
  tof: { name:"Tower of Fantasy", short:"ToF", currency:"Núcleos de Ouro", characters:makeRoster(tofRows,"tof") }
});
export const RARITIES = Object.freeze([
  { name:"Common", weight:55, label:"Comum", shards:5 },
  { name:"Rare", weight:25, label:"Raro", shards:10 },
  { name:"Epic", weight:13, label:"Épico", shards:20 },
  { name:"Legendary", weight:6, label:"Lendário", shards:50 },
  { name:"Mythic", weight:1, label:"Mítico", shards:100 }
]);
export function getWorld(id) { return WORLDS[String(id || "").toLowerCase()] || null; }
export function getCharacters(world) {
  const w = getWorld(world);
  return w ? w.characters.map(([id,name,rarity,hp,atk,def,skill]) => ({ id,name,rarity,hp,atk,def,skill,world })) : [];
}
export function findCharacter(world, query) {
  if (typeof query !== "string" || !query.trim()) return null;
  const n = query.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
  return getCharacters(world).find(c => [c.id,c.name].some(v => v.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase() === n)) || null;
}
