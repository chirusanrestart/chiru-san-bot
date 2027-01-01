export async function sendStickerBatch(sock, jid, stickers, options = {}, sendAsPack) {
    if (!Array.isArray(stickers)) {
        throw new TypeError("stickers precisa ser um array");
    }
    if (stickers.length === 0) return { mode: "empty", sent: 0 };

    const count = stickers.length;
    const supportsWhatsmeowNativePacks =
        typeof sock?.sendStickerPackPayload === "function";
    const supportsBaileysNativePacks =
        typeof sock?.waUploadToServer === "function" &&
        typeof sock?.relayMessage === "function";

    if (supportsWhatsmeowNativePacks || supportsBaileysNativePacks) {
        if (typeof sendAsPack !== "function") {
            throw new TypeError("A função de envio nativo de pacotes não foi informada.");
        }
        await sendAsPack(sock, jid, stickers, options);
        return { mode: "pack", sent: count };
    }

    if (typeof sock?.sendMessage !== "function") {
        throw new TypeError("O socket não possui sendMessage para enviar figurinhas individuais.");
    }

    for (const sticker of stickers) {
        await sock.sendMessage(jid, { sticker });
    }

    return { mode: "individual", sent: count };
}
