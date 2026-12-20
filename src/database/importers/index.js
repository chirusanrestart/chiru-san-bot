import { importLegacyGacha } from "./gacha.js";
import { importLegacyMultiRpg } from "./multirpg.js";
import { importLegacyRelationships } from "./relationships.js";
import { importLegacyGroupRanking } from "./groupRanking.js";
import { importLegacyCommandLimits, importLegacyRankLimits } from "./commandLimits.js";

const importers = Object.freeze([
    importLegacyGacha,
    importLegacyMultiRpg,
    importLegacyRelationships,
    importLegacyGroupRanking,
    importLegacyCommandLimits,
    importLegacyRankLimits
]);

export function runLegacyImports(database) {
    return importers.map(importer => importer(database));
}
