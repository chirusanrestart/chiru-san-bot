import { createInterface } from "node:readline";
import {
    readGachaRecords,
    transactGachaRecords
} from "./gachaDatabase.js";

const MEDIA_CACHE_NAMESPACE = "whatsmeow-media-cache:v1";

function validateRequest(request) {
    if (!request || !Number.isSafeInteger(request.id) || request.id < 1) {
        throw new TypeError("Identificador da solicitação SQLite inválido.");
    }
    if (request.namespace !== MEDIA_CACHE_NAMESPACE) {
        throw new Error("Namespace de cache Whatsmeow inválido.");
    }
}

function handleRequest(request) {
    validateRequest(request);

    switch (request.operation) {
        case "load":
            return { entries: readGachaRecords(MEDIA_CACHE_NAMESPACE) };

        case "save":
            if (typeof request.key !== "string" || !request.key
                || !request.record || typeof request.record !== "object"
                || Array.isArray(request.record)) {
                throw new TypeError("Registro de mídia inválido.");
            }
            transactGachaRecords(tx => {
                tx.set(MEDIA_CACHE_NAMESPACE, request.key, request.record);
            });
            return {};

        case "delete":
            if (typeof request.key !== "string" || !request.key) {
                throw new TypeError("Chave de cache inválida.");
            }
            transactGachaRecords(tx => {
                tx.delete(MEDIA_CACHE_NAMESPACE, request.key);
            });
            return {};

        default:
            throw new Error("Operação SQLite não suportada pelo bridge Whatsmeow.");
    }
}

/**
 * Connects a Go child process to the existing Node-owned SQLite database.
 *
 * The Go child must use stdio as a JSON-lines protocol:
 * - Go stdout -> Node requests (child.stdout)
 * - Node replies -> Go stdin (child.stdin)
 * Go diagnostics must be written to stderr.
 */
export function attachWhatsmeowSQLiteBridge(child) {
    if (!child?.stdout || !child?.stdin?.write) {
        throw new TypeError("Processo Go precisa ter stdin e stdout em modo pipe.");
    }

    const lines = createInterface({
        input: child.stdout,
        crlfDelay: Infinity
    });

    lines.on("line", line => {
        let request;
        try {
            request = JSON.parse(line);
            const result = handleRequest(request);
            child.stdin.write(JSON.stringify({
                id: request.id,
                ok: true,
                ...result
            }) + "\n");
        } catch (error) {
            const id = Number.isSafeInteger(request?.id) ? request.id : 0;
            child.stdin.write(JSON.stringify({
                id,
                ok: false,
                error: String(error?.message || error)
            }) + "\n");
        }
    });

    const stop = () => lines.close();
    child.once?.("exit", stop);
    child.once?.("error", stop);
    return stop;
}
