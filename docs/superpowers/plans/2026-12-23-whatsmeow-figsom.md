# Chiru Whatsmeow FigSom Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send a WebP animated sticker with its associated Opus audio as one FigSom message using the Go Whatsmeow engine.

**Architecture:** Keep the current Node.js FFmpeg/Melissa API generation path. Remove the Baileys-only message-content generation and encoder monkey patch; stream the sticker and audio through Whatsmeow, build the generated StickerMessage audio oneof, and send one message through the Go client.

**Tech Stack:** Go, Whatsmeow, generated `waE2E.StickerMessage` protobuf, `waE2E.AudioMessage`, Node.js ESM, FFmpeg, existing Melissa API, node:test.

**Spec:** `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md`

**Prerequisite:** Complete the foundation plan. The pinned Whatsmeow protobuf schema must include the StickerMessage audio oneof at field 26.

## Global Constraints

- Preserve the existing FFmpeg/Melissa API extraction and encoding behavior.
- Do not use Baileys' `generateWAMessageContent` or monkey-patch its protobuf encoder in the Whatsmeow path.
- Use the generated Go type `waE2E.StickerMessage_AudioMessage` for the StickerMessage audio oneof.
- Upload sticker bytes with `MediaImage` and audio bytes with `MediaAudio`; mark the audio message as PTT to preserve the current FigSom behavior.
- Prefer file-backed streaming over copying full WebP/OGG buffers into JSON/base64.
- Protobuf serialization passing is necessary but not sufficient; delivery/playback must be tested on a real supported WhatsApp client.

## Review Focus

- Sticker without audio: reject before upload rather than sending a partial FigSom.
- Audio without sticker: reject before upload.
- Empty or truncated media files: return a structured error and remove temporary output files.
- Audio duration/size boundaries: preserve the current five-second extraction and configured size limits.
- Protobuf schema drift: test the generated getter after marshal/unmarshal to prove the nested audio field survives.

---

### Task 1: Add a typed Go FigSom send method

**Files:**
- Create: `whatsmeow/figsom.go`
- Create: `whatsmeow/figsom_test.go`
- Reuse: `whatsmeow/upload.go`, `whatsmeow/send.go`, and generated `waE2E` protobuf types.

**Interfaces:**
- Add `type StickerWithAudioOptions struct` with `StickerMimetype string`, `AudioMimetype string`, `IsAnimated bool`, `PTT bool`, and `DurationSeconds uint32`.
- Add `func (cli *Client) SendStickerWithAudio(ctx context.Context, to types.JID, sticker io.Reader, audio io.Reader, opts StickerWithAudioOptions) (SendResponse, error)`.

- [ ] **Step 1: Write failing tests for input validation**

Test nil/empty sticker input, nil/empty audio input, missing MIME types, and invalid destination JID. The method must fail before uploading either file.

- [ ] **Step 2: Write a protobuf round-trip test**

Construct a StickerMessage with nested audio, marshal it with `google.golang.org/protobuf/proto`, unmarshal it, and assert `GetAudioMessage()` is non-nil, MIME type is `audio/ogg; codecs=opus`, PTT is true, and animated sticker metadata is preserved.

- [ ] **Step 3: Run the focused Go test**

Run: `go test . -run TestSendStickerWithAudio -v`

Expected: FAIL until the new method and protobuf construction exist.

- [ ] **Step 4: Implement the media uploads**

Upload the WebP sticker using `MediaImage` and the OGG/Opus track using `MediaAudio`. Populate each generated message with its corresponding URL/direct path, key, hashes, MIME type, length, and timestamp.

- [ ] **Step 5: Build the StickerMessage oneof and send it**

Set `StickerMessage.Audio` to `&waE2E.StickerMessage_AudioMessage{AudioMessage: audioMessage}`, set `StickerMessage.IsAnimated` from options, and call `Client.SendMessage` with a single `waE2E.Message{StickerMessage: stickerMessage}`.

- [ ] **Step 6: Run focused tests**

Run: `go test . -run TestSendStickerWithAudio -v`

Expected: PASS for the generated oneof, field 26 round-trip, and validation behavior.

### Task 2: Expose FigSom through the existing Go bridge

**Files:**
- Modify: the verified bridge dispatcher under `whatsmeow/`
- Create or modify: bridge tests adjacent to the existing bridge package.

**Interfaces:**
- Bridge request: `send_sticker_with_audio` containing chat JID, sticker file reference, audio file reference, and `StickerWithAudioOptions`.
- Bridge response: normal Whatsmeow send receipt or a structured media/protocol error.
- The bridge must open file references from the configured Chiru temporary-media directory, reject paths outside that directory, and stream both files.

- [ ] **Step 1: Write failing bridge tests**

Cover valid file references, missing files, a path outside the allowed temporary directory, and upload errors.

- [ ] **Step 2: Implement the bridge dispatcher**

Use the existing transport from the foundation plan. Do not accept arbitrary user-supplied filesystem paths or base64 media payloads.

- [ ] **Step 3: Run the bridge tests**

Expected: PASS; missing or invalid files fail before upload, and temporary handles are closed on all paths.

### Task 3: Replace the Baileys encoder patch with the Go transport call

**Files:**
- Modify: `src/services/stickerAudio.js`
- Modify: `src/commands/member/figsom.js`
- Create or modify: `tests/stickerAudio.test.js` and FigSom bridge tests.

**Interfaces:**
- Keep `extractStickerAudio(input, output, duration = 5)` behavior intact.
- Keep a Node helper `sendStickerWithAudio(sock, jid, stickerPath, audioPath)` that calls the new socket/bridge method.
- `src/commands/member/figsom.js` passes its generated `stickerOutput` and `audioOutput` paths; it does not need to read both full files into Buffers.

- [ ] **Step 1: Write a failing Node test for the new send helper**

Assert it forwards the JID, local sticker path, local audio path, and expected MIME/animated/PTT metadata to the socket exactly once.

- [ ] **Step 2: Remove the Baileys-only serializer patch**

Remove the import of `proto` and `generateWAMessageContent`, the encoder override, and the dependency on `sock.waUploadToServer` from the Whatsmeow FigSom send path.

- [ ] **Step 3: Implement the file-reference adapter**

Delegate to the Go socket method and preserve the existing command's user-facing success/error messages and `finally` cleanup.

- [ ] **Step 4: Run Node tests**

Run: `node --test tests/stickerAudio.test.js tests/figsomSizeLimit.test.js`

Expected: PASS; existing limits and FFmpeg extraction remain unchanged.

### Task 4: Verify FigSom on a real WhatsApp client

**Files:**
- Update: `docs/superpowers/specs/2026-12-23-chiru-whatsmeow-engine-design.md` with verified test results.

- [ ] **Step 1: Generate a short video with audio**

Use the existing `.figsom` command and verify the Go bridge sends one combined sticker message.

- [ ] **Step 2: Verify playback and sticker behavior**

On an official WhatsApp client, verify the animated sticker displays and the associated audio can be played.

- [ ] **Step 3: Verify size and cleanup boundaries**

Test the configured maximum sticker/audio payload and one invalid or truncated file. Confirm the bot reports an error and removes all temporary outputs.

- [ ] **Step 4: Compare resource usage**

Record Node + Go peak RAM, CPU, and send latency under the same input used for the Baileys baseline.

**Completion gate:** the protobuf round-trip, Go bridge, Node command tests, and real-client FigSom delivery/playback all pass. Do not mark FigSom complete based only on a successful compile.
