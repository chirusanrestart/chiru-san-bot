#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const moduleRoot = path.join(repoRoot, "whatsmeow");
const goMod = await fs.readFile(path.join(moduleRoot, "go.mod"), "utf8");
const dependency = goMod.match(/^\s*go\.mau\.fi\/whatsmeow\s+(v\S+)/m);

if (!dependency) {
    throw new Error("Não foi possível localizar a versão fixada de go.mau.fi/whatsmeow em whatsmeow/go.mod.");
}

const expectedVersion = dependency[1];
const { stdout: resolvedVersion } = await execFileAsync(
    "go",
    ["list", "-m", "-f", "{{.Version}}", "go.mau.fi/whatsmeow"],
    { cwd: moduleRoot, maxBuffer: 1024 * 1024 }
);

if (resolvedVersion.trim() !== expectedVersion) {
    throw new Error(
        `A versão resolvida do Whatsmeow (${resolvedVersion.trim()}) não corresponde à versão fixada (${expectedVersion}).`
    );
}

const { stdout: resolvedDir } = await execFileAsync(
    "go",
    ["list", "-m", "-f", "{{.Dir}}", "go.mau.fi/whatsmeow"],
    { cwd: moduleRoot, maxBuffer: 1024 * 1024 }
);
const dependencyDir = path.resolve(resolvedDir.trim());
const expectedSuffix = path.join("go.mau.fi", `whatsmeow@${expectedVersion}`);

if (!dependencyDir.endsWith(expectedSuffix)) {
    throw new Error(`Diretório inesperado para a dependência Whatsmeow: ${dependencyDir}`);
}

function applyExactPatch(source, before, after, description) {
    if (source.includes(after)) return { source, changed: false };
    const occurrences = source.split(before).length - 1;
    if (occurrences !== 1) {
        throw new Error(
            `Não foi possível aplicar o patch "${description}": esperado 1 trecho original, encontrado ${occurrences}.`
        );
    }
    return { source: source.replace(before, after), changed: true };
}

async function patchFile(fileName, patches) {
    const filePath = path.join(dependencyDir, fileName);
    let source = await fs.readFile(filePath, "utf8");
    let changed = false;

    for (const [before, after, description] of patches) {
        const result = applyExactPatch(source, before, after, description);
        source = result.source;
        changed ||= result.changed;
    }

    if (changed) {
        // Go's module cache marks extracted source files read-only.
        // Make only the two patched files writable before replacing them.
        await fs.chmod(filePath, 0o644);
        await fs.writeFile(filePath, source, { encoding: "utf8", mode: 0o644 });
    }

    return changed;
}

const downloadChanged = await patchFile("download.go", [
    [
        'MediaStickerPack   MediaType = "WhatsApp Sticker Pack Keys"\n\tMediaLinkThumbnail MediaType = "WhatsApp Link Thumbnail Keys"',
        'MediaStickerPack          MediaType = "WhatsApp Sticker Pack Keys"\n\tMediaStickerPackThumbnail MediaType = "Sticker Pack Thumbnail"\n\tMediaLinkThumbnail        MediaType = "WhatsApp Link Thumbnail Keys"',
        "sticker-pack thumbnail media key"
    ],
    [
        'var classToThumbnailMediaType = map[protoreflect.Name]MediaType{\n\t"ExtendedTextMessage": MediaLinkThumbnail,\n}',
        'var classToThumbnailMediaType = map[protoreflect.Name]MediaType{\n\t"ExtendedTextMessage": MediaLinkThumbnail,\n\t"StickerPackMessage":  MediaStickerPackThumbnail,\n}',
        "sticker-pack thumbnail download mapping"
    ],
    [
        'MediaStickerPack:   "sticker-pack",\n\tMediaLinkThumbnail: "thumbnail-link",',
        'MediaStickerPack:          "sticker-pack",\n\tMediaStickerPackThumbnail: "thumbnail-sticker-pack",\n\tMediaLinkThumbnail:        "thumbnail-link",',
        "sticker-pack thumbnail upload route"
    ]
]);

const sendChanged = await patchFile("send.go", [
    [
        'case msg.StickerMessage != nil:\n\t\treturn "sticker"\n\tcase msg.DocumentMessage != nil:',
        'case msg.StickerMessage != nil:\n\t\treturn "sticker"\n\tcase msg.StickerPackMessage != nil:\n\t\treturn "sticker_pack"\n\tcase msg.DocumentMessage != nil:',
        "sticker-pack message classification"
    ]
]);

console.log(
    `Whatsmeow ${expectedVersion}: suporte a StickerPackMessage ` +
    (downloadChanged || sendChanged ? "aplicado." : "já estava aplicado.") 
);
