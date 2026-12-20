import { closeDatabase, openDatabase } from "./client.js";

export async function startWithDatabase(startup, options = {}) {
    if (typeof startup !== "function") {
        throw new TypeError("Application startup must be a function.");
    }

    await openDatabase(options);
    return startup();
}

export function createDatabaseShutdownHandler(options = {}) {
    const exit = typeof options.exit === "function"
        ? options.exit
        : code => process.exit(code);
    const logger = typeof options.logger === "function"
        ? options.logger
        : (...args) => console.error(...args);

    let shutdownPromise = null;

    return signal => {
        if (shutdownPromise) return shutdownPromise;

        const exitCode = signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 1;
        shutdownPromise = closeDatabase()
            .catch(error => {
                logger("❌ Falha ao fechar o banco SQLite:", error?.message || error);
            })
            .then(() => exit(exitCode));

        return shutdownPromise;
    };
}
