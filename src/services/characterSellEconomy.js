const RARITY_BASE_VALUE = Object.freeze({
    Common: 35,
    Rare: 65,
    Epic: 110,
    Legendary: 180,
    Mythic: 270
});

export function calculateCharacterSellPrice(character, owned = {}) {
    if (!character || typeof character !== "object") return 0;

    const level = Math.min(50, Math.max(1, Math.floor(Number(owned.level) || 1)));
    const hp = Math.max(0, Number(character.hp) || 0);
    const atk = Math.max(0, Number(character.atk) || 0);
    const def = Math.max(0, Number(character.def) || 0);
    const rarityValue = RARITY_BASE_VALUE[character.rarity] || 35;

    // Atributos tornam o preço individual; cada nível acrescenta 2,5% ao valor base.
    const attributeValue = Math.floor(hp * 0.12 + atk * 1.5 + def * 0.8);
    const levelMultiplier = 1 + (level - 1) * 0.025;
    return Math.max(1, Math.floor((rarityValue + attributeValue) * levelMultiplier));
}

export function normalizeSellQuantity(value) {
    if (value === undefined || value === null || value === "") return 1;
    const quantity = Number(value);
    return Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null;
}

export function parseSellArguments(args, findCharacter) {
    const words = Array.isArray(args) ? args.map(value => String(value ?? "").trim()).filter(Boolean) : [];
    const fullQuery = words.join(" ").trim();
    if (!fullQuery) return { query: "", quantity: 1 };
    if (typeof findCharacter === "function" && findCharacter(fullQuery)) {
        return { query: fullQuery, quantity: 1 };
    }

    const last = words.at(-1);
    if (words.length > 1 && /^[-+]?\\d+$/.test(last)) {
        const query = words.slice(0, -1).join(" ").trim();
        if (query && typeof findCharacter === "function" && findCharacter(query)) {
            return { query, quantity: Number(last) };
        }
    }
    return { query: fullQuery, quantity: 1 };
}
