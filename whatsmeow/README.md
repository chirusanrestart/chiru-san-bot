# Whatsmeow media upload cache

This package caches WhatsApp CDN upload metadata so the same processed media
does not need to be encrypted and uploaded again for every recipient. The
existing Baileys runtime is not changed.

## Supported message kinds

The shared cache reconstructs message protobufs for:

- Images and photos (`ImageMessage`)
- Videos (`VideoMessage`, including `StreamingSidecar`)
- Audio and voice notes (`AudioMessage`, including PTT, duration and waveform)
- Documents (`DocumentMessage`, including title and filename)
- Static or animated stickers (`StickerMessage`, using WhatsApp's image-key family)
- Sticker-pack payloads (`StickerPackMessage`, using the sticker-pack upload-key family)

A sticker pack's individual sticker files remain separately cacheable as
stickers. Each sticker's final WebP/Lottie bytes get their own key. The pack
payload has its own entry and metadata; it does not replace the individual
sticker media references.

## Account-scoped keys

Use `KeyFor(sessionScope, kind, processedBytes)` for the shared cache. The
scope should identify the WhatsApp account/session (for example, its own
logged-in JID). The scope is hashed before it is stored in the cache key, so
the account identifier is not written as plaintext. Different accounts and
different message kinds cannot accidentally reuse the same entry.

Hash the exact bytes that will be uploaded. For stickers, hash the converted
WebP/Lottie output, not the original source image. For videos and audio, hash
the final encoded media bytes.

## Example

```go
cache, err := mediacache.Open("data/whatsmeow-media-cache.json")
if err != nil {
    return err
}

scope := ownJID.String()
key := mediacache.KeyFor(scope, mediacache.KindSticker, webpBytes)
options := mediacache.MediaOptions{
    Mimetype: "image/webp",
    Width: 512,
    Height: 512,
    StickerAnimated: false,
}

// First send: upload once, cache the reference, then send.
_, err = cache.SendMedia(ctx, client, firstJID, scope,
    mediacache.KindSticker, key, webpBytes, options)
if err != nil {
    return err
}

// Later recipients: no source read and no second upload while the reference is valid.
_, err = cache.SendMedia(ctx, client, secondJID, scope,
    mediacache.KindSticker, key, nil, options)
if err != nil {
    return err
}
```

`UploadMedia` can also be used when the caller wants to compose or inspect
the returned `waE2E.Message` before sending. Message-specific fields such as
captions, filenames, durations and sticker metadata are supplied per send and
are not frozen into the cached upload record.

The original `Key(data)`, `UploadVideo`, `GetVideoMessage` and `SendVideo`
functions remain available for the earlier video-only API. New code should use
the account-scoped `KeyFor` and the generic media methods.

## Cache behavior and refresh

The cache stores only upload metadata, never the original media bytes. On a
valid hit, a fresh protobuf message is reconstructed from the saved URL,
DirectPath, MediaKey, hashes, length and (when returned) StreamingSidecar.
When the signed CDN reference expires, the next upload requires the original
processed bytes again. WhatsApp's `oe` query parameter is parsed as a
hexadecimal Unix timestamp. The cache checks both the returned URL and
DirectPath, uses the earliest valid expiry, and stops reusing the reference
five minutes before that deadline. If the response has no parseable `oe`
parameter, the cache uses a bounded 24-hour fallback rather than keeping the
reference indefinitely. Entries are checked against their expiry on every
read, including after reopening the persistent cache.

## Dedicated Node-owned media-cache SQLite database

The compiled Go process does not open SQLite and has no SQLite driver or CGO
dependency for cache persistence. It sends JSON-line requests over standard
streams, and Node handles `load`, `save` and `delete` through the built-in
`node:sqlite` module in `src/services/mediaCacheDatabase.js`.

The dedicated file is `data/media-cache.sqlite`, configurable with
`MEDIA_CACHE_DB_FILE`. It uses the `media_cache_records` table and is
separate from both `data/gacha.sqlite` and `data/auth.sqlite`. On the first
open after upgrading from the earlier shared-database version, the Node
service copies the old `whatsmeow-media-cache:v1` rows out of `gacha.sqlite`
in a transaction. It removes the old namespace only after the new database
commit succeeds.

Start the compiled Go process as a child of Node with stdin and stdout piped:

```js
import { spawn } from "node:child_process";
import { attachWhatsmeowSQLiteBridge } from "./services/whatsmeowSQLiteBridge.js";

const child = spawn(binaryPath, [], {
    stdio: ["pipe", "pipe", "inherit"]
});
attachWhatsmeowSQLiteBridge(child);
```

In the Go process, initialize the cache with:

```go
cache, err := mediacache.OpenNodeSQLiteFromStdio()
if err != nil {
    return err
}
defer cache.Close()
```

Go stdout is reserved for bridge messages, so write Go logs to stderr.
The Go cache loads upload metadata into RAM once at startup and sends only
incremental row changes to Node. Node remains the sole SQLite owner and
applies WAL, busy-timeout and file permissions. The JSON
`mediacache.Open(path)` backend remains available for standalone use and
tests.

## Security

Cache records contain MediaKey values, which are decryption keys. Keep the
bot database or JSON cache outside version control and do not share it
publicly. The JSON backend writes atomically with mode `0600` and creates its
parent directory with mode `0700`. Keep separate session scopes even when
multiple WhatsApp accounts share the same database.

## Validation

Go unit tests verify the JSON-line request/response protocol. The Node
integration test starts the compiled Go test helper as a child process,
executes the bridge through the existing `node:sqlite` database service, and
checks that Node-created rows survive while Go-created media metadata is
visible through Node. A linked test device is still required to validate real
WhatsApp CDN expiry behavior and successful delivery for every media kind.
