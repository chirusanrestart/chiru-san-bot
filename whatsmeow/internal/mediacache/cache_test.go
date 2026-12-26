package mediacache

import (
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"go.mau.fi/whatsmeow"
)

type fakeUploader struct {
	calls    int
	response whatsmeow.UploadResponse
	err      error
}

func (f *fakeUploader) Upload(_ context.Context, data []byte, mediaType whatsmeow.MediaType) (whatsmeow.UploadResponse, error) {
	f.calls++
	if mediaType != whatsmeow.MediaVideo {
		return whatsmeow.UploadResponse{}, errors.New("unexpected media type")
	}
	if len(data) == 0 {
		return whatsmeow.UploadResponse{}, errors.New("empty upload data")
	}
	response := f.response
	response.FileLength = uint64(len(data))
	plainHash := sha256.Sum256(data)
	response.FileSHA256 = plainHash[:]
	return response, f.err
}

func testResponse() whatsmeow.UploadResponse {
	return whatsmeow.UploadResponse{
		URL:              "https://mmg.whatsapp.net/video.enc",
		DirectPath:       "/v/t62/video.enc",
		MediaKey:         []byte("01234567890123456789012345678901"),
		FileEncSHA256:    make([]byte, 32),
		FileSHA256:       make([]byte, 32),
		FileLength:       13,
		StreamingSidecar: []byte("streaming-sidecar"),
	}
}

func TestUploadVideoCachesAndReconstructsMessage(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache", "videos.json")
	cache, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}

	data := []byte("video payload")
	key := Key(data)
	uploader := &fakeUploader{response: testResponse()}
	options := VideoOptions{Caption: "primeiro envio", Mimetype: "video/mp4", Seconds: 12}

	first, err := cache.UploadVideo(context.Background(), uploader, key, data, options)
	if err != nil {
		t.Fatal(err)
	}
	if uploader.calls != 1 {
		t.Fatalf("expected one upload, got %d", uploader.calls)
	}
	if first.GetURL() != uploader.response.URL || first.GetDirectPath() != uploader.response.DirectPath {
		t.Fatal("video message did not preserve URL and DirectPath")
	}
	if first.GetFileLength() != uploader.response.FileLength {
		t.Fatal("video message did not preserve FileLength")
	}
	if string(first.GetStreamingSidecar()) != string(uploader.response.StreamingSidecar) {
		t.Fatal("video message did not preserve StreamingSidecar")
	}
	if first.GetCaption() != options.Caption {
		t.Fatal("video message did not preserve caption")
	}

	// Simulate a later recipient: no source bytes are passed and no upload occurs.
	second, err := cache.UploadVideo(context.Background(), uploader, key, nil, VideoOptions{Caption: "segundo envio"})
	if err != nil {
		t.Fatal(err)
	}
	if uploader.calls != 1 {
		t.Fatalf("cache hit uploaded again: calls=%d", uploader.calls)
	}
	if second.GetCaption() != "segundo envio" {
		t.Fatal("per-recipient caption was not applied")
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	third, err := reopened.GetVideoMessage(key, VideoOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if third.GetURL() != first.GetURL() || third.GetFileLength() != first.GetFileLength() {
		t.Fatal("JSON cache did not survive reopening")
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("cache permissions = %o, want 600", info.Mode().Perm())
	}
}

func TestExpiredEntryRequiresSourceBytes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "videos.json")
	cache, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("video payload")
	key := Key(data)
	uploader := &fakeUploader{response: testResponse()}

	if _, err := cache.UploadVideo(context.Background(), uploader, key, data, VideoOptions{}); err != nil {
		t.Fatal(err)
	}
	cache.now = func() time.Time { return time.Now().Add(48 * time.Hour) }

	if _, err := cache.UploadVideo(context.Background(), uploader, key, nil, VideoOptions{}); !errors.Is(err, ErrSourceRequired) {
		t.Fatalf("expected ErrSourceRequired, got %v", err)
	}
	if uploader.calls != 1 {
		t.Fatalf("expired cache should not upload without source bytes, calls=%d", uploader.calls)
	}
}

func TestRejectsMismatchedKey(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "videos.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &fakeUploader{response: testResponse()}
	_, err = cache.UploadVideo(context.Background(), uploader, Key([]byte("one")), []byte("two"), VideoOptions{})
	if err == nil {
		t.Fatal("expected key mismatch error")
	}
	if uploader.calls != 0 {
		t.Fatalf("uploader should not be called, got %d calls", uploader.calls)
	}
}


func TestUploadExpiryUsesEarliestSignedCDNExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	later := now.Add(2 * time.Hour).Unix()
	earliest := now.Add(75 * time.Minute).Unix()

	response := whatsmeow.UploadResponse{
		URL:        "https://mmg.whatsapp.net/video.enc?oe=" + strconv.FormatInt(later, 16),
		DirectPath: "/v/t62/video.enc?oe=0x" + strconv.FormatInt(earliest, 16),
	}
	got := uploadExpiry(response, now)
	want := time.Unix(earliest, 0).Add(-expirySafety)
	if !got.Equal(want) {
		t.Fatalf("uploadExpiry() = %s, want earliest signed expiry minus safety window %s", got, want)
	}
}

func TestUploadVideoRejectsAlreadyExpiredCDNURL(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	response := testResponse()
	response.URL += "?oe=" + strconv.FormatInt(now.Add(2*time.Minute).Unix(), 16)

	cache, err := Open(filepath.Join(t.TempDir(), "videos.json"))
	if err != nil {
		t.Fatal(err)
	}
	cache.now = func() time.Time { return now }
	uploader := &fakeUploader{response: response}

	_, err = cache.UploadVideo(context.Background(), uploader, Key([]byte("video payload")), []byte("video payload"), VideoOptions{})
	if err == nil || !strings.Contains(err.Error(), "already-expired") {
		t.Fatalf("expected already-expired CDN URL error, got %v", err)
	}
	if uploader.calls != 1 {
		t.Fatalf("expected one upload attempt, got %d", uploader.calls)
	}
}

func TestUploadExpiryCapsLongSignedCDNExpiryAt24Hours(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	response := whatsmeow.UploadResponse{
		URL: "https://mmg.whatsapp.net/media.enc?oe=" + strconv.FormatInt(now.Add(48*time.Hour).Unix(), 16),
	}
	got := uploadExpiry(response, now)
	want := now.Add(24 * time.Hour)
	if !got.Equal(want) {
		t.Fatalf("uploadExpiry() = %s, want 24-hour maximum %s", got, want)
	}
}

func TestUploadExpiryUses24HourFallbackWithoutSignedExpiry(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	got := uploadExpiry(whatsmeow.UploadResponse{}, now)
	want := now.Add(24 * time.Hour)
	if !got.Equal(want) {
		t.Fatalf("uploadExpiry() = %s, want fallback %s", got, want)
	}
}

