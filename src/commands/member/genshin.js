import {
    GENSHIN_WISH_COST,
    GENSHIN_WISH10_COST,
    GENSHIN_DAILY_PRIMOGEMS,
    GENSHIN_DAILY_MORA,
    claimGenshinDaily,
    findGenshinCharacter,
    flushGenshinState,
    getGenshinCharacter,
    getGenshinCollection,
    getGenshinLeaderboard,
    getGenshinProfile,
    getGenshinTeam,
    normalizeGenshinUserJid,
    setGenshinTeamMember,
    trainGenshinCharacter,
    wishGenshin
} from "../../services/genshinGachaService.js";
import { GENSHIN_CHARACTERS, GENSHIN_ELEMENTS } from "../../services/genshinGachaCatalog.js";
import { runGenshinBattle } from "../../services/genshinGachaBattle.js";

const amount = value => Math.max(0, Number(value) || 0).toLocaleString("pt-BR");
const failureText = {
    insufficient_primogems: "Você não tem Primogemas suficientes.",
    invalid_count: "Use uma invocação ou um pacote de dez.",
    invalid_slot: "O espaço da equipe precisa ser de 1 a 4.",
    unknown_character: "Não encontrei esse personagem no catálogo.",
    not_owned: "Esse personagem ainda não está na sua coleção.",
    insufficient_mora: "Você não tem Mora suficiente para treinar.",
    max_level: "Esse personagem já chegou ao nível 90.",
    team_incomplete: "Sua equipe precisa ter quatro personagens diferentes. Use .genequipar NOME [1-4]."
};

async function actorJid(msg, sock) {
    const key = msg?.key || {};
    const candidates = [key.participantAlt, msg?.participantAlt, key.participant, msg?.participant];
    if (!String(key.remoteJid || "").endsWith("@g.us")) {
        candidates.push(key.remoteJidAlt, key.remoteJid);
    }
    const normalized = candidates.map(normalizeGenshinUserJid).filter(Boolean);
    const phone = normalized.find(value => value.endsWith("@s.whatsapp.net"));
    if (phone) return phone;
    for (const lid of normalized.filter(value => value.endsWith("@lid"))) {
        try {
            const mapped = normalizeGenshinUserJid(
                await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid)
            );
            if (mapped?.endsWith("@s.whatsapp.net")) return mapped;
        } catch {}
        return lid;
    }
    return "";
}

async function send(sock, jid, msg, text, mentions = []) {
    await sock.sendMessage(
        jid,
        { text, ...(mentions.length ? { mentions } : {}) },
        { quoted: msg }
    );
}

function failure(result) {
    return `❌ ${failureText[result?.reason] || "Não consegui concluir essa ação. Tente novamente."}`;
}

function rarityLabel(character) {
    return character.rarity === "5★" ? "🌟 5★" : "💠 4★";
}

async function menu(sock, jid, msg, user) {
    const profile = await getGenshinProfile(user);
    const collection = await getGenshinCollection(user, 1);
    const team = await getGenshinTeam(user);
    const teamNames = team.members.length
        ? team.members.map(member => member.name).join(", ")
        : "Ainda vazia";
    await send(sock, jid, msg, [
        "🌌 *CHIRU GENSHIN RPG*",
        "Monte sua equipe, combine elementos e enfrente inimigos de Teyvat!",
        "",
        `💎 Primogemas: *${amount(profile.primogems)}* · Mora: *${amount(profile.mora)}*`,
        `📚 Personagens: *${collection.totalOwned}/${GENSHIN_CHARACTERS.length}* · Invocações: *${amount(profile.wishes)}*`,
        `⚔️ Equipe: ${teamNames}`,
        "",
        `✨ .genwish (${GENSHIN_WISH_COST}) · .genwish10 (${GENSHIN_WISH10_COST})`,
        "📖 .gencolecao [página] · .genficha NOME",
        "🧩 .genequipar NOME [1-4] · .genteam",
        "🎁 .gendiario · .gentreinar NOME · .genrank",
        "⚔️ .genbatalha · ℹ️ .geninfo",
        "",
        "As Primogemas são obtidas jogando. Não há compras ou moeda real."
    ].join("\n"));
}

