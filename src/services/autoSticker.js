import { requestDatabase } from "../database/client.js";

export async function isEnabled(groupJid) {
    const value = await requestDatabase("group.setting.get", {
        groupJid,
        settingKey: "autosticker_enabled"
    });
    return value === null ? false : value;
}

export async function enable(groupJid) {
    return requestDatabase("group.setting.set", {
        groupJid,
        settingKey: "autosticker_enabled",
        enabled: true
    });
}

export async function disable(groupJid) {
    return requestDatabase("group.setting.set", {
        groupJid,
        settingKey: "autosticker_enabled",
        enabled: false
    });
}
