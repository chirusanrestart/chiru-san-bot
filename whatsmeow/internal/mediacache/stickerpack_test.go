package mediacache

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
	"google.golang.org/protobuf/proto"
)

type stickerPackTestUploader struct {
	zipCalls       int
	thumbnailCalls int
	mediaKey       []byte
	zipExpiresAt   time.Time
	thumbExpiresAt time.Time
	thumbnailError error
}

func (u *stickerPackTestUploader) UploadReader(
	_ context.Context,
	plaintext io.Reader,
	_ io.ReadWriteSeeker,
	mediaType whatsmeow.MediaType,
) (whatsmeow.UploadResponse, error) {
	if mediaType != whatsmeow.MediaStickerPack {
		return whatsmeow.UploadResponse{}, fmt.Errorf("unexpected ZIP media type %q", mediaType)
	}
	data, err := io.ReadAll(plaintext)
	if err != nil {
		return whatsmeow.UploadResponse{}, err
	}
	u.zipCalls++
	if u.mediaKey == nil {
		u.mediaKey = []byte("01234567890123456789012345678901")
	}
	return stickerPackTestUploadResponse(data, u.mediaKey, "/pack.zip", u.zipExpiresAt), nil
}

func (u *stickerPackTestUploader) UploadWithKey(
	_ context.Context,
	plaintext []byte,
	mediaType whatsmeow.MediaType,
	mediaKey []byte,
) (whatsmeow.UploadResponse, error) {
	if mediaType != whatsmeow.MediaStickerPackThumbnail {
		return whatsmeow.UploadResponse{}, fmt.Errorf("unexpected thumbnail media type %q", mediaType)
	}
	u.thumbnailCalls++
	if !bytes.Equal(mediaKey, u.mediaKey) {
		return whatsmeow.UploadResponse{}, errors.New("thumbnail did not reuse the ZIP media key")
	}
	if u.thumbnailError != nil {
		return whatsmeow.UploadResponse{}, u.thumbnailError
	}
	return stickerPackTestUploadResponse(plaintext, mediaKey, "/pack-thumbnail.jpg", u.thumbExpiresAt), nil
}

func stickerPackTestUploadResponse(
	data []byte,
	mediaKey []byte,
	directPath string,
	expiresAt time.Time,
) whatsmeow.UploadResponse {
	plainHash := sha256.Sum256(data)
	url := "https://mmg.whatsapp.net" + directPath
	if !expiresAt.IsZero() {
		url += "?oe=" + strconv.FormatInt(expiresAt.Unix(), 16)
	}
	return whatsmeow.UploadResponse{
		URL:            url,
		DirectPath:     directPath,
		MediaKey:       append([]byte(nil), mediaKey...),
		FileEncSHA256:  bytes.Repeat([]byte{0x5a}, sha256.Size),
		FileSHA256:     plainHash[:],
		FileLength:     uint64(len(data)),
	}
}

func TestKeyForStickerPackIncludesAccountArchiveAndThumbnail(t *testing.T) {
	zipData := []byte("same sticker pack ZIP")
	zipHash := sha256.Sum256(zipData)
	thumbnail := []byte("thumbnail one")

	key := KeyForStickerPack("account-a", zipHash[:], uint64(len(zipData)), thumbnail)
	if key != KeyForStickerPack("account-a", zipHash[:], uint64(len(zipData)), thumbnail) {
		t.Fatal("identical pack inputs must produce a stable key")
	}
	if key == KeyForStickerPack("account-b", zipHash[:], uint64(len(zipData)), thumbnail) {
		t.Fatal("different WhatsApp accounts must not share sticker-pack cache entries")
	}
	if key == KeyForStickerPack("account-a", zipHash[:], uint64(len(zipData)), []byte("thumbnail two")) {
		t.Fatal("different thumbnails must not share sticker-pack cache entries")
	}
	if key == KeyForStickerPack("account-a", zipHash[:], uint64(len(zipData)+1), thumbnail) {
		t.Fatal("different archive lengths must not share sticker-pack cache entries")
	}
}

