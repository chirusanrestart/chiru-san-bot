// Runs before each benchmark file. Points every store at an empty temporary
// directory and keeps SQLite in memory, so benchmarks never read or change the
// bot's real data/ files and never measure disk I/O.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "chiru-bench-"));
const file = name => path.join(directory, name);

Object.assign(process.env, {
    GACHA_DB_FILE: ":memory:",
    GACHA_DATA_FILE: file("gacha.json"),
    MULTIGACHA_DATA_FILE: file("multigacha.json"),
    COMMAND_LIMITS_FILE: file("command-limits.json"),
    GROUP_RANKINGS_FILE: file("group-rankings.json"),
    GROUP_STATES_FILE: file("group-states.json"),
    RANK_COMMAND_LIMITS_FILE: file("rank-command-limits.json"),
    RELATIONSHIP_DATA_FILE: file("relationships.json"),
    WELCOME_SETTINGS_FILE: file("group-welcome.json"),
    MENU_SETTINGS_FILE: file("menu-settings.json"),
    AUTOSTICKER_SETTINGS_FILE: file("autosticker.json"),
    MEGAPACK_DATA_DIR: directory
});
