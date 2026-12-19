export const TOF_RARITIES = Object.freeze([
    { name: "SSR", cost: 1000, label: "SSR", emoji: "🟣" },
    { name: "SR", cost: 300, label: "SR", emoji: "🔵" }
]);

const simulacra = [
    { id: "fenrir", name: "Fenrir", rarity: "SSR", element: "Volt", role: "DPS", hp: 150, atk: 32, def: 20, skill: "Melodia do Caos", skillDescription: "Canaliza energia Volt em um ataque concentrado." },
    { id: "alyss", name: "Alyss", rarity: "SSR", element: "Gelo", role: "DPS", hp: 142, atk: 34, def: 18, skill: "Passo Dimensional", skillDescription: "Avança com uma sequência de energia congelante." },
    { id: "fiona", name: "Fiona", rarity: "SSR", element: "Alterado", role: "Suporte", hp: 165, atk: 29, def: 24, skill: "Maré Harmônica", skillDescription: "Libera uma onda de energia que fortalece a equipe." },
    { id: "claudia", name: "Claudia", rarity: "SSR", element: "Físico", role: "DPS", hp: 148, atk: 35, def: 19, skill: "Corte Ascendente", skillDescription: "Concentra energia física em um golpe preciso." },
    { id: "frigg", name: "Frigg", rarity: "SSR", element: "Gelo", role: "DPS", hp: 154, atk: 33, def: 21, skill: "Domínio Glacial", skillDescription: "Cria uma zona de energia gelada ao redor do campo." },
    { id: "saki-fuwa", name: "Saki Fuwa", rarity: "SSR", element: "Gelo", role: "Tanque", hp: 178, atk: 28, def: 29, skill: "Lâmina Serena", skillDescription: "Assume uma postura defensiva e responde com energia." },
    { id: "ruby", name: "Ruby", rarity: "SSR", element: "Fogo", role: "DPS", hp: 146, atk: 36, def: 17, skill: "Faísca Carmesim", skillDescription: "Dispara uma onda concentrada de energia flamejante." },
    { id: "liu-huo", name: "Liu Huo", rarity: "SSR", element: "Fogo", role: "DPS", hp: 150, atk: 35, def: 18, skill: "Chama Celeste", skillDescription: "Reúne calor em uma explosão controlada." },
    { id: "yu-lan", name: "Yu Lan", rarity: "SSR", element: "Gelo", role: "DPS", hp: 152, atk: 34, def: 19, skill: "Forma Fluida", skillDescription: "Alterna movimentos rápidos e uma onda de gelo." },
    { id: "ling-han", name: "Ling Han", rarity: "SSR", element: "Gelo", role: "DPS", hp: 156, atk: 34, def: 20, skill: "Vento Invernal", skillDescription: "Invoca uma corrente de energia congelante." },
    { id: "nan-yin", name: "Nan Yin", rarity: "SSR", element: "Alterado", role: "DPS", hp: 158, atk: 35, def: 22, skill: "Ressonância Abissal", skillDescription: "Comprime energia alterada em um impacto único." },
    { id: "mimi", name: "Mimi", rarity: "SSR", element: "Volt", role: "Tanque", hp: 182, atk: 30, def: 28, skill: "Pulso Trovejante", skillDescription: "Ergue uma barreira elétrica e libera um pulso." },
    { id: "fei-se", name: "Fei Se", rarity: "SSR", element: "Fogo", role: "DPS", hp: 151, atk: 36, def: 18, skill: "Dança das Brasas", skillDescription: "Executa uma sequência veloz de energia flamejante." },
    { id: "nemesis", name: "Nemesis", rarity: "SSR", element: "Volt", role: "Suporte", hp: 168, atk: 28, def: 25, skill: "Campo de Voltagem", skillDescription: "Projeta um campo elétrico de apoio." },
    { id: "lin", name: "Lin", rarity: "SSR", element: "Alterado", role: "DPS", hp: 157, atk: 34, def: 21, skill: "Luz do Crepúsculo", skillDescription: "Molda energia alterada em uma onda circular." },
    { id: "samir", name: "Samir", rarity: "SSR", element: "Volt", role: "DPS", hp: 143, atk: 37, def: 16, skill: "Rajada Elétrica", skillDescription: "Concentra energia Volt em uma sequência rápida." },
    { id: "zero", name: "Zero", rarity: "SSR", element: "Fogo", role: "Suporte", hp: 174, atk: 27, def: 27, skill: "Orbe Protetor", skillDescription: "Cria uma esfera de energia para proteger aliados." },
    { id: "shiro", name: "Shiro", rarity: "SSR", element: "Físico", role: "DPS", hp: 149, atk: 35, def: 20, skill: "Círculo de Precisão", skillDescription: "Concentra energia física em uma área delimitada." },
    { id: "cocoritter", name: "Cocoritter", rarity: "SSR", element: "Gelo", role: "Suporte", hp: 172, atk: 27, def: 26, skill: "Brisa Restauradora", skillDescription: "Libera energia gelada em apoio ao grupo." },
    { id: "crow", name: "Crow", rarity: "SSR", element: "Volt", role: "DPS", hp: 145, atk: 37, def: 17, skill: "Investida Relâmpago", skillDescription: "Avança em alta velocidade com energia elétrica." },
    { id: "huma", name: "Huma", rarity: "SSR", element: "Fogo", role: "Tanque", hp: 180, atk: 29, def: 29, skill: "Muralha Ígnea", skillDescription: "Ergue uma defesa reforçada por energia flamejante." },
    { id: "king", name: "King", rarity: "SSR", element: "Fogo", role: "DPS", hp: 151, atk: 36, def: 18, skill: "Coroa de Chamas", skillDescription: "Libera um arco de energia flamejante." },
    { id: "tsubasa", name: "Tsubasa", rarity: "SSR", element: "Gelo", role: "DPS", hp: 147, atk: 35, def: 18, skill: "Flecha Boreal", skillDescription: "Dispara uma rajada de energia congelante." },
    { id: "meryl", name: "Meryl", rarity: "SSR", element: "Gelo", role: "Tanque", hp: 184, atk: 28, def: 30, skill: "Bastião Congelado", skillDescription: "Forma uma defesa sólida de energia gelada." },
    { id: "lan", name: "Lan", rarity: "SSR", element: "Fogo", role: "Tanque", hp: 181, atk: 29, def: 29, skill: "Guarda Carmesim", skillDescription: "Cria uma proteção flamejante ao redor do time." },
    { id: "umi", name: "Umi", rarity: "SSR", element: "Físico", role: "DPS", hp: 150, atk: 35, def: 19, skill: "Trama Espectral", skillDescription: "Concentra energia física em uma sequência fluida." },
    { id: "annabella", name: "Annabella", rarity: "SSR", element: "Fogo", role: "DPS", hp: 146, atk: 37, def: 17, skill: "Mira Flamejante", skillDescription: "Canaliza energia flamejante em um disparo preciso." },
    { id: "lyra", name: "Lyra", rarity: "SSR", element: "Físico", role: "Suporte", hp: 175, atk: 28, def: 27, skill: "Ressonância Vital", skillDescription: "Emite uma onda energética que auxilia os aliados." },
    { id: "tian-lang", name: "Tian Lang", rarity: "SSR", element: "Volt", role: "DPS", hp: 153, atk: 36, def: 19, skill: "Tempestade Volt", skillDescription: "Canaliza uma tempestade elétrica de curta duração." },
    { id: "rubilia", name: "Rubilia", rarity: "SSR", element: "Volt", role: "DPS", hp: 148, atk: 36, def: 18, skill: "Lança Tempestuosa", skillDescription: "Conduz energia elétrica em um avanço." },
    { id: "icarus", name: "Icarus", rarity: "SSR", element: "Gelo", role: "DPS", hp: 149, atk: 35, def: 19, skill: "Órbita Gelada", skillDescription: "Reúne energia de gelo em uma órbita ofensiva." },
    { id: "gnonno", name: "Gnonno", rarity: "SSR", element: "Físico", role: "DPS", hp: 147, atk: 37, def: 17, skill: "Maré de Coral", skillDescription: "Libera energia física em uma sequência veloz." },
    { id: "yan-miao", name: "Yan Miao", rarity: "SSR", element: "Físico/Fogo", role: "DPS", hp: 152, atk: 37, def: 18, skill: "Ritmo Cortante", skillDescription: "Alterna impactos físicos e uma onda de calor." },
    { id: "plotti", name: "Plotti", rarity: "SSR", element: "Fogo/Físico", role: "DPS", hp: 148, atk: 38, def: 17, skill: "Traço Explosivo", skillDescription: "Concentra duas afinidades em um impacto energético." },
    { id: "yanuo", name: "Yanuo", rarity: "SSR", element: "Gelo/Volt", role: "DPS", hp: 151, atk: 37, def: 18, skill: "Espiral Boreal", skillDescription: "Combina gelo e eletricidade em uma espiral." },
    { id: "brevey", name: "Brevey", rarity: "SSR", element: "Volt/Gelo", role: "Suporte", hp: 170, atk: 29, def: 26, skill: "Sinfonia Dupla", skillDescription: "Harmoniza duas afinidades para apoiar a equipe." },
    { id: "zeke", name: "Zeke", rarity: "SSR", element: "Físico/Fogo", role: "DPS", hp: 158, atk: 36, def: 21, skill: "Vanguarda Ígnea", skillDescription: "Reúne força física e energia flamejante." },
    { id: "asuka", name: "Asuka", rarity: "SSR", element: "Físico", role: "Tanque", hp: 180, atk: 30, def: 29, skill: "Determinação Carmesim", skillDescription: "Fortalece a guarda e libera um contra-ataque." },
    { id: "yulan-variant", name: "Yu Lan (Forma Marcial)", rarity: "SSR", element: "Gelo", role: "DPS", hp: 154, atk: 34, def: 20, skill: "Postura Serena", skillDescription: "Assume uma postura de combate e concentra energia gelada." },

    { id: "bai-ling", name: "Bai Ling", rarity: "SR", element: "Físico", role: "DPS", hp: 118, atk: 23, def: 13, skill: "Foco Preciso", skillDescription: "Concentra energia física em um ataque direto." },
    { id: "ene", name: "Ene", rarity: "SR", element: "Gelo", role: "Tanque", hp: 145, atk: 17, def: 22, skill: "Guarda Fria", skillDescription: "Reforça a defesa com uma camada de energia gelada." },
    { id: "echo", name: "Echo", rarity: "SR", element: "Volt", role: "DPS", hp: 120, atk: 22, def: 14, skill: "Pulso Ecoante", skillDescription: "Libera uma onda curta de energia elétrica." },
    { id: "hilda", name: "Hilda", rarity: "SR", element: "Gelo", role: "DPS", hp: 119, atk: 22, def: 14, skill: "Rajada Boreal", skillDescription: "Dispara uma rajada de energia congelante." },
    { id: "pepper", name: "Pepper", rarity: "SR", element: "Volt", role: "Suporte", hp: 138, atk: 17, def: 20, skill: "Campo Restaurador", skillDescription: "Forma um pequeno campo de energia de apoio." }
];

export const TOF_SIMULACRA = Object.freeze(simulacra.map(item => Object.freeze(item)));

function normalizeName(value) {
    return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
}

export function getTofCatalog() {
    return TOF_SIMULACRA.map(item => ({ ...item }));
}

export function findTofSimulacrum(query) {
    const normalized = normalizeName(query);
    if (!normalized) return null;
    const item = TOF_SIMULACRA.find(character =>
        normalizeName(character.id) === normalized ||
        normalizeName(character.name) === normalized
    );
    return item ? { ...item } : null;
}

export function getTofRarity(name) {
    const rarity = TOF_RARITIES.find(item => item.name === String(name ?? "").toUpperCase());
    return rarity ? { ...rarity } : null;
}
