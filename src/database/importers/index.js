import { importLegacyGacha } from "./gacha.js";
import { importLegacyMultiRpg } from "./multirpg.js";

const importers = Object.freeze([
    importLegacyGacha,
    importLegacyMultiRpg
]);

export function runLegacyImports(database) {
    return importers.map(importer => importer(database));
}
