import {
    GACHA_COST_SINGLE, GACHA_COST_TEN, GACHA_DAILY_REWARD,
    claimGachaDaily, equipGachaCharacter, findGachaCharacter, getGachaCharacter,
    getGachaCollection, getGachaLeaderboard, getGachaProfile, normalizeUserJid,
    sellGachaCharacter, summonGacha, trainGachaCharacter
} from "../../services/gachaService.js";
import { GACHA_CHARACTERS, GACHA_RARITIES } from "../../services/gachaCatalog.js";
import { calculateCharacterSellPrice, parseSellArguments } from "../../services/characterSellEconomy.js";
import {
    createGachaChallenge, getGachaBattle, performGachaBattleAction, respondGachaChallenge
} from "../../services/gachaBattle.js";
import { buySansItem, getSansShop, getSansItem } from "../../services/sansShop.js";

const rarityEmoji = { Common: "⚪", Rare: "🟢", Epic: "🔵", Legendary: "🟠", Mythic: "🌟" };
const pendingSales = new Map();
const SALE_CONFIRMATION_TTL_MS = 60_000;
const coins = value => Math.max(0, Number(value) || 0).toLocaleString("pt-BR");
const rarity = name => `${rarityEmoji[name] || "▫️"} ${GACHA_RARITIES.find(item => item.name === name)?.label || name}`;
const reasonText = {
    insufficient_coins: "Você não tem moedas suficientes.",
    unknown_character: "Não encontrei esse personagem no catálogo.",
    not_owned: "Esse personagem ainda não está na sua coleção.",
    equipped: "Esse é seu personagem equipado. Equipe outro antes de vender a última cópia.",
    insufficient_count: "Você não possui tantas cópias desse personagem.",
    invalid_quantity: "A quantidade precisa ser um número inteiro positivo.",
    invalid_value: "Não consegui calcular um valor seguro para essa venda.",
    insufficient_shards: "Você precisa de mais fragmentos para treinar.",
    max_level: "Esse personagem já chegou ao nível 50.",
    cooldown: "Seu diário ainda está recarregando.",
    challenger_not_equipped: "Equipe um personagem antes de desafiar alguém: .equipar NOME.",
    target_not_equipped: "A pessoa desafiada precisa possuir e equipar um personagem antes de aceitar.",
    battle_exists: "Já existe um desafio ou batalha envolvendo um dos jogadores neste grupo.",
    player_busy: "Você ou essa pessoa já participa de outro desafio ou batalha deste gacha neste grupo.",
    self_challenge: "Você não pode desafiar a si mesmo.",
    not_target: "Somente a pessoa marcada pode responder ao desafio.",
    expired: "O desafio ou turno expirou.",
    no_pending_challenge: "Não há desafio aguardando resposta.",
    no_active_battle: "Não há batalha ativa neste grupo.",
    not_participant: "Você não participa dessa batalha.",
    not_your_turn: "Ainda não é seu turno.",
    skill_used: "Sua habilidade especial já foi usada nesta batalha.",
    character_missing: "Um personagem não está mais disponível; a batalha foi interrompida.",
    free_heals_exhausted: "Você já usou as 2 curas gratuitas desta batalha. Compre mais itens na loja do Sans.",
    already_full: "Seu personagem já está com HP cheio.",
    unknown_item: "Não encontrei esse item. Consulte .sans para ver a loja.",
    item_not_owned: "Você não possui esse item. Compre na loja do Sans com .sans comprar ID.",
    not_in_stock: "Esse item não está na rotação atual da loja do Sans.",
    invalid_quantity: "A quantidade precisa ser um número inteiro entre 1 e 99."
};

async function actorJid(msg, sock) {
    const key = msg?.key || {};
    const candidates = [key.participantAlt, msg?.participantAlt, key.participant, msg?.participant];
    if (!String(key.remoteJid || "").endsWith("@g.us")) candidates.push(key.remoteJidAlt, key.remoteJid);
    const normalized = candidates.map(normalizeUserJid).filter(Boolean);
    const phone = normalized.find(value => value.endsWith("@s.whatsapp.net"));
    if (phone) return phone;
    for (const lid of normalized.filter(value => value.endsWith("@lid"))) {
        try {
            const mapped = normalizeUserJid(await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid));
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
        const normalized = normalizeUserJid(id);
        if (!normalized) continue;
        if (normalized.endsWith("@s.whatsapp.net")) {
            resolved.push(normalized);
            continue;
        }
        try {
            const mapped = normalizeUserJid(await sock?.signalRepository?.lidMapping?.getPNForLID?.(normalized));
            resolved.push(mapped?.endsWith("@s.whatsapp.net") ? mapped : normalized);
        } catch { resolved.push(normalized); }
    }
    return [...new Set(resolved)];
}

