import { TOF_DAILY_REWARD, TOF_MAX_LEVEL, TOF_STARTING_CREDITS, equipTofSimulacrum, findTofSimulacrum, getTofCharacter, getTofCollection, getTofLeaderboard, getTofProfile, normalizeTofUserJid, recruitTofSimulacrum, claimTofDaily } from "../../services/towerOfFantasyService.js";
import { TOF_RARITIES, getTofCatalog } from "../../services/towerOfFantasyCatalog.js";
import {
    createTofChallenge,
    getTofBattle,
    performTofBattleAction,
    respondTofChallenge
} from "../../services/towerOfFantasyBattle.js";

const credits = value => Math.max(0, Number(value) || 0).toLocaleString("pt-BR");
const rarityLabel = name => TOF_RARITIES.find(item => item.name === name)?.label || name;
const reasonText = {
    invalid_user: "Não consegui identificar sua conta do WhatsApp.",
    unknown_character: "Não encontrei esse Simulacrum no catálogo. Use .tofcatalogo.",
    already_owned: "Você já possui esse Simulacrum. Nenhum crédito foi gasto.",
    insufficient_credits: "Créditos insuficientes para contratar esse Simulacrum.",
    not_owned: "Esse Simulacrum ainda não está na sua coleção.",
    cooldown: "Seu bônus diário ainda está recarregando.",
    challenger_not_equipped: "Equipe um Simulacrum antes de desafiar alguém: .tofequipar NOME.",
    target_not_equipped: "A pessoa desafiada precisa possuir e equipar um Simulacrum antes de aceitar.",
    battle_exists: "Já existe um desafio ou batalha ativa neste grupo.",
    self_challenge: "Você não pode desafiar a si mesmo.",
    not_target: "Somente a pessoa marcada pode responder ao desafio.",
    expired: "O desafio ou turno expirou.",
    no_pending_challenge: "Não há desafio aguardando resposta.",
    no_active_battle: "Não há batalha ativa neste grupo.",
    not_participant: "Você não participa dessa batalha.",
    not_your_turn: "Ainda não é seu turno.",
    skill_used: "Sua habilidade especial já foi usada nesta batalha.",
    character_missing: "Um Simulacrum não está mais disponível; a batalha foi interrompida."
};

async function actorJid(msg, sock) {
    const key = msg?.key || {};
    const candidates = [key.participantAlt, msg?.participantAlt, key.participant, msg?.participant];
    const normalized = candidates.map(normalizeTofUserJid).filter(Boolean);
    const phone = normalized.find(value => value.endsWith("@s.whatsapp.net"));
    if (phone) return phone;
    for (const lid of normalized.filter(value => value.endsWith("@lid"))) {
        try {
            const mapped = normalizeTofUserJid(await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid));
            if (mapped?.endsWith("@s.whatsapp.net")) return mapped;
        } catch {}
        return lid;
    }
    return "";
}

async function mentionedJids(msg, sock) {
    const ids = msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid;
    if (!Array.isArray(ids)) return [];
    const resolved = [];
    for (const id of ids) {
        const normalized = normalizeTofUserJid(id);
        if (!normalized) continue;
        if (normalized.endsWith("@s.whatsapp.net")) {
            resolved.push(normalized);
            continue;
        }
        try {
            const mapped = normalizeTofUserJid(await sock?.signalRepository?.lidMapping?.getPNForLID?.(normalized));
            resolved.push(mapped?.endsWith("@s.whatsapp.net") ? mapped : normalized);
        } catch {
            resolved.push(normalized);
        }
    }
    return [...new Set(resolved)];
}

async function send(sock, jid, msg, text, mentions = []) {
    await sock.sendMessage(jid, { text, ...(mentions.length ? { mentions } : {}) }, { quoted: msg });
}

const failed = result => `❌ ${reasonText[result?.reason] || "Não consegui concluir essa ação. Tente novamente."}`;

