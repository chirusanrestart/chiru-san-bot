import test from "node:test";
import assert from "node:assert/strict";

process.env.GACHA_DB_FILE = ":memory:";

const [
    { default: autoStickerCommand },
    { default: welcomeCommand },
    { default: banCommand },
    { normalizeWhatsmeowMessage }
] = await Promise.all([
    import("../src/commands/admin/autosticker.js"),
    import("../src/commands/admin/bemvindo.js"),
    import("../src/commands/admin/ban.js"),
    import("../src/services/whatsmeowCompat.js")
]);

const groupJid = "120363000000000001@g.us";
const senderPhone = "5598999999999@s.whatsapp.net";
const senderLid = "123456789012345@lid";
const botLid = "987654321098765@lid";

function createMessage() {
    return {
        key: {
            remoteJid: groupJid,
            participant: senderPhone,
            participantAlt: senderLid,
            id: "ADMIN-TEST"
        },
        message: { conversation: ".test" }
    };
}

function createSocket() {
    const sent = [];
    return {
        sent,
        user: { id: botLid },
        async groupMetadata() {
            return {
                participants: [
                    {
                        id: senderLid,
                        lid: senderLid,
                        phoneNumber: senderPhone,
                        admin: "admin"
                    },
                    {
                        id: botLid,
                        lid: botLid,
                        phoneNumber: "5588888888888@s.whatsapp.net",
                        admin: "superadmin"
                    }
                ]
            };
        },
        async sendMessage(jid, content) {
            sent.push({ jid, content });
            return { key: { id: String(sent.length) } };
        }
    };
}

test(".autosticker recognizes an admin when the message PN matches participant.phoneNumber", async () => {
    const sock = createSocket();
    await autoStickerCommand.execute(sock, createMessage(), []);

    assert.match(sock.sent.at(-1).content.text, /Use:/);
    assert.doesNotMatch(sock.sent.at(-1).content.text, /Apenas administradores/);
});

test(".bemvindo recognizes an admin through the participant LID/phone aliases", async () => {
    const sock = createSocket();
    await welcomeCommand.execute(sock, createMessage(), ["invalid"]);

    assert.match(sock.sent.at(-1).content.text, /Use:/);
    assert.doesNotMatch(sock.sent.at(-1).content.text, /Apenas administradores/);
});

test(".ban recognizes the admin and proceeds to target validation", async () => {
    const sock = createSocket();
    await banCommand.execute(sock, createMessage());

    assert.match(sock.sent.at(-1).content.text, /Marque a pessoa/);
    assert.doesNotMatch(sock.sent.at(-1).content.text, /Só administradores/);
});

test("Whatsmeow compatibility preserves the alternate group participant JID", () => {
    const result = normalizeWhatsmeowMessage({
        info: {
            id: "MSG-ADMIN-1",
            chat: groupJid,
            sender: senderPhone,
            senderAlt: senderLid,
            isFromMe: false,
            isGroup: true
        },
        message: { conversation: ".autosticker on" }
    });

    assert.equal(result.key.participant, senderPhone);
    assert.equal(result.key.participantAlt, senderLid);
});
