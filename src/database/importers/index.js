import { importLegacyGacha } from "./gacha.js";

const importers = Object.freeze([
    importLegacyGacha
]);

export function runLegacyImports(database) {
    return importers.map(importer => importer(database));
}
