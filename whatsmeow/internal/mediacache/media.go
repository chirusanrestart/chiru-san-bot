package mediacache

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/encoding/protojson"
)

// MediaKind identifies the WhatsApp message shape as well as the upload-key
// family. Sticker files use WhatsApp's image encryption family, but get their
// own cache namespace because their protobuf message is different.
type MediaKind string

const (
	KindImage       MediaKind = "image"
	KindVideo       MediaKind = "video"
	KindAudio       MediaKind = "audio"
	KindDocument    MediaKind = "document"
	KindSticker     MediaKind = "sticker"
	KindStickerPack MediaKind = "sticker-pack"
)

// MediaOptions contains per-message presentation data. It is deliberately
// not part of the cached upload record: the same encrypted media can be sent
// with different captions, filenames or sticker metadata.
type MediaOptions struct {
	Mimetype      string
	Caption       string
	ContextInfo   *waE2E.ContextInfo
	JPEGThumbnail []byte

	Seconds     uint32
	Width       uint32
	Height      uint32
	GIFPlayback bool
	PushToTalk  bool
	Waveform    []byte

	Title    string
	FileName string
	PageCount uint32

	StickerAnimated        bool
	StickerAvatar          bool
	StickerAI              bool
	StickerLottie          bool
	StickerEmojis          string
	StickerFirstFrameLength uint32
	StickerFirstFrameSidecar []byte
	StickerPNGThumbnail     []byte

	StickerPackID             string
	StickerPackName           string
	StickerPackPublisher      string
	StickerPackDescription    string
	StickerPackTrayIconFileName string
	StickerPackImageDataHash  string
	StickerPackSize           uint64
	StickerPackStickers       []*waE2E.StickerPackMessage_Sticker
	StickerPackMetadata       *waE2E.StickerPackMessage
}

// KeyFor returns a deterministic, account- and media-kind-scoped key.
// Call it with the exact bytes that will be uploaded, after image/sticker
// conversion or video/audio processing has finished.
func KeyFor(sessionScope string, kind MediaKind, data []byte) string {
	scopeHash := sha256.Sum256([]byte(strings.TrimSpace(sessionScope)))
	h := sha256.New()
	_, _ = h.Write([]byte("whatsmeow-media-cache-v1\x00"))
	_, _ = h.Write(scopeHash[:])
	_, _ = h.Write([]byte{0})
	_, _ = h.Write([]byte(kind))
	_, _ = h.Write([]byte{0})
	_, _ = h.Write(data)
	return hex.EncodeToString(h.Sum(nil))
}

// KeyForStickerPack identifies the archive and tray thumbnail as one cache
// entry. It includes the account scope, both content hashes, and both lengths.
func KeyForStickerPack(sessionScope string, zipSHA256 []byte, zipSize uint64, thumbnail []byte) string {
	scopeHash := sha256.Sum256([]byte(strings.TrimSpace(sessionScope)))
	thumbnailHash := sha256.Sum256(thumbnail)
	h := sha256.New()
	_, _ = h.Write([]byte("whatsmeow-sticker-pack-cache-v1\x00"))
	_, _ = h.Write(scopeHash[:])
	var sizes [16]byte
	binary.BigEndian.PutUint64(sizes[:8], zipSize)
	binary.BigEndian.PutUint64(sizes[8:], uint64(len(thumbnail)))
	_, _ = h.Write(sizes[:])
	_, _ = h.Write(zipSHA256)
	_, _ = h.Write(thumbnailHash[:])
	return hex.EncodeToString(h.Sum(nil))
}

func mediaTypeFor(kind MediaKind) (whatsmeow.MediaType, error) {
	switch kind {
	case KindImage, KindSticker:
		return whatsmeow.MediaImage, nil
	case KindVideo:
		return whatsmeow.MediaVideo, nil
	case KindAudio:
		return whatsmeow.MediaAudio, nil
	case KindDocument:
		return whatsmeow.MediaDocument, nil
	case KindStickerPack:
		return whatsmeow.MediaStickerPack, nil
	default:
		return "", fmt.Errorf("unsupported media kind %q", kind)
	}
}

