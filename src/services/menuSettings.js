import { requestDatabase } from "../database/client.js";

export async function getMenuName(groupJid) {
    return requestDatabase("menu.name.get", { groupJid });
}

export async function setMenuName(groupJid, menuName) {
    return requestDatabase("menu.name.set", { groupJid, menuName });
}
