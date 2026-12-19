import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getWorld, getCharacters, findCharacter, RARITIES } from "./multigachaCatalog.js";
const file = path.resolve(process.env.MULTIGACHA_DATA_FILE?.trim() || "data/multigacha.json");
const DAY = 86400000, MAX_LEVEL = 50;
let state, loading, queue = Promise.resolve(), saveQueue = Promise.resolve(), revision = 0, savedRevision = 0, timer;
const empty = () => ({ version:1, users:{}, battles:{} });
function valid(raw) { return raw && typeof raw === "object" && !Array.isArray(raw) ? { version:1, users:raw.users && typeof raw.users === "object" ? raw.users : {}, battles:raw.battles && typeof raw.battles === "object" ? raw.battles : {} } : empty(); }
async function load() {
  if (state) return;
  if (!loading) loading = fs.readFile(file,"utf8").then(v => { state=valid(JSON.parse(v)); }).catch(e => {
    if (e.code === "ENOENT" || ["EACCES","EPERM","EROFS"].includes(e.code)) { state=empty(); return; }
    loading=null; throw e;
  });
  await loading;
}
function flushSoon() {
  clearTimeout(timer);
  timer=setTimeout(() => flush().catch(e => console.error("[MultiGacha] save:",e?.message||e)),700);
  timer.unref?.();
}
async function persist(snapshot, rev) {
  const op=saveQueue.then(async()=>{
    if (rev<=savedRevision) return;
    const tmp=file+"."+process.pid+"."+randomUUID()+".tmp";
    try { await fs.mkdir(path.dirname(file),{recursive:true}); await fs.writeFile(tmp,JSON.stringify(snapshot)+"\n"); await fs.rename(tmp,file); savedRevision=rev; }
    catch(e) { await fs.unlink(tmp).catch(()=>{}); if (["EACCES","EPERM","EROFS","ENOSPC"].includes(e.code)) return; throw e; }
  });
  saveQueue=op.catch(()=>{}); return op;
}
async function mutate(fn) {
  const op=queue.then(async()=>{ await load(); const result=fn(state); if (result?.changed !== false) { revision++; flushSoon(); } return structuredClone(result); });
  queue=op.catch(()=>{}); return op;
}
export async function flush() { clearTimeout(timer); await queue; await load(); if(revision>savedRevision) await persist(structuredClone(state),revision); else await saveQueue; }
function normalize(jid) {
  if(typeof jid!=="string") return "";
  const m=/^(\d+(?::\d+)?|[A-Za-z0-9._-]+)@(s\.whatsapp\.net|lid)$/.exec(jid.trim());
  return m ? m[1].split(":")[0]+"@"+m[2] : "";
}
function profileFor(s, world, user) {
  s.users[world] ||= {};
  return s.users[world][user] ||= { coins:300, shards:0, pulls:0, wins:0, losses:0, dailyAt:null, characters:{}, equipped:null };
}
function stats(c,o) { const lv=Math.max(1,Math.min(MAX_LEVEL,Math.floor(o.level||1))), b=lv-1; return {...c,count:o.count||1,level:lv,xp:o.xp||0,hp:c.hp+3*b,atk:c.atk+2*b,def:c.def+b}; }
function roll(random) {
  const n=Number(random()); if(!Number.isFinite(n)||n<0||n>=1) throw new RangeError("random deve retornar valor entre 0 e 1");
  let sum=0; for(const r of RARITIES){sum+=r.weight/100;if(n<sum)return r.name;} return "Mythic";
}
function pick(world, rarity, random) {
  const pool=getCharacters(world).filter(c=>c.rarity===rarity);
  if(!pool.length) throw new Error("Catálogo sem personagem para raridade "+rarity);
  const n=Number(random()); if(!Number.isFinite(n)||n<0||n>=1) throw new RangeError("random inválido");
  return pool[Math.floor(n*pool.length)];
}
export async function getProfile(world,user) {
  if(!getWorld(world)) throw new Error("Jogo inválido");
  const u=normalize(user); if(!u) throw new Error("Jogador inválido");
  return mutate(s=>({profile:structuredClone(profileFor(s,world,u))}));
}
export async function summon(world,user,count=1,opts={}) {
  const u=normalize(user); if(!getWorld(world)||!u||![1,10].includes(count)) return {ok:false,reason:"invalid"};
  const random=typeof opts.random==="function"?opts.random:Math.random, cost=count===10?900:100;
  const pulls=Array.from({length:count},()=>pick(world,roll(random),random));
  return mutate(s=>{const p=profileFor(s,world,u);if(p.coins<cost)return {ok:false,reason:"coins",profile:p,changed:false};
    const results=pulls.map(c=>{const old=p.characters[c.id];if(old){old.count++;const shards=RARITIES.find(r=>r.name===c.rarity).shards;p.shards+=shards;return {...c,duplicate:true,shards};}p.characters[c.id]={count:1,level:1,xp:0};return {...c,duplicate:false,shards:0};});
    p.coins-=cost;p.pulls+=count;return {ok:true,pulls:results,spent:cost,profile:p};});
}
export async function daily(world,user,now=Date.now()) {
 const u=normalize(user);if(!getWorld(world)||!u)return {ok:false,reason:"invalid"};
 return mutate(s=>{const p=profileFor(s,world,u);if(p.dailyAt!==null&&now-p.dailyAt<DAY)return {ok:false,reason:"cooldown",resetAt:p.dailyAt+DAY,changed:false};p.dailyAt=now;p.coins+=250;return {ok:true,reward:250,profile:p};});
}
export async function collection(world,user) {
 const u=normalize(user);if(!getWorld(world)||!u)return [];
 await load();await queue;const p=state.users[world]?.[u];if(!p)return [];
 return Object.entries(p.characters).map(([id,o])=>{const c=findCharacter(world,id);return c?stats(c,o):null;}).filter(Boolean).sort((a,b)=>RARITIES.findIndex(r=>r.name===b.rarity)-RARITIES.findIndex(r=>r.name===a.rarity));
}
export async function character(world,user,query) {
 const u=normalize(user),c=findCharacter(world,query);if(!u||!c)return null;
 await load();await queue;const o=state.users[world]?.[u]?.characters?.[c.id];return o?stats(c,o):{...c,owned:false};
}
export async function equip(world,user,query) {
 const u=normalize(user),c=findCharacter(world,query);if(!u||!c)return {ok:false,reason:"unknown"};
 return mutate(s=>{const p=profileFor(s,world,u),o=p.characters[c.id];if(!o)return {ok:false,reason:"not_owned",changed:false};p.equipped=c.id;return {ok:true,character:stats(c,o)};});
}
export async function train(world,user,query) {
 const u=normalize(user);if(!u||!getWorld(world))return {ok:false,reason:"invalid"};
 return mutate(s=>{const p=profileFor(s,world,u),c=findCharacter(world,query||p.equipped),o=c&&p.characters[c.id];if(!o)return {ok:false,reason:"not_owned",changed:false};if(o.level>=MAX_LEVEL)return {ok:false,reason:"max",changed:false};if(p.coins<50||p.shards<10)return {ok:false,reason:"resources",changed:false};p.coins-=50;p.shards-=10;o.xp+=100;while(o.xp>=100&&o.level<MAX_LEVEL){o.xp-=100;o.level++;}return {ok:true,character:stats(c,o),profile:p};});
}
export async function inventory(world,user) { const p=await getProfile(world,user);return p.profile; }
export async function createChallenge(world,group,from,to) {
 const a=normalize(from),b=normalize(to);if(!getWorld(world)||!group||!a||!b||a===b)return {ok:false,reason:"invalid"};
 return mutate(s=>{const key=world+":"+group;if(s.battles[key])return {ok:false,reason:"exists",changed:false};const pa=profileFor(s,world,a),ca=pa.equipped&&findCharacter(world,pa.equipped);if(!ca)return {ok:false,reason:"equip",changed:false};s.battles[key]={world,group,from:a,to:b,fromChar:ca.id,status:"pending",created:Date.now(),updatedAt:Date.now()};return {ok:true};});
}
export async function respondChallenge(world,group,user,accept) {
 const u=normalize(user),key=world+":"+group;if(!u)return {ok:false,reason:"invalid"};
 return mutate(s=>{const b=s.battles[key];if(!b||b.status!=="pending")return {ok:false,reason:"none",changed:false};if(b.to!==u)return {ok:false,reason:"target",changed:false};if(Date.now()-b.created>300000){delete s.battles[key];return {ok:false,reason:"expired"};}if(!accept){delete s.battles[key];return {ok:true,rejected:true};}
 const p=profileFor(s,world,u),c=p.equipped&&findCharacter(world,p.equipped);if(!c)return {ok:false,reason:"equip",changed:false};
 const a=profileFor(s,world,b.from),ac=findCharacter(world,b.fromChar);b.status="active";b.toChar=c.id;b.hpA=stats(ac,a.characters[ac.id]).hp;b.hpB=stats(c,p.characters[c.id]).hp;b.maxA=b.hpA;b.maxB=b.hpB;b.turn=b.from;b.skillA=false;b.skillB=false;return {ok:true,battle:b};});
}
export async function battleAction(world,group,user,action) {
 const u=normalize(user),key=world+":"+group;if(!u)return {ok:false,reason:"invalid"};
 return mutate(s=>{const b=s.battles[key];if(!b||b.status!=="active")return {ok:false,reason:"none",changed:false};if(u!==b.from&&u!==b.to)return {ok:false,reason:"player",changed:false};if(b.turn!==u)return {ok:false,reason:"turn",changed:false};
 const isA=u===b.from,own=profileFor(s,world,u),other=profileFor(s,world,isA?b.to:b.from),cid=isA?b.fromChar:b.toChar,oid=isA?b.toChar:b.fromChar;
 const c=findCharacter(world,cid),oc=findCharacter(world,oid),cs=stats(c,own.characters[cid]),os=stats(oc,other.characters[oid]);
 if(action==="fugir"){const winner=isA?b.to:b.from;delete s.battles[key];profileFor(s,world,winner).wins++;own.losses++;profileFor(s,world,winner).coins+=100;own.coins+=25;return {ok:true,finished:true,winner};}
 if(!["atacar","habilidade","defender"].includes(action))return {ok:false,reason:"action",changed:false};
 if(action==="habilidade"&&(isA?b.skillA:b.skillB))return {ok:false,reason:"skill",changed:false};
 if(action==="defender"){if(isA)b.guardA=true;else b.guardB=true;}
 else {
 let damage=action==="habilidade"?Math.max(1,Math.floor(cs.atk*1.5)-os.def):Math.max(1,cs.atk-Math.floor(os.def/2));
 const guarded=isA?b.guardB:b.guardA;if(guarded){damage=Math.max(1,Math.floor(damage/2));if(isA)b.guardB=false;else b.guardA=false;}
 if(action==="habilidade"){if(isA)b.skillA=true;else b.skillB=true;}
 if(isA)b.hpB=Math.max(0,b.hpB-damage);else b.hpA=Math.max(0,b.hpA-damage);
 if(b.hpA===0||b.hpB===0){const winner=b.hpA===0?b.to:b.from,loser=winner===b.from?b.to:b.from;profileFor(s,world,winner).wins++;profileFor(s,world,loser).losses++;profileFor(s,world,winner).coins+=100;profileFor(s,world,loser).coins+=25;delete s.battles[key];return {ok:true,finished:true,winner,damage};}
 }
 b.turn=isA?b.to:b.from;b.updatedAt=Date.now();return {ok:true,battle:b,damage:action==="defender"?0:undefined,defended:action==="defender"};});
}
export function normalizeUserJid(jid){return normalize(jid);}

export async function getBattle(world,group) {
  if(!getWorld(world)||!group)return null;
  await load(); await queue;
  const b=state.battles[world+":"+group];
  return b ? structuredClone(b) : null;
}
