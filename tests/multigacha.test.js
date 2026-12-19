import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"chiru-multigacha-"));
process.env.MULTIGACHA_DATA_FILE=path.join(tmp,"multi.json");
const catalog=await import("../src/services/multigachaCatalog.js");
const service=await import("../src/services/multigachaService.js");
test("three game catalogs are independent and have playable characters",()=>{
 assert.equal(catalog.getCharacters("zzz").length,64);assert.equal(catalog.getCharacters("genshin").length,130);assert.equal(catalog.getCharacters("tof").length,29);\n for(const id of ["zzz","genshin","tof"]){for(const rarity of ["Common","Rare","Epic","Legendary","Mythic"])assert.ok(catalog.getCharacters(id).some(c=>c.rarity===rarity),id+" sem "+rarity);}\n for(const id of ["zzz","genshin","tof"]){assert.ok(catalog.getWorld(id));const ids=catalog.getCharacters(id).map(c=>c.id);assert.equal(new Set(ids).size,ids.length,"IDs duplicados em "+id);}
 assert.notEqual(catalog.getCharacters("zzz")[0].id,catalog.getCharacters("genshin")[0].id);
});
test("each world has an independent wallet and collection",async()=>{
 const user="5555:4@s.whatsapp.net";
 assert.equal((await service.getProfile("zzz",user)).profile.coins,300);
 assert.equal((await service.getProfile("genshin",user)).profile.coins,300);
 const a=await service.unlockCharacter("zzz",user,1,{random:()=>0});
 assert.equal(a.ok,true);
 assert.equal((await service.getProfile("zzz",user)).profile.coins,200);
 assert.equal((await service.getProfile("genshin",user)).profile.coins,300);
 assert.equal((await service.collection("zzz",user)).length,1);
 assert.equal((await service.collection("genshin",user)).length,0);
});
test("daily reward, guaranteed unlock, equipment and training work",async()=>{
 const user="6666@s.whatsapp.net";
 await service.unlockCharacter("tof",user,"Bai Ling");
 const dup=await service.summon("tof",user,1,{random:()=>0});
 assert.equal(dup.pulls[0].duplicate,true);
 assert.equal(dup.profile.shards,5);
 assert.equal((await service.equip("tof",user,"Bai Ling")).ok,true);
 const d=await service.daily("tof",user,1000);
 assert.equal(d.reward,250);assert.equal(d.shards,10);
 const tr=await service.train("tof",user,"Bai Ling");
 assert.equal(tr.ok,true);
 assert.equal(tr.character.level,2);
});
test("battle requires equipped agents and follows turn order",async()=>{
 const a="7777@s.whatsapp.net",b="8888@s.whatsapp.net",group="123@g.us";
 for(const u of [a,b]){await service.unlockCharacter("genshin",u,"Aino");await service.equip("genshin",u,"Aino");}
 assert.equal((await service.createChallenge("genshin",group,a,b)).ok,true);
 const started=await service.respondChallenge("genshin",group,b,true);
 assert.equal(started.ok,true);
 assert.equal((await service.battleAction("genshin",group,b,"atacar")).reason,"turn");
 const hit=await service.battleAction("genshin",group,a,"atacar");
 assert.equal(hit.ok,true);
 assert.equal(hit.battle.turn,b);
});
test("commands are auto-discoverable and distinct",async()=>{
 const cmds=await Promise.all(["zzz","genshin","tof"].map(x=>import("../src/commands/member/"+x+".js")));
 assert.deepEqual(cmds.map(x=>x.default.name),["zzz","genshin","tof"]);
});
test.after(async()=>{await service.flush();await fs.rm(tmp,{recursive:true,force:true});});
