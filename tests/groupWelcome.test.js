import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "chiru-group-welcome-"));
const databasePath = path.join(directory, "chiru.sqlite");
process.env.CHIRU_DB_PATH = databasePath;
process.env.WELCOME_SETTINGS_FILE = path.join(directory, "no-legacy-welcome.json");

const { openDatabase, closeDatabase } = await import("../src/database/client.js");
await openDatabase({ path: databasePath });
const welcome = await import("../src/services/groupWelcome.js");

after(async () => {
    await closeDatabase();
    await fs.rm(directory, { recursive: true, force: true });
});

test("welcome defaults to disabled and can be enabled or disabled per group", async () => {
    const firstGroup = "120363000000000001@g.us";
    const secondGroup = "120363000000000002@g.us";

    assert.equal(await welcome.isWelcomeEnabled(firstGroup), false);
    assert.equal(await welcome.isWelcomeEnabled(secondGroup), false);

    await welcome.setWelcomeEnabled(firstGroup, true);
    assert.equal(await welcome.isWelcomeEnabled(firstGroup), true);
    assert.equal(await welcome.isWelcomeEnabled(secondGroup), false);

    await welcome.setWelcomeEnabled(firstGroup, false);
    assert.equal(await welcome.isWelcomeEnabled(firstGroup), false);
});