async function info(sock, jid, msg) {
    const fiveStars = GENSHIN_CHARACTERS.filter(character => character.rarity === "5★").length;
    const fourStars = GENSHIN_CHARACTERS.filter(character => character.rarity === "4★").length;
    await send(sock, jid, msg, [
        "📘 *GUIA DO CHIRU GENSHIN RPG*",
        "",
        `📚 Catálogo: ${GENSHIN_CHARACTERS.length} personagens (${fiveStars} de 5★ e ${fourStars} de 4★).`,
        `🌈 Elementos: ${GENSHIN_ELEMENTS.join(", ")}.`,
        "",
        "🎰 *Invocações*",
        "• 4★: 94% de chance base.",
        "• 5★: 6% de chance base.",
        "• Garantia de 5★ na 50ª invocação consecutiva sem um.",
        `• Uma invocação: ${GENSHIN_WISH_COST} Primogemas; dez: ${GENSHIN_WISH10_COST}.`,
        "",
        "🎁 *Progressão*",
        "• Perfil inicial: 1.600 Primogemas e 10.000 Mora.",
        `• Diário: +${GENSHIN_DAILY_PRIMOGEMS} Primogemas e +${GENSHIN_DAILY_MORA} Mora a cada 24 horas.`,
        "• Duplicatas aumentam constelações até C6; depois dão Brilho Estelar.",
        "• Treino custa 500 Mora e concede 100 XP. Nível máximo: 90.",
        "• Cada nível concede +35 HP, +4 ATK e +3 DEF.",
        "",
        "⚔️ *Batalha*",
        "• Use quatro personagens únicos na equipe.",
        "• Combine elementos para ativar reações.",
        "• .genbatalha simula um combate PvE e entrega Mora/XP.",
        "",
        "Atributos e dano foram balanceados para este minijogo, não são valores oficiais do Genshin."
    ].join("\n"));
}

async function wish(sock, jid, msg, user, count) {
    const result = await wishGenshin(user, count);
    if (!result.ok) {
        const profile = result.profile || await getGenshinProfile(user);
        return send(sock, jid, msg, `${failure(result)}\n💎 Saldo: ${amount(profile.primogems)} Primogemas.`);
    }
    const lines = result.pulls.map((character, index) => {
        const extra = character.duplicate
            ? character.starglitterAwarded
                ? ` · C${character.constellation} · +${character.starglitterAwarded} Brilho Estelar`
                : ` · C${character.constellation}`
            : " · Novo personagem!";
        return `${index + 1}. ${rarityLabel(character)} *${character.name}* · ${character.element}${extra}`;
    });
    await send(sock, jid, msg, [
        count === 10 ? "✨ *DEZ DESEJOS!*" : "✨ *NOVO DESEJO!*",
        "",
        ...lines,
        "",
        `💎 Gasto: ${amount(result.spentPrimogems)} · Saldo: *${amount(result.profile.primogems)}*`,
        `🌟 Brilho Estelar: ${amount(result.profile.starglitter)}`,
        `🧭 Garantia 5★: ${result.profile.pity5}/50`
    ].join("\n"));
}

async function collection(sock, jid, msg, user, args) {
    const result = await getGenshinCollection(user, args[0] || 1);
    const profile = await getGenshinProfile(user);
    if (!result.totalOwned) {
        return send(sock, jid, msg, "📚 Sua coleção está vazia. Use .genwish para começar!");
    }
    const rows = result.entries.map((character, index) =>
        `${(result.page - 1) * 10 + index + 1}. ${rarityLabel(character)} *${character.name}* · ${character.element} · Nv.${character.level} · C${character.constellation}`
    );
    await send(sock, jid, msg, [
        `📚 *SUA COLEÇÃO* · ${result.totalOwned}/${GENSHIN_CHARACTERS.length}`,
        `💎 ${amount(profile.primogems)} Primogemas · 🪙 ${amount(profile.mora)} Mora`,
        "",
        ...rows,
        "",
        `Página ${result.page}/${result.totalPages} · .gencolecao ${Math.min(result.totalPages, result.page + 1)} para avançar.`
    ].join("\n"));
}

async function sheet(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    if (!query) return send(sock, jid, msg, "📖 Use .genficha NOME DO PERSONAGEM.");
    const character = await getGenshinCharacter(user, query);
    if (!character) return send(sock, jid, msg, failure({ reason: "unknown_character" }));
    const owned = character.owned === false
        ? "🔒 Ainda não está na sua coleção."
        : `📚 Cópias: x${character.copies} · Constelação: C${character.constellation} · Nível: ${character.level}/90 · XP: ${character.xp}/100`;
    await send(sock, jid, msg, [
        `${rarityLabel(character)} *${character.name}*`,
        `🌈 Elemento: ${character.element}`,
        `❤️ HP: ${amount(character.hp)} · ⚔️ ATK: ${character.atk} · 🛡️ DEF: ${character.def}`,
        `✨ Técnica: ${character.skill}`,
        character.skillDescription,
        "",
        owned
    ].join("\n"));
}

async function equip(sock, jid, msg, user, args) {
    const parts = [...args];
    const last = parts.at(-1);
    const explicitSlot = /^\d+$/.test(String(last || "")) ? Number(parts.pop()) : null;
    const query = parts.join(" ").trim();
    if (!query) return send(sock, jid, msg, "🧩 Use .genequipar NOME [1-4].");
    const team = await getGenshinTeam(user);
    const firstEmpty = team.slots.findIndex(id => !id);
    const slot = explicitSlot || (firstEmpty >= 0 ? firstEmpty + 1 : 1);
    const result = await setGenshinTeamMember(user, query, slot);
    if (!result.ok) return send(sock, jid, msg, failure(result));
    await send(sock, jid, msg,
        `✅ *${result.character.name}* equipado no espaço ${result.slot}!\n🌈 ${result.character.element} · ❤️ ${result.character.hp} HP · ⚔️ ${result.character.atk} ATK · 🛡️ ${result.character.def} DEF.`);
}

