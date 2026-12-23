const INTERACTIVE_RESPONSE_FIELDS = [
    "buttonsResponseMessage",
    "listResponseMessage",
    "templateButtonReplyMessage",
    "interactiveResponseMessage"
];

function nonEmptyString(value) {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseNativeFlowParams(value) {
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
    if (typeof value !== "string" || !value.trim()) return null;
    try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? parsed
            : null;
    } catch {
        return null;
    }
}

export function hasInteractiveResponse(message) {
    return Boolean(message && INTERACTIVE_RESPONSE_FIELDS.some(field => message[field] != null));
}

export function extractInteractiveResponseId(message = {}) {
    const nativeFlow = message.interactiveResponseMessage?.nativeFlowResponseMessage;
    const params = parseNativeFlowParams(nativeFlow?.paramsJson);

    const candidates = [
        message.buttonsResponseMessage?.selectedButtonId,
        message.templateButtonReplyMessage?.selectedId,
        message.listResponseMessage?.singleSelectReply?.selectedRowId,
        nativeFlow?.selectedButtonId,
        params?.id,
        params?.selectedId,
        params?.selected_id,
        params?.selectedRowId,
        params?.selectedButtonId,
        params?.button_id,
        params?.row_id
    ];

    for (const candidate of candidates) {
        const value = nonEmptyString(candidate);
        if (value) return value;
    }
    return null;
}
