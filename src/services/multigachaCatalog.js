export const WORLDS = Object.freeze({
  zzz: { name: "Zenless Zone Zero", short: "ZZZ", currency: "Policromos", characters: [
    ["anby","Anby Demara","Common",105,18,12,"Trovão Relâmpago"],["billy","Billy Kid","Common",100,21,9,"Rajada Estilosa"],["nicole","Nicole Demara","Common",110,16,15,"Bolsa Gravitacional"],["corin","Corin Wickes","Rare",125,24,13,"Cortadora Frenética"],["ben","Ben Bigger","Rare",155,17,25,"Muralha de Aço"],["anton","Anton Ivanov","Rare",130,26,12,"Broca Elétrica"],["koleda","Koleda Belobog","Epic",155,30,20,"Impacto Explosivo"],["grace","Grace Howard","Epic",135,34,15,"Sobrecarga"],["lycaon","Von Lycaon","Epic",150,31,22,"Chute Congelante"],["rina","Alexandrina Sebastiane","Epic",140,32,19,"Marionetes Etéreas"],["ellen","Ellen Joe","Legendary",175,43,25,"Tesoura Glacial"],["soldier11","Soldier 11","Legendary",180,42,26,"Fogo Supressor"],["zhuyuan","Zhu Yuan","Legendary",165,46,22,"Disparo Éter"],["miyabi","Hoshimi Miyabi","Mythic",195,54,29,"Lâmina da Geada"]],
  },
  genshin: { name: "Genshin Impact", short: "GI", currency: "Primogemas", characters: [
    ["amber","Amber","Common",100,18,10,"Chuva de Flechas"],["kaeya","Kaeya","Common",110,19,11,"Valsa Gelada"],["lisa","Lisa","Common",100,21,9,"Rosa Elétrica"],["barbara","Barbara","Rare",135,15,22,"Milagre Brilhante"],["xiangling","Xiangling","Rare",125,25,14,"Pyronado"],["noelle","Noelle","Rare",150,19,24,"Grande Varredura"],["razor","Razor","Epic",145,32,17,"Dente Relâmpago"],["xingqiu","Xingqiu","Epic",140,30,20,"Espadas da Chuva"],["sucrose","Sucrose","Epic",130,33,17,"Criação Proibida"],["bennett","Bennett","Epic",145,29,21,"Viagem Fantástica"],["diluc","Diluc","Legendary",175,43,25,"Alvorecer"],["keqing","Keqing","Legendary",165,46,22,"Espada Estelar"],["zhongli","Zhongli","Legendary",205,34,38,"Planeta Befall"],["raiden","Raiden Shogun","Legendary",175,48,27,"Arte Secreta: Musou Shinsetsu"],["nahida","Nahida","Mythic",185,53,31,"Esquemas da Ilusão"],["furina","Furina","Mythic",180,51,32,"Deixe que o Povo se Regozije"]],
  },
  tof: { name: "Tower of Fantasy", short: "ToF", currency: "Núcleos de Ouro", characters: [
    ["echo","Echo","Common",105,19,10,"Lança Trovejante"],["ene","Ene","Common",120,17,14,"Martelo Furioso"],["pepper","Pepper","Common",110,16,16,"Suporte Médico"],["bai ling","Bai Ling","Rare",125,25,13,"Chuva de Flechas"],["hilda","Hilda","Rare",130,24,14,"Metralhadora"],["shiro","Shiro","Epic",145,32,18,"Canhão de Conchas"],["king","King","Epic",150,34,18,"Foice Flamejante"],["zero","Zero","Epic",140,29,22,"Cubo Negador"],["cocoritter","Cocoritter","Epic",155,26,24,"Bênção da Neve"],["crow","Crow","Epic",135,37,15,"Lâminas Giratórias"],["nemesis","Nemesis","Legendary",175,44,25,"Raios da Redenção"],["samir","Samir","Legendary",165,48,21,"Dupla EM"],["frigg","Frigg","Legendary",180,45,27,"Domínio da Geada"],["ruby","Ruby","Legendary",170,47,23,"Chama Explosiva"],["fenrir","Fenrir","Mythic",190,54,29,"Grito do Lobo"]],
  }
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
