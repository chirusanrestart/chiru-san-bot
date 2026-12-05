import { makeCacheableSignalKeyStore } from "@whiskeysockets/baileys";

/**
 * Keeps the existing credential object and adds Baileys' built-in cache
 * around the persistent Signal key store.
 */
export function createCachedAuthState(state) {
    return {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys)
    };
}
