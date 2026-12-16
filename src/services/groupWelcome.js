import fs from "node:fs/promises";
import path from "node:path";

const settingsPath = path.resolve(process.env.WELCOME_SETTINGS_FILE || "data/group-welcome.json");
let writeQueue = Promise.resolve();

async function readSettings() {
    try {
        const parsed = JSON.parse(await fs.readFile(settingsPath, "utf8"));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
        if (error.code === "ENOENT") return {};
        throw error;
    }
}

async function saveSettings(settings) {
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    const temporaryPath = settingsPath + ".tmp";
    await fs.writeFile(temporaryPath, JSON.stringify(settings, null, 2) + "\n", "utf8");
    await fs.rename(temporaryPath, settingsPath);
}

export async function isWelcomeEnabled(groupJid) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) return false;
    return (await readSettings())[groupJid] === true;
}

export async function setWelcomeEnabled(groupJid, enabled) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) throw new Error("As boas-vindas só podem ser configuradas em grupos.");
    const operation = writeQueue.then(async () => {
        const settings = await readSettings();
        settings[groupJid] = Boolean(enabled);
        await saveSettings(settings);
    });
    writeQueue = operation.catch(() => {});
    await operation;
}


function normalizeParticipantJid(value) {
    if (typeof value !== "string") return null;
    const separator = value.lastIndexOf("@");
    if (separator <= 0 || separator === value.length - 1) return null;
    const user = value.slice(0, separator).split(":")[0];
    const server = value.slice(separator + 1);
    return user && server ? `${user}@${server}` : null;
}

export async function handleGroupWelcome(sock, update) {
    const groupJid = update?.id;
    if (
        typeof groupJid !== "string" ||
        !groupJid.endsWith("@g.us") ||
        update.action !== "add" ||
        !(await isWelcomeEnabled(groupJid))
    ) {
        return false;
    }

    const ownJid = normalizeParticipantJid(sock?.user?.id);
    const participants = [...new Set(
        (update.participants || [])
            .map(normalizeParticipantJid)
            .filter(jid => jid && jid !== ownJid)
    )];

    if (!participants.length) return false;

    const mentions = participants.map(jid => `@${jid.split("@")[0]}`);
    const text = participants.length === 1
        ? `🌸 *Boas-vindas ao grupo!*\n\n💗 Seja bem-vindo(a), ${mentions[0]}!\n✨ Esperamos que se divirta por aqui!`
        : `🌸 *Boas-vindas ao grupo!*\n\n💗 Recebam ${mentions.join(", ")} com carinho!\n✨ Esperamos que se divirtam por aqui!`;

    await sock.sendMessage(groupJid, { text, mentions: participants });
    return true;
}
