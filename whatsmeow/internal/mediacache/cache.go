// Package mediacache stores reusable WhatsApp media upload metadata.
// The cache contains decryption keys, so its file is written with mode 0600.
package mediacache

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"go.mau.fi/whatsmeow/types"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/encoding/protojson"
)

var (
	ErrCacheMiss     = errors.New("media upload metadata not found or expired")
	ErrSourceRequired = errors.New("source media bytes are required to upload or refresh this cache entry")
)

const (
	cacheVersion  = 1
	fallbackTTL   = 24 * time.Hour
	expirySafety  = 5 * time.Minute
)

// Uploader is implemented by *whatsmeow.Client and makes upload behavior testable.
type Uploader interface {
	Upload(ctx context.Context, plaintext []byte, appInfo whatsmeow.MediaType) (whatsmeow.UploadResponse, error)
}

// StickerPackUploader supports the streamed ZIP upload and the thumbnail upload
// encrypted with the ZIP's media key. *whatsmeow.Client implements this interface.
type StickerPackUploader interface {
	UploadReader(ctx context.Context, plaintext io.Reader, tempFile io.ReadWriteSeeker, appInfo whatsmeow.MediaType) (whatsmeow.UploadResponse, error)
	UploadWithKey(ctx context.Context, plaintext []byte, appInfo whatsmeow.MediaType, mediaKey []byte) (whatsmeow.UploadResponse, error)
}

// VideoOptions contains message-specific fields. Upload metadata itself is shared.
type VideoOptions struct {
	Mimetype      string
	Caption       string
	Seconds       uint32
	Width         uint32
	Height        uint32
	GIFPlayback   bool
	JPEGThumbnail []byte
}

type uploadRecord struct {
	URL              string    `json:"url"`
	DirectPath        string    `json:"directPath"`
	MediaKey          []byte    `json:"mediaKey"`
	FileEncSHA256     []byte    `json:"fileEncSHA256"`
	FileSHA256        []byte    `json:"fileSHA256"`
	FileLength        uint64    `json:"fileLength"`
	StreamingSidecar  []byte    `json:"streamingSidecar"`
	ThumbnailDirectPath string  `json:"thumbnailDirectPath,omitempty"`
	ThumbnailFileEncSHA256 []byte `json:"thumbnailFileEncSHA256,omitempty"`
	ThumbnailFileSHA256 []byte `json:"thumbnailFileSHA256,omitempty"`
	ThumbnailWidth uint32 `json:"thumbnailWidth,omitempty"`
	ThumbnailHeight uint32 `json:"thumbnailHeight,omitempty"`
	StickerPackMetadata json.RawMessage `json:"stickerPackMetadata,omitempty"`
	UploadedAt        time.Time `json:"uploadedAt"`
	ExpiresAt         time.Time `json:"expiresAt"`
}

type diskFile struct {
	Version int                     `json:"version"`
	Entries map[string]uploadRecord `json:"entries"`
}

// Cache persists reusable media upload metadata through JSON or a shared SQLite backend.
type Cache struct {
	path string

	mu      sync.RWMutex
	entries map[string]uploadRecord
	now     func() time.Time

	lockMu sync.Mutex
	locks  map[string]*keyedMutex
	store  recordStore
}

// Open loads the JSON cache. Missing files are treated as an empty cache.
func Open(path string) (*Cache, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("cache path cannot be empty")
	}

	cache := &Cache{
		path:    path,
		entries: make(map[string]uploadRecord),
		now:     time.Now,
		locks:   make(map[string]*keyedMutex),
	}

	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return cache, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read media cache: %w", err)
	}

	var stored diskFile
	if err := json.Unmarshal(data, &stored); err != nil {
		return nil, fmt.Errorf("decode media cache: %w", err)
	}
	if stored.Version != cacheVersion {
		return nil, fmt.Errorf("unsupported media cache version %d", stored.Version)
	}
	if stored.Entries != nil {
		cache.entries = stored.Entries
	}

	// The JSON includes MediaKey, which is sufficient to decrypt cached media.
	if err := os.Chmod(path, 0o600); err != nil {
		return nil, fmt.Errorf("secure media cache permissions: %w", err)
	}
	if err := cache.PruneExpired(); err != nil {
		return nil, fmt.Errorf("prune expired media cache entries: %w", err)
	}

	return cache, nil
}