async function send(sock, jid, msg, text, mentions = []) {
    await sock.sendMessage(jid, { text, ...(mentions.length ? { mentions } : {}) }, { quoted: msg });
}
const failed = result => {
    if (result?.reason === "action_limit") {
        const left = Math.max(0, Number(result.resetAt) - Date.now());
        const hours = Math.floor(left / 3600000);
        const minutes = Math.ceil((left % 3600000) / 60000);
        const label = result.action === "sell" ? "vendas" : result.action === "battle" ? "batalhas" : "ships";
        return `⏳ Limite de ${label} atingido (${result.limit}). Tente novamente em ${hours}h ${minutes}min.`;
    }
    return `❌ ${reasonText[result?.reason] || "Não consegui concluir essa ação. Tente novamente."}`;
};

async function menu(sock, jid, msg, user) {
    const p = await getGachaProfile(user);
    const c = await getGachaCollection(user, 1);
    const equipped = p.equippedId ? findGachaCharacter(p.equippedId)?.name : "Nenhum";
    await send(sock, jid, msg, [
        "🎮 *CHIRU GACHA*", "Colecione personagens, treine e lute em batalhas por turnos!", "",
        `🪙 Moedas: *${coins(p.coins)}* · 🧩 Fragmentos: *${coins(p.shards)}*`,
        `📚 Personagens: *${c.totalOwned}* · ⚔️ Equipado: *${equipped}*`, "",
        `🎰 .invocar (${GACHA_COST_SINGLE}) · .invocar10 (${GACHA_COST_TEN})`,
        "📖 .colecao [página] · .ficha NOME · .equipar NOME",
        "🎒 .inventario · .diario · .treinar [NOME] · .rankgacha",
        "💰 .vender NOME [quantidade] (20 vendas / 2h)",
        "🛒 .sans · .sans comprar ID [quantidade]",
        "⚔️ .batalha @pessoa · atacar · habilidade · defender · curar · usar ID · status · fugir",
        "ℹ️ .gachainfo"
    ].join("\n"));
}

async function info(sock, jid, msg) {
    const lines = [
        "📜 *REGRAS DO CHIRU GACHA*", "",
        "🎰 *Chances por invocação*",
        ...GACHA_RARITIES.map(item => `${rarity(item.name)}: ${item.weight}%`), "",
        `🪙 Uma invocação custa ${GACHA_COST_SINGLE}; dez custam ${GACHA_COST_TEN}.`,
        `🎁 Conta nova recebe 300 moedas; .diario entrega ${GACHA_DAILY_REWARD} a cada 24h.`,
        "🧩 Duplicatas viram fragmentos. Treinar custa 50 moedas + 10 fragmentos por 100 XP.",
        "📈 Cada nível dá +3 HP, +2 ATK e +1 DEF. Limite: nível 50.",
        "⚔️ Limite de 10 batalhas a cada 4 horas por jogador.",
        "💰 Limite de 20 vendas a cada 2 horas por jogador.",
        "🛒 A loja do Sans troca os itens a cada 4 horas.",
        "💗 Cada batalha oferece 2 curas gratuitas; curas extras vêm da loja.",
        "💘 .ship permite 20 usos a cada 4 horas por jogador.", "", "*PERSONAGENS DISPONÍVEIS*",
        ...GACHA_RARITIES.map(r => `${rarity(r.name)}: ${GACHA_CHARACTERS.filter(c => c.rarity === r.name).map(c => c.name).join(", ")}`)
    ];
    await send(sock, jid, msg, lines.join("\n"));
}