async function team(sock, jid, msg, user) {
    const result = await getGenshinTeam(user);
    const rows = [1, 2, 3, 4].map(slot => {
        const character = result.members.find(member => member.slot === slot);
        return character
            ? `${slot}. *${character.name}* · ${character.element} · Nv.${character.level}`
            : `${slot}. (vazio)`;
    });
    await send(sock, jid, msg, [
        "⚔️ *SUA EQUIPE*",
        "",
        ...rows,
        "",
        "Use .genequipar NOME [1-4] para colocar ou trocar um personagem."
    ].join("\n"));
}

async function daily(sock, jid, msg, user) {
    const result = await claimGenshinDaily(user);
    if (!result.ok) {
        const left = Math.max(1, Math.ceil(((result.resetAt || Date.now()) - Date.now()) / 60000));
        return send(sock, jid, msg,
            `⏳ Seu diário ainda está recarregando. Volte em ${Math.floor(left / 60)}h ${left % 60}min.`);
    }
    await send(sock, jid, msg, [
        "🎁 *RECOMPENSA DIÁRIA RESGATADA!*",
        `💎 +${amount(result.reward.primogems)} Primogemas`,
        `🪙 +${amount(result.reward.mora)} Mora`,
        `💎 Saldo: ${amount(result.profile.primogems)} · Mora: ${amount(result.profile.mora)}`
    ].join("\n"));
}

async function train(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    if (!query) return send(sock, jid, msg, "📈 Use .gentreinar NOME DO PERSONAGEM.");
    const result = await trainGenshinCharacter(user, query);
    if (!result.ok) return send(sock, jid, msg, failure(result));
    await send(sock, jid, msg, [
        `📈 *${result.character.name} subiu de nível!*`,
        `⭐ Nv.${result.character.level}/90 · XP ${result.character.xp}/100`,
        `❤️ HP ${result.character.hp} · ⚔️ ATK ${result.character.atk} · 🛡️ DEF ${result.character.def}`,
        `🪙 -${amount(result.spentMora)} Mora · Restante: ${amount(result.profile.mora)}`
    ].join("\n"));
}

async function leaderboard(sock, jid, msg) {
    const rows = await getGenshinLeaderboard(10);
    if (!rows.length) return send(sock, jid, msg, "🏆 O ranking ainda está vazio.");
    await send(sock, jid, msg,
        "🏆 *RANKING GENSHIN*\n\n" + rows.map((profile, index) =>
            `${index + 1}. @${profile.id.split("@")[0]} · ${profile.wins} vitórias · ${profile.collection} personagens · Nv. total ${profile.levels}`
        ).join("\n"),
        rows.map(profile => profile.id));
}

async function battle(sock, jid, msg, user) {
    const result = await runGenshinBattle(user);
    if (!result.ok) return send(sock, jid, msg, failure(result));
    await send(sock, jid, msg, [
        result.won ? "🏆 *VITÓRIA EM TEYVAT!*" : "💫 *FIM DO COMBATE*",
        `👾 ${result.enemy.name} · ${result.enemy.element} · ${result.enemy.hp}/${result.enemy.maxHp} HP restantes`,
        `⏱️ Rodadas: ${result.rounds}`,
        "",
        ...result.log.slice(0, 12),
        ...(result.log.length > 12 ? ["…"] : []),
        "",
        `🎁 Recompensa: +${amount(result.rewards.mora)} Mora e +${result.rewards.xp} XP por personagem.`
    ].join("\n"));
}

export function createGenshinCommand(name, action, description) {
    return {
        name,
        description,
        async execute(sock, msg, args = []) {
            const jid = msg?.key?.remoteJid;
            if (!jid) return;
            const user = await actorJid(msg, sock);
            if (!user) {
                return send(sock, jid, msg, "❌ Não consegui identificar sua conta do WhatsApp.");
            }
            try {
                switch (action) {
                    case "menu": return await menu(sock, jid, msg, user);
                    case "info": return await info(sock, jid, msg);
                    case "wish": return await wish(sock, jid, msg, user, 1);
                    case "wish10": return await wish(sock, jid, msg, user, 10);
                    case "collection": return await collection(sock, jid, msg, user, args);
                    case "sheet": return await sheet(sock, jid, msg, user, args);
                    case "equip": return await equip(sock, jid, msg, user, args);
                    case "team": return await team(sock, jid, msg, user);
                    case "daily": return await daily(sock, jid, msg, user);
                    case "train": return await train(sock, jid, msg, user, args);
                    case "leaderboard": return await leaderboard(sock, jid, msg);
                    case "battle": return await battle(sock, jid, msg, user);
                    default: return send(sock, jid, msg, "❌ Ação Genshin desconhecida.");
                }
            } catch (error) {
                console.error(`[Genshin/${name}] Erro:`, error?.message || error);
                return send(sock, jid, msg,
                    "❌ O Genshin RPG encontrou um probleminha. Tente novamente.");
            }
        }
    };
}

export default createGenshinCommand("genshin", "menu", "Abre o menu do Genshin RPG");
