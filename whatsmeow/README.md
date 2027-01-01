# Whatsmeow media upload cache

This package caches WhatsApp CDN upload metadata so the same processed media
does not need to be encrypted and uploaded again for every recipient. The
existing Baileys runtime is not changed.

## Experimental Whatsmeow runtime

The Go runtime can be enabled without replacing or deleting the Baileys
runtime. Baileys remains the default. Set `WHATSAPP_ENGINE=whatsmeow` and
point `WHATSAPP_GO_BINARY` to the compiled executable.

### Build for Linux AMD64

From the repository root:

```sh
mkdir -p whatsmeow/dist
cd whatsmeow
go mod tidy
node ../scripts/patch-whatsmeow-sticker-pack.mjs
CGO_ENABLED=1 go build -trimpath -ldflags="-s -w" -o dist/whatsmeow .
```

### Build for Android

The `Build Whatsmeow Android` GitHub Actions workflow applies the pinned
sticker-pack compatibility patch after resolving Go dependencies, then builds
ARMv7 and ARM64 executables with the Android NDK. Download the matching artifact
and place the executable at the path configured in `WHATSAPP_GO_BINARY`, or
change that variable to its actual path. The same workflow also builds a
Linux AMD64 executable for server hosts.

### Pair using a phone number

Set `WHATSAPP_ENGINE=whatsmeow`. On first start, the runtime waits for the
WhatsApp connection and then asks for the phone number in international
format, including country code and area code. Enter digits only. The
Whatsmeow process generates and prints the temporary pairing code. On the
phone, open **Linked devices**, choose **Link a device**, then choose the
phone-number pairing option and enter the code shown in the terminal.

For unattended startup, `WHATSAPP_PHONE_NUMBER` can contain the
international phone number. Keep it private and leave it blank when the
terminal prompt is preferred. The pairing code is temporary, so enter it
promptly.

The linked-device session is stored by Whatsmeow's Go SQL store in
`WHATSMEOW_DB_FILE` (default `data/whatsmeow.sqlite`). It is a separate
SQLite file from Baileys' `AUTH_DB_FILE` (default `data/auth.sqlite`); the
Go runtime rejects configurations that point both variables at the same file.
The media cache continues to use the Node-owned `MEDIA_CACHE_DB_FILE` over
the dedicated file-descriptor bridge.

### Current runtime scope

The experimental Node compatibility socket currently supports text messages,
raw protobuf messages, quoted text replies, text mentions, poll creation,
online/offline presence, typing/recording indicators, group metadata lookup,
joined-group listing, media sends (images, videos, audio, documents and
individual stickers), native installable sticker-pack messages (ZIP plus pack
thumbnail), media downloads, message reactions and text edits through Whatsmeow. Native pack creation keeps
the existing Node ZIP/encryption pipeline and passes the encrypted files to
the Go runtime, which uploads them through Whatsmeow's authenticated media
transport before sending `StickerPackMessage`. The pack-thumbnail media route
and message classification are applied to the exact Whatsmeow version pinned
in `go.mod` by `scripts/patch-whatsmeow-sticker-pack.mjs`. The Go media cache
is connected to regular media uploads: it reuses account-scoped upload
metadata while the signed WhatsApp CDN reference is valid, and refreshes it
after expiry when the processed source bytes are still available.

Baileys remains the default engine unless `WHATSAPP_ENGINE=whatsmeow` is
explicitly set. Keep the migration branch as a test environment; this is not
yet full Baileys feature parity.

**Still not supported:** group administration changes (promote/remove/ban,
subject and description updates), message deletion/revocation, privacy-setting
updates and the remaining Baileys-only socket methods. Raw protobuf sending
exposes additional message types when their payload is constructed with the
exact Whatsmeow proto JSON field names.
Native sticker-pack delivery has compile/unit-test coverage, but still needs
a real linked-device test to verify installability and the displayed cover in
WhatsApp. The individual-sticker fallback remains available for sockets that
do not expose native pack support.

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
