import { ensureGachaProfile, normalizeUserJid } from "./gachaService.js";
import { mutateGachaState } from "./gachaStore.js";

export const SANS_SHOP_ROTATION_MS = 4 * 60 * 60 * 1000;

export const SANS_ITEMS = Object.freeze([
    { id: "pocao-pequena", name: "Poção Pequena", rarity: "Common", type: "heal", value: 30, price: 60, description: "Recupera 30% do HP máximo." },
    { id: "pocao-grande", name: "Poção Grande", rarity: "Rare", type: "heal", value: 50, price: 125, description: "Recupera 50% do HP máximo." },
    { id: "elixir-real", name: "Elixir Real", rarity: "Legendary", type: "heal", value: 85, price: 320, description: "Recupera 85% do HP máximo." },
    { id: "pedra-defesa", name: "Pedra de Defesa", rarity: "Common", type: "defense", value: 1, price: 55, description: "Reduz pela metade o próximo dano recebido." },
    { id: "escudo-real", name: "Escudo Real", rarity: "Epic", type: "defense", value: 1, price: 190, description: "Reduz pela metade o próximo dano recebido." },
    { id: "doce-energia", name: "Doce de Energia", rarity: "Common", type: "attack", value: 12, price: 65, description: "Adiciona 12 de dano ao próximo ataque." },
    { id: "cristal-forca", name: "Cristal de Força", rarity: "Rare", type: "attack", value: 24, price: 145, description: "Adiciona 24 de dano ao próximo ataque." },
    { id: "nucleo-destruicao", name: "Núcleo de Destruição", rarity: "Legendary", type: "attack", value: 45, price: 340, description: "Adiciona 45 de dano ao próximo ataque." },
    { id: "erva-revigorante", name: "Erva Revigorante", rarity: "Epic", type: "heal", value: 65, price: 205, description: "Recupera 65% do HP máximo." }
]);

function normalizeItemQuery(value) {
    return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

export function getSansItem(query) {
    const normalized = normalizeItemQuery(query);
    if (!normalized) return null;
    const item = SANS_ITEMS.find(entry =>
        entry.id === normalized ||
        normalizeItemQuery(entry.name) === normalized
    );
    return item ? { ...item } : null;
}

export function getSansShop(now = Date.now()) {
    const timestamp = Number(now);
    if (!Number.isFinite(timestamp) || timestamp < 0) throw new RangeError("Horário da loja inválido.");
    const rotation = Math.floor(timestamp / SANS_SHOP_ROTATION_MS);
    const startAt = rotation * SANS_SHOP_ROTATION_MS;
    const offset = rotation % SANS_ITEMS.length;
    const items = Array.from({ length: 5 }, (_, index) =>
        ({ ...SANS_ITEMS[(offset + index * 2) % SANS_ITEMS.length] })
    );
    return { rotation, startedAt: startAt, resetsAt: startAt + SANS_SHOP_ROTATION_MS, items };
}

export async function buySansItem(userJid, itemQuery, quantity = 1, now = Date.now()) {
    const user = normalizeUserJid(userJid);
    if (!user) return { ok: false, reason: "invalid_user" };
    const amount = Number(quantity);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 99) return { ok: false, reason: "invalid_quantity" };
    const item = getSansItem(itemQuery);
    if (!item) return { ok: false, reason: "unknown_item" };
    const shop = getSansShop(now);
    if (!shop.items.some(entry => entry.id === item.id)) {
        return { ok: false, reason: "not_in_stock", resetsAt: shop.resetsAt };
    }
    return mutateGachaState(state => {
        const profile = ensureGachaProfile(state, user);
        const total = item.price * amount;
        if (!Number.isSafeInteger(total)) return { ok: false, reason: "invalid_value" };
        if ((Number(profile.coins) || 0) < total) {
            return { ok: false, reason: "insufficient_coins", required: total, profile: structuredClone(profile) };
        }
        if (!profile.inventory || typeof profile.inventory !== "object" || Array.isArray(profile.inventory)) {
            profile.inventory = {};
        }
        profile.coins -= total;
        profile.inventory[item.id] = Math.max(0, Math.floor(Number(profile.inventory[item.id]) || 0)) + amount;
        return {
            ok: true, item, quantity: amount, spentCoins: total,
            profile: structuredClone(profile), shopResetsAt: shop.resetsAt
        };
    }, { shouldPersist: result => result?.ok === true });
}
