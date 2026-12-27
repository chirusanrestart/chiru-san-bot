import path from "node:path";
import fs from "node:fs/promises";
import { getMenuName } from "../../services/menuSettings.js";

const MENU_CATEGORIES = [
    { id: "downloads", title: "📥 DOWNLOADS", commands: new Set(["mp3", "mp4", "pinterest", "pin", "yt3", "yt4", "nord"]) },
    { id: "ai", title: "🤖 INTELIGÊNCIA ARTIFICIAL", commands: new Set(["ia", "ia2", "ia3", "list-ia", "falar", "memoria", "novaconversa"]) },
    { id: "gacha", title: "🎰 GACHAS E PERSONAGENS", commands: new Set(["gacha", "gachainfo", "genshin", "tof", "zzz", "invocar", "invocar10", "colecao", "ficha", "equipar", "inventario", "diario", "treinar", "rankgacha", "vender"]) },
    { id: "stickers", title: "🖼️ FIGURINHAS E PACKS", commands: new Set(["s", "figsom", "pack", "megapack", "megapacklista", "metapack", "nomefig", "nomepack", "autor", "autorpack", "autostickerpv", "autosticker"]) },
    { id: "social", title: "💞 SOCIAL E DIVERSÃO", commands: new Set(["casar", "divorcio", "traicao", "amante", "ship", "perfil", "personagem", "personagens", "batalha"]) },
    { id: "tools", title: "🧰 FERRAMENTAS E UTILIDADES", commands: new Set(["hd", "hd2", "hd3", "hd4", "hd5", "hd6", "upscale", "upscale2", "toimg", "togif", "encurtar", "ping", "status", "diagnostico", "identificador", "lote", "meta"]) },
    { id: "games", title: "🎮 JOGOS E RANKINGS", commands: new Set(["rank", "ship", "batalha", "treinar"]) },
    { id: "other", title: "✨ OUTROS COMANDOS", commands: new Set() }
];

function getMenuCategory(commandName) {
    return MENU_CATEGORIES.find(category => category.commands.has(commandName))?.id || "other";
}

export default {
    name: "menu",
    description: "Mostra todos os comandos",

    async execute(sock, msg) {
        const commandHandler = msg.commandHandler;
        const jid = msg.key.remoteJid;
        const sender = msg.key.participant || jid;
        const number = sender.split("@")[0];
        const botName = await getMenuName();

        const commandsByCategory = Object.fromEntries(
            MENU_CATEGORIES.map(category => [category.id, []]).concat([["admin", []], ["owner", []]])
        );

        const seenCommands = new Set();

        for (const command of commandHandler.commands.values()) {
            if (seenCommands.has(command.name)) continue;
            seenCommands.add(command.name);

            const category = command.category === "admin" || command.category === "owner"
                ? command.category
                : getMenuCategory(command.name);

            if (!commandsByCategory[category]) continue;
            commandsByCategory[category].push({
                name: command.name,
                description: command.description || "Sem descrição"
            });
        }

        // mp3 e mp4 são comandos internos do handler, não módulos carregados.
        for (const name of ["mp3", "mp4"]) {
            if (!seenCommands.has(name)) {
                commandsByCategory.downloads.push({
                    name,
                    description: name === "mp3" ? "Baixa áudio de um link" : "Baixa vídeo de um link"
                });
            }
        }

        let menu = `╭━━━〔 🌸 ${botName} 〕━━━╮
│
│ 💗 Olá, @${number}!
│ ✨ Seja bem-vinda ao meu menuzinho!
│
╰━━━━━━━━━━━━━━━━━━━━━━╯

`;

        for (const category of MENU_CATEGORIES) {
            const commands = commandsByCategory[category.id];
            if (!commands.length) continue;

            commands.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
            menu += `╭───〔 ${category.title} 〕───╮\n`;
            commands.forEach((command, index) => {
                const prefix = index === commands.length - 1 ? "└" : "├";
                menu += `│ ${prefix} .${command.name} • ${command.description}\n`;
            });
            menu += `╰────────────────────╯\n\n`;
        }

        for (const [category, title] of [["admin", "🛡️ ADMINISTRAÇÃO"], ["owner", "👑 DONA"]]) {
            const commands = commandsByCategory[category];
            if (!commands.length) continue;

            commands.sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
            menu += `╭───〔 ${title} 〕───╮\n`;
            commands.forEach((command, index) => {
                const prefix = index === commands.length - 1 ? "└" : "├";
                menu += `│ ${prefix} .${command.name} • ${command.description}\n`;
            });
            menu += `╰────────────────────╯\n\n`;
        }

        menu += `🌸 Use .menu sempre que quiser ver os comandos!
💗 Feito com carinho pela Chiru-san`;

        const menuImagePath = path.join(process.cwd(), "assets", "bot", "menu.jpg");
        let menuImage;
        try {
            menuImage = await fs.readFile(menuImagePath);
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }

        if (menuImage?.length) {
            await sock.sendMessage(jid, {
                image: menuImage,
                caption: menu,
                mentions: [sender]
            });
        } else {
            await sock.sendMessage(jid, {
                text: menu,
                mentions: [sender]
            });
        }
    }
};
