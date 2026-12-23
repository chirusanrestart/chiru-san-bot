# Chiru Whatsmeow Sticker Packs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upload and send complete WhatsApp sticker packs through the Chiru Whatsmeow fork, including the ZIP, separately encrypted thumbnail, metadata, and final StickerPackMessage stanza.

**Architecture:** Preserve Chiru's existing Node-side sticker conversion, metadata, and ZIP creation. Port the transport-specific behavior into Go: classify StickerPackMessage as media/sticker_pack, add the dedicated thumbnail media type, upload the thumbnail with the pack ZIP's existing media key, and send the generated protobuf through Whatsmeow.

**Tech Stack:** Go, Whatsmeow, `waE2E.StickerPackMessage`, `UploadReader`, HKDF-SHA256, AES-CBC/HMAC, Node.js ESM, existing ZIP worker, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

**Prerequisite:** Complete the foundation plan and identify the working local Go project/bridge. This plan is informed by upstream issue [tulir/whatsmeow#1370](https://github.com/tulir/whatsmeow/issues/1370), which is open as of 2026-12-23 and describes the missing stanza classification and shared-media-key thumbnail upload.

## Global Constraints

- Preserve the existing Chiru pack builder and ZIP worker unless a test proves a specific incompatibility.
- The ZIP and thumbnail are separate uploads; the thumbnail uses the same media key as the ZIP but a distinct HKDF info label.
- Use exact media type strings and path mappings; do not reuse the generic link-thumbnail key.
- Keep large media streamed or file-backed. Do not add base64 IPC for full ZIPs or thumbnails.
- Keep the existing maximum of 60 stickers per pack and all metadata rules enforced by `src/services/stickerPack.js`.
- Preserve Whatsmeow's MPL-2.0 notices and keep the fork patch minimal.

## Review Focus

- ZIP near empty or unusually large: reject empty input and ensure file lengths/hashes describe the actual stream.
- Thumbnail key mismatch: assert both media uploads use the same pack media key while deriving different keys from their respective HKDF info strings.
- Incorrect stanza attributes: assert exact `type="media"` and `mediatype="sticker_pack"` classification.
- Duplicate sticker content or tray icon: preserve stable filenames and avoid corrupting or detaching Node buffers.
- Upload failure between ZIP and thumbnail: clean temporary files and return an error without sending an incomplete pack.

---

### Task 1: Add the missing StickerPackMessage stanza classification

**Files:**
- Modify: `whatsmeow/send.go`
- Create or modify: `whatsmeow/send_test.go` or the existing message-classification test file.

**Interfaces:**
- `getMediaTypeFromMessage(msg *waE2E.Message) string` returns `"sticker_pack"` for a non-nil StickerPackMessage.
- `getTypeFromMessage(msg *waE2E.Message) string` returns `"media"` through the existing media-type path.

- [ ] **Step 1: Write failing classification tests**

Construct `waE2E.Message{StickerPackMessage: &waE2E.StickerPackMessage{...}}` and assert media type `"sticker_pack"` and message type `"media"`.

- [ ] **Step 2: Run the focused test**

Run: `go test . -run TestStickerPackMessageType -v`

Expected: FAIL because the current upstream switch has no StickerPackMessage case.

- [ ] **Step 3: Add the minimal switch case**

Add the StickerPackMessage case to `getMediaTypeFromMessage`; let `getTypeFromMessage` use its existing `getMediaTypeFromMessage(msg) != ""` branch.

- [ ] **Step 4: Verify classification and neighboring cases**

Run: `go test . -run 'Test(StickerPackMessageType|MessageType)' -v`

Expected: PASS with existing text, sticker, image, and video classifications unchanged.

### Task 2: Add the dedicated sticker-pack thumbnail media type

**Files:**
- Modify: `whatsmeow/download.go`
- Create or modify: `whatsmeow/download_test.go`

**Interfaces:**
- Add `const MediaStickerPackThumbnail MediaType = "WhatsApp Sticker Pack Thumbnail Keys"`.
- Map `MediaStickerPackThumbnail` to `"thumbnail-sticker-pack"` in `mediaTypeToMMSType`.
- Map `"StickerPackMessage"` to `MediaStickerPackThumbnail` in `classToThumbnailMediaType`, allowing the existing `DownloadThumbnail` API to handle pack thumbnails when the generated type implements `DownloadableThumbnail`.

- [ ] **Step 1: Write failing media-type and thumbnail-mapping tests**

Assert the exact HKDF media label, MMS path, and `StickerPackMessage` thumbnail lookup.

- [ ] **Step 2: Run the focused test**

Run: `go test . -run TestStickerPackThumbnailMediaType -v`

Expected: FAIL because the dedicated mapping is missing.

- [ ] **Step 3: Add the media constant and mappings**

Use the exact WhatsApp label `WhatsApp Sticker Pack Thumbnail Keys`; do not use `WhatsApp Link Thumbnail Keys`.

- [ ] **Step 4: Verify pack ZIP and thumbnail mappings independently**

Run: `go test . -run TestStickerPack -v`

Expected: PASS; `MediaStickerPack` remains mapped to `"sticker-pack"` and the thumbnail uses `"thumbnail-sticker-pack"`.

### Task 3: Add upload encryption with an existing media key

**Files:**
- Modify: `whatsmeow/upload.go`
- Create or modify: `whatsmeow/upload_test.go`

**Interfaces:**
- Add `func (cli *Client) UploadReaderWithMediaKey(ctx context.Context, plaintext io.Reader, tempFile io.ReadWriteSeeker, appInfo MediaType, mediaKey []byte) (UploadResponse, error)`.
- Refactor `UploadReader` to use the same internal streaming/encryption helper with a newly generated 32-byte media key.
- `UploadReaderWithMediaKey` validates the supplied key length and uses it unchanged.

- [ ] **Step 1: Write failing tests for key validation and encryption output**

Assert a 32-byte supplied key is returned unchanged in UploadResponse and malformed key lengths are rejected. Verify plaintext SHA-256, encrypted SHA-256, and file length for a small known payload.

- [ ] **Step 2: Run the focused test**

Run: `go test . -run TestUploadReaderWithMediaKey -v`

Expected: FAIL because the helper does not exist.

- [ ] **Step 3: Refactor the streaming encryption path**

Factor the current `UploadReader` implementation so regular uploads still generate a random media key and the new method can reuse an existing key. Keep temporary-file cleanup and error behavior identical.

- [ ] **Step 4: Verify existing UploadReader behavior did not regress**

Run: `go test . -run 'TestUploadReader' -v`

Expected: PASS for both generated-key and caller-supplied-key paths.

### Task 4: Implement the Go StickerPack upload and send helper

**Files:**
- Create: `whatsmeow/stickerpack.go`
- Create: `whatsmeow/stickerpack_test.go`
- Reuse: `whatsmeow/upload.go`, `whatsmeow/send.go`, and generated `waE2E.StickerPackMessage`.

**Interfaces:**
- Add `const MaxStickerPackSize = 60` and validate a pack contains 1–60 stickers before either upload.
- Add `type StickerMetadata struct` with `FileName string`, `IsAnimated bool`, `Emojis []string`, `AccessibilityLabel string`, `IsLottie bool`, and `Mimetype string`.
- Add `type StickerPackUpload struct` with `PackID string`, `ZIP io.Reader`, `Thumbnail io.Reader`, `Name string`, `Publisher string`, `Description string`, `Stickers []StickerMetadata`, and `TrayIconFileName string`.
- Add `func (cli *Client) UploadStickerPack(ctx context.Context, req StickerPackUpload) (*waE2E.StickerPackMessage, error)`. It constructs the protobuf in Go; Node sends plain metadata only.
- Add `func (cli *Client) SendStickerPack(ctx context.Context, to types.JID, pack *waE2E.StickerPackMessage) (SendResponse, error)`.

- [ ] **Step 1: Write failing tests for returned pack fields**

Test empty ZIP input, empty thumbnail input, an empty sticker list, exactly 60 stickers accepted, and 61 stickers rejected before upload. Test that Go constructs the protobuf from plain metadata and fills ZIP `FileSHA256`, `FileEncSHA256`, `MediaKey`, `DirectPath`, and `FileLength`, plus thumbnail direct path/hashes, 252x252 dimensions, media-key timestamp, user-created origin, tray icon filename, and image-data hash.

- [ ] **Step 2: Write a test that proves shared-key use**

Assert the ZIP upload produces one 32-byte media key and the thumbnail upload receives that exact key while using `MediaStickerPackThumbnail`. Assert the derived thumbnail encryption material is distinct from the ZIP's because the HKDF info labels differ.

- [ ] **Step 3: Write a test for partial upload failure**

Simulate thumbnail upload failure after ZIP upload and assert no StickerPackMessage is returned for sending and all temporary files are removed.

- [ ] **Step 4: Implement UploadStickerPack**

Validate non-empty PackID, ZIP, thumbnail, and tray icon filename plus 1–60 sticker entries. Generate the StickerPackMessage from the plain request metadata in Go, set origin to USER_CREATED, and set pack size from the ZIP upload's FileLength. Upload the ZIP with `MediaStickerPack`, then upload the thumbnail with `UploadReaderWithMediaKey` and `MediaStickerPackThumbnail`. Populate every media field from the two UploadResponse values. Generate each nested sticker protobuf from `StickerMetadata`; Node must not serialize a Baileys protobuf.

- [ ] **Step 5: Implement SendStickerPack**

Validate the target and pack message, then call `Client.SendMessage`. Do not introduce a separate relay protocol if the existing SendMessage path handles the message after Task 1's classification fix.

- [ ] **Step 6: Run focused Go tests**

Run: `go test . -run TestStickerPack -v`

Expected: PASS for metadata, shared media key, media mappings, and failure cleanup.

### Task 5: Connect the existing Node pack builder to the Go upload path

**Files:**
- Modify: `src/services/stickerPack.js`
- Modify: `src/services/whatsmeowSocket.js`
- Modify: `tests/whatsmeowSocket.test.js`
- Create or modify: pack bridge tests under `tests/`

**Interfaces:**
- Node bridge request: `send_sticker_pack` with ZIP file reference, thumbnail file reference, and pack metadata/sticker entries.
- Socket methods: `generateMessageID()` delegates to Go `Client.GenerateMessageID()` for the protocol pack ID; `sendStickerPack(jid, packFiles, metadata)` sends the ZIP, thumbnail, and plain metadata. Temporary filenames use Node's `randomUUID()`.
- Preserve the existing `sendStickerPack(sock, jid, stickers, options)` service contract used by `app.js`, `loteCollector.js`, and the `.pack` command.

- [ ] **Step 1: Write a failing Node contract test**

Assert the existing pack service sends the ZIP/thumbnail as file references, forwards plain metadata, and does not serialize protobuf objects or large buffers as base64.

- [ ] **Step 2: Adapt the Go bridge dispatcher**

Map the request to `UploadStickerPack` and `SendStickerPack` using the transport contract established by the foundation plan.

- [ ] **Step 3: Adapt the Node service with the smallest change**

Keep ZIP construction, sticker deduplication, cover handling, metadata, and pack-size limits intact. Write the generated thumbnail Buffer to a temporary file with a bounded, collision-safe name and clean it in a finally block. Remove Baileys-specific imports and helpers (`proto`, `getMediaKeys`, media-path/HKDF maps, `generateMessageIDV2`, `waUploadToServer`, and Node-side pack encryption). Get the protocol pack ID from the Go client's `GenerateMessageID()`; use Node `randomUUID()` only for local temp filenames. Pass only plain metadata and file references to Go.

- [ ] **Step 4: Run all pack-related Node tests**

Run the existing sticker-pack tests and the new bridge tests. Expected: PASS without changes to command behavior.

### Task 6: Verify real WhatsApp delivery

**Files:**
- Update: `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md` with verified results.
- No production cut-over in this task.

- [ ] **Step 1: Send a small pack with one static and one animated sticker**

Verify the pack opens in an official WhatsApp client, shows the correct name/publisher/thumbnail, and contains both stickers.

- [ ] **Step 2: Send a maximum-size allowed pack**

Verify the existing pack limit, ZIP size, and temp-file cleanup.

- [ ] **Step 3: Verify receipt and download**

Verify the received StickerPackMessage can be parsed and its ZIP/thumbnail references are valid.

- [ ] **Step 4: Record measured resource use**

Record CPU and peak RAM during pack creation and sending on the same hardware/workload used for the Baileys comparison.

**Completion gate:** classification, ZIP upload, shared-key thumbnail upload, Node bridge, and real-device opening all pass. Do not claim StickerPack support based only on protobuf serialization.
