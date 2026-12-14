import test from "node:test";
import assert from "node:assert/strict";
import { GroupInactivityManager } from "../src/services/groupInactivity.js";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function createManager(timeoutMs = 40) {
    const sent = [];
    const sock = {
        async sendMessage(jid, content) {
            sent.push({ jid, content });
        }
    };

    return {
        manager: new GroupInactivityManager(sock, { timeoutMs }),
        sent
    };
}

test("tracks inactivity independently for each group", async () => {
    const { manager, sent } = createManager(50);
    const groupA = "120363000000000001@g.us";
    const groupB = "120363000000000002@g.us";

    manager.registerCommand(groupA);
    await wait(25);
    manager.registerCommand(groupB);
    await wait(30);

    assert.equal(manager.isInactive(groupA), true);
    assert.equal(manager.isInactive(groupB), false);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jid, groupA);

    manager.clear();
});

test("a command reactivates an inactive group and starts a fresh timer", async () => {
    const { manager, sent } = createManager(30);
    const group = "120363000000000003@g.us";

    manager.registerCommand(group);
    await wait(45);

    assert.equal(manager.isInactive(group), true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content.text, /qualquer comando/i);

    manager.registerCommand(group);
    assert.equal(manager.isInactive(group), false);

    await wait(45);
    assert.equal(manager.isInactive(group), true);
    assert.equal(sent.length, 2);

    manager.clear();
});

test("ignores private chats", () => {
    const { manager } = createManager();

    assert.equal(manager.registerCommand("559999999999@s.whatsapp.net"), false);
    assert.equal(manager.isInactive("559999999999@s.whatsapp.net"), false);

    manager.clear();
});