async function summon(sock, jid, msg, user, count) {
    const result = await summonGacha(user, count);
    if (!result.ok) return send(sock, jid, msg, `${failed(result)}\n🪙 Saldo: ${coins(result.profile?.coins ?? 0)} moedas.`);
    const lines = result.pulls.map((c, i) =>
        `${i + 1}. ${rarity(c.rarity)} *${c.name}*${c.duplicate ? `\n   ♻️ Duplicata: +${c.shardsAwarded} fragmentos (x${c.count})` : "\n   ✨ Novo personagem!"}`
    );
    await send(sock, jid, msg, [
        count === 10 ? "🎰 *INVOCAÇÃO x10*" : "🎰 *NOVA INVOCAÇÃO*", "",
        ...lines, "",
        `🪙 Gasto: ${result.spentCoins} · Saldo: *${coins(result.profile.coins)}*`,
        `🧩 Fragmentos: *${coins(result.profile.shards)}*`
    ].join("\n"));
}

async function collection(sock, jid, msg, user, args) {
    const c = await getGachaCollection(user, args[0] || 1);
    if (!c.totalOwned) return send(sock, jid, msg, "📚 Sua coleção está vazia. Comece com .invocar!");
    const p = await getGachaProfile(user);
    const lines = c.entries.map((item, i) =>
        `${(c.page - 1) * 10 + i + 1}. ${rarity(item.rarity)} *${item.name}* · Nv.${item.level} · x${item.count}`
    );
    await send(sock, jid, msg, [
        `📚 *SUA COLEÇÃO* · ${c.totalOwned} personagem(ns)`,
        `🪙 ${coins(p.coins)} moedas · 🧩 ${coins(p.shards)} fragmentos`, "",
        ...lines, "", `Página ${c.page}/${c.totalPages} · .colecao ${Math.min(c.totalPages, c.page + 1)} para avançar.`
    ].join("\n"));
}

async function sheet(sock, jid, msg, user, args) {
    const query = args.join(" ").trim();
    const c = await getGachaCharacter(user, query);
    if (!query || !c) return send(sock, jid, msg, "📖 Use .ficha NOME. Veja os personagens em .gachainfo.");
    const p = await getGachaProfile(user);
    const owned = c.owned === false ? "🔒 Ainda não está na sua coleção." :
        `📚 Na coleção: x${c.count} · Nv.${c.level} · XP ${c.xp}/100${c.id === p.equippedId ? " · ⚔️ EQUIPADO" : ""}`;
    await send(sock, jid, msg, [
        `${rarity(c.rarity)} *${c.name}*`, "",
        `❤️ HP: ${c.hp} · ⚔️ ATK: ${c.atk} · 🛡️ DEF: ${c.def}`,
        `✨ Habilidade: *${c.skill}*`, c.skillDescription, "", owned
    ].join("\n"));
}

