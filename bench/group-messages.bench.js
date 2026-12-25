// Work done for every message the bot receives in a group: participation
// ranking, command parsing and dispatch, and per-group command limits.
import { beforeAll, describe, test } from "vitest";
import CommandHandler from "../src/handlers/CommandHandler.js";
import { isCommandEnabled, setCommandEnabled } from "../src/services/commandLimiter.js";
import {
    flushGroupRankings,
    getGroupRanking,
    recordGroupMessage
} from "../src/services/groupRanking.js";

const GROUP = "120363000000000001@g.us";
const MEMBER_COUNT = 300;
const BATCH_SIZE = 100;

const member = index => `55119${String(index).padStart(8, "0")}@s.whatsapp.net`;

// A mix close to a real group chat: mostly text, some commands, media and
// messages wrapped in ephemeral/view-once envelopes.
function buildMessage(index, groupJid = GROUP) {
    const payloads = [
        { conversation: `bom dia pessoal, mensagem ${index}` },
        { extendedTextMessage: { text: `respondendo a mensagem ${index - 1}` } },
        { conversation: ".ping" },
        { imageMessage: { caption: "olha isso" } },
        { ephemeralMessage: { message: { extendedTextMessage: { text: "mensagem temporária" } } } },
        { stickerMessage: {} },
        { viewOnceMessageV2: { message: { videoMessage: { caption: ".figsom" } } } },
        { audioMessage: {} },
        { reactionMessage: { text: "❤️" } },
        { conversation: ".ping com argumentos extras" }
    ];
    return {
        key: { remoteJid: groupJid, participant: member(index % MEMBER_COUNT), fromMe: false },
        pushName: `Membro ${index % MEMBER_COUNT}`,
        messageTimestamp: 1735689600 + index,
        message: payloads[index % payloads.length]
    };
}

const messages = Array.from({ length: BATCH_SIZE }, (_, index) => buildMessage(index));

describe("group ranking", () => {
    beforeAll(async () => {
        // Every member of the group has already spoken at least once.
        for (let index = 0; index < MEMBER_COUNT; index++) {
            await recordGroupMessage(buildMessage(index));
        }
        await flushGroupRankings();
    });

    test("recordGroupMessage", async ({ bench }) => {
        await bench(`record ${BATCH_SIZE} messages and flush`, async () => {
            for (const msg of messages) await recordGroupMessage(msg);
            await flushGroupRankings();
        }).run();
    });

    test("getGroupRanking", async ({ bench }) => {
        await bench(`top 10 of ${MEMBER_COUNT} members`, async () => {
            await getGroupRanking(GROUP, 10);
        }).run();
    });
});

describe("command limiter", () => {
    const groups = Array.from({ length: 20 }, (_, index) => `1203630000000001${String(index).padStart(2, "0")}@g.us`);
    const lookups = Array.from({ length: BATCH_SIZE }, (_, index) => [
        groups[index % groups.length],
        ["ping", "figsom", "gacha", "rank", "mp3"][index % 5]
    ]);

    beforeAll(async () => {
        for (const [index, group] of groups.entries()) {
            await setCommandEnabled(group, "figsom", index % 2 === 0);
            await setCommandEnabled(group, "mp3", false);
        }
    });

    test("isCommandEnabled", async ({ bench }) => {
        await bench(`${BATCH_SIZE} lookups across 20 groups`, async () => {
            for (const [group, command] of lookups) await isCommandEnabled(group, command);
        }).run();
    });
});

describe("command handler", () => {
    const sock = { sendMessage: async () => ({ key: {} }) };
    const handler = new CommandHandler(sock);
    let executed = 0;
    handler.commands.set("ping", {
        name: "ping",
        category: "member",
        execute: async () => { executed++; }
    });

    test("handle", async ({ bench }) => {
        await bench(`handle ${BATCH_SIZE} group messages`, async () => {
            for (const msg of messages) await handler.handle(msg);
        }).run();
        if (!executed) throw new Error("the ping command never ran");
    });
});