func mediaEntryID(sessionScope string, kind MediaKind, key string) (string, error) {
	if strings.TrimSpace(sessionScope) == "" {
		return "", errors.New("session scope cannot be empty")
	}
	if _, err := mediaTypeFor(kind); err != nil {
		return "", err
	}
	if err := validateKey(key); err != nil {
		return "", err
	}
	scopeHash := sha256.Sum256([]byte(strings.TrimSpace(sessionScope)))
	return hex.EncodeToString(scopeHash[:]) + ":" + string(kind) + ":" + key, nil
}

func mediaReferenceEntryID(sessionScope string, kind MediaKind, referenceKey string) (string, error) {
	entryID, err := mediaEntryID(sessionScope, kind, referenceKey)
	if err != nil {
		return "", err
	}
	return "reference:" + entryID, nil
}

// GetMediaMessageByReference reconstructs a message using only a logical
// reference key. It never needs the original source or processed media bytes.
func (c *Cache) GetMediaMessageByReference(
	sessionScope string,
	kind MediaKind,
	referenceKey string,
	options MediaOptions,
) (*waE2E.Message, error) {
	entryID, err := mediaReferenceEntryID(sessionScope, kind, referenceKey)
	if err != nil {
		return nil, err
	}

	c.mu.Lock()
	record, ok := c.entries[entryID]
	if !ok {
		c.mu.Unlock()
		return nil, ErrCacheMiss
	}
	if !record.ExpiresAt.After(c.now()) {
		delete(c.entries, entryID)
		err := c.deleteEntryLocked(entryID)
		c.mu.Unlock()
		if err != nil {
			return nil, err
		}
		return nil, ErrCacheMiss
	}
	c.mu.Unlock()

	return buildMediaMessage(record, kind, options)
}

// SaveMediaReference points a logical operation/source key at an existing
// content-addressed WhatsApp upload record. Its expiry is copied unchanged.
func (c *Cache) SaveMediaReference(
	sessionScope string,
	kind MediaKind,
	referenceKey string,
	contentKey string,
) error {
	contentEntryID, err := mediaEntryID(sessionScope, kind, contentKey)
	if err != nil {
		return err
	}
	referenceEntryID, err := mediaReferenceEntryID(sessionScope, kind, referenceKey)
	if err != nil {
		return err
	}

	unlock := c.lockFor(referenceEntryID)
	defer unlock()

	c.mu.Lock()
	record, ok := c.entries[contentEntryID]
	if !ok || !record.ExpiresAt.After(c.now()) {
		if ok {
			delete(c.entries, contentEntryID)
			if deleteErr := c.deleteEntryLocked(contentEntryID); deleteErr != nil {
				c.mu.Unlock()
				return deleteErr
			}
		}
		c.mu.Unlock()
		return ErrCacheMiss
	}

	referenceRecord := cloneUploadRecord(record)
	c.entries[referenceEntryID] = referenceRecord
	err = c.saveEntryLocked(referenceEntryID, referenceRecord)
	if err != nil {
		delete(c.entries, referenceEntryID)
	}
	c.mu.Unlock()
	if err != nil {
		return fmt.Errorf("save WhatsApp media reference: %w", err)
	}
	return nil
}

// InvalidateMediaReference removes a stale logical reference and the
// content-addressed upload record it points to. This is used when WhatsApp
// rejects a still-unexpired CDN reference, so the next normal send uploads anew.
func (c *Cache) InvalidateMediaReference(
	sessionScope string,
	kind MediaKind,
	referenceKey string,
) error {
	referenceEntryID, err := mediaReferenceEntryID(sessionScope, kind, referenceKey)
	if err != nil {
		return err
	}
	scopeHash := sha256.Sum256([]byte(strings.TrimSpace(sessionScope)))
	contentPrefix := hex.EncodeToString(scopeHash[:]) + ":" + string(kind) + ":"

	unlock := c.lockFor(referenceEntryID)
	defer unlock()

	c.mu.Lock()
	referenceRecord, exists := c.entries[referenceEntryID]
	delete(c.entries, referenceEntryID)
	deleteErr := c.deleteEntryLocked(referenceEntryID)
	if deleteErr != nil {
		c.mu.Unlock()
		return deleteErr
	}
	if exists {
		for entryID, record := range c.entries {
			if strings.HasPrefix(entryID, contentPrefix) &&
				record.DirectPath == referenceRecord.DirectPath &&
				bytes.Equal(record.MediaKey, referenceRecord.MediaKey) {
				delete(c.entries, entryID)
				if err := c.deleteEntryLocked(entryID); err != nil {
					c.mu.Unlock()
					return err
				}
			}
		}
	}
	c.mu.Unlock()
	return nil
}