async function menu(sock, jid, msg, user) {
    const profile = await getTofProfile(user);
    const collection = await getTofCollection(user, 1);
    const equipped = profile.equippedId ? findTofSimulacrum(profile.equippedId)?.name : "Nenhum";
    await send(sock, jid, msg, [
        "🌌 *CHIRU: TOWER OF FANTASY*",
        "Recrute Simulacra, evolua sua coleção e batalhe em grupos!",
        "",
        `💠 Créditos de Aida: *${credits(profile.credits)}*`,
        `📚 Simulacra: *${collection.totalOwned}* · ⚔️ Equipado: *${equipped}*`,
        "",
        "📖 .tofcatalogo [página] · .tofdetalhe NOME",
        "🧭 .tofcontratar NOME · .tofequipar NOME",
        "🎒 .tofinventario · .tofdiario · .tofinfo",
        "⚔️ .tofbatalha @pessoa · aceitar · recusar · atacar · habilidade · defender · status · fugir"
    ].join("\n"));
}

async function info(sock, jid, msg) {
    const lines = [
        "📜 *REGRAS TOWER OF FANTASY*",
        "",
        "🔹 *SR*: 300 créditos · 🟣 *SSR*: 1.000 créditos",
        `🎁 Conta nova começa com ${credits(TOF_STARTING_CREDITS)} créditos.`,
        `📅 .tofdiario entrega +${credits(TOF_DAILY_REWARD)} créditos a cada 24 horas.`,
        "🧭 O recrutamento é por escolha direta, sem sorteio: .tofcontratar NOME.",
        "",
        `📈 Cada 100 XP sobe um nível. Limite: nível ${TOF_MAX_LEVEL}.`,
        "❤️ Cada nível: +4 HP · ⚔️ +2 ATK · 🛡️ +1 DEF.",
        "🏆 Vitória: +100 créditos e +50 XP. Participação: +50 créditos e +25 XP.",
        "",
        "⚔️ Batalhas são gratuitas e acontecem em grupos.",
        "⏳ Desafios expiram em 5 minutos; turnos sem ação, em 15 minutos."
    ];
    await send(sock, jid, msg, lines.join("\n"));
}

async function catalog(sock, jid, msg, args) {
    const entries = getTofCatalog();
    const pageSize = 10;
    const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
    const requested = Math.max(1, Math.floor(Number(args[0]) || 1));
    const page = Math.min(requested, totalPages);
    const shown = entries.slice((page - 1) * pageSize, page * pageSize);
    const lines = shown.map((item, index) =>
        `${(page - 1) * pageSize + index + 1}. ${item.rarity} · *${item.name}* · ${item.element} · ${item.role}`
    );
    await send(sock, jid, msg, [
        "📚 *CATÁLOGO DE SIMULACRA*",
        "SR e SSR · recrutamento por escolha direta",
        "",
        ...lines,
        "",
        `Página ${page}/${totalPages} · Use .tofcatalogo ${Math.min(totalPages, page + 1)} para avançar.`,
        "Detalhes: .tofdetalhe NOME"
    ].join("\n"));
}

async function detail(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    const character = await getTofCharacter(user, query);
    if (!query || !character) {
        return send(sock, jid, msg, "📖 Use .tofdetalhe NOME. Consulte .tofcatalogo para ver o catálogo.");
    }
    const ownership = character.owned === false
        ? "🔒 Ainda não está na sua coleção."
        : `📚 Nível ${character.level} · XP ${character.xp}/100 · ${character.id === (await getTofProfile(user)).equippedId ? "⚔️ EQUIPADO" : "Na coleção"}`;
    await send(sock, jid, msg, [
        `${rarityLabel(character.rarity)} · *${character.name}*`,
        `🌈 Elemento: ${character.element} · Função: ${character.role}`,
        "",
        `❤️ HP: ${character.hp} · ⚔️ ATK: ${character.atk} · 🛡️ DEF: ${character.def}`,
        `✨ Habilidade: *${character.skill}*`,
        character.skillDescription,
        "",
        ownership
    ].join("\n"));
}

