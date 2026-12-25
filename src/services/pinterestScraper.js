import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const RUBY_SCRIPT = fileURLToPath(new URL("../../scripts/pinterest-search.rb", import.meta.url));
const MAX_RESULTS = 120;
const ALLOWED_IMAGE_HOST = /(?:^|\\.)pinimg\\.com$/i;
const PIN_URL = /^https:\\/\\/(?:www\\.)?pinterest\\.com\\/pin\\/\\d+\\/?$/i;

export function isPinterestImageUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === "https:" && ALLOWED_IMAGE_HOST.test(url.hostname);
    } catch {
        return false;
    }
}

export async function searchPinterest(query, max = 60, {
    execFileImpl = execFileAsync
} = {}) {
    const normalizedQuery = String(query || "").trim();
    if (!normalizedQuery) throw new TypeError("A pesquisa do Pinterest está vazia.");

    const limit = Number(max);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
        throw new RangeError("A quantidade de resultados Pinterest precisa estar entre 1 e 120.");
    }

    const command = process.env.CHIRU_RUBY_BIN?.trim() || "ruby";
    const { stdout } = await execFileImpl(command, [
        RUBY_SCRIPT,
        normalizedQuery,
        String(limit)
    ], {
        timeout: 45_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8"
    });

    let pins;
    try {
        pins = JSON.parse(stdout);
    } catch (error) {
        throw new Error("O provider Ruby do Pinterest retornou JSON inválido.", { cause: error });
    }
    if (!Array.isArray(pins)) {
        throw new TypeError("O provider Ruby do Pinterest retornou uma lista inválida.");
    }

    const seen = new Set();
    const results = [];
    for (const pin of pins) {
        const url = typeof pin?.url === "string" ? pin.url : "";
        if (!isPinterestImageUrl(url) || seen.has(url)) continue;
        seen.add(url);

        const rawPinUrl = typeof pin.pinUrl === "string" ? pin.pinUrl : "";
        const pinUrl = PIN_URL.test(rawPinUrl) ? rawPinUrl : "";
        results.push({
            id: pin.id == null ? "" : String(pin.id),
            url,
            pinUrl: pinUrl || null,
            title: String(pin.title || ""),
            description: String(pin.description || ""),
            animated: Boolean(pin.animated) || /\\.gif(?:[?#]|$)/i.test(url)
        });
        if (results.length >= limit) break;
    }

    return results;
}