func cloneUploadRecord(record uploadRecord) uploadRecord {
	record.MediaKey = cloneBytes(record.MediaKey)
	record.FileEncSHA256 = cloneBytes(record.FileEncSHA256)
	record.FileSHA256 = cloneBytes(record.FileSHA256)
	record.StreamingSidecar = cloneBytes(record.StreamingSidecar)
	record.ThumbnailFileEncSHA256 = cloneBytes(record.ThumbnailFileEncSHA256)
	record.ThumbnailFileSHA256 = cloneBytes(record.ThumbnailFileSHA256)
	record.StickerPackMetadata = append(json.RawMessage(nil), record.StickerPackMetadata...)
	return record
}

// GetMediaMessage reconstructs a new WhatsApp protobuf message from cached
// upload metadata. It never reads or uploads the original media bytes.
func (c *Cache) GetMediaMessage(
	sessionScope string,
	kind MediaKind,
	key string,
	options MediaOptions,
) (*waE2E.Message, error) {
	entryID, err := mediaEntryID(sessionScope, kind, key)
	if err != nil {
		return nil, err
	}

	c.mu.Lock()
	record, ok := c.entries[entryID]
	if !ok {
		c.mu.Unlock()
		return nil, ErrCacheMiss
	}
	if !record.ExpiresAt.After(c.now()) {
		delete(c.entries, entryID)
		err := c.deleteEntryLocked(entryID)
		c.mu.Unlock()
		if err != nil {
			return nil, err
		}
		return nil, ErrCacheMiss
	}
	c.mu.Unlock()

	return buildMediaMessage(record, kind, options)
}

// UploadMedia uploads only on a cache miss or expiry. Pass data=nil for a
// cache hit. If the reference has expired, the original processed bytes are
// required for the refresh.
func (c *Cache) UploadMedia(
	ctx context.Context,
	uploader Uploader,
	sessionScope string,
	kind MediaKind,
	key string,
	data []byte,
	options MediaOptions,
) (*waE2E.Message, error) {
	entryID, err := mediaEntryID(sessionScope, kind, key)
	if err != nil {
		return nil, err
	}
	if uploader == nil {
		return nil, errors.New("uploader cannot be nil")
	}
	uploadType, err := mediaTypeFor(kind)
	if err != nil {
		return nil, err
	}

	unlock := c.lockFor(entryID)
	defer unlock()

	if message, err := c.GetMediaMessage(sessionScope, kind, key, options); err == nil {
		return message, nil
	} else if !errors.Is(err, ErrCacheMiss) {
		return nil, err
	}

	if len(data) == 0 {
		return nil, ErrSourceRequired
	}
	if KeyFor(sessionScope, kind, data) != key {
		return nil, errors.New("media bytes do not match the supplied session-scoped cache key")
	}

	response, err := uploader.Upload(ctx, data, uploadType)
	if err != nil {
		return nil, fmt.Errorf("upload %s: %w", kind, err)
	}
	if err := validateMediaUploadResponse(response, kind, data); err != nil {
		return nil, err
	}

	now := c.now()
	record := uploadRecord{
		URL:              response.URL,
		DirectPath:       response.DirectPath,
		MediaKey:         cloneBytes(response.MediaKey),
		FileEncSHA256:    cloneBytes(response.FileEncSHA256),
		FileSHA256:       cloneBytes(response.FileSHA256),
		FileLength:       response.FileLength,
		StreamingSidecar: cloneBytes(response.StreamingSidecar),
		UploadedAt:       now,
		ExpiresAt:        uploadExpiry(response, now),
	}
	if !record.ExpiresAt.After(now) {
		return nil, errors.New("WhatsApp returned an already-expired media URL")
	}

	c.mu.Lock()
	c.entries[entryID] = record
	err = c.saveEntryLocked(entryID, record)
	if err != nil {
		delete(c.entries, entryID)
	}
	c.mu.Unlock()
	if err != nil {
		return nil, err
	}

	return buildMediaMessage(record, kind, options)
}