async function recruit(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    if (!query) return send(sock, jid, msg, "🧭 Use .tofcontratar NOME para escolher um Simulacrum.");
    const result = await recruitTofSimulacrum(user, query);
    if (!result.ok) {
        return send(sock, jid, msg, `${failed(result)}${result.profile ? `\n💠 Saldo: ${credits(result.profile.credits)} créditos.` : ""}`);
    }
    await send(sock, jid, msg, [
        `✨ *${result.character.name} entrou para sua equipe!*`,
        `${rarityLabel(result.character.rarity)} · ${result.character.element} · ${result.character.role}`,
        `💠 Gasto: ${credits(result.spentCredits)} · Saldo: *${credits(result.profile.credits)}*`,
        `❤️ HP ${result.character.hp} · ⚔️ ATK ${result.character.atk} · 🛡️ DEF ${result.character.def}`,
        "Use .tofequipar NOME para preparar seu Simulacrum."
    ].join("\n"));
}

async function equip(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    if (!query) return send(sock, jid, msg, "⚔️ Use .tofequipar NOME.");
    const result = await equipTofSimulacrum(user, query);
    return send(sock, jid, msg, result.ok
        ? `⚔️ *${result.character.name}* equipado! HP ${result.character.hp} · ATK ${result.character.atk} · DEF ${result.character.def}`
        : failed(result));
}

async function inventory(sock, jid, msg, user) {
    const profile = await getTofProfile(user);
    const collection = await getTofCollection(user, 1);
    const equipped = profile.equippedId ? findTofSimulacrum(profile.equippedId)?.name : "Nenhum";
    await send(sock, jid, msg, [
        "🎒 *INVENTÁRIO TOWER OF FANTASY*",
        `💠 Créditos de Aida: *${credits(profile.credits)}*`,
        `📚 Simulacra: *${collection.totalOwned}*`,
        `⚔️ Equipado: *${equipped}*`,
        `🏆 Vitórias: *${profile.wins}* · Derrotas: *${profile.losses}*`,
        "",
        collection.entries.length
            ? collection.entries.map(item => `• ${item.rarity} · ${item.name} · Nv.${item.level}`).join("\n")
            : "Sua coleção está vazia. Use .tofcatalogo para escolher um Simulacrum."
    ].join("\n"));
}

async function daily(sock, jid, msg, user) {
    const result = await claimTofDaily(user);
    if (!result.ok) {
        if (result.reason !== "cooldown") return send(sock, jid, msg, failed(result));
        const left = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 60000));
        return send(sock, jid, msg, `⏳ Bônus diário recarregando. Volte em ${Math.floor(left / 60)}h ${left % 60}min.`);
    }
    await send(sock, jid, msg,
        `🎁 Bônus diário resgatado: *+${credits(result.reward)} créditos de Aida*!\n💠 Saldo: ${credits(result.profile.credits)}.`);
}

function battleStatus(battle) {
    const name = id => findTofSimulacrum(id)?.name || "Simulacrum";
    return [
        "⚔️ *BATALHA TOWER OF FANTASY*",
        "",
        `Desafiante · ${name(battle.challengerCharacterId)}: *${battle.challengerHp}/${battle.challengerMaxHp} HP*`,
        `Desafiado · ${name(battle.targetCharacterId)}: *${battle.targetHp}/${battle.targetMaxHp} HP*`,
        "",
        `🎯 Turno: @${battle.turn.split("@")[0]}`,
        "Ações: .tofbatalha atacar · habilidade · defender · status · fugir"
    ].join("\n");
}