async function sellCharacter(sock, jid, msg, user, args) {
    const action = String(args[0] || "").trim().toLowerCase();
    const pending = pendingSales.get(user);

    if (action === "cancelar" || action === "cancel") {
        pendingSales.delete(user);
        return send(sock, jid, msg, pending
            ? "🛑 Venda cancelada. Seu personagem continua na coleção."
            : "Não há venda aguardando confirmação.");
    }

    if (action === "confirmar" || action === "confirm") {
        if (!pending || pending.expiresAt < Date.now()) {
            pendingSales.delete(user);
            return send(sock, jid, msg, "⏳ Não há venda pendente. Faça .vender NOME novamente.");
        }
        pendingSales.delete(user);
        const result = await sellGachaCharacter(user, pending.query, pending.quantity);
        if (!result.ok) {
            if (result.reason === "insufficient_count") {
                return send(sock, jid, msg, `❌ Você possui apenas ${result.available} cópia(s) desse personagem.`);
            }
            return send(sock, jid, msg, failed(result));
        }
        return send(sock, jid, msg, [
            `💰 *${result.character.name} vendido!*`,
            `⭐ Nível: ${result.character.level} · Quantidade: ${result.quantity}`,
            `🪙 Valor por cópia: ${coins(result.pricePerUnit)} moedas`,
            `💵 Total recebido: *+${coins(result.totalPrice)} moedas*`,
            `📚 Cópias restantes: ${result.remainingCount}`,
            `💰 Saldo: *${coins(result.profile.coins)} moedas*`
        ].join("\n"));
    }

    const parsed = parseSellArguments(args, findGachaCharacter);
    const character = findGachaCharacter(parsed.query);
    if (!Number.isSafeInteger(parsed.quantity) || parsed.quantity < 1) {
        return send(sock, jid, msg, "❌ A quantidade precisa ser um número inteiro positivo.");
    }
    if (!parsed.query || !character) {
        return send(sock, jid, msg, "💰 Use .vender NOME [quantidade]. Exemplo: .vender Froggit 2.");
    }

    const owned = await getGachaCharacter(user, parsed.query);
    if (!owned || owned.owned === false) return send(sock, jid, msg, failed({ reason: "not_owned" }));
    if (parsed.quantity > owned.count) {
        return send(sock, jid, msg, `❌ Você possui apenas ${owned.count} cópia(s) desse personagem.`);
    }
    const profile = await getGachaProfile(user);
    if (profile.equippedId === character.id && parsed.quantity >= owned.count) {
        return send(sock, jid, msg, failed({ reason: "equipped" }));
    }

    const pricePerUnit = calculateCharacterSellPrice(character, owned);
    const totalPrice = pricePerUnit * parsed.quantity;
    if (!Number.isSafeInteger(totalPrice)) return send(sock, jid, msg, failed({ reason: "invalid_value" }));

    pendingSales.set(user, {
        query: parsed.query,
        quantity: parsed.quantity,
        expiresAt: Date.now() + SALE_CONFIRMATION_TTL_MS
    });

    return send(sock, jid, msg, [
        "🧾 *CONFIRMAR VENDA*",
        `Personagem: *${character.name}* · Nv.${owned.level}`,
        `Quantidade: ${parsed.quantity} · Restarão: ${owned.count - parsed.quantity}`,
        `🪙 Valor por cópia: ${coins(pricePerUnit)} moedas`,
        `💵 Total a receber: *${coins(totalPrice)} moedas*`,
        "",
        "Confirme com *.vender confirmar* ou desista com *.vender cancelar*.",
        "⏳ Esta proposta expira em 1 minuto."
    ].join("\n"));
}

async function inventory(sock, jid, msg, user) {
    const p = await getGachaProfile(user);
    const char = p.equippedId ? findGachaCharacter(p.equippedId)?.name : "Nenhum";
    await send(sock, jid, msg, [
        "🎒 *INVENTÁRIO*", `🪙 Moedas: *${coins(p.coins)}*`,
        `🧩 Fragmentos: *${coins(p.shards)}*`, `🎰 Invocações: *${coins(p.pulls)}*`,
        `⚔️ Equipado: *${char}*`, `🏆 Vitórias: *${p.wins}* · Derrotas: *${p.losses}*`,
        "", "*ITENS DE BATALHA*",
        ...Object.entries(p.inventory || {}).filter(([, quantity]) => Number(quantity) > 0)
            .map(([id, quantity]) => `• ${getSansItem(id)?.name || id}: x${quantity}`)
    ].join("\n"));
}

async function sansShop(sock, jid, msg, user, args) {
    const action = String(args[0] || "").toLowerCase();
    if (action === "comprar" || action === "buy") {
        const itemQuery = args[1] || "";
        const quantity = args[2] === undefined ? 1 : Number(args[2]);
        const result = await buySansItem(user, itemQuery, quantity);
        if (!result.ok) return send(sock, jid, msg, failed(result));
        return send(sock, jid, msg, [
            "🛒 *Compra realizada com Sans!*",
            `${result.item.name} · ${rarity(result.item.rarity)}`,
            `Quantidade: x${result.quantity}`,
            `🪙 Gasto: -${coins(result.spentCoins)} · Saldo: *${coins(result.profile.coins)}*`,
            `🎒 No inventário: x${result.profile.inventory[result.item.id]}`
        ].join("\n"));
    }
    const shop = getSansShop();
    const left = Math.max(0, shop.resetsAt - Date.now());
    const lines = shop.items.map(item =>
        `• *${item.name}* · ${rarity(item.rarity)} · ${coins(item.price)} moedas\n  ID: ${item.id}\n  ${item.description}`
    );
    return send(sock, jid, msg, [
        "🛒 *LOJA DO SANS*", "Itens disponíveis nesta rotação:", "",
        ...lines, "",
        `⏳ A loja muda em ${Math.floor(left / 3600000)}h ${Math.ceil((left % 3600000) / 60000)}min.`,
        "Compre com .sans comprar ID [quantidade]."
    ].join("\n"));
}