// SendMedia sends any supported cached media kind. The first call uploads;
// later calls can pass data=nil while the cached WhatsApp reference is valid.
func (c *Cache) SendMedia(
	ctx context.Context,
	client *whatsmeow.Client,
	to types.JID,
	sessionScope string,
	kind MediaKind,
	key string,
	data []byte,
	options MediaOptions,
) (whatsmeow.SendResponse, error) {
	if client == nil {
		return whatsmeow.SendResponse{}, errors.New("WhatsApp client cannot be nil")
	}
	message, err := c.UploadMedia(ctx, client, sessionScope, kind, key, data, options)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	return client.SendMessage(ctx, to, message)
}

func validateMediaUploadResponse(response whatsmeow.UploadResponse, kind MediaKind, data []byte) error {
	switch {
	case response.URL == "":
		return errors.New("WhatsApp upload response has an empty URL")
	case response.DirectPath == "":
		return errors.New("WhatsApp upload response has an empty DirectPath")
	case len(response.MediaKey) != 32:
		return errors.New("WhatsApp upload response MediaKey must be 32 bytes")
	case len(response.FileEncSHA256) != sha256.Size:
		return errors.New("WhatsApp upload response FileEncSHA256 must be 32 bytes")
	case len(response.FileSHA256) != sha256.Size:
		return errors.New("WhatsApp upload response FileSHA256 must be 32 bytes")
	case response.FileLength != uint64(len(data)):
		return errors.New("WhatsApp upload response FileLength does not match the source bytes")
	case len(response.StreamingSidecar) == 0 && kind == KindVideo:
		return errors.New("WhatsApp video upload response has an empty StreamingSidecar")
	}
	plainHash := sha256.Sum256(data)
	if string(response.FileSHA256) != string(plainHash[:]) {
		return errors.New("WhatsApp upload response FileSHA256 does not match the source bytes")
	}
	return nil
}

