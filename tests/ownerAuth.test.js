import test from "node:test";
import assert from "node:assert/strict";
import { isOwnerMessage } from "../src/services/ownerAuth.js";

test("reconhece o dono quando o JID contém identificador de dispositivo", async () => {
    process.env.OWNER_NUMBER = "+55 (98) 99999-9999";
    const msg = {
        key: {
            remoteJid: "5598999999999:1@s.whatsapp.net"
        }
    };

    assert.equal(await isOwnerMessage(msg), true);
});

test("resolve um LID pelo mapeamento do Baileys quando o JID alternativo não veio", async () => {
    process.env.OWNER_NUMBER = "5598999999999";
    const calls = [];
    const sock = {
        signalRepository: {
            lidMapping: {
                async getPNForLID(lid) {
                    calls.push(lid);
                    return "5598999999999:0@s.whatsapp.net";
                }
            }
        }
    };
    const msg = {
        key: {
            remoteJid: "123456789012345@lid"
        }
    };

    assert.equal(await isOwnerMessage(msg, sock), true);
    assert.deepEqual(calls, ["123456789012345@lid"]);
});

test("não autoriza um número diferente nem quando o mapeamento retorna outro PN", async () => {
    process.env.OWNER_NUMBER = "5598999999999";
    const sock = {
        signalRepository: {
            lidMapping: {
                async getPNForLID() {
                    return "5511999999999@s.whatsapp.net";
                }
            }
        }
    };

    assert.equal(await isOwnerMessage({ key: { remoteJid: "123@lid" } }, sock), false);
});

test("falha fechada quando o LID não pode ser resolvido", async () => {
    process.env.OWNER_NUMBER = "5598999999999";
    const sock = {
        signalRepository: {
            lidMapping: {
                async getPNForLID() {
                    throw new Error("mapping unavailable");
                }
            }
        }
    };

    assert.equal(await isOwnerMessage({ key: { remoteJid: "123@lid" } }, sock), false);
});

test("resolve o participante LID de um grupo pelo mapeamento do Baileys", async () => {
    process.env.OWNER_NUMBER = "5598999999999";
    const calls = [];
    const sock = {
        signalRepository: {
            lidMapping: {
                async getPNForLID(lid) {
                    calls.push(lid);
                    return "5598999999999@s.whatsapp.net";
                }
            }
        }
    };
    const msg = {
        key: {
            remoteJid: "120363000000000000@g.us",
            participant: "123456789012345:2@lid"
        }
    };

    assert.equal(await isOwnerMessage(msg, sock), true);
    assert.deepEqual(calls, ["123456789012345@lid"]);
});