async function daily(sock, jid, msg, user) {
    const result = await claimGachaDaily(user);
    if (!result.ok) {
        const left = Math.max(1, Math.ceil((result.resetAt - Date.now()) / 60000));
        return send(sock, jid, msg, `⏳ Diário recarregando. Volte em ${Math.floor(left / 60)}h ${left % 60}min.`);
    }
    await send(sock, jid, msg, `🎁 Diário resgatado: *+${result.reward} moedas*!\n🪙 Saldo: ${coins(result.profile.coins)}.`);
}

async function train(sock, jid, msg, user, args) {
    const p = await getGachaProfile(user);
    const result = await trainGachaCharacter(user, args.join(" ").trim() || p.equippedId || "");
    if (!result.ok) return send(sock, jid, msg, `${failed(result)}\n🪙 ${coins(result.profile?.coins ?? p.coins)} · 🧩 ${coins(result.profile?.shards ?? p.shards)}.`);
    await send(sock, jid, msg, [
        `📈 *${result.character.name} treinou!*`,
        `⭐ Nível ${result.character.level} · XP ${result.character.xp}/100`,
        `❤️ HP ${result.character.hp} · ⚔️ ATK ${result.character.atk} · 🛡️ DEF ${result.character.def}`,
        `🪙 -${result.spentCoins} moedas · 🧩 -${result.spentShards} fragmentos`
    ].join("\n"));
}

async function leaderboard(sock, jid, msg) {
    const list = await getGachaLeaderboard(10);
    if (!list.length) return send(sock, jid, msg, "🏆 O ranking ainda está vazio. Faça sua primeira invocação!");
    await send(sock, jid, msg,
        "🏆 *RANKING GACHA*\n\n" + list.map((p, i) =>
            `${i + 1}. @${p.id.split("@")[0]} · ${p.wins} vitórias · ${p.collection} personagens · Nv. total ${p.levels}`
        ).join("\n"), list.map(p => p.id));
}

function battleStatus(battle) {
    const name = id => findGachaCharacter(id)?.name || "Personagem";
    return [
        "⚔️ *BATALHA CHIRU GACHA*", "",
        `Desafiante · ${name(battle.challengerCharacterId)}: *${battle.challengerHp}/${battle.challengerMaxHp} HP*`,
        `Desafiado · ${name(battle.targetCharacterId)}: *${battle.targetHp}/${battle.targetMaxHp} HP*`, "",
        `🎯 Turno: @${battle.turn.split("@")[0]}`,
        `💗 Curas grátis: ${Math.max(0, 2 - Number(battle.healUses?.[battle.turn] ?? 0))}/2 para quem estiver no turno`,
        "Ações: .batalha atacar · habilidade · defender · curar · usar ID · status · fugir"
    ].join("\n");
}

