import { importLegacyGacha } from "./gacha.js";
import { importLegacyMultiRpg } from "./multirpg.js";
import { importLegacyRelationships } from "./relationships.js";
import { importLegacyGroupRanking } from "./groupRanking.js";
import { importLegacyCommandLimits, importLegacyRankLimits } from "./commandLimits.js";
import { importLegacyGroupState, importLegacyWelcomeSettings, importLegacyAutoSticker, importLegacyMenuSettings } from "./groupSettings.js";
import { importLegacyGroupMetadataCache } from "./groupMetadataCache.js";
import { importLegacyCharacterLongTermMemory } from "./characterLongTermMemory.js";

const importers = Object.freeze([
    importLegacyGacha,
    importLegacyMultiRpg,
    importLegacyRelationships,
    importLegacyGroupRanking,
    importLegacyCommandLimits,
    importLegacyRankLimits,
    importLegacyGroupState,
    importLegacyWelcomeSettings,
    importLegacyAutoSticker,
    importLegacyMenuSettings,
    importLegacyGroupMetadataCache,
    importLegacyCharacterLongTermMemory
]);

export function runLegacyImports(database) {
    return importers.map(importer => importer(database));
}
