import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { readFile, unlink } from "node:fs/promises";
import { attachWhatsmeowSQLiteBridge } from "./whatsmeowSQLiteBridge.js";

const DEFAULT_COMMAND_TIMEOUT_MS = 60_000;
const MEDIA_COMMAND_TIMEOUT_MS = 5 * 60_000;

export async function startWhatsmeowRuntime({
    binaryPath = process.env.WHATSAPP_GO_BINARY || "whatsmeow/dist/whatsmeow",
    onEvent = () => {},
    onMessage = () => {},
    onExit = () => {},
    commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS
} = {}) {
    const resolvedBinary = path.resolve(binaryPath);
    const child = spawn(resolvedBinary, [], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            AUTH_DB_FILE: process.env.AUTH_DB_FILE || "data/auth.sqlite",
            WHATSMEOW_DB_FILE: process.env.WHATSMEOW_DB_FILE || "data/whatsmeow.sqlite",
            MEDIA_CACHE_DB_FILE: process.env.MEDIA_CACHE_DB_FILE || "data/media-cache.sqlite"
        },
        stdio: ["pipe", "pipe", "inherit", "pipe", "pipe"]
    });

    await new Promise((resolve, reject) => {
        const onSpawn = () => {
            child.off("error", onError);
            resolve();
        };
        const onError = error => {
            child.off("spawn", onSpawn);
            reject(new Error(`Não foi possível iniciar o executável Whatsmeow (${resolvedBinary}): ${error.message}`, { cause: error }));
        };
        child.once("spawn", onSpawn);
        child.once("error", onError);
    });

    const bridgeInput = child.stdio[3];
    const bridgeOutput = child.stdio[4];
    if (!bridgeInput || !bridgeOutput) {
        child.kill("SIGTERM");
        throw new Error("Os canais 3 e 4 do processo Go não foram criados para a ponte SQLite.");
    }

    const detachSQLiteBridge = attachWhatsmeowSQLiteBridge({
        stdout: bridgeInput,
        stdin: bridgeOutput,
        once: child.once.bind(child)
    });

    const lines = createInterface({
        input: child.stdout,
        crlfDelay: Infinity
    });
    const pending = new Map();
    let nextCommandId = 0;
    let closed = false;

    const rejectPending = error => {
        for (const [, request] of pending) {
            clearTimeout(request.timer);
            request.reject(error);
        }
        pending.clear();
    };

    lines.on("line", line => {
        let payload;
        try {
            payload = JSON.parse(line);
        } catch (error) {
            console.error("⚠️ Whatsmeow enviou uma linha JSON inválida:", error.message);
            return;
        }

        if (payload?.type === "event") {
            try {
                onEvent(payload);
            } catch (error) {
                console.error("⚠️ Erro tratando evento Whatsmeow:", error);
            }
            return;
        }

        if (payload?.type === "message") {
            try {
                Promise.resolve(onMessage(payload)).catch(error => {
                    console.error("⚠️ Erro encaminhando mensagem Whatsmeow:", error);
                });
            } catch (error) {
                console.error("⚠️ Erro encaminhando mensagem Whatsmeow:", error);
            }
            return;
        }

        if (payload?.type === "command_result" && Number.isSafeInteger(payload.id)) {
            const request = pending.get(payload.id);
            if (!request) return;
            pending.delete(payload.id);
            clearTimeout(request.timer);
            if (payload.ok) request.resolve(payload.result ?? {});
            else request.reject(new Error(payload.error || "O processo Whatsmeow recusou o comando."));
        }
    });

    const exited = new Promise(resolve => {
        child.once("exit", (code, signal) => {
            closed = true;
            lines.close();
            detachSQLiteBridge();
            rejectPending(new Error(`O processo Whatsmeow encerrou (código ${code ?? "null"}, sinal ${signal ?? "null"}).`));
            try {
                onExit({ code, signal });
            } catch (error) {
                console.error("⚠️ Erro tratando encerramento Whatsmeow:", error);
            }
            resolve({ code, signal });
        });
    });

    child.once("error", error => {
        closed = true;
        rejectPending(new Error(`Falha no processo Whatsmeow: ${error.message}`, { cause: error }));
    });

    function sendCommand(action, fields = {}, timeoutMs = commandTimeoutMs) {
        if (closed || child.exitCode !== null || child.killed) {
            return Promise.reject(new Error("O processo Whatsmeow não está em execução."));
        }

        const id = ++nextCommandId;
        const payload = JSON.stringify({
            type: "command",
            id,
            action,
            ...fields
        });

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`O comando Whatsmeow "${action}" excedeu o tempo limite.`));
            }, timeoutMs);
            timer.unref?.();
            pending.set(id, { resolve, reject, timer });

            child.stdin.write(payload + "\n", error => {
                if (!error) return;
                const request = pending.get(id);
                if (!request) return;
                pending.delete(id);
                clearTimeout(request.timer);
                request.reject(error);
            });
        });
    }

    return {
        child,
        exited,
        pairPhone: phoneNumber => sendCommand("pair_phone", { phoneNumber }),
        refreshPairingCode: () => sendCommand("refresh_pairing_code"),
        sendText: (to, text) => sendCommand("send_text", { to, text }),
        sendRawMessage: (to, rawMessage) =>
            sendCommand("send_raw_message", { to, rawMessage }, MEDIA_COMMAND_TIMEOUT_MS),
        sendPollCreation: (to, pollName, pollOptions, selectableCount = 1) =>
            sendCommand("send_poll", { to, pollName, pollOptions, selectableCount }),
        sendPresence: presence => sendCommand("send_presence", { presence }),
        sendChatPresence: (to, chatPresence, chatPresenceMedia = "") =>
            sendCommand("send_chat_presence", { to, chatPresence, chatPresenceMedia }),
        getGroupInfo: jid => sendCommand("get_group_info", { to: jid }),
        getJoinedGroups: () => sendCommand("get_joined_groups"),
        editText: (to, text, messageId) => sendCommand("edit_text", { to, text, messageId }),
        sendReaction: (to, text, key = {}) => sendCommand("send_reaction", {
            to,
            text,
            messageId: key.id,
            messageFromMe: Boolean(key.fromMe),
            messageParticipant: key.participant || ""
        }),
        sendMedia: (to, mediaPath, mediaKind, mediaOptions = {}, cacheReferenceKey = "") =>
            sendCommand("send_media", { to, mediaPath, mediaKind, mediaOptions, cacheReferenceKey }, MEDIA_COMMAND_TIMEOUT_MS),
        sendCachedMedia: (to, mediaKind, cacheReferenceKey, mediaOptions = {}) =>
            sendCommand("send_cached_media", { to, mediaKind, cacheReferenceKey, mediaOptions }, MEDIA_COMMAND_TIMEOUT_MS),
        sendCachedAudioSticker: (to, cacheStickerReferenceKey, cacheAudioReferenceKey) =>
            sendCommand("send_cached_audio_sticker", {
                to,
                cacheStickerReferenceKey,
                cacheAudioReferenceKey
            }, MEDIA_COMMAND_TIMEOUT_MS),
        sendStickerPackPayload: (to, stickerPack) =>
            sendCommand("send_sticker_pack", { to, stickerPack }, MEDIA_COMMAND_TIMEOUT_MS),
        sendAudioSticker: (to, stickerPath, audioPath, cacheStickerReferenceKey = "", cacheAudioReferenceKey = "") =>
            sendCommand("send_audio_sticker", {
                to,
                stickerPath,
                audioPath,
                cacheStickerReferenceKey,
                cacheAudioReferenceKey
            }, MEDIA_COMMAND_TIMEOUT_MS),
        downloadMedia: async (mediaMessage, mediaKind) => {
            const result = await sendCommand(
                "download_media",
                { mediaKind, mediaMessage },
                MEDIA_COMMAND_TIMEOUT_MS
            );
            if (typeof result?.mediaPath !== "string" || !result.mediaPath) {
                throw new Error("O runtime Whatsmeow não retornou o arquivo de mídia baixado.");
            }
            try {
                return await readFile(result.mediaPath);
            } finally {
                await unlink(result.mediaPath).catch(() => {});
            }
        },
        downloadStickerPackThumbnail: async mediaMessage => {
            const result = await sendCommand(
                "download_sticker_pack_thumbnail",
                { mediaMessage },
                MEDIA_COMMAND_TIMEOUT_MS
            );
            if (typeof result?.mediaPath !== "string" || !result.mediaPath) {
                throw new Error("O runtime Whatsmeow não retornou a capa do pacote de figurinhas.");
            }
            try {
                return await readFile(result.mediaPath);
            } finally {
                await unlink(result.mediaPath).catch(() => {});
            }
        },
        close: async () => {
            if (!closed && child.exitCode === null) {
                child.kill("SIGTERM");
            }
            return exited;
        }
    };
}
