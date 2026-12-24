# Whatsmeow engine implementation inventory

Date: 2026-12-23

## Versioned baseline

- Repository: `chirusanrestart/chiru-san-bot`
- Base branch: `migration/whatsmeow`
- Base commit: `75882dc8f1a7cdef50a18dc7d650cd3a289a4fa4`
- Implementation branch: `feat/whatsmeow-engine-native`
- This branch was created from the exact migration branch head above. No production transport switch is included.

## Confirmed files in the migration branch

- `src/services/whatsmeowCompat.js` exists and exports `normalizeWhatsmeowMessage(event)`.
- `tests/whatsmeowCompat.test.js` exists and covers private messages, group participants, bot-authored messages, and malformed events.
- `.github/workflows/go-android.yml` exists with Android ARMv7/ARM64 matrix entries.
- The Android workflow currently marks the Go source as optional and skips compilation when `whatsmeow/go.mod` is missing.
- `package.json` uses Node.js ESM and `node:test`; the project engine constraint is `>=22.13.0`.

## Confirmed missing from this versioned branch

- No `whatsmeow/` directory or `whatsmeow/go.mod`.
- No `src/services/whatsmeowSocket.js` or other Node bridge transport implementation in `src/services/`.
- The compatibility normalizer is not itself a Go bridge and does not establish an IPC contract.

## Local Go checkout status

The user has previously worked with a local Termux checkout at `~/chiru-whatsmeow-test`. That local filesystem is not mounted in this execution environment, so its branch, commit, remotes, dirty state, module path, Go version, transport, and tests cannot be inspected here. GitHub repository lookup for `chiru-whatsmeow-test` under `chirusanrestart` returned no repository.

**Stop condition:** Do not create replacement Go source, choose a new IPC protocol, or overwrite/move local files until the actual local Go checkout is supplied as a readable repository or source archive and its state is inventoried.

## Next required input

Provide either:
1. the actual GitHub repository URL and branch containing the existing Go checkout, or
2. a source archive of `~/chiru-whatsmeow-test` with credentials, `.env`, WhatsApp session/auth data, generated binaries, and dependency caches excluded.

After source inspection, continue the approved foundation plan with the real Go module and bridge contract. Preserve the existing Node compatibility adapter and Baileys runtime until the acceptance gates pass.