func buildMediaMessage(record uploadRecord, kind MediaKind, options MediaOptions) (*waE2E.Message, error) {
	mimetype := options.Mimetype
	if mimetype == "" {
		switch kind {
		case KindImage:
			mimetype = "image/jpeg"
		case KindVideo:
			mimetype = "video/mp4"
		case KindAudio:
			mimetype = "audio/ogg; codecs=opus"
		case KindDocument:
			mimetype = "application/octet-stream"
		case KindSticker:
			mimetype = "image/webp"
		case KindStickerPack:
			mimetype = "application/zip"
		}
	}
	contextInfo := cloneContextInfo(options.ContextInfo)

	switch kind {
	case KindImage:
		msg := &waE2E.ImageMessage{
			URL: proto.String(record.URL), DirectPath: proto.String(record.DirectPath),
			MediaKey: cloneBytes(record.MediaKey), FileEncSHA256: cloneBytes(record.FileEncSHA256),
			FileSHA256: cloneBytes(record.FileSHA256), FileLength: proto.Uint64(record.FileLength),
			Mimetype: proto.String(mimetype),
		}
		if options.Caption != "" { msg.Caption = proto.String(options.Caption) }
		if options.Width > 0 { msg.Width = proto.Uint32(options.Width) }
		if options.Height > 0 { msg.Height = proto.Uint32(options.Height) }
		if len(options.JPEGThumbnail) > 0 { msg.JPEGThumbnail = cloneBytes(options.JPEGThumbnail) }
		if contextInfo != nil { msg.ContextInfo = contextInfo }
		return &waE2E.Message{ImageMessage: msg}, nil

	case KindVideo:
		msg := &waE2E.VideoMessage{
			URL: proto.String(record.URL), DirectPath: proto.String(record.DirectPath),
			MediaKey: cloneBytes(record.MediaKey), FileEncSHA256: cloneBytes(record.FileEncSHA256),
			FileSHA256: cloneBytes(record.FileSHA256), FileLength: proto.Uint64(record.FileLength),
			StreamingSidecar: cloneBytes(record.StreamingSidecar), Mimetype: proto.String(mimetype),
			GifPlayback: proto.Bool(options.GIFPlayback),
		}
		if !record.UploadedAt.IsZero() {
			msg.MediaKeyTimestamp = proto.Int64(record.UploadedAt.Unix())
		}
		if options.Caption != "" { msg.Caption = proto.String(options.Caption) }
		if options.Seconds > 0 { msg.Seconds = proto.Uint32(options.Seconds) }
		if options.Width > 0 { msg.Width = proto.Uint32(options.Width) }
		if options.Height > 0 { msg.Height = proto.Uint32(options.Height) }
		if len(options.JPEGThumbnail) > 0 { msg.JPEGThumbnail = cloneBytes(options.JPEGThumbnail) }
		if contextInfo != nil { msg.ContextInfo = contextInfo }
		return &waE2E.Message{VideoMessage: msg}, nil

	case KindAudio:
		msg := &waE2E.AudioMessage{
			URL: proto.String(record.URL), DirectPath: proto.String(record.DirectPath),
			MediaKey: cloneBytes(record.MediaKey), FileEncSHA256: cloneBytes(record.FileEncSHA256),
			FileSHA256: cloneBytes(record.FileSHA256), FileLength: proto.Uint64(record.FileLength),
			StreamingSidecar: cloneBytes(record.StreamingSidecar), Mimetype: proto.String(mimetype),
			PTT: proto.Bool(options.PushToTalk),
		}
		if options.Seconds > 0 { msg.Seconds = proto.Uint32(options.Seconds) }
		if len(options.Waveform) > 0 { msg.Waveform = cloneBytes(options.Waveform) }
		if options.Caption != "" { msg.Caption = proto.String(options.Caption) }
		if contextInfo != nil { msg.ContextInfo = contextInfo }
		return &waE2E.Message{AudioMessage: msg}, nil

	case KindDocument:
		msg := &waE2E.DocumentMessage{
			URL: proto.String(record.URL), DirectPath: proto.String(record.DirectPath),
			MediaKey: cloneBytes(record.MediaKey), FileEncSHA256: cloneBytes(record.FileEncSHA256),
			FileSHA256: cloneBytes(record.FileSHA256), FileLength: proto.Uint64(record.FileLength),
			Mimetype: proto.String(mimetype),
		}
		if options.Title != "" { msg.Title = proto.String(options.Title) }
		if options.FileName != "" { msg.FileName = proto.String(options.FileName) }
		if options.PageCount > 0 { msg.PageCount = proto.Uint32(options.PageCount) }
		if options.Caption != "" { msg.Caption = proto.String(options.Caption) }
		if len(options.JPEGThumbnail) > 0 { msg.JPEGThumbnail = cloneBytes(options.JPEGThumbnail) }
		if contextInfo != nil { msg.ContextInfo = contextInfo }
		return &waE2E.Message{DocumentMessage: msg}, nil

	case KindSticker:
		msg := &waE2E.StickerMessage{
			URL: proto.String(record.URL), DirectPath: proto.String(record.DirectPath),
			MediaKey: cloneBytes(record.MediaKey), FileEncSHA256: cloneBytes(record.FileEncSHA256),
			FileSHA256: cloneBytes(record.FileSHA256), FileLength: proto.Uint64(record.FileLength),
			Mimetype: proto.String(mimetype),
		}
		if options.Width > 0 { msg.Width = proto.Uint32(options.Width) }
		if options.Height > 0 { msg.Height = proto.Uint32(options.Height) }
		if options.StickerAnimated { msg.IsAnimated = proto.Bool(true) }
		if options.StickerAvatar { msg.IsAvatar = proto.Bool(true) }
		if options.StickerAI { msg.IsAiSticker = proto.Bool(true) }
		if options.StickerLottie { msg.IsLottie = proto.Bool(true) }
		if options.StickerEmojis != "" { msg.Emojis = proto.String(options.StickerEmojis) }
		if options.StickerFirstFrameLength > 0 { msg.FirstFrameLength = proto.Uint32(options.StickerFirstFrameLength) }
		if len(options.StickerFirstFrameSidecar) > 0 { msg.FirstFrameSidecar = cloneBytes(options.StickerFirstFrameSidecar) }
		if len(options.StickerPNGThumbnail) > 0 { msg.PngThumbnail = cloneBytes(options.StickerPNGThumbnail) }
		if contextInfo != nil { msg.ContextInfo = contextInfo }
		return &waE2E.Message{StickerMessage: msg}, nil

	case KindStickerPack:
		var msg *waE2E.StickerPackMessage
		if options.StickerPackMetadata != nil {
			cloned, ok := proto.Clone(options.StickerPackMetadata).(*waE2E.StickerPackMessage)
			if !ok || cloned == nil {
				return nil, errors.New("could not clone sticker-pack metadata")
			}
			msg = cloned
		} else if len(record.StickerPackMetadata) > 0 {
			msg = &waE2E.StickerPackMessage{}
			if err := protojson.Unmarshal(record.StickerPackMetadata, msg); err != nil {
				return nil, fmt.Errorf("decode cached sticker-pack metadata: %w", err)
			}
		} else {
			msg = &waE2E.StickerPackMessage{
				StickerPackID: proto.String(options.StickerPackID),
				Name: proto.String(options.StickerPackName),
				Publisher: proto.String(options.StickerPackPublisher),
			}
			for _, sticker := range options.StickerPackStickers {
				if sticker == nil {
					continue
				}
				cloned, ok := proto.Clone(sticker).(*waE2E.StickerPackMessage_Sticker)
				if ok {
					msg.Stickers = append(msg.Stickers, cloned)
				}
			}
		}

		msg.FileLength = proto.Uint64(record.FileLength)
		msg.FileSHA256 = cloneBytes(record.FileSHA256)
		msg.FileEncSHA256 = cloneBytes(record.FileEncSHA256)
		msg.MediaKey = cloneBytes(record.MediaKey)
		msg.DirectPath = proto.String(record.DirectPath)
		msg.StickerPackSize = proto.Uint64(record.FileLength)
		if !record.UploadedAt.IsZero() {
			msg.MediaKeyTimestamp = proto.Int64(record.UploadedAt.Unix())
		}
		if record.ThumbnailDirectPath != "" {
			msg.ThumbnailDirectPath = proto.String(record.ThumbnailDirectPath)
		}
		if len(record.ThumbnailFileSHA256) > 0 {
			msg.ThumbnailSHA256 = cloneBytes(record.ThumbnailFileSHA256)
			msg.ImageDataHash = proto.String(base64.StdEncoding.EncodeToString(record.ThumbnailFileSHA256))
		} else if options.StickerPackImageDataHash != "" {
			msg.ImageDataHash = proto.String(options.StickerPackImageDataHash)
		}
		if len(record.ThumbnailFileEncSHA256) > 0 {
			msg.ThumbnailEncSHA256 = cloneBytes(record.ThumbnailFileEncSHA256)
		}
		if record.ThumbnailHeight > 0 {
			msg.ThumbnailHeight = proto.Uint32(record.ThumbnailHeight)
		}
		if record.ThumbnailWidth > 0 {
			msg.ThumbnailWidth = proto.Uint32(record.ThumbnailWidth)
		}
		if options.Caption != "" {
			msg.Caption = proto.String(options.Caption)
		}
		if options.StickerPackDescription != "" {
			msg.PackDescription = proto.String(options.StickerPackDescription)
		}
		if options.StickerPackTrayIconFileName != "" && msg.GetTrayIconFileName() == "" {
			msg.TrayIconFileName = proto.String(options.StickerPackTrayIconFileName)
		}
		if contextInfo != nil {
			msg.ContextInfo = contextInfo
		}
		return &waE2E.Message{StickerPackMessage: msg}, nil
	default:
		return nil, fmt.Errorf("unsupported media kind %q", kind)
	}
}

func cloneContextInfo(info *waE2E.ContextInfo) *waE2E.ContextInfo {
	if info == nil { return nil }
	cloned, ok := proto.Clone(info).(*waE2E.ContextInfo)
	if !ok { return nil }
	return cloned
}