func TestUploadStickerPackReusesZIPAndThumbnailAfterCacheReload(t *testing.T) {
	now := time.Date(2026, 12, 23, 21, 0, 0, 0, time.UTC)
	zipExpiresAt := now.Add(4 * time.Hour)
	thumbnailExpiresAt := now.Add(2 * time.Hour)
	zipData := []byte("complete sticker pack ZIP")
	zipHash := sha256.Sum256(zipData)
	thumbnail := []byte("valid 252x252 JPEG thumbnail")
	scope := "559981813379:8@s.whatsapp.net"
	key := KeyForStickerPack(scope, zipHash[:], uint64(len(zipData)), thumbnail)
	cachePath := filepath.Join(t.TempDir(), "media.json")

	uploader := &stickerPackTestUploader{
		zipExpiresAt:   zipExpiresAt,
		thumbExpiresAt: thumbnailExpiresAt,
	}
	cache, err := Open(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	cache.now = func() time.Time { return now }

	firstOptions := MediaOptions{
		StickerPackMetadata: &waE2E.StickerPackMessage{
			StickerPackID:  proto.String("pack-cache-test"),
			Name:           proto.String("First name"),
			Publisher:      proto.String("Chiru"),
			TrayIconFileName: proto.String("tray.jpg"),
			Stickers: []*waE2E.StickerPackMessage_Sticker{
				{FileName: proto.String("one.webp"), Mimetype: proto.String("image/webp")},
			},
		},
	}
	first, err := cache.UploadStickerPack(
		context.Background(),
		uploader,
		scope,
		key,
		bytes.NewReader(zipData),
		uint64(len(zipData)),
		zipHash[:],
		thumbnail,
		252,
		252,
		firstOptions,
	)
	if err != nil {
		t.Fatal(err)
	}
	if first.GetDirectPath() != "/pack.zip" || first.GetThumbnailDirectPath() != "/pack-thumbnail.jpg" {
		t.Fatalf("ZIP and thumbnail paths were not both retained: %s", first)
	}
	if first.GetThumbnailWidth() != 252 || first.GetThumbnailHeight() != 252 {
		t.Fatalf("thumbnail dimensions were not retained: %dx%d", first.GetThumbnailWidth(), first.GetThumbnailHeight())
	}
	thumbnailHash := sha256.Sum256(thumbnail)
	if !bytes.Equal(first.GetThumbnailSHA256(), thumbnailHash[:]) {
		t.Fatal("thumbnail SHA-256 was not retained")
	}
	if first.GetImageDataHash() != base64.StdEncoding.EncodeToString(thumbnailHash[:]) {
		t.Fatal("pack image-data hash was not reconstructed from the thumbnail")
	}
	if first.GetMediaKeyTimestamp() != now.Unix() {
		t.Fatalf("media-key timestamp = %d, want %d", first.GetMediaKeyTimestamp(), now.Unix())
	}
	if uploader.zipCalls != 1 || uploader.thumbnailCalls != 1 {
		t.Fatalf("first send uploads = ZIP:%d thumbnail:%d, want one of each", uploader.zipCalls, uploader.thumbnailCalls)
	}

	entryID, err := mediaEntryID(scope, KindStickerPack, key)
	if err != nil {
		t.Fatal(err)
	}
	expectedExpiry := thumbnailExpiresAt.Add(-expirySafety)
	if !cache.entries[entryID].ExpiresAt.Equal(expectedExpiry) {
		t.Fatalf("cache expiry = %s, want earliest upload expiry %s", cache.entries[entryID].ExpiresAt, expectedExpiry)
	}

	reloaded, err := Open(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	reloaded.now = func() time.Time { return now }
	secondOptions := MediaOptions{
		StickerPackMetadata: &waE2E.StickerPackMessage{
			StickerPackID: proto.String("pack-cache-test"),
			Name:          proto.String("Second name"),
			Publisher:     proto.String("Different publisher"),
			TrayIconFileName: proto.String("tray.jpg"),
		},
	}
	second, err := reloaded.UploadStickerPack(
		context.Background(),
		uploader,
		scope,
		key,
		nil,
		0,
		nil,
		nil,
		0,
		0,
		secondOptions,
	)
	if err != nil {
		t.Fatal(err)
	}
	if uploader.zipCalls != 1 || uploader.thumbnailCalls != 1 {
		t.Fatalf("cache hit uploaded again: ZIP:%d thumbnail:%d", uploader.zipCalls, uploader.thumbnailCalls)
	}
	if second.GetDirectPath() != first.GetDirectPath() ||
		second.GetThumbnailDirectPath() != first.GetThumbnailDirectPath() {
		t.Fatal("cache hit did not reuse both WhatsApp upload references")
	}
	if second.GetName() != "Second name" || second.GetPublisher() != "Different publisher" {
		t.Fatal("per-send pack metadata was not applied to the cached upload")
	}
}

func TestUploadStickerPackDoesNotCacheZIPWhenThumbnailUploadFails(t *testing.T) {
	zipData := []byte("sticker pack ZIP")
	zipHash := sha256.Sum256(zipData)
	thumbnail := []byte("JPEG thumbnail")
	scope := "account-sticker-pack-failure"
	key := KeyForStickerPack(scope, zipHash[:], uint64(len(zipData)), thumbnail)
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &stickerPackTestUploader{
		thumbnailError: errors.New("thumbnail upload failed"),
	}
	_, err = cache.UploadStickerPack(
		context.Background(),
		uploader,
		scope,
		key,
		bytes.NewReader(zipData),
		uint64(len(zipData)),
		zipHash[:],
		thumbnail,
		252,
		252,
		MediaOptions{StickerPackMetadata: &waE2E.StickerPackMessage{
			StickerPackID: proto.String("failure-test"),
		}},
	)
	if err == nil {
		t.Fatal("expected thumbnail upload failure")
	}
	if _, cacheErr := cache.GetMediaMessage(scope, KindStickerPack, key, MediaOptions{}); !errors.Is(cacheErr, ErrCacheMiss) {
		t.Fatalf("incomplete ZIP-only upload was cached: %v", cacheErr)
	}
}

func TestUploadStickerPackReuploadsWhenEarlierCDNReferenceExpires(t *testing.T) {
	now := time.Date(2026, 12, 23, 21, 0, 0, 0, time.UTC)
	zipData := []byte("reusable sticker pack ZIP")
	zipHash := sha256.Sum256(zipData)
	thumbnail := []byte("reusable JPEG thumbnail")
	scope := "account-sticker-pack-expiry"
	key := KeyForStickerPack(scope, zipHash[:], uint64(len(zipData)), thumbnail)
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	currentTime := now
	cache.now = func() time.Time { return currentTime }
	uploader := &stickerPackTestUploader{
		zipExpiresAt:   now.Add(3 * time.Hour),
		thumbExpiresAt: now.Add(90 * time.Minute),
	}
	options := MediaOptions{StickerPackMetadata: &waE2E.StickerPackMessage{
		StickerPackID: proto.String("expiry-test"),
		TrayIconFileName: proto.String("tray.jpg"),
	}}

	upload := func() (*waE2E.StickerPackMessage, error) {
		return cache.UploadStickerPack(
			context.Background(),
			uploader,
			scope,
			key,
			bytes.NewReader(zipData),
			uint64(len(zipData)),
			zipHash[:],
			thumbnail,
			252,
			252,
			options,
		)
	}

	if _, err := upload(); err != nil {
		t.Fatal(err)
	}
	if uploader.zipCalls != 1 || uploader.thumbnailCalls != 1 {
		t.Fatalf("initial uploads = ZIP:%d thumbnail:%d, want one of each", uploader.zipCalls, uploader.thumbnailCalls)
	}

	// The thumbnail expires first, so the paired cache entry must be refreshed.
	currentTime = now.Add(90 * time.Minute)
	uploader.zipExpiresAt = now.Add(5 * time.Hour)
	uploader.thumbExpiresAt = now.Add(4 * time.Hour)
	if _, err := upload(); err != nil {
		t.Fatal(err)
	}
	if uploader.zipCalls != 2 || uploader.thumbnailCalls != 2 {
		t.Fatalf("expired pack uploads = ZIP:%d thumbnail:%d, want both re-uploaded", uploader.zipCalls, uploader.thumbnailCalls)
	}
}

func TestStickerPackLogicalReferenceRestoresPackMetadataWithoutSourceFiles(t *testing.T) {
	now := time.Date(2026, 12, 23, 22, 0, 0, 0, time.UTC)
	zipData := []byte("logical reference sticker pack ZIP")
	zipHash := sha256.Sum256(zipData)
	thumbnail := []byte("logical reference JPEG thumbnail")
	scope := "account-sticker-pack-reference"
	contentKey := KeyForStickerPack(scope, zipHash[:], uint64(len(zipData)), thumbnail)
	referenceKey := KeyFor(scope, KindStickerPack, []byte("same query and requester"))
	cachePath := filepath.Join(t.TempDir(), "media.json")
	uploader := &stickerPackTestUploader{}

	cache, err := Open(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	cache.now = func() time.Time { return now }

	metadata := &waE2E.StickerPackMessage{
		StickerPackID:    proto.String("logical-pack-id"),
		Name:             proto.String("Chiru pack"),
		Publisher:        proto.String("Chiru-san-bot"),
		PackDescription:  proto.String("Pack cache test"),
		TrayIconFileName: proto.String("tray.webp"),
		Stickers: []*waE2E.StickerPackMessage_Sticker{
			{FileName: proto.String("one.webp"), Mimetype: proto.String("image/webp")},
		},
	}
	if _, err := cache.UploadStickerPack(
		context.Background(),
		uploader,
		scope,
		contentKey,
		bytes.NewReader(zipData),
		uint64(len(zipData)),
		zipHash[:],
		thumbnail,
		252,
		252,
		MediaOptions{StickerPackMetadata: metadata},
	); err != nil {
		t.Fatal(err)
	}
	if err := cache.SaveMediaReference(scope, KindStickerPack, referenceKey, contentKey); err != nil {
		t.Fatal(err)
	}

	reloaded, err := Open(cachePath)
	if err != nil {
		t.Fatal(err)
	}
	reloaded.now = func() time.Time { return now }
	message, err := reloaded.GetMediaMessageByReference(scope, KindStickerPack, referenceKey, MediaOptions{})
	if err != nil {
		t.Fatal(err)
	}
	pack := message.GetStickerPackMessage()
	if pack == nil {
		t.Fatal("logical reference did not reconstruct a StickerPackMessage")
	}
	if pack.GetName() != "Chiru pack" || pack.GetPublisher() != "Chiru-san-bot" {
		t.Fatalf("cached pack metadata was not restored: name=%q publisher=%q", pack.GetName(), pack.GetPublisher())
	}
	if len(pack.GetStickers()) != 1 || pack.GetStickers()[0].GetFileName() != "one.webp" {
		t.Fatal("cached sticker list was not restored")
	}
	if pack.GetDirectPath() != "/pack.zip" || pack.GetThumbnailDirectPath() != "/pack-thumbnail.jpg" {
		t.Fatal("cached WhatsApp ZIP and thumbnail references were not restored")
	}
	if uploader.zipCalls != 1 || uploader.thumbnailCalls != 1 {
		t.Fatalf("logical reference cache should not require another upload, got ZIP:%d thumbnail:%d", uploader.zipCalls, uploader.thumbnailCalls)
	}
}

