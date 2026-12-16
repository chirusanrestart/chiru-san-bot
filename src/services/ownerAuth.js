function normalizePhoneJid(value) {
    if (typeof value !== "string") return "";

    const match = /^(\\d+)(?::\\d+)?@s\\.whatsapp\\.net$/.exec(value.trim());
    return match?.[1] || "";
}

function normalizeLidJid(value) {
    if (typeof value !== "string") return "";

    const match = /^(\\d+)(?::\\d+)?@lid$/.exec(value.trim());
    return match ? `${match[1]}@lid` : "";
}

export async function isOwnerMessage(msg, sock) {
    const configuredOwner = String(process.env.OWNER_NUMBER || "").replace(/\\D/g, "");
    if (!configuredOwner) return false;

    const key = msg?.key || {};
    // Em grupos com identificadores LID, usa o JID alternativo de número quando o Baileys o fornece.
    const candidates = [
        key.participantAlt,
        key.remoteJidAlt,
        key.participant,
        key.remoteJid
    ];

    for (const candidate of candidates) {
        const phone = normalizePhoneJid(candidate);
        if (phone !== "" && phone === configuredOwner) return true;

        const lid = normalizeLidJid(candidate);
        if (!lid) continue;

        try {
            const phoneJid = await sock?.signalRepository?.lidMapping?.getPNForLID?.(lid);
            const mappedPhone = normalizePhoneJid(phoneJid);
            if (mappedPhone !== "" && mappedPhone === configuredOwner) return true;
        } catch {
            // Sem um mapeamento confiável, a mensagem continua não autorizada.
        }
    }

    return false;
}
