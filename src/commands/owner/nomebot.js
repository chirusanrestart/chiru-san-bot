export default {
    name: "nomebot",
    description: "Altera o nome do perfil do bot",
    category: "owner",
    ownerOnly: true,

    async execute(sock, msg, args) {
        const jid = msg.key?.remoteJid;
        const reply = text => sock.sendMessage(jid, { text }, { quoted: msg });
        const name = args.join(" ").trim();

        if (!name) {
            await reply("📌 Informe o novo nome.\nExemplo: .nomebot Chiru-san Bot");
            return;
        }

        try {
            await sock.updateProfileName(name);
            await reply(`✅ Nome do perfil atualizado para: *${name}*`);
        } catch (error) {
            console.error("Falha no comando .nomebot:", error?.message || error);
            await reply("❌ Não consegui alterar o nome do perfil do bot.");
        }
    }
};
