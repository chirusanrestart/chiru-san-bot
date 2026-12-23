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
processed bytes again. The expiry parser uses the signed URL's `oe` parameter
when available and otherwise falls back to a conservative 24-hour lifetime.

## Shared Node.js SQLite database

For the bot deployment, use `mediacache.OpenSQLiteFromEnv()`. It follows the
same `GACHA_DB_FILE` environment variable and default path as
`src/services/gachaDatabase.js` (`data/gacha.sqlite`). Both runtimes use the
existing `gacha_records` table. Go writes media rows under the isolated
namespace `whatsmeow-media-cache:v1`; it does not overwrite gacha, ranking,
relationship, auth or other Node namespaces.

```go
cache, err := mediacache.OpenSQLiteFromEnv()
if err != nil {
    return err
}
defer cache.Close()
```

The SQLite backend loads metadata into RAM at startup and writes only the
changed cache row with an UPSERT or DELETE. It does not rewrite the whole
database or a JSON file for each media upload. The existing JSON
`mediacache.Open(path)` backend remains available for standalone tests and
legacy use.

Both processes must point to the exact same physical database file. SQLite
WAL mode and a five-second busy timeout are configured on the Go connection
to coordinate writes with Node's `node:sqlite` connection. The CI workflow
creates a database using Node, writes a media row using Go, then reads it back
using Node to verify interoperability.

The cache keeps upload metadata in RAM for fast lookups; the SQLite database
is the durable source across restarts. This is metadata only, not the original
media bytes. A refresh after CDN expiry still requires the original processed
bytes.

## Security

Both backends contain MediaKey values, which are decryption keys. Keep the
SQLite database or JSON file outside version control and do not share it
publicly. The Go SQLite backend sets the database file to mode `0600`; the
JSON backend writes atomically with mode `0600` and creates its parent
directory with mode `0700`. Keep separate session scopes even when multiple
WhatsApp accounts share the same database.

## Validation

Unit tests use a fake uploader to verify media-type mapping, protobuf
reconstruction, key isolation, and reuse without source bytes. A linked test
device is still required to validate real WhatsApp CDN expiry behavior and
successful delivery for every media kind.