async function battleCommand(sock, jid, msg, user, args) {
    if (!jid.endsWith("@g.us")) return send(sock, jid, msg, "⚔️ As batalhas acontecem em grupos.");
    const action = String(args[0] || "").toLowerCase();

    if (["aceitar", "recusar"].includes(action)) {
        const result = await respondTofChallenge(jid, user, action === "aceitar");
        if (!result.ok) return send(sock, jid, msg, failed(result));
        if (result.rejected) return send(sock, jid, msg, "💬 Desafio recusado.");
        return send(sock, jid, msg, `${battleStatus(result.battle)}\n\n⚔️ O desafiante joga primeiro.`, [result.battle.challenger, result.battle.target]);
    }
    if (action === "status") {
        const current = await getTofBattle(jid);
        if (!current) return send(sock, jid, msg, "⚔️ Não há desafio ou batalha ativa.");
        if (current.status === "pending") {
            return send(sock, jid, msg,
                `⏳ @${current.challenger.split("@")[0]} desafiou @${current.target.split("@")[0]}. Use .tofbatalha aceitar ou .tofbatalha recusar.`,
                [current.challenger, current.target]);
        }
        return send(sock, jid, msg, battleStatus(current), [current.challenger, current.target]);
    }
    if (["atacar", "habilidade", "defender", "fugir"].includes(action)) {
        const result = await performTofBattleAction(jid, user, action);
        if (!result.ok) return send(sock, jid, msg, failed(result));
        if (result.finished) {
            return send(sock, jid, msg, [
                "🏁 *BATALHA FINALIZADA!*",
                `🏆 Vencedor: @${result.winner.split("@")[0]}`,
                `🎖️ +${result.winnerReward.credits} créditos e +${result.winnerReward.xp} XP`,
                `💗 Participação: @${result.loser.split("@")[0]} recebe +${result.loserReward.credits} créditos e +${result.loserReward.xp} XP`
            ].join("\n"), [result.winner, result.loser]);
        }
        const actionText = action === "defender"
            ? "🛡️ Guarda preparada."
            : `💥 ${action === "habilidade" ? "Habilidade" : "Ataque"} causou *${result.damage} de dano*!`;
        return send(sock, jid, msg, `${actionText}\n\n${battleStatus(result.battle)}`, [result.battle.challenger, result.battle.target]);
    }

    const mentions = await mentionedJids(msg, sock);
    if (mentions.length !== 1) {
        return send(sock, jid, msg, "⚔️ Use .tofbatalha @pessoa para desafiar ou .tofbatalha status para ver a partida.");
    }
    const target = mentions[0];
    const result = await createTofChallenge(jid, user, target);
    if (!result.ok) return send(sock, jid, msg, failed(result));
    return send(sock, jid, msg,
        `⚔️ @${user.split("@")[0]} desafiou @${target.split("@")[0]}!\n@${target.split("@")[0]}, use .tofbatalha aceitar ou .tofbatalha recusar. Expira em 5 minutos.`,
        [user, target]);
}

export function createTofCommand(name, action, description) {
    return {
        name,
        description,
        async execute(sock, msg, args = []) {
            const jid = msg?.key?.remoteJid;
            if (!jid) return;
            const user = await actorJid(msg, sock);
            if (!user) return send(sock, jid, msg, "❌ Não consegui identificar sua conta do WhatsApp.");
            try {
                switch (action) {
                    case "menu": return await menu(sock, jid, msg, user);
                    case "info": return await info(sock, jid, msg);
                    case "catalog": return await catalog(sock, jid, msg, args);
                    case "detail": return await detail(sock, jid, msg, user, args);
                    case "recruit": return await recruit(sock, jid, msg, user, args);
                    case "equip": return await equip(sock, jid, msg, user, args);
                    case "inventory": return await inventory(sock, jid, msg, user);
                    case "daily": return await daily(sock, jid, msg, user);
                    case "battle": return await battleCommand(sock, jid, msg, user, args);
                    default: return send(sock, jid, msg, "❌ Ação Tower of Fantasy desconhecida.");
                }
            } catch (error) {
                console.error(`[TowerOfFantasy/${name}] Erro:`, error?.message || error);
                return send(sock, jid, msg, "❌ Tower of Fantasy encontrou um probleminha. Tente novamente.");
            }
        }
    };
}

export default createTofCommand("tof", "menu", "Abre o menu Tower of Fantasy");
