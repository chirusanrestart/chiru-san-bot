import { after } from "node:test";
import { openSqliteTestDatabase } from "./helpers/openSqliteTestDatabase.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const temporaryDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "chiru-command-handler-")
);

process.env.COMMAND_LIMITS_FILE = path.join(
    temporaryDirectory,
    "command-limits.json"
);

const [
    { default: CommandHandler },
    { setCommandEnabled }
] = await Promise.all([
    import("../src/handlers/CommandHandler.js"),
    import("../src/services/commandLimiter.js")
]);

const groupJid = "120363000000000010@g.us";
const privateJid = "559999999999@s.whatsapp.net";
const groupStatePath = path.resolve("data/group-states.json");
let originalGroupStateContents = null;

try {
    originalGroupStateContents = await fs.readFile(groupStatePath);
} catch (error) {
    if (error.code !== "ENOENT") throw error;
}

function createHarness() {
    const sent = [];
    const sock = {
        async sendMessage(jid, content, options) {
            sent.push({ jid, content, options });
            return { key: { id: String(sent.length) } };
        }
    };

    return {
        handler: new CommandHandler(sock),
        sent
    };
}

function createMessage(text, remoteJid = groupJid) {
    return {
        key: {
            remoteJid,
            participant: "559999999999@s.whatsapp.net"
        },
        message: {
            conversation: text
        }
    };
}

const sqliteTestDatabase = await openSqliteTestDatabase("chiru-command-handler-");
after(async () => sqliteTestDatabase.close());

test("blocks a registered command disabled for this group", async () => {
    const { handler, sent } = createHarness();
    let executions = 0;

    handler.commands.set("play", {
        name: "play",
        async execute() {
            executions++;
        }
    });

    await setCommandEnabled(groupJid, "play", false);
    await handler.handle(createMessage(".play example"));

    assert.equal(executions, 0);
    assert.match(sent.at(-1)?.content?.text || "", /desativado/i);
    assert.match(sent.at(-1)?.content?.text || "", /play/i);
});

test("checks aliases against their canonical command name", async () => {
    const { handler, sent } = createHarness();
    let executions = 0;

    handler.commands.set("pack", {
        name: "pack",
        async execute() {
            executions++;
        }
    });

    await setCommandEnabled(groupJid, "pack", false);
    await handler.handle(createMessage(".pack2 personagem"));

    assert.equal(executions, 0);
    assert.match(sent.at(-1)?.content?.text || "", /desativado/i);
});

test("blocks special media commands before starting a download", async () => {
    const { handler, sent } = createHarness();

    await setCommandEnabled(groupJid, "mp3", false);
    await handler.handle(createMessage(".mp3"));

    assert.equal(sent.length, 1);
    assert.match(sent[0]?.content?.text || "", /desativado/i);
    assert.doesNotMatch(sent[0]?.content?.text || "", /Envie o link/i);
});

test("applies the limiter to registered .mp3 and .mp4 commands", async () => {
    for (const commandName of ["mp3", "mp4"]) {
        const { handler, sent } = createHarness();
        let executions = 0;

        handler.commands.set(commandName, {
            name: commandName,
            async execute() {
                executions++;
            }
        });

        await setCommandEnabled(groupJid, commandName, false);
        await handler.handle(createMessage("." + commandName + " exemplo"));

        assert.equal(executions, 0, "." + commandName + " não deve executar");
        assert.match(
            sent.at(-1)?.content?.text || "",
            new RegExp(commandName + ".*desativado", "i")
        );
    }
});

test("keeps private-chat commands unaffected by group settings", async () => {
    const { handler } = createHarness();
    let executions = 0;

    handler.commands.set("play", {
        name: "play",
        async execute() {
            executions++;
        }
    });

    await setCommandEnabled(groupJid, "play", false);
    await handler.handle(createMessage(".play", privateJid));

    assert.equal(executions, 1);
});

test("keeps .identificador available when the bot and its limiter entry are OFF", async () => {
    const { setGroupEnabled } = await import("../src/services/groupState.js");
    const { default: identifierCommand } = await import("../src/commands/member/identificador.js");

    await setGroupEnabled(groupJid, false);
    await setCommandEnabled(groupJid, "identificador", false);

    const { handler, sent } = createHarness();
    handler.commands.set("identificador", identifierCommand);

    await handler.handle(createMessage(".identificador"));

    assert.equal(sent.length, 1);
    assert.match(sent[0]?.content?.text || "", /120363000000000010@g\.us/);
});

test.after(async () => {
    if (originalGroupStateContents === null) {
        await fs.unlink(groupStatePath).catch(error => {
            if (error.code !== "ENOENT") throw error;
        });
    } else {
        await fs.writeFile(groupStatePath, originalGroupStateContents);
    }

    await fs.rm(temporaryDirectory, {
        recursive: true,
        force: true
    });
});
