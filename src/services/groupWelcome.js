import { requestDatabase } from "../database/client.js";

export async function isWelcomeEnabled(groupJid) {
    const value = await requestDatabase("group.setting.get", {
        groupJid,
        settingKey: "welcome_enabled"
    });
    return value === null ? false : value;
}

export async function setWelcomeEnabled(groupJid, enabled) {
    return requestDatabase("group.setting.set", {
        groupJid,
        settingKey: "welcome_enabled",
        enabled: Boolean(enabled)
    });
}
