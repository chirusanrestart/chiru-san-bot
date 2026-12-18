import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "chiru-owner-panel-")
);
process.env.COMMAND_LIMITS_FILE = path.join(temporaryDirectory, "command-limits.json");
process.env.RANK_COMMAND_LIMITS_FILE = path.join(temporaryDirectory, "rank-command-limits.json");
process.env.OWNER_NUMBER = "559911223344";

const groupStatePath = path.resolve("data/group-states.json");
let originalGroupStateContents = null;
try {
    originalGroupStateContents = await fs.readFile(groupStatePath);
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}

const [
    { default: CommandHandler },
    { default: panel },
    commandLimiter,
    rankLimiter,
    groupState
] = await Promise.all([
    import("../src/handlers/CommandHandler.js"),
    import("../src/commands/owner/painel.js"),
    import("../src/services/commandLimiter.js"),
    import("../src/services/rankCommandLimiter.js"),
    import("../src/services/groupState.js")
]);

const groupA = "120363000000000011@g.us";
const groupB = "120363000000000012@g.us";
const ownerJid = "559911223344@s.whatsapp.net";

function createSocket() {
    const sent = [];
    return {
        sent,
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: String(sent.length) } };
        }
    };
}

function createHandler(sock) {
    const handler = new CommandHandler(sock);
    const rank = {
        name: "rank",
        aliases: ["ranking"],
        async execute() {}
    };
    handler.commands.set("painel", panel);
    handler.commands.set("rank", rank);
    handler.commands.set("ranking", rank);
    handler.commands.set("play", { name: "play", async execute() {} });
    handler.commands.set("pack", { name: "pack", async execute() {} });
    handler.commands.set("off", { name: "off", async execute() {} });
    return handler;
}

function createMessage(text, remoteJid = groupA, participant = ownerJid) {
    return {
        key: { remoteJid, participant },
        message: { conversation: text }
    };
}

async function executePanel(text, groupJid = groupA) {
    const sock = createSocket();
    const handler = createHandler(sock);
    const msg = createMessage(text, groupJid);
    msg.commandHandler = handler;
    await panel.execute(sock, msg, text.replace(/^\.painel\s*/i, "").trim().split(/\s+/).filter(Boolean));
    return { sock, handler };
}

test("registers the panel as an owner-only command", () => {
    assert.equal(panel.name, "painel");
    assert.equal(panel.ownerOnly, true);
    assert.equal(panel.category, "owner");
});

test("shows the current group status and the default three-per-hour quota", async () => {
    const { sock } = await executePanel(".painel");

    assert.equal(sock.sent.length, 1);
    assert.match(sock.sent[0].content.text, /Rank/i);
    assert.match(sock.sent[0].content.text, /3 consultas/i);
    assert.match(sock.sent[0].content.text, /60 minutos/i);
});

test("turns Rank off and on for the current group", async () => {
    await executePanel(".painel rank off");
    assert.equal(await commandLimiter.isCommandEnabled(groupA, "rank"), false);

    await executePanel(".painel rank on");
    assert.equal(await commandLimiter.isCommandEnabled(groupA, "rank"), true);
    assert.equal(await commandLimiter.isCommandEnabled(groupB, "rank"), true);
});

test("resolves aliases to the canonical command before disabling", async () => {
    const { sock } = await executePanel(".painel comando ranking off");

    assert.equal(await commandLimiter.isCommandEnabled(groupA, "rank"), false);
    assert.match(sock.sent[0].content.text, /\.rank.*desativado/i);
});

test("maps generated pack aliases to the canonical pack command", async () => {
    const { sock } = await executePanel(".painel comando pack2 off");

    assert.equal(await commandLimiter.isCommandEnabled(groupA, "pack"), false);
    assert.match(sock.sent[0].content.text, /\.pack.*desativado/i);
});

test("supports the special media commands mp3 and mp4", async () => {
    const { sock } = await executePanel(".painel comando mp3 off");

    assert.equal(await commandLimiter.isCommandEnabled(groupA, "mp3"), false);
    assert.match(sock.sent[0].content.text, /mp3/i);
});

test("sets a custom quota and can turn the quota off", async () => {
    await executePanel(".painel ranklimite 5");
    assert.deepEqual(await rankLimiter.getRankLimitConfig(groupA), {
        limit: 5,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });

    await executePanel(".painel ranklimite off");
    assert.deepEqual(await rankLimiter.getRankLimitConfig(groupA), {
        limit: null,
        windowMs: 60 * 60 * 1000,
        isDefault: false
    });
});

test("rejects invalid quotas, unknown commands, and protected controls", async () => {
    const invalidQuota = await executePanel(".painel ranklimite 101");
    assert.match(invalidQuota.sock.sent[0].content.text, /1 e 100/i);

    const unknown = await executePanel(".painel comando inexistente off");
    assert.match(unknown.sock.sent[0].content.text, /não existe|desconhecido/i);

    const protectedCommand = await executePanel(".painel comando off off");
    assert.match(protectedCommand.sock.sent[0].content.text, /protegido|não pode ser desativado/i);
});

test("only operates inside groups", async () => {
    const { sock } = await executePanel(".painel", "559900000000@s.whatsapp.net");
    assert.match(sock.sent[0].content.text, /dentro de um grupo/i);
});

test("allows the owner to use the panel while the group bot is OFF", async () => {
    await groupState.setGroupEnabled(groupA, false);

    const sock = createSocket();
    const handler = createHandler(sock);
    await handler.handle(createMessage(".painel rank on"));

    assert.equal(await commandLimiter.isCommandEnabled(groupA, "rank"), true);
    assert.match(sock.sent.at(-1).content.text, /ligado|ativado/i);
    handler.groupInactivity.clear();
});

test("rejects a non-owner before executing the panel", async () => {
    const sock = createSocket();
    const handler = createHandler(sock);

    await handler.handle(
        createMessage(".painel rank off", groupA, "559900001111@s.whatsapp.net")
    );

    assert.match(sock.sent.at(-1).content.text, /exclusivo/i);
    assert.equal(await commandLimiter.isCommandEnabled(groupA, "rank"), true);
    handler.groupInactivity.clear();
});

test.after(async () => {
    if (originalGroupStateContents === null) {
        await fs.unlink(groupStatePath).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
    } else {
        await fs.writeFile(groupStatePath, originalGroupStateContents);
    }

    await fs.rm(temporaryDirectory, { recursive: true, force: true });
    delete process.env.OWNER_NUMBER;
});