// Key returns the stable cache key for a video already held in memory.
// Keep this key with the media reference so later recipients need no disk read.
func Key(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func validateKey(key string) error {
	decoded, err := hex.DecodeString(key)
	if err != nil || len(decoded) != sha256.Size || strings.ToLower(key) != key {
		return errors.New("cache key must be a lowercase SHA-256 hex digest")
	}
	return nil
}

type keyedMutex struct {
	mu   sync.Mutex
	refs int
}

// lockFor reference-counts per-key locks so the lock registry does not grow
// forever when the cache handles thousands of distinct media files.
func (c *Cache) lockFor(key string) func() {
	c.lockMu.Lock()
	lock := c.locks[key]
	if lock == nil {
		lock = &keyedMutex{}
		c.locks[key] = lock
	}
	lock.refs++
	c.lockMu.Unlock()

	lock.mu.Lock()
	return func() {
		lock.mu.Unlock()
		c.lockMu.Lock()
		lock.refs--
		if lock.refs == 0 {
			delete(c.locks, key)
		}
		c.lockMu.Unlock()
	}
}

// GetVideoMessage reconstructs a fresh protobuf message without accessing the
// original video file. Caption and other presentation fields are supplied per send.
func (c *Cache) GetVideoMessage(key string, options VideoOptions) (*waE2E.VideoMessage, error) {
	if err := validateKey(key); err != nil {
		return nil, err
	}

	c.mu.Lock()
	record, ok := c.entries[key]
	if !ok {
		c.mu.Unlock()
		return nil, ErrCacheMiss
	}
	if !record.ExpiresAt.After(c.now()) {
		delete(c.entries, key)
		err := c.deleteEntryLocked(key)
		c.mu.Unlock()
		if err != nil {
			return nil, err
		}
		return nil, ErrCacheMiss
	}
	c.mu.Unlock()

	return buildVideoMessage(record, options), nil
}

// UploadVideo reuses cached metadata when available. Pass data=nil on cache hits.
// On a miss or expiry, the original bytes are required to upload again.
func (c *Cache) UploadVideo(
	ctx context.Context,
	uploader Uploader,
	key string,
	data []byte,
	options VideoOptions,
) (*waE2E.VideoMessage, error) {
	if err := validateKey(key); err != nil {
		return nil, err
	}
	if uploader == nil {
		return nil, errors.New("uploader cannot be nil")
	}

	unlock := c.lockFor(key)
	defer unlock()

	if message, err := c.GetVideoMessage(key, options); err == nil {
		return message, nil
	} else if !errors.Is(err, ErrCacheMiss) {
		return nil, err
	}

	if len(data) == 0 {
		return nil, ErrSourceRequired
	}
	if Key(data) != key {
		return nil, errors.New("video bytes do not match the supplied SHA-256 cache key")
	}

	response, err := uploader.Upload(ctx, data, whatsmeow.MediaVideo)
	if err != nil {
		return nil, fmt.Errorf("upload video: %w", err)
	}
	if err := validateUploadResponse(response); err != nil {
		return nil, err
	}
	if response.FileLength != uint64(len(data)) {
		return nil, errors.New("WhatsApp upload response FileLength does not match the source bytes")
	}
	plainHash := sha256.Sum256(data)
	if !bytes.Equal(response.FileSHA256, plainHash[:]) {
		return nil, errors.New("WhatsApp upload response FileSHA256 does not match the source bytes")
	}

	now := c.now()
	record := uploadRecord{
		URL:             response.URL,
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
	c.entries[key] = record
	err = c.saveEntryLocked(key, record)
	if err != nil {
		delete(c.entries, key)
	}
	c.mu.Unlock()
	if err != nil {
		return nil, err
	}

	return buildVideoMessage(record, options), nil
}

// SendVideo uploads once, then sends the same encrypted media reference to any
// number of recipients. After the first send, call with data=nil and the same key.
func (c *Cache) SendVideo(
	ctx context.Context,
	client *whatsmeow.Client,
	to types.JID,
	key string,
	data []byte,
	options VideoOptions,
) (whatsmeow.SendResponse, error) {
	video, err := c.UploadVideo(ctx, client, key, data, options)
	if err != nil {
		return whatsmeow.SendResponse{}, err
	}
	return client.SendMessage(ctx, to, &waE2E.Message{VideoMessage: video})
}

type stickerPackHashingReader struct {
	source io.Reader
	hasher hash.Hash
	size   uint64
}

func (r *stickerPackHashingReader) Read(buffer []byte) (int, error) {
	n, err := r.source.Read(buffer)
	if n > 0 {
		_, _ = r.hasher.Write(buffer[:n])
		r.size += uint64(n)
	}
	return n, err
}

// UploadStickerPack caches the ZIP and thumbnail as one atomic WhatsApp upload
// pair. The ZIP remains streamed; the thumbnail reuses the ZIP's MediaKey.
func (c *Cache) UploadStickerPack(
	ctx context.Context,
	uploader StickerPackUploader,
	sessionScope string,
	key string,
	zipReader io.Reader,
	zipSize uint64,
	zipSHA256 []byte,
	thumbnailData []byte,
	thumbnailWidth uint32,
	thumbnailHeight uint32,
	options MediaOptions,
) (*waE2E.StickerPackMessage, error) {
	entryID, err := mediaEntryID(sessionScope, KindStickerPack, key)
	if err != nil {
		return nil, err
	}
	if uploader == nil {
		return nil, errors.New("sticker-pack uploader cannot be nil")
	}

	unlock := c.lockFor(entryID)
	defer unlock()

	if cached, cacheErr := c.GetMediaMessage(sessionScope, KindStickerPack, key, options); cacheErr == nil {
		pack := cached.GetStickerPackMessage()
		if pack != nil &&
			pack.GetThumbnailDirectPath() != "" &&
			len(pack.GetThumbnailSHA256()) == sha256.Size &&
			len(pack.GetThumbnailEncSHA256()) == sha256.Size &&
			pack.GetThumbnailWidth() > 0 &&
			pack.GetThumbnailHeight() > 0 {
			metadataJSON, metadataErr := protojson.Marshal(pack)
			if metadataErr != nil {
				return nil, fmt.Errorf("encode reused sticker-pack metadata: %w", metadataErr)
			}
			c.mu.Lock()
			record, exists := c.entries[entryID]
			if exists {
				record.StickerPackMetadata = metadataJSON
				c.entries[entryID] = record
				metadataErr = c.saveEntryLocked(entryID, record)
			}
			c.mu.Unlock()
			if metadataErr != nil {
				return nil, fmt.Errorf("update reused sticker-pack metadata: %w", metadataErr)
			}
			fmt.Fprintf(os.Stderr, "[media-cache] HIT sticker-pack %s\n", key[:12])
			return pack, nil
		}

		// An incomplete or legacy ZIP-only entry cannot be used as a pack.
		c.mu.Lock()
		delete(c.entries, entryID)
		deleteErr := c.deleteEntryLocked(entryID)
		c.mu.Unlock()
		if deleteErr != nil {
			return nil, fmt.Errorf("remove incomplete sticker-pack cache entry: %w", deleteErr)
		}
	} else if !errors.Is(cacheErr, ErrCacheMiss) {
		return nil, cacheErr
	}

	if zipReader == nil || len(thumbnailData) == 0 {
		return nil, ErrSourceRequired
	}
	if zipSize == 0 || len(zipSHA256) != sha256.Size || thumbnailWidth == 0 || thumbnailHeight == 0 {
		return nil, errors.New("sticker-pack ZIP hash, size, and thumbnail dimensions are required")
	}
	if KeyForStickerPack(sessionScope, zipSHA256, zipSize, thumbnailData) != key {
		return nil, errors.New("sticker-pack ZIP and thumbnail do not match the supplied cache key")
	}

	fmt.Fprintf(os.Stderr, "[media-cache] MISS sticker-pack %s\n", key[:12])
	source := &stickerPackHashingReader{source: zipReader, hasher: sha256.New()}
	packUpload, err := uploader.UploadReader(ctx, source, nil, whatsmeow.MediaStickerPack)
	if err != nil {
		return nil, fmt.Errorf("upload sticker-pack ZIP: %w", err)
	}
	if source.size != zipSize || !bytes.Equal(source.hasher.Sum(nil), zipSHA256) {
		return nil, errors.New("sticker-pack ZIP bytes changed during upload")
	}
	if err := validateStickerPackUploadResponse(packUpload, zipSize, zipSHA256); err != nil {
		return nil, fmt.Errorf("validate sticker-pack ZIP upload: %w", err)
	}

	thumbnailUpload, err := uploader.UploadWithKey(
		ctx,
		thumbnailData,
		whatsmeow.MediaStickerPackThumbnail,
		packUpload.MediaKey,
	)
	if err != nil {
		return nil, fmt.Errorf("upload sticker-pack thumbnail: %w", err)
	}
	thumbnailHash := sha256.Sum256(thumbnailData)
	if err := validateStickerPackUploadResponse(thumbnailUpload, uint64(len(thumbnailData)), thumbnailHash[:]); err != nil {
		return nil, fmt.Errorf("validate sticker-pack thumbnail upload: %w", err)
	}
	if !bytes.Equal(thumbnailUpload.MediaKey, packUpload.MediaKey) {
		return nil, errors.New("sticker-pack thumbnail upload did not preserve the ZIP media key")
	}

	now := c.now()
	expiresAt := uploadExpiry(packUpload, now)
	if thumbnailExpiry := uploadExpiry(thumbnailUpload, now); thumbnailExpiry.Before(expiresAt) {
		expiresAt = thumbnailExpiry
	}
	if !expiresAt.After(now) {
		return nil, errors.New("WhatsApp returned an already-expired sticker-pack upload reference")
	}

	record := uploadRecord{
		URL:                     packUpload.URL,
		DirectPath:              packUpload.DirectPath,
		MediaKey:                cloneBytes(packUpload.MediaKey),
		FileEncSHA256:           cloneBytes(packUpload.FileEncSHA256),
		FileSHA256:              cloneBytes(packUpload.FileSHA256),
		FileLength:              packUpload.FileLength,
		ThumbnailDirectPath:     thumbnailUpload.DirectPath,
		ThumbnailFileEncSHA256:  cloneBytes(thumbnailUpload.FileEncSHA256),
		ThumbnailFileSHA256:     cloneBytes(thumbnailUpload.FileSHA256),
		ThumbnailWidth:          thumbnailWidth,
		ThumbnailHeight:         thumbnailHeight,
		UploadedAt:              now,
		ExpiresAt:               expiresAt,
	}

	message, err := buildMediaMessage(record, KindStickerPack, options)
	if err != nil {
		return nil, fmt.Errorf("build cached StickerPackMessage: %w", err)
	}
	pack := message.GetStickerPackMessage()
	if pack == nil {
		return nil, errors.New("sticker-pack cache did not build a StickerPackMessage")
	}
	packMetadataJSON, err := protojson.Marshal(pack)
	if err != nil {
		return nil, fmt.Errorf("encode sticker-pack metadata for cache: %w", err)
	}
	record.StickerPackMetadata = packMetadataJSON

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

	return pack, nil
}

func validateStickerPackUploadResponse(
	response whatsmeow.UploadResponse,
	expectedLength uint64,
	expectedSHA256 []byte,
) error {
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
	case response.FileLength != expectedLength:
		return errors.New("WhatsApp upload response FileLength does not match the source bytes")
	case !bytes.Equal(response.FileSHA256, expectedSHA256):
		return errors.New("WhatsApp upload response FileSHA256 does not match the source bytes")
	default:
		return nil
	}
}

func validateUploadResponse(response whatsmeow.UploadResponse) error {
	switch {
	case response.URL == "":
		return errors.New("WhatsApp upload response has an empty URL")
	case response.DirectPath == "":
		return errors.New("WhatsApp upload response has an empty DirectPath")
	case len(response.MediaKey) != 32:
		return errors.New("WhatsApp upload response has an empty MediaKey")
	case len(response.FileEncSHA256) != sha256.Size:
		return errors.New("WhatsApp upload response has an empty FileEncSHA256")
	case len(response.FileSHA256) != sha256.Size:
		return errors.New("WhatsApp upload response has an empty FileSHA256")
	case response.FileLength == 0:
		return errors.New("WhatsApp upload response has an empty FileLength")
	case len(response.StreamingSidecar) == 0:
		return errors.New("WhatsApp video upload response has an empty StreamingSidecar")
	default:
		return nil
	}
}

func buildVideoMessage(record uploadRecord, options VideoOptions) *waE2E.VideoMessage {
	mimetype := options.Mimetype
	if mimetype == "" {
		mimetype = "video/mp4"
	}

	message := &waE2E.VideoMessage{
		URL:             proto.String(record.URL),
		DirectPath:       proto.String(record.DirectPath),
		MediaKey:         cloneBytes(record.MediaKey),
		FileEncSHA256:    cloneBytes(record.FileEncSHA256),
		FileSHA256:       cloneBytes(record.FileSHA256),
		FileLength:       proto.Uint64(record.FileLength),
		StreamingSidecar: cloneBytes(record.StreamingSidecar),
		Mimetype:         proto.String(mimetype),
		GifPlayback:      proto.Bool(options.GIFPlayback),
	}
	if options.Caption != "" {
		message.Caption = proto.String(options.Caption)
	}
	if options.Seconds > 0 {
		message.Seconds = proto.Uint32(options.Seconds)
	}
	if options.Width > 0 {
		message.Width = proto.Uint32(options.Width)
	}
	if options.Height > 0 {
		message.Height = proto.Uint32(options.Height)
	}
	if len(options.JPEGThumbnail) > 0 {
		message.JPEGThumbnail = cloneBytes(options.JPEGThumbnail)
	}
	return message
}

func uploadExpiry(response whatsmeow.UploadResponse, now time.Time) time.Time {
	// WhatsApp's signed CDN URLs expose their Unix expiry in the hexadecimal
	// "oe" query parameter. Check both fields because protocol versions may
	// carry the signed query on URL or DirectPath.
	var earliest time.Time
	for _, raw := range []string{response.URL, response.DirectPath} {
		parsed, err := url.Parse(raw)
		if err != nil {
			continue
		}
		for _, encoded := range parsed.Query()["oe"] {
			encoded = strings.TrimSpace(strings.TrimPrefix(strings.ToLower(encoded), "0x"))
			if encoded == "" {
				continue
			}
			unix, err := strconv.ParseInt(encoded, 16, 64)
			if err != nil || unix <= 0 {
				continue
			}
			expiresAt := time.Unix(unix, 0).Add(-expirySafety)
			if earliest.IsZero() || expiresAt.Before(earliest) {
				earliest = expiresAt
			}
		}
	}
	fallbackExpiry := now.Add(fallbackTTL)
	if !earliest.IsZero() {
		if earliest.Before(fallbackExpiry) {
			return earliest
		}
		return fallbackExpiry
	}
	// Some upload responses omit the signed expiry. Keep those entries
	// only for a bounded fallback period; never treat them as permanent.
	return fallbackExpiry
}

func (c *Cache) saveEntryLocked(key string, record uploadRecord) error {
	if c.store != nil {
		return c.store.saveEntry(key, record)
	}
	return c.saveLocked()
}

func (c *Cache) deleteEntryLocked(key string) error {
	if c.store != nil {
		return c.store.deleteEntry(key)
	}
	return c.saveLocked()
}

// PruneExpired removes expired WhatsApp references and upload metadata.
// Cache hits never extend an existing CDN reference's expiration.
func (c *Cache) PruneExpired() error {
	c.mu.Lock()
	defer c.mu.Unlock()

	now := c.now()
	for entryID, record := range c.entries {
		if record.ExpiresAt.After(now) {
			continue
		}
		delete(c.entries, entryID)
		if err := c.deleteEntryLocked(entryID); err != nil {
			return fmt.Errorf("delete expired media cache entry %q: %w", entryID, err)
		}
	}
	return nil
}

// Close releases an optional persistent backend. JSON-backed caches need no close.
func (c *Cache) Close() error {
	if c.store == nil {
		return nil
	}
	return c.store.close()
}

func (c *Cache) saveLocked() error {
	dir := filepath.Dir(c.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create media cache directory: %w", err)
	}

	data, err := json.MarshalIndent(diskFile{Version: cacheVersion, Entries: c.entries}, "", "  ")
	if err != nil {
		return fmt.Errorf("encode media cache: %w", err)
	}

	file, err := os.CreateTemp(dir, ".media-cache-*.tmp")
	if err != nil {
		return fmt.Errorf("create media cache temp file: %w", err)
	}
	tempPath := file.Name()
	defer os.Remove(tempPath)

	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return fmt.Errorf("secure media cache temp file: %w", err)
	}
	if _, err := file.Write(data); err != nil {
		_ = file.Close()
		return fmt.Errorf("write media cache: %w", err)
	}
	if err := file.Sync(); err != nil {
		_ = file.Close()
		return fmt.Errorf("sync media cache: %w", err)
	}
	if err := file.Close(); err != nil {
		return fmt.Errorf("close media cache: %w", err)
	}
	if err := os.Rename(tempPath, c.path); err != nil {
		return fmt.Errorf("replace media cache: %w", err)
	}
	return nil
}

func cloneBytes(data []byte) []byte {
	if data == nil {
		return nil
	}
	return append([]byte(nil), data...)
}
