import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export async function openSqliteTestDatabase(prefix = "chiru-test-") {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    const databasePath = path.join(directory, "chiru.sqlite");
    const previousPath = process.env.CHIRU_DB_PATH;
    process.env.CHIRU_DB_PATH = databasePath;

    const client = await import("../../src/database/client.js");
    await client.openDatabase({ path: databasePath });

    let closed = false;
    return {
        directory,
        databasePath,
        close: async () => {
            if (closed) return;
            closed = true;
            await client.closeDatabase();
            await fs.rm(directory, { recursive: true, force: true });
            if (previousPath === undefined) delete process.env.CHIRU_DB_PATH;
            else process.env.CHIRU_DB_PATH = previousPath;
        }
    };
}
