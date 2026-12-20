import { requestDatabase } from "../database/client.js";

export async function isGroupEnabled(groupJid) {
    const value = await requestDatabase("group.setting.get", {
        groupJid,
        settingKey: "bot_enabled"
    });
    return value === null ? true : value;
}

export async function setGroupEnabled(groupJid, enabled) {
    return requestDatabase("group.setting.set", {
        groupJid,
        settingKey: "bot_enabled",
        enabled: Boolean(enabled)
    });
}
