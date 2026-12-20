export function createOperationRegistry() {
    let pingSequence = 0;

    return new Map([
        ["database.ping", ({ payload }) => ({
            ok: true,
            nonce: typeof payload?.nonce === "string" ? payload.nonce : null,
            sequence: ++pingSequence
        })]
    ]);
}

export function executeDatabaseOperation(db, operation, payload, registry) {
    const handler = registry.get(operation);
    if (typeof handler !== "function") {
        throw new Error(`Unknown database operation: ${operation}`);
    }

    return handler({ db, payload });
}
