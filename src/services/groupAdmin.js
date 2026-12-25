const PARTICIPANT_ADDRESS_FIELDS = ["id", "jid", "lid", "phoneNumber"];

function normalizeParticipantAddress(value) {
    if (typeof value !== "string") return "";
    const address = value.trim().toLowerCase();
    const match = /^(\\d+)(?::\\d+)?(@(?:s\\.whatsapp\\.net|lid))$/.exec(address);
    return match ? match[1] + match[2] : address;
}

function getParticipantAddresses(participant) {
    return PARTICIPANT_ADDRESS_FIELDS
        .map(field => normalizeParticipantAddress(participant?.[field]))
        .filter(Boolean);
}

export function getMessageParticipantIdentifiers(msg) {
    const key = msg?.key || {};
    return [key.participant, key.participantAlt, msg?.participant, msg?.participantAlt];
}

export function findGroupParticipant(metadata, identifiers) {
    const values = Array.isArray(identifiers) ? identifiers : [identifiers];
    const candidates = new Set(values.map(normalizeParticipantAddress).filter(Boolean));
    if (candidates.size === 0 || !Array.isArray(metadata?.participants)) return null;

    return metadata.participants.find(participant =>
        getParticipantAddresses(participant).some(address => candidates.has(address))
    ) || null;
}

export function isGroupAdminParticipant(participant) {
    return participant?.admin === "admin" ||
        participant?.admin === "superadmin" ||
        participant?.isAdmin === true ||
        participant?.isSuperAdmin === true;
}

export function isGroupAdmin(metadata, identifiers) {
    return isGroupAdminParticipant(findGroupParticipant(metadata, identifiers));
}