async function battleCommand(sock, jid, msg, user, args) {
    if (!jid.endsWith("@g.us")) return send(sock, jid, msg, "⚔️ As batalhas acontecem em grupos.");
    const action = String(args[0] || "").toLowerCase();
    if (["aceitar", "recusar"].includes(action)) {
        const result = await respondGachaChallenge(jid, user, action === "aceitar");
        if (!result.ok) return send(sock, jid, msg, failed(result));
        if (result.rejected) return send(sock, jid, msg, "💬 Desafio recusado.");
        return send(sock, jid, msg, `${battleStatus(result.battle)}\n\n⚔️ O desafiante joga primeiro.`, [result.battle.challenger, result.battle.target]);
    }
    if (action === "status") {
        const b = await getGachaBattle(jid, user);
        if (!b) return send(sock, jid, msg, "⚔️ Não há desafio ou batalha ativa.");
        if (b.status === "pending") return send(sock, jid, msg,
            `⏳ @${b.challenger.split("@")[0]} desafiou @${b.target.split("@")[0]}. Use .batalha aceitar ou .batalha recusar.`,
            [b.challenger, b.target]);
        return send(sock, jid, msg, battleStatus(b), [b.challenger, b.target]);
    }
    if (["atacar", "habilidade", "defender", "curar", "usar", "fugir"].includes(action)) {
        const itemQuery = action === "usar" ? args.slice(1).join(" ").trim() : "";
        const result = await performGachaBattleAction(jid, user, action, Date.now(), itemQuery);
        if (!result.ok) return send(sock, jid, msg, failed(result));
        if (result.finished) return send(sock, jid, msg, [
            "🏁 *BATALHA FINALIZADA!*",
            ...(result.dialogue ? [result.dialogue] : []),
            `🏆 Vencedor: @${result.winner.split("@")[0]}`,
            `🎖️ +${result.winnerReward.coins} moedas e +${result.winnerReward.xp} XP`,
            `💗 Participação: @${result.loser.split("@")[0]} recebe +${result.loserReward.coins} moedas e +${result.loserReward.xp} XP`
        ].join("\n"), [result.winner, result.loser]);
        const text = result.dialogue ||
            (action === "defender" ? "🛡️ Guarda preparada." :
            action === "curar" ? `💗 Cura gratuita: +${result.healed} HP · ${result.freeHealsLeft} restante(s).` :
            action === "usar" ? (result.healed
                ? `💗 ${result.item.name} recuperou +${result.healed} HP.`
                : `✨ ${result.item.name} ativado!`) :
            `💥 ${action === "habilidade" ? "Habilidade" : "Ataque"} causou *${result.damage} de dano*!`);
        return send(sock, jid, msg, `${text}\n\n${battleStatus(result.battle)}`, [result.battle.challenger, result.battle.target]);
    }
    const mentions = await mentionedJids(msg, sock);
    if (mentions.length !== 1) {
        return send(sock, jid, msg, "⚔️ Use .batalha @pessoa para desafiar ou .batalha status para ver a partida.");
    }
    const target = mentions[0];
    const result = await createGachaChallenge(jid, user, target);
    if (!result.ok) return send(sock, jid, msg, failed(result));
    return send(sock, jid, msg,
        `⚔️ @${user.split("@")[0]} desafiou @${target.split("@")[0]}!\n@${target.split("@")[0]}, use .batalha aceitar ou .batalha recusar. Expira em 5 minutos.`,
        [user, target]);
}

export function createGachaCommand(name, action, description) {
    return {
        name, description,
        async execute(sock, msg, args = []) {
            const jid = msg?.key?.remoteJid;
            if (!jid) return;
            const user = await actorJid(msg, sock);
            if (!user) return send(sock, jid, msg, "❌ Não consegui identificar sua conta do WhatsApp.");
            try {
                switch (action) {
                    case "menu": return await menu(sock, jid, msg, user);
                    case "info": return await info(sock, jid, msg);
                    case "summon": return await summon(sock, jid, msg, user, 1);
                    case "summon10": return await summon(sock, jid, msg, user, 10);
                    case "collection": return await collection(sock, jid, msg, user, args);
                    case "sheet": return await sheet(sock, jid, msg, user, args);
                    case "equip": {
                        const result = await equipGachaCharacter(user, args.join(" ").trim());
                        return send(sock, jid, msg, result.ok
                            ? `⚔️ *${result.character.name}* equipado! HP ${result.character.hp} · ATK ${result.character.atk} · DEF ${result.character.def}`
                            : failed(result));
                    }
                    case "sell": return await sellCharacter(sock, jid, msg, user, args);
                    case "inventory": return await inventory(sock, jid, msg, user);
                    case "shop": return await sansShop(sock, jid, msg, user, args);
                    case "daily": return await daily(sock, jid, msg, user);
                    case "train": return await train(sock, jid, msg, user, args);
                    case "leaderboard": return await leaderboard(sock, jid, msg);
                    case "battle": return await battleCommand(sock, jid, msg, user, args);
                    default: return send(sock, jid, msg, "❌ Ação Gacha desconhecida.");
                }
            } catch (error) {
                console.error(`[Gacha/${name}] Erro:`, error?.message || error);
                return send(sock, jid, msg, "❌ O Gacha encontrou um probleminha. Tente novamente.");
            }
        }
    };
}

export default createGachaCommand("gacha", "menu", "Abre o menu do Gacha");
