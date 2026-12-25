import { searchPinterest } from "../../services/pinterestScraper.js";
import { pinterestSendQueue } from "../../services/pinterestSendQueue.js";

const DEFAULT_RESULTS = 20;
const MAX_RESULTS = 100;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_HOST = /(?:^|\.)pinimg\.com$/i;

function isAllowedImageUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === "https:" && ALLOWED_IMAGE_HOST.test(url.hostname);
    } catch {
        return false;
    }
}

async function downloadPinterestImage(url, fetchImpl) {
    if (!isAllowedImageUrl(url)) {
        throw new Error("URL de imagem Pinterest inválida.");
    }

    const response = await fetchImpl(url, {
        headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36",
            Referer: "https://www.pinterest.com/"
        },
        redirect: "follow",
        signal: AbortSignal.timeout(20000)
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!isAllowedImageUrl(response.url || url)) {
        throw new Error("O redirecionamento da imagem saiu do domínio permitido.");
    }

    const contentType = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)) {
        throw new Error("O Pinterest não retornou um formato de imagem compatível.");
    }

    const declaredLength = Number(response.headers.get("content-length") || 0);
    if (declaredLength > MAX_IMAGE_BYTES) throw new Error("Imagem excede o limite de 8 MB.");

    if (!response.body) throw new Error("Resposta de imagem sem conteúdo.");
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > MAX_IMAGE_BYTES) {
                await reader.cancel();
                throw new Error("Imagem excede o limite de 8 MB.");
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }

    if (!totalBytes) throw new Error("Imagem vazia.");
    return { bytes: Buffer.concat(chunks, totalBytes), contentType };
}

export async function executePinterest(sock, msg, args = [], {
    search = searchPinterest,
    fetchImpl = fetch,
    sendQueue = pinterestSendQueue
} = {}) {
    const jid = msg.key?.remoteJid;
    if (!jid) return;

    const normalizedArgs = Array.isArray(args) ? args.map(value => String(value)) : [];
    let requestedCount = DEFAULT_RESULTS;
    const lastArgument = normalizedArgs.at(-1) || "";

    if (/^-?\d+(?:\.\d+)?$/.test(lastArgument)) {
        requestedCount = Number(lastArgument);
        normalizedArgs.pop();
        if (!Number.isSafeInteger(requestedCount) || !Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > MAX_RESULTS) {
            await sock.sendMessage(jid, {
                text: "⚠️ A quantidade precisa estar entre 1 e 100 imagens. Exemplo: .pin najimi osana 60"
            }, { quoted: msg });
            return;
        }
    }

    const query = normalizedArgs.join(" ").trim();
    if (!query) {
        await sock.sendMessage(jid, {
            text: "📌 Envie o que deseja pesquisar no Pinterest.\nExemplo: .pin najimi osana 60\nA quantidade é opcional e pode variar de 1 a 100."
        }, { quoted: msg });
        return;
    }

    await sock.sendMessage(jid, {
        text: "🔎 Pesquisando *" + query.slice(0, 120) + "* no Pinterest (até " + requestedCount + " imagens)..."
    }, { quoted: msg });

    let pins;
    try {
        pins = await search(query, requestedCount);
    } catch (error) {
        console.error("[PINTEREST] Falha na pesquisa:", error);
        await sock.sendMessage(jid, {
            text: "❌ Não consegui pesquisar no Pinterest agora. Tente novamente mais tarde."
        }, { quoted: msg });
        return;
    }

    const results = (Array.isArray(pins) ? pins : [])
        .filter(pin => typeof pin?.url === "string" && isAllowedImageUrl(pin.url))
        .slice(0, requestedCount);

    if (!results.length) {
        await sock.sendMessage(jid, {
            text: "🔎 Não encontrei imagens públicas para essa pesquisa."
        }, { quoted: msg });
        return;
    }

    let sent = 0;
    for (const [index, pin] of results.entries()) {
        try {
            await sendQueue.enqueue(async ({ send }) => {
                const { bytes, contentType } = await downloadPinterestImage(pin.url, fetchImpl);
                const title = String(pin.title || ("Resultado " + (index + 1)))
                    .replace(/[\r\n\t]+/g, " ")
                    .slice(0, 120);
                const pinUrl = typeof pin.pinUrl === "string" &&
                    /^https:\/\/(?:www\.)?pinterest\.com\/pin\/\d+\/?$/i.test(pin.pinUrl)
                    ? pin.pinUrl
                    : "";

                await send(() => sock.sendMessage(jid, {
                    image: bytes,
                    mimetype: contentType,
                    caption: "📌 " + title +
                        (pinUrl ? "\n🔗 " + pinUrl : "") +
                        "\n📍 Pinterest • " + (index + 1) + "/" + results.length
                }, { quoted: msg }));
            });
            sent++;
        } catch (error) {
            console.warn("[PINTEREST] Não foi possível enviar um resultado:", error.message);
        }
    }

    if (!sent) {
        await sock.sendMessage(jid, {
            text: "❌ Encontrei resultados, mas não consegui baixar as imagens. Tente outra pesquisa."
        }, { quoted: msg });
        return;
    }

    await sock.sendMessage(jid, {
        text: "✅ Pesquisa concluída: " + sent + " de " + results.length + " imagens enviadas."
    }, { quoted: msg });
}

export default {
    name: "pinterest",
    aliases: ["pin"],
    description: "Pesquisa imagens públicas no Pinterest",
    execute: executePinterest
};
