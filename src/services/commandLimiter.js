import { requestDatabase } from "../database/client.js";

function normalizeCommandName(commandName) {
    if (typeof commandName !== "string") return "";
    return commandName
        .trim()
        .replace(/^\./, "")
        .toLowerCase();
}

export async function isCommandEnabled(groupJid, commandName) {
    if (typeof groupJid !== "string" || !groupJid.endsWith("@g.us")) {
        return true;
    }

    const normalizedName = normalizeCommandName(commandName);
    if (!normalizedName) return true;

    return requestDatabase("command.enabled.get", {
        groupJid,
        commandName: normalizedName
    });
}

export async function setCommandEnabled(groupJid, commandName, enabled) {
    if (
        typeof groupJid !== "string" ||
        !/^\d+(?:-\d+)?@g\.us$/.test(groupJid)
    ) {
        throw new Error("O identificador informado não é um JID de grupo.");
    }

    const normalizedName = normalizeCommandName(commandName);
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(normalizedName)) {
        throw new Error("Nome do comando inválido.");
    }

    await requestDatabase("command.enabled.set", {
        groupJid,
        commandName: normalizedName,
        enabled: Boolean(enabled)
    });
}

export async function getGroupCommandLimits(groupJid) {
    if (typeof groupJid !== "string" || !/^\d+(?:-\d+)?@g\.us$/.test(groupJid)) {
        return {};
    }

    return requestDatabase("command.enabled.get_group", { groupJid });
}
