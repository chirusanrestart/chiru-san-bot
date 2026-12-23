# Whatsmeow media upload cache

This package adds an isolated, persistent cache for uploaded WhatsApp videos.
It does not replace or alter the existing Baileys transport.

## What is cached

The cache stores the upload reference and all cryptographic metadata needed to
reconstruct a `waE2E.VideoMessage`:

- URL and DirectPath
- MediaKey
- FileEncSHA256 and FileSHA256
- FileLength
- StreamingSidecar (required for normal video streaming)

The byte slices are encoded as base64 by Go's JSON encoder. This is important:
whatsmeow's `UploadResponse` intentionally excludes several byte fields from
default JSON serialization, so the cache uses its own explicit record.

## Example

```go
cache, err := mediacache.Open("data/whatsmeow-video-cache.json")
if err != nil {
    return err
}

// Read the source once. Keep the resulting key alongside the media reference.
videoBytes, err := os.ReadFile(videoPath)
if err != nil {
    return err
}
key := mediacache.Key(videoBytes)

options := mediacache.VideoOptions{
    Mimetype: "video/mp4",
    Caption:  "Hello!",
}

// First recipient: uploads and stores the metadata.
_, err = cache.SendVideo(ctx, client, firstJID, key, videoBytes, options)
if err != nil {
    return err
}

// Later recipients: no source file read, no second encryption, no second upload.
_, err = cache.SendVideo(ctx, client, secondJID, key, nil, options)
if err != nil {
    return err
}
```

Use the same SHA-256 key for every recipient of the exact same bytes. Message
presentation fields such as caption can differ per recipient.

## Expiration and refresh

If WhatsApp returns an `oe` expiry parameter, the cache parses it and expires
the entry five minutes early. If no parseable expiry is present, it uses a
conservative 24-hour lifetime. An expired entry is not reused. The next upload
requires the original bytes again, so the caller can re-read the source only
when a refresh is actually needed.

## Security

The JSON contains MediaKey values, which are decryption keys. Keep the cache
outside version control, protect it with filesystem permissions, and do not
share it publicly. The file is written atomically with mode `0600`, and its
parent directory is created with mode `0700`.
