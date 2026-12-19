import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ignoredDirectories = new Set([".git", "node_modules"]);
const supportedExtensions = new Set([".js", ".mjs", ".cjs"]);
const files = [];

async function collect(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
        const fullPath = path.join(directory, entry.name);

        if (entry.isDirectory()) {
            if (!ignoredDirectories.has(entry.name)) {
                await collect(fullPath);
            }
            continue;
        }

        if (entry.isFile() && supportedExtensions.has(path.extname(entry.name))) {
            files.push(fullPath);
        }
    }
}

await collect(".");

const sortedFiles = files.sort();
let failures = 0;

for (const file of sortedFiles) {
    const result = spawnSync(process.execPath, ["--check", file], {
        encoding: "utf8",
        maxBuffer: 1024 * 1024
    });

    if (result.error || result.status !== 0) {
        failures++;
        console.error(`\n❌ Erro de sintaxe: ${file}`);
        if (result.stderr) console.error(result.stderr.trim());
        if (result.stdout) console.error(result.stdout.trim());
        if (result.error) console.error(result.error.message);
    }
}

if (failures > 0) {
    console.error(`\n❌ ${failures} de ${sortedFiles.length} arquivo(s) com erro de sintaxe.`);
    process.exitCode = 1;
} else {
    console.log(`✅ Sintaxe válida em todos os ${sortedFiles.length} arquivo(s) JavaScript/ESM/CommonJS encontrados.`);
}
