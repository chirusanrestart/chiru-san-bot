import fs from "fs/promises";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { randomUUID } from "crypto";
import { createMediaReferenceKey } from "../../services/mediaReferenceKey.js";
import { sendStickerPack } from "../../services/stickerPack.js";
import { enqueuePack } from "../../services/packQueue.js";
import { searchPinterest } from "../../services/pinterestScraper.js";
import { searchPinterest as searchPinterestApi, downloadPinterestImage, processStickerPack, processPinterestStickerPack, isMelissaApiConfigured } from "../../services/melissaApi.js";
import webp from "node-webpmux";
import { runFFmpegSticker } from "../../services/ffmpeg.js";
import { tryTurboJpegSticker } from "../../services/turbojpeg.js";
import { rememberMegapack } from "../../services/megapackHistory.js";

const run = promisify(execFile);
const TOTAL = 60;
// Até 60 tarefas podem baixar e converter imagens em paralelo.
const CONCURRENCY = 60;
const MAX_IMAGE = 12 * 1024 * 1024;
const MAX_STICKER = 1024 * 1024;
const MAX_CANDIDATES = 120;
const MAX_SEARCH_PAGES = 5;
const MIN_DELAY = 100;
const MAX_DELAY = 200;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const randomDelay = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const shuffle = input => {
    const result = [...input];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
};
const isAnimated = url => /\.gif(?:[?#]|$)/i.test(String(url || ""));

async function findImages(query) {
    const all = [];
    const seen = new Set();

    const add = list => {
        for (const x of list || []) {
            if (all.length >= MAX_CANDIDATES) break;
            if (!x?.url || seen.has(x.url)) continue;
            seen.add(x.url);
            all.push({ ...x, animated: x.animated || isAnimated(x.url) });
        }
    };

    // Melissa API primeiro para Pinterest; o scraper original permanece intacto
    // como fallback e como fonte complementar quando forem necessárias mais imagens.
    if (isMelissaApiConfigured() && all.length < MAX_CANDIDATES) {
        try {
            const apiResult = await searchPinterestApi(query, { min: 1, max: 60 });
            const apiPins = (apiResult.results || []).map(pin => ({
                ...pin,
                url: pin.src || pin.url,
                pinUrl: pin.pinUrl || null,
                source: "melissa-api",
                animated: /\.gif(?:[?#]|$)/i.test(String(pin.src || pin.url || ""))
            }));
            add(apiPins);
            console.log(`[Melissa API/Pinterest] ${apiPins.length} resultados, ${apiResult.duplicates_removed || 0} duplicatas removidas pela API.`);
        } catch (error) {
            console.warn("[Melissa API/Pinterest] Falhou; usando scraper local:", error.message);
        }
    }

    if (all.length < Math.min(MAX_CANDIDATES, TOTAL * 2)) {
        try {
            const pins = await searchPinterest(query, Math.min(MAX_CANDIDATES, Math.max(TOTAL * 2, 80)));
            add(pins.map(pin => ({ ...pin, source: "pinterest" })));
        } catch (error) {
            console.warn("[Pinterest local] Pesquisa complementar falhou:", error.message);
        }
    }

    const selected = [
        ...shuffle(all.filter(x => x.animated)).slice(0, 30),
        ...shuffle(all.filter(x => !x.animated)).slice(0, 30)
    ];

    for (const x of shuffle(all)) {
        if (selected.length >= TOTAL) break;
        if (!selected.some(y => y.url === x.url)) selected.push(x);
    }

    return shuffle(selected).slice(0, TOTAL);
}

let cachedYtDlpCommand = null;

// Resolve yt-dlp sem presumir que o executável fica dentro da pasta do bot.
// No Termux, a instalação via pip normalmente funciona com "python -m yt_dlp".
async function locateYtDlp() {
    if (cachedYtDlpCommand) {
        try {
            await run(cachedYtDlpCommand.command, [...cachedYtDlpCommand.prefixArgs, "--version"], {
                timeout: 10000,
                maxBuffer: 1024 * 1024
            });
            return cachedYtDlpCommand;
        } catch {
            cachedYtDlpCommand = null;
        }
    }

    const candidates = [];
    const add = (command, prefixArgs = []) => {
        if (!command) return;
        const key = command + "\\0" + prefixArgs.join("\\0");
        if (!candidates.some(item => item.key === key)) {
            candidates.push({ key, command, prefixArgs });
        }
    };

    add(process.env.YT_DLP_PATH);
    add("yt-dlp");
    add("yt-dlp.exe");
    add("python", ["-m", "yt_dlp"]);
    add("python3", ["-m", "yt_dlp"]);
    add(process.env.PYTHON, ["-m", "yt_dlp"]);
    add(process.env.PREFIX ? path.join(process.env.PREFIX, "bin", "python") : null, ["-m", "yt_dlp"]);
    add("/data/data/com.termux/files/usr/bin/python", ["-m", "yt_dlp"]);
    add("/data/data/com.termux/files/usr/bin/python3", ["-m", "yt_dlp"]);

    const errors = [];
    for (const candidate of candidates) {
        try {
            await run(candidate.command, [...candidate.prefixArgs, "--version"], {
                timeout: 10000,
                maxBuffer: 1024 * 1024
            });
            cachedYtDlpCommand = candidate;
            console.log("✅ yt-dlp localizado:", candidate.prefixArgs.length
                ? candidate.command + " " + candidate.prefixArgs.join(" ")
                : candidate.command);
            return candidate;
        } catch (e) {
            errors.push(candidate.command + (candidate.prefixArgs.length ? " " + candidate.prefixArgs.join(" ") : "") + ": " + (e.code || e.message));
        }
    }

    throw new Error("não encontrei yt-dlp. Instale com 'python -m pip install -U yt-dlp' ou defina YT_DLP_PATH. Tentativas: " + errors.join("; "));
}

async function downloadWithYtDlp(pinUrl, file) {
    if (!pinUrl) throw new Error("pin sem URL de origem");

    const resolved = await locateYtDlp();
    const outputTemplate = file + ".%(ext)s";

    await run(resolved.command, [
        ...resolved.prefixArgs,
        "--no-warnings",
        "--no-playlist",
        "--no-part",
        "--no-overwrites",
        "-o", outputTemplate,
        pinUrl
    ], { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });

    const dir = path.dirname(file);
    const prefix = path.basename(file) + ".";
    const entries = await fs.readdir(dir);
    const downloaded = entries
        .filter(name => name.startsWith(prefix))
        .map(name => path.join(dir, name));

    if (!downloaded.length) throw new Error("yt-dlp não gerou arquivo");
    const source = downloaded[0];
    const stat = await fs.stat(source);
    if (!stat.isFile() || stat.size === 0) throw new Error("yt-dlp gerou arquivo vazio");
    if (stat.size > MAX_IMAGE) {
        await fs.unlink(source).catch(() => {});
        throw new Error("imagem muito grande");
    }

    await fs.rename(source, file);
    for (const extra of downloaded.slice(1)) await fs.unlink(extra).catch(() => {});
}

async function download(url, file, pinUrl) {
    // Quando autenticada, deixa a Melissa API baixar a imagem no servidor e
    // transmite o arquivo ao bot. Se falhar, os caminhos locais abaixo continuam.
    if (isMelissaApiConfigured()) {
        try {
            const result = await downloadPinterestImage(url, file);
            const stat = await fs.stat(file);
            if (stat.size > 0 && stat.size <= MAX_IMAGE) return { prepared: Boolean(result.prepared), animated: Boolean(result.animated) };
            await fs.unlink(file).catch(() => {});
            throw new Error(stat.size === 0 ? "API retornou imagem vazia" : "imagem excedeu o limite");
        } catch (error) {
            await fs.unlink(file).catch(() => {});
            console.warn("[Melissa API/Pinterest] Download da imagem falhou; usando fallback local:", error.message);
        }
    }

    // O scraper pode retornar IDs internos opacos, que não são URLs públicas
    // válidas de pins. Só entrega ao yt-dlp links com ID numérico real.
    // Para os demais casos, preserva a URL direta da imagem como caminho principal.
    const validPublicPinUrl = typeof pinUrl === "string"
        && /^https?:\/\/(?:www\.)?pinterest\.com\/pin\/\d+\/?(?:[?#].*)?$/i.test(pinUrl);

    // Primeiro tenta yt-dlp apenas com URLs públicas válidas; em caso de falha,
    // mantém o fallback existente para baixar a imagem diretamente.
    if (validPublicPinUrl) {
        try {
            await downloadWithYtDlp(pinUrl, file);
            return { prepared: false, animated: isAnimated(url) };
        } catch (e) {
            console.log("⚠️ yt-dlp Pinterest; tentando imagem direta:", e.message);
            await fs.unlink(file).catch(() => {});
            const dir = path.dirname(file);
            const prefix = path.basename(file) + ".";
            for (const name of await fs.readdir(dir)) {
                if (name.startsWith(prefix)) await fs.unlink(path.join(dir, name)).catch(() => {});
            }
        }
    }

    const res = await fetch(url, {
        headers: {
            "User-Agent": "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 Chrome/151.0.0.0 Mobile Safari/537.36",
            Referer: "https://www.pinterest.com/"
        },
        redirect: "follow",
        signal: AbortSignal.timeout(20000)
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    // Grava o corpo da resposta diretamente no armazenamento, sem criar
    // um Buffer com a imagem inteira na RAM.
    if (!res.body) throw new Error("resposta sem conteúdo de imagem");
    const { Readable } = await import("node:stream");
    const { pipeline } = await import("node:stream/promises");
    const { createWriteStream } = await import("node:fs");
    let total = 0;
    const source = Readable.fromWeb(res.body);
    source.on("data", chunk => {
        total += chunk.length;
        if (total > MAX_IMAGE) {
            source.destroy(new Error("imagem muito grande"));
        }
    });
    try {
        await pipeline(source, createWriteStream(file, { flags: "wx" }));
        if (total === 0) throw new Error("imagem vazia");
        return { prepared: false, animated: isAnimated(url) };
    } catch (error) {
        await fs.unlink(file).catch(() => {});
        throw error;
    }
}

async function convert(input, output, animated) {
    // JPEG estático: TurboJPEG + cwebp; FFmpeg atende os demais formatos e animações.
    if (!animated) {
        // JPEG estático: TurboJPEG + cwebp continua como segunda alternativa.
        for (const quality of [80, 55]) {
            if (await tryTurboJpegSticker(input, output, quality)) {
                if ((await fs.stat(output)).size <= MAX_STICKER) return;
                await fs.unlink(output).catch(() => {});
            }
        }
    }

    // FFmpeg permanece como fallback final e como caminho para mídia animada.
    const encode = async (quality, fps) => {
        await runFFmpegSticker(input, output, animated ? "video" : "image", {
            quality,
            fps,
            duration: 15
        });
    };

    await encode(animated ? 70 : 80, animated ? 12 : 1);
    if ((await fs.stat(output)).size > MAX_STICKER) {
        await fs.unlink(output).catch(() => {});
        await encode(animated ? 45 : 55, animated ? 8 : 1);
        if ((await fs.stat(output)).size > MAX_STICKER) {
            throw new Error("sticker maior que 1 MB");
        }
    }
}

function createStickerExif(packname, author) {
    const json = Buffer.from(JSON.stringify({
        "sticker-pack-id": "chiru san bot",
        "sticker-pack-name": packname,
        "sticker-pack-publisher": author,
        emojis: ["🌸"]
    }), "utf-8");

    const exifAttr = Buffer.from([
        0x49, 0x49, 0x2a, 0x00,
        0x08, 0x00, 0x00, 0x00,
        0x01, 0x00, 0x41, 0x57,
        0x07, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x16, 0x00,
        0x00, 0x00
    ]);

    const exif = Buffer.concat([exifAttr, json]);
    exif.writeUIntLE(json.length, 14, 4);
    return exif;
}

async function addStickerMetadata(file, packname, author) {
    const img = new webp.Image();
    await img.load(file);
    img.exif = createStickerExif(packname, author);
    await img.save(file);
}

async function makeStickers(items, dir, packname, author) {
    const out = [];
    let workItems = items.slice(0, TOTAL);

    // Primeiro pede ao servidor para baixar e converter o pack inteiro.
    // Se a API falhar ou alguma mídia não for compatível, só essas mídias
    // voltam para o processamento local como fallback.
    if (isMelissaApiConfigured() && workItems.length) {
        try {
            const results = await processStickerPack(workItems, packname, author);
            const completed = new Set();
            for (const result of results) {
                if (!result?.ok || typeof result.data !== "string") continue;
                const output = path.join(dir, randomUUID() + ".webp");
                try {
                    await fs.writeFile(output, Buffer.from(result.data, "base64"));
                    await addStickerMetadata(output, packname, author);
                    const buf = await fs.readFile(output);
                    if (buf.length <= MAX_STICKER) {
                        out.push(buf);
                        completed.add(Number(result.index));
                        console.log(`☁️ Servidor processou ${out.length}/${TOTAL}`);
                    }
                } catch (error) {
                    console.warn("[Melissa API/Pack] Não foi possível usar figurinha processada:", error.message);
                } finally {
                    await fs.unlink(output).catch(() => {});
                }
            }
            workItems = workItems.filter((_, itemIndex) => !completed.has(itemIndex));
            if (!workItems.length || out.length >= TOTAL) return out.slice(0, TOTAL);
            console.warn(`[Melissa API/Pack] ${out.length} prontas no servidor; ${workItems.length} vão para o fallback local.`);
        } catch (error) {
            console.warn("[Melissa API/Pack] Processamento remoto falhou; usando processamento local:", error.message);
        }
    }

    let index = 0;

    async function worker() {
        while (index < workItems.length && out.length < TOTAL) {
            const item = workItems[index++];
            const id = randomUUID();
            const input = path.join(dir, id + ".img");
            const output = path.join(dir, id + ".webp");

            try {
                // TESTE: cada worker baixa, converte e adiciona metadados
                // independentemente. Com CONCURRENCY=10, até 10 conversões
                // podem acontecer ao mesmo tempo.
                const downloaded = await download(item.url, input, item.pinUrl);
                const animated = downloaded?.animated ?? item.animated;
                if (downloaded?.prepared && !animated) {
                    await fs.rename(input, output);
                } else {
                    await convert(input, output, animated);
                }
                await addStickerMetadata(output, packname, author);

                const buf = await fs.readFile(output);
                if (buf.length <= MAX_STICKER) {
                    out.push(buf);
                    console.log(`✅ ${out.length}/${TOTAL}`);
                }
            } catch (e) {
                console.log("⚠️ Imagem:", e.message);
            } finally {
                await fs.unlink(input).catch(() => {});
                await fs.unlink(output).catch(() => {});
            }
        }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return out.slice(0, TOTAL);
}


async function makeStickersFromCloud(query, packname, author) {
    const results = await processPinterestStickerPack(query, packname, author);
    const stickers = [];

    // A API já baixa, converte, redimensiona e grava os metadados.
    // O bot só decodifica os WebP finais para entregar ao WhatsApp.
    for (const result of results) {
        if (!result?.ok || typeof result.data !== "string") continue;
        const sticker = Buffer.from(result.data, "base64");
        if (!sticker.length || sticker.length > MAX_STICKER) continue;
        stickers.push(sticker);
    }

    console.log(`☁️ [Melissa API] "${query}": ${stickers.length}/60 figurinhas prontas na nuvem.`);
    return stickers;
}

export default {
    name: "pack",
    aliases: ["stickerpack", "figpack"],
    description: "Gera pack de stickers",
    async execute(sock, msg, args) {
        const query = (args || []).join(" ").trim();
        const from = msg.key.remoteJid;

        if (!query) {
            return sock.sendMessage(
                from,
                { text: "Use: *.pack nome do personagem*" },
                { quoted: msg }
            );
        }

        const requester = String(
            msg.pushName || msg.verifiedBizName || "usuário"
        ).trim();
        const author = `Chiru san bot • ${requester}`;
        const packOptions = {
            name: `Chiru-san-bot • ${requester}`,
            publisher: author,
            description: `🌸 Pack solicitado por ${requester}`
        };
        const cacheReferenceKey = msg.packBatch
            ? null
            : createMediaReferenceKey({
                operation: "sticker-pack",
                identity: {
                    query: query.toLocaleLowerCase("pt-BR").replace(/\\s+/g, " "),
                    requester
                },
                options: packOptions
            });

        // Registra o pedido antes de entrar na fila, para que o histórico sobreviva
        // mesmo se o bot reiniciar enquanto o pack estiver aguardando.
        await rememberMegapack({
            jid: msg.key.participant || from,
            chatJid: from,
            query,
            requester
        });

        if (cacheReferenceKey && typeof sock.sendCachedMedia === "function") {
            try {
                const cached = await sock.sendCachedMedia(
                    from,
                    "sticker-pack",
                    cacheReferenceKey
                );
                if (cached?.cacheHit) {
                    console.log("[media-reference-cache] HIT .pack");
                    return;
                }
            } catch (cacheError) {
                console.warn("[media-reference-cache] Lookup .pack falhou; seguindo a geração normal:", cacheError.message);
            }
        }

        let statusMessageKey = null;
        let lastStatusText = "";
        let statusChain = Promise.resolve();

        const updateSingleStatus = text => {
            statusChain = statusChain.then(async () => {
                if (lastStatusText === text) return;

                if (!statusMessageKey) {
                    const sent = await sock.sendMessage(from, { text }, { quoted: msg });
                    statusMessageKey = sent?.key || null;
                } else {
                    await sock.sendMessage(from, { text, edit: statusMessageKey });
                }

                lastStatusText = text;
            }).catch(error => {
                console.error(`⚠️ Não consegui atualizar a mensagem da fila para "${query}":`, error);
            });

            return statusChain;
        };

        const queueStatusText = status => {
            if (msg.packBatch) return msg.packBatch.updateStatus?.();
            if (status.state === "running") return updateSingleStatus(`⚙️ Gerando o pack de *${query}*...\n\nA fila está trabalhando nele agora!`);
            return updateSingleStatus(`⏳ Pack de *${query}* na fila\n📍 Posição: *${status.position}*`);
        };

        return enqueuePack(async ({ id }) => {
            let dir;
            let candidates = [];
            let stickers = [];
            let packSucceeded = false;

            try {
                dir = await fs.mkdtemp(path.join(os.tmpdir(), "pack-"));

                 console.log(`📦 [pack ${id}] Iniciando "${query}" solicitado por ${requester}`);

                const authorForLog = author;

                if (isMelissaApiConfigured()) {
                    try {
                        // Caminho principal: a nuvem pesquisa, baixa e converte o pack inteiro.
                        stickers = await makeStickersFromCloud(query, query, author);
                    } catch (cloudError) {
                        console.warn(`☁️ [pack ${id}] Falha no processamento autônomo da nuvem; usando fallback local:`, cloudError.message);
                    }
                }

                // Fallback local preservado para quando a API estiver indisponível
                // ou não conseguir entregar figurinhas suficientes.
                if (stickers.length < 5) {
                    candidates = await findImages(query);
                    if (!candidates.length) {
                        if (msg.packBatch) msg.packBatch.failed = true;
                        else {
                            await updateSingleStatus(`❌ Não encontrei imagens suficientes para *${query}*.`);
                            await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
                        }
                        return;
                    }
                    stickers = await makeStickers(candidates, dir, query, author);
                    candidates.length = 0;
                    candidates = [];
                }

                if (stickers.length < 5) {
                    if (msg.packBatch) msg.packBatch.failed = true;
                    else {
                        await updateSingleStatus(`❌ Não consegui gerar stickers suficientes para *${query}*.`);
                        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
                    }
                    return;
                }

                const stickerCount = stickers.length;
                const stickerDelivery = await sendStickerPack(sock, from, stickers, {
                    ...packOptions,
                    cacheReferenceKey: cacheReferenceKey || ""
                });

                packSucceeded = true;
                // Solta os buffers originais assim que o envio terminar.
                stickers.length = 0;
                stickers = [];
                if (!msg.packBatch) {
                    const deliveryMessage = stickerDelivery?.mode === "individual"
                        ? `✅ ${stickerCount} figurinhas de *${query}* enviadas individualmente!`
                        : `✅ Pack de *${query}* concluído com ${stickerCount} figurinhas!`;
                    await updateSingleStatus(deliveryMessage);
                    await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
                }

                console.log(`✅ [pack ${id}] Concluído "${query}" (${stickerCount} stickers; envio: ${stickerDelivery?.mode || "unknown"})`);
            } catch (e) {
                console.error(`❌ [pack ${id}] Erro em "${query}":`, e);

                if (!msg.packBatch) {
                    await updateSingleStatus(`❌ Falha ao gerar o pack de *${query}*.`);
                    try {
                        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
                    } catch (sendError) {
                        console.error(`❌ [pack ${id}] Também falhou ao reagir à mensagem:`, sendError);
                    }
                }

                throw e;
            } finally {
                // Libera referências a buffers de imagens antes do próximo pack.
                stickers.length = 0;
                stickers = [];
                candidates.length = 0;
                candidates = [];
                if (dir) {
                    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
                }

                // Se o Node foi iniciado com --expose-gc, recolhe os buffers
                // já sem referências antes de o próximo pack começar.
                if (typeof global.gc === "function") {
                    global.gc();
                }
                // Cede o event loop para concluir callbacks de I/O/liberação.
                await sleep(50);

                const mem = process.memoryUsage();
                console.log(`🧠 [pack ${id}] Memória após limpeza: RSS=${Math.round(mem.rss / 1048576)}MB heap=${Math.round(mem.heapUsed / 1048576)}MB external=${Math.round(mem.external / 1048576)}MB arrayBuffers=${Math.round(mem.arrayBuffers / 1048576)}MB`);

                if (msg.packBatch) {
                    if (!packSucceeded) msg.packBatch.failed = true;
                    msg.packBatch.remaining -= 1;

                    if (msg.packBatch.remaining === 0 && !msg.packBatch.finalized) {
                        msg.packBatch.finalized = true;
                        const emoji = msg.packBatch.failed ? "❌" : "✅";
                        try {
                            await msg.packBatch.updateStatus?.();
                            await sock.sendMessage(from, { react: { text: emoji, key: msg.key } });
                        } catch (reactionError) {
                            console.error("⚠️ Não consegui finalizar o status do megapack:", reactionError);
                        }
                    } else {
                        await msg.packBatch.updateStatus?.();
                    }
                }
            }
        }, {
            awaitCompletion: Boolean(msg.packBatch?.sequential),
            onQueued: async ({ position }) => {
                if (msg.packBatch) return;
                await updateSingleStatus(`⏳ Pack de *${query}* na fila\n📍 Posição: *${position}*`);
                await sock.sendMessage(from, {
                    react: { text: "⏳", key: msg.key }
                });
            },
            onQueueUpdate: status => queueStatusText(status)
        });
    }
};
