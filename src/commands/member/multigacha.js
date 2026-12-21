import { getWorld, getCharacters, findCharacter, RARITIES } from "../../services/multigachaCatalog.js";
import { calculateCharacterSellPrice, parseSellArguments } from "../../services/characterSellEconomy.js";
import { getProfile, unlockCharacter, daily, collection, character, equip, train, inventory, createChallenge, respondChallenge, battleAction, normalizeUserJid, sellCharacter } from "../../services/multigachaService.js";

const emoji = { Common: "⚪", Rare: "🟢", Epic: "🔵", Legendary: "🟠", Mythic: "🌟" };
const pendingSales = new Map();
const SALE_CONFIRMATION_TTL_MS = 60_000;
const money = n => Math.max(0, Number(n) || 0).toLocaleString("pt-BR");
async function actor(msg, sock) {
  const k = msg?.key || {}, list = [k.participantAlt, k.participant, msg?.participant, k.remoteJid].map(normalizeUserJid).filter(Boolean);
  const phone = list.find(x => x.endsWith("@s.whatsapp.net"));
  if (phone) return phone;
  for (const lid of list.filter(x => x.endsWith("@lid"))) {
    try {
      const v = normalizeUserJid(await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid));
      if (v?.endsWith("@s.whatsapp.net")) return v;
    } catch {}
    return lid;
  }
  return "";
}
const send = (sock, jid, msg, text, mentions = []) => sock.sendMessage(jid, { text, ...(mentions.length ? { mentions } : {}) }, { quoted: msg });

