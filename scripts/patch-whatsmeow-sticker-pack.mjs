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
        // Make only the patched Whatsmeow source files writable before replacing them.
        await fs.chmod(filePath, 0o644);
        await fs.writeFile(filePath, source, { encoding: "utf8", mode: 0o644 });
    }

    return changed;
}

const downloadChanged = await patchFile("download.go", [
    [
        'MediaStickerPack   MediaType = "WhatsApp Sticker Pack Keys"\n\tMediaLinkThumbnail MediaType = "WhatsApp Link Thumbnail Keys"',
        'MediaStickerPack          MediaType = "WhatsApp Sticker Pack Keys"\n\tMediaStickerPackThumbnail MediaType = "WhatsApp Sticker Pack Thumbnail Keys"\n\tMediaLinkThumbnail        MediaType = "WhatsApp Link Thumbnail Keys"',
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
    ],
    [
        'case msg.StickerMessage != nil:\n\t\treturn cli.Download(ctx, msg.StickerMessage)\n\tdefault:',
        'case msg.StickerMessage != nil:\n\t\treturn cli.Download(ctx, msg.StickerMessage)\n\tcase msg.StickerPackMessage != nil:\n\t\treturn cli.Download(ctx, msg.StickerPackMessage)\n\tdefault:',
        "DownloadAny sticker-pack ZIP support"
    ]
]);

const sendChanged = await patchFile("send.go", [
    [
        'case msg.StickerMessage != nil:\n\t\treturn "sticker"\n\tcase msg.DocumentMessage != nil:',
        'case msg.StickerMessage != nil:\n\t\treturn "sticker"\n\tcase msg.StickerPackMessage != nil:\n\t\treturn "sticker_pack"\n\tcase msg.DocumentMessage != nil:',
        "sticker-pack message classification"
    ]
]);

const uploadChanged = await patchFile("upload.go", [
    [
        '\terr = cli.rawUpload(ctx, bytes.NewReader(dataToUpload), uint64(len(dataToUpload)), resp.FileEncSHA256, appInfo, false, &resp)\n\treturn\n}\n\n// UploadReader uploads the given attachment to WhatsApp servers.',
        '\terr = cli.rawUpload(ctx, bytes.NewReader(dataToUpload), uint64(len(dataToUpload)), resp.FileEncSHA256, appInfo, false, &resp)\n\treturn\n}\n\n// UploadWithKey uploads a file using an existing 32-byte media key.\n// It returns an error instead of generating a different key when the supplied\n// key has an invalid length, because callers may rely on shared-key media.\nfunc (cli *Client) UploadWithKey(ctx context.Context, plaintext []byte, appInfo MediaType, mediaKey []byte) (resp UploadResponse, err error) {\n\tif len(mediaKey) != 32 {\n\t\treturn resp, fmt.Errorf("invalid media key length: expected 32, got %d", len(mediaKey))\n\t}\n\tresp.FileLength = uint64(len(plaintext))\n\tresp.MediaKey = append([]byte(nil), mediaKey...)\n\n\tplaintextSHA256 := sha256.Sum256(plaintext)\n\tresp.FileSHA256 = plaintextSHA256[:]\n\n\tiv, cipherKey, macKey, _ := getMediaKeys(resp.MediaKey, appInfo)\n\tciphertext, err := cbcutil.Encrypt(cipherKey, iv, plaintext)\n\tif err != nil {\n\t\terr = fmt.Errorf("failed to encrypt file: %w", err)\n\t\treturn\n\t}\n\n\th := hmac.New(sha256.New, macKey)\n\th.Write(iv)\n\th.Write(ciphertext)\n\tdataToUpload := append(ciphertext, h.Sum(nil)[:10]...)\n\tdataHash := sha256.Sum256(dataToUpload)\n\tresp.FileEncSHA256 = dataHash[:]\n\n\tif appInfo == MediaVideo {\n\t\tresp.StreamingSidecar, err = makeStreamingSidecar(iv, macKey, bytes.NewReader(dataToUpload))\n\t\tif err != nil {\n\t\t\treturn\n\t\t}\n\t}\n\terr = cli.rawUpload(ctx, bytes.NewReader(dataToUpload), uint64(len(dataToUpload)), resp.FileEncSHA256, appInfo, false, &resp)\n\treturn\n}\n\n// UploadReader uploads the given attachment to WhatsApp servers.',
        "UploadWithKey with shared media key"
    ]
]);

console.log(
    `Whatsmeow ${expectedVersion}: suporte a StickerPackMessage ` +
    (downloadChanged || sendChanged || uploadChanged ? "aplicado." : "já estava aplicado.")
);
