import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-welcome-"));
process.env.WELCOME_SETTINGS_FILE = path.join(directory, "settings.json");

const {
    isWelcomeEnabled,
    setWelcomeEnabled,
    handleGroupWelcome
} = await import("../src/services/groupWelcome.js");

const firstGroup = "120363000000000001@g.us";
const secondGroup = "120363000000000002@g.us";
const participant = "559911111111@s.whatsapp.net";

test("welcome is disabled by default and settings are isolated per group", async () => {
    assert.equal(await isWelcomeEnabled(firstGroup), false);
    assert.equal(await isWelcomeEnabled(secondGroup), false);

    await setWelcomeEnabled(firstGroup, true);

    assert.equal(await isWelcomeEnabled(firstGroup), true);
    assert.equal(await isWelcomeEnabled(secondGroup), false);
});

test("welcome can be disabled again", async () => {
    await setWelcomeEnabled(firstGroup, false);
    assert.equal(await isWelcomeEnabled(firstGroup), false);
});

test("rejects private-chat JIDs", async () => {
    await assert.rejects(
        setWelcomeEnabled("559999999999@s.whatsapp.net", true),
        /grupos/
    );
});

test.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
});


test("sends a welcome message and mentions new participants when enabled", async () => {
    await setWelcomeEnabled(firstGroup, true);
    const sent = [];
    const sock = {
        user: { id: "559900000000:1@s.whatsapp.net" },
        sendMessage: async (...args) => sent.push(args)
    };

    const handled = await handleGroupWelcome(sock, {
        id: firstGroup,
        action: "add",
        participants: [participant]
    });

    assert.equal(handled, true);
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0][1].mentions, [participant]);
    assert.match(sent[0][1].text, /Boas-vindas/);
});

test("does not welcome disabled groups or non-add participant events", async () => {
    const sent = [];
    const sock = { sendMessage: async (...args) => sent.push(args) };

    assert.equal(await handleGroupWelcome(sock, {
        id: firstGroup,
        action: "add",
        participants: [participant]
    }), false);

    await setWelcomeEnabled(firstGroup, true);
    assert.equal(await handleGroupWelcome(sock, {
        id: firstGroup,
        action: "remove",
        participants: [participant]
    }), false);

    assert.equal(sent.length, 0);
});