export function createMultiGachaCommand(worldId) {
  const world = getWorld(worldId);
  return {
    name: worldId,
    description: "RPG e coleção de " + world.name,
    async execute(sock, msg, args = []) {
      const jid = msg?.key?.remoteJid, user = await actor(msg, sock);
      if (!jid || !user) return;
      const action = String(args[0] || "menu").toLowerCase(), query = args.slice(1).join(" ").trim();
      try {
        if (action === "menu" || action === "ajuda") {
          const p = await getProfile(worldId, user), c = await collection(worldId, user);
          return send(sock, jid, msg, [
            `🎮 *${world.name.toUpperCase()}*`,
            `🪙 ${money(p.profile.coins)} moedas · 🧩 ${money(p.profile.shards)} fragmentos`,
            `📚 ${c.length}/${getCharacters(worldId).length} personagens · ⚔️ ${p.profile.equipped || "sem equipamento"}`,
            "",
            `.${worldId} personagens [página] · desbloquear NOME`,
            `.${worldId} colecao [página] · ficha NOME · equipar NOME`,
            `.${worldId} inventario · diario · treinar [NOME] · vender NOME [quantidade]`,
            `.${worldId} batalha @pessoa · batalha aceitar/recusar/atacar/habilidade/defender/fugir`,
            "Desbloqueios garantidos por preço fixo em moedas virtuais."
          ].join("\n"));
        }
        if (action === "personagens") {
          const page = Math.max(1, Math.floor(Number(args[1]) || 1)), all = getCharacters(worldId), size = 20, start = (page - 1) * size;
          if (start >= all.length) return send(sock, jid, msg, `Página inválida. Total: ${Math.ceil(all.length / size)}.`);
          return send(sock, jid, msg, [
            `📖 *CATÁLOGO ${world.short}* · página ${page}/${Math.ceil(all.length / size)}`,
            ...all.slice(start, start + size).map(c => `${emoji[c.rarity]} ${c.name} · ${RARITIES.find(r => r.name === c.rarity)?.label || c.rarity}`),
            "",
            `Para desbloquear: .${worldId} desbloquear NOME`
          ].join("\n"));
        }
        if (action === "desbloquear") {
          const r = await unlockCharacter(worldId, user, query);
          if (!r.ok) {
            if (r.reason === "owned") return send(sock, jid, msg, "Você já possui esse personagem.");
            if (r.reason === "coins") return send(sock, jid, msg, `Moedas insuficientes. Preço: ${money(r.price)} · saldo: ${money(r.profile.coins)}.`);
            return send(sock, jid, msg, `Personagem não encontrado. Consulte .${worldId} personagens.`);
          }
          return send(sock, jid, msg, `✨ *${r.character.name} desbloqueado!*
${emoji[r.character.rarity]} ${RARITIES.find(x => x.name === r.character.rarity)?.label} · custo ${money(r.price)} moedas
Saldo: ${money(r.profile.coins)}.`);
        }
        if (action === "vender") {
          const saleKey = worldId + ":" + user;
          const sub = String(args[1] || "").trim().toLowerCase();
          const pending = pendingSales.get(saleKey);

          if (sub === "cancelar" || sub === "cancel") {
            pendingSales.delete(saleKey);
            return send(sock, jid, msg, pending
              ? "🛑 Venda cancelada. Seu personagem continua na coleção."
              : "Não há venda aguardando confirmação.");
          }

          if (sub === "confirmar" || sub === "confirm") {
            if (!pending || pending.expiresAt < Date.now()) {
              pendingSales.delete(saleKey);
              return send(sock, jid, msg, `⏳ Não há venda pendente. Faça .${worldId} vender NOME novamente.`);
            }
            pendingSales.delete(saleKey);
            const r = await sellCharacter(worldId, user, pending.query, pending.quantity);
            if (!r.ok) {
              if (r.reason === "equipped") return send(sock, jid, msg, "Esse é seu personagem equipado. Equipe outro antes de vender a última cópia.");
              if (r.reason === "insufficient_count") return send(sock, jid, msg, `Você possui apenas ${r.available} cópia(s) desse personagem.`);
              if (r.reason === "not_owned") return send(sock, jid, msg, "Você ainda não possui esse personagem.");
              return send(sock, jid, msg, "Não consegui concluir a venda. Confira sua coleção e tente novamente.");
            }
            return send(sock, jid, msg, [
              `💰 *${r.character.name} vendido!*`,
              `⭐ Nível: ${r.character.level} · Quantidade: ${r.quantity}`,
              `🪙 Valor por cópia: ${money(r.pricePerUnit)} moedas`,
              `💵 Total recebido: *+${money(r.totalPrice)} moedas*`,
              `📚 Cópias restantes: ${r.remainingCount}`,
              `💰 Saldo: *${money(r.profile.coins)} moedas*`
            ].join("\n"));
          }

          const parsed = parseSellArguments(args.slice(1), query => findCharacter(worldId, query));
          const baseCharacter = findCharacter(worldId, parsed.query);
          if (!Number.isSafeInteger(parsed.quantity) || parsed.quantity < 1) {
            return send(sock, jid, msg, "A quantidade precisa ser um número inteiro positivo.");
          }
          if (!parsed.query || !baseCharacter) {
            return send(sock, jid, msg, `💰 Use .${worldId} vender NOME [quantidade].`);
          }

          const owned = await character(worldId, user, parsed.query);
          if (!owned || owned.owned === false) return send(sock, jid, msg, "Você ainda não possui esse personagem.");
          if (parsed.quantity > owned.count) {
            return send(sock, jid, msg, `Você possui apenas ${owned.count} cópia(s) desse personagem.`);
          }
          const profile = await getProfile(worldId, user);
          if (profile.profile.equipped === baseCharacter.id && parsed.quantity >= owned.count) {
            return send(sock, jid, msg, "Esse é seu personagem equipado. Equipe outro antes de vender a última cópia.");
          }

          const pricePerUnit = calculateCharacterSellPrice(baseCharacter, owned);
          const totalPrice = pricePerUnit * parsed.quantity;
          if (!Number.isSafeInteger(totalPrice)) return send(sock, jid, msg, "Não consegui calcular um valor seguro para essa venda.");

          pendingSales.set(saleKey, {
            query: parsed.query,
            quantity: parsed.quantity,
            expiresAt: Date.now() + SALE_CONFIRMATION_TTL_MS
          });

          return send(sock, jid, msg, [
            "🧾 *CONFIRMAR VENDA*",
            `Personagem: *${baseCharacter.name}* · Nv.${owned.level}`,
            `Quantidade: ${parsed.quantity} · Restarão: ${owned.count - parsed.quantity}`,
            `🪙 Valor por cópia: ${money(pricePerUnit)} moedas`,
            `💵 Total a receber: *${money(totalPrice)} moedas*`,
            "",
            `Confirme com *.${worldId} vender confirmar* ou desista com *.${worldId} vender cancelar*.`,
            "⏳ Esta proposta expira em 1 minuto."
          ].join("\n"));
        }
        if (action === "colecao") {
          const all = await collection(worldId, user), profile = (await getProfile(worldId, user)).profile;
          const page = Math.max(1, Math.floor(Number(args[1]) || 1)), size = 25, start = (page - 1) * size;
          if (start >= all.length && all.length) return send(sock, jid, msg, `Página inválida. Total: ${Math.ceil(all.length / size)}.`);
          return send(sock, jid, msg, all.length ? [
            `📚 *COLEÇÃO ${world.short}* (${all.length}/${getCharacters(worldId).length}) · página ${page}/${Math.max(1, Math.ceil(all.length / size))}`,
            ...all.slice(start, start + size).map(c => `${emoji[c.rarity]} ${c.name} · Nv.${c.level}${c.id === profile.equipped ? " · ⚔️ equipado" : ""}`)
          ].join("\n") : "Sua coleção está vazia. Consulte o catálogo e desbloqueie um personagem.");
        }
        if (action === "ficha") {
          const c = await character(worldId, user, query);
          if (!c) return send(sock, jid, msg, `Personagem não encontrado. Consulte .${worldId} personagens.`);
          return send(sock, jid, msg, [
            `${emoji[c.rarity]} *${c.name}*`,
            `❤️ HP ${c.hp} · ⚔️ ATK ${c.atk} · 🛡️ DEF ${c.def}`,
            `✨ ${c.skill}`,
            c.owned === false ? "🔒 Ainda não desbloqueado." : `⭐ Nv.${c.level} · XP ${c.xp}/100`
          ].join("\n"));
        }
        if (action === "equipar") {
          const r = await equip(worldId, user, query);
          return send(sock, jid, msg, r.ok ? `⚔️ ${r.character.name} equipado! HP ${r.character.hp} · ATK ${r.character.atk} · DEF ${r.character.def}` : "Personagem não encontrado ou não desbloqueado.");
        }
        if (action === "inventario") {
          const p = await inventory(worldId, user);
          return send(sock, jid, msg, [`🎒 *${world.name}*`, `🪙 ${money(p.coins)} moedas · 🧩 ${money(p.shards)} fragmentos`, `📚 ${p.unlocks} desbloqueios · 🏆 ${p.wins} vitórias / ${p.losses} derrotas`, `⚔️ Equipado: ${p.equipped || "nenhum"}`].join("\n"));
        }
        if (action === "diario") {
          const r = await daily(worldId, user);
          return send(sock, jid, msg, r.ok ? `🎁 +${r.reward} moedas e +${r.shards} fragmentos! Saldo: ${money(r.profile.coins)}.` : `⏳ Diário disponível em ${Math.ceil((r.resetAt - Date.now()) / 3600000)} hora(s).`);
        }
        if (action === "treinar") {
          const r = await train(worldId, user, query);
          return send(sock, jid, msg, r.ok ? `📈 ${r.character.name} Nv.${r.character.level}! HP ${r.character.hp} · ATK ${r.character.atk} · DEF ${r.character.def}` : "Treino exige um personagem desbloqueado, 50 moedas e 10 fragmentos. Limite: nível 50.");
        }
        if (action === "batalha") {
          const sub = String(args[1] || "").toLowerCase();
          if (["aceitar", "recusar"].includes(sub)) {
            const r = await respondChallenge(worldId, jid, user, sub === "aceitar");
            return send(sock, jid, msg, r.ok ? (r.rejected ? "Desafio recusado." : `⚔️ Batalha iniciada! Turno de @${r.battle.turn.split("@")[0]}.`) : "Não há desafio válido para você.");
          }
          if (["atacar", "habilidade", "defender", "fugir"].includes(sub)) {
            const r = await battleAction(worldId, jid, user, sub);
            if (!r.ok) return send(sock, jid, msg, "Ação inválida, turno incorreto ou batalha inexistente.");
            if (r.finished) return send(sock, jid, msg, `🏆 Vitória de @${r.winner.split("@")[0]}! Recompensa: 100 moedas para vencedor e 25 para o outro jogador.`, [r.winner]);
            return send(sock, jid, msg, r.defended ? "🛡️ Defesa preparada." : `💥 Dano no jogo: ${r.damage}. Próximo turno: @${r.battle.turn.split("@")[0]}.`);
          }
          if (sub === "status") return send(sock, jid, msg, "A batalha está ativa. Use atacar, habilidade, defender ou fugir no seu turno.");
          const mentions = msg?.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
          const target = mentions.map(normalizeUserJid).find(x => x && x !== user);
          if (!target) return send(sock, jid, msg, `Use .${worldId} batalha @pessoa para desafiar.`);
          const r = await createChallenge(worldId, jid, user, target);
          return send(sock, jid, msg, r.ok ? `⚔️ Desafio enviado para @${target.split("@")[0]}! Responda com .${worldId} batalha aceitar.` : (r.reason === "busy" ? "Você ou essa pessoa já participa de outra batalha deste gacha neste grupo." : "Equipe um personagem antes de desafiar."), [target]);
        }
        return send(sock, jid, msg, `Comando não reconhecido. Use .${worldId} para ver o menu.`);
      } catch (e) {
        console.error("[MultiRPG/" + worldId + "]", e?.message || e);
        return send(sock, jid, msg, "O minigame teve um erro. Tente novamente.");
      }
    }
  };
}
