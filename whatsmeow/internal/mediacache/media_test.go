package mediacache

import (
	"context"
	"crypto/sha256"
	"path/filepath"
	"time"
	"testing"

	"go.mau.fi/whatsmeow"
	"go.mau.fi/whatsmeow/proto/waE2E"
)

type allMediaUploader struct {
	calls []whatsmeow.MediaType
}

func (u *allMediaUploader) Upload(_ context.Context, data []byte, mediaType whatsmeow.MediaType) (whatsmeow.UploadResponse, error) {
	u.calls = append(u.calls, mediaType)
	plainHash := sha256.Sum256(data)
	return whatsmeow.UploadResponse{
		URL: "https://mmg.whatsapp.net/media.enc",
		DirectPath: "/v/t62/media.enc",
		MediaKey: []byte("01234567890123456789012345678901"),
		FileEncSHA256: make([]byte, 32),
		FileSHA256: plainHash[:],
		FileLength: uint64(len(data)),
		StreamingSidecar: []byte("streaming-sidecar"),
	}, nil
}

func TestVideoMessageIncludesMediaKeyTimestampFromUpload(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploadedAt := time.Date(2026, 12, 27, 12, 30, 0, 0, time.UTC)
	cache.now = func() time.Time { return uploadedAt }
	uploader := &allMediaUploader{}
	scope := "video-timestamp-test"
	data := []byte("video bytes")
	key := KeyFor(scope, KindVideo, data)

	first, err := cache.UploadMedia(context.Background(), uploader, scope, KindVideo, key, data, MediaOptions{})
	if err != nil {
		t.Fatal(err)
	}
	want := uploadedAt.Unix()
	if got := first.GetVideoMessage().GetMediaKeyTimestamp(); got != want {
		t.Fatalf("video MediaKeyTimestamp = %d, want upload timestamp %d", got, want)
	}

	cached, err := cache.GetMediaMessage(scope, KindVideo, key, MediaOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if got := cached.GetVideoMessage().GetMediaKeyTimestamp(); got != want {
		t.Fatalf("cached video MediaKeyTimestamp = %d, want upload timestamp %d", got, want)
	}
}

func TestAllMediaKindsUseReusableUploadMetadata(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &allMediaUploader{}
	data := []byte("processed media bytes")
	scope := "15551234567@s.whatsapp.net"

	cases := []struct {
		kind MediaKind
		uploadType whatsmeow.MediaType
		check func(*testing.T, *waE2E.Message)
	}{
		{KindImage, whatsmeow.MediaImage, func(t *testing.T, m *waE2E.Message) {
			if m.GetImageMessage() == nil || m.GetImageMessage().GetDirectPath() == "" { t.Fatal("image message metadata missing") }
		}},
		{KindVideo, whatsmeow.MediaVideo, func(t *testing.T, m *waE2E.Message) {
			if m.GetVideoMessage() == nil || len(m.GetVideoMessage().GetStreamingSidecar()) == 0 { t.Fatal("video streaming metadata missing") }
		}},
		{KindAudio, whatsmeow.MediaAudio, func(t *testing.T, m *waE2E.Message) {
			if m.GetAudioMessage() == nil { t.Fatal("audio message metadata missing") }
		}},
		{KindDocument, whatsmeow.MediaDocument, func(t *testing.T, m *waE2E.Message) {
			if m.GetDocumentMessage() == nil { t.Fatal("document message metadata missing") }
		}},
		{KindSticker, whatsmeow.MediaImage, func(t *testing.T, m *waE2E.Message) {
			if m.GetStickerMessage() == nil { t.Fatal("sticker message metadata missing") }
		}},
		{KindStickerPack, whatsmeow.MediaStickerPack, func(t *testing.T, m *waE2E.Message) {
			if m.GetStickerPackMessage() == nil { t.Fatal("sticker-pack message metadata missing") }
		}},
	}

	for _, tc := range cases {
		t.Run(string(tc.kind), func(t *testing.T) {
			key := KeyFor(scope, tc.kind, data)
			opts := MediaOptions{Caption: "cached caption", Mimetype: "application/octet-stream"}
			first, err := cache.UploadMedia(context.Background(), uploader, scope, tc.kind, key, data, opts)
			if err != nil { t.Fatal(err) }
			tc.check(t, first)

			// A cache hit must reconstruct a fresh message without source bytes.
			second, err := cache.UploadMedia(context.Background(), uploader, scope, tc.kind, key, nil, opts)
			if err != nil { t.Fatal(err) }
			tc.check(t, second)
		})
	}

	if len(uploader.calls) != len(cases) {
		t.Fatalf("expected one upload per media kind, got %d uploads for %d kinds", len(uploader.calls), len(cases))
	}
	for i, tc := range cases {
		if uploader.calls[i] != tc.uploadType {
			t.Fatalf("upload %d used media type %q, want %q", i, uploader.calls[i], tc.uploadType)
		}
	}
}

func TestMediaCacheKeyIsScopedByAccountAndKind(t *testing.T) {
	data := []byte("identical processed bytes")
	imageA := KeyFor("account-a", KindImage, data)
	imageAAgain := KeyFor("account-a", KindImage, data)
	stickerA := KeyFor("account-a", KindSticker, data)
	imageB := KeyFor("account-b", KindImage, data)

	if imageA != imageAAgain { t.Fatal("same scope, kind and bytes must produce the same key") }
	if imageA == stickerA { t.Fatal("image and sticker namespaces must not collide") }
	if imageA == imageB { t.Fatal("different account scopes must not collide") }
}

func TestMediaCacheRequiresSourceOnMiss(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil { t.Fatal(err) }
	uploader := &allMediaUploader{}
	data := []byte("media")
	key := KeyFor("account", KindImage, data)

	_, err = cache.UploadMedia(context.Background(), uploader, "account", KindImage, key, nil, MediaOptions{})
	if err != ErrSourceRequired {
		t.Fatalf("expected ErrSourceRequired, got %v", err)
	}
	if len(uploader.calls) != 0 {
		t.Fatalf("uploader must not be called on a cache miss without source bytes, calls=%d", len(uploader.calls))
	}
}

func TestMediaOptionsArePerSend(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil { t.Fatal(err) }
	uploader := &allMediaUploader{}
	data := []byte("audio bytes")
	key := KeyFor("account", KindAudio, data)

	first, err := cache.UploadMedia(context.Background(), uploader, "account", KindAudio, key, data, MediaOptions{
		Mimetype: "audio/ogg; codecs=opus", PushToTalk: true, Seconds: 7,
	})
	if err != nil { t.Fatal(err) }
	if !first.GetAudioMessage().GetPTT() || first.GetAudioMessage().GetSeconds() != 7 {
		t.Fatal("voice-note presentation fields were not applied")
	}

	second, err := cache.GetMediaMessage("account", KindAudio, key, MediaOptions{
		Mimetype: "audio/mpeg", PushToTalk: false, Seconds: 42,
	})
	if err != nil { t.Fatal(err) }
	if second.GetAudioMessage().GetPTT() || second.GetAudioMessage().GetSeconds() != 42 {
		t.Fatal("cached metadata incorrectly retained per-send audio options")
	}
}

func TestMediaReferenceReusesUploadWithoutSourceBytes(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &allMediaUploader{}
	scope := "account-reference-test"
	data := []byte("processed sticker bytes")
	contentKey := KeyFor(scope, KindSticker, data)
	referenceKey := KeyFor(scope, KindSticker, []byte("source message + sticker options"))

	first, err := cache.UploadMedia(context.Background(), uploader, scope, KindSticker, contentKey, data, MediaOptions{
		Mimetype: "image/webp",
		StickerEmojis: "🌸",
	})
	if err != nil {
		t.Fatal(err)
	}
	if first.GetStickerMessage() == nil {
		t.Fatal("initial upload did not produce a sticker message")
	}
	if err := cache.SaveMediaReference(scope, KindSticker, referenceKey, contentKey); err != nil {
		t.Fatal(err)
	}

	second, err := cache.GetMediaMessageByReference(scope, KindSticker, referenceKey, MediaOptions{
		Mimetype: "image/webp",
		StickerEmojis: "🌸",
	})
	if err != nil {
		t.Fatal(err)
	}
	if second.GetStickerMessage() == nil {
		t.Fatal("reference cache did not reconstruct a sticker message")
	}
	if second.GetStickerMessage().GetDirectPath() != first.GetStickerMessage().GetDirectPath() {
		t.Fatal("reference cache did not reuse the WhatsApp DirectPath")
	}
	if len(uploader.calls) != 1 {
		t.Fatalf("reference hit must not upload again, calls=%d", len(uploader.calls))
	}
}

func TestMediaReferenceExpiresWithWhatsAppUploadReference(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 23, 22, 0, 0, 0, time.UTC)
	cache.now = func() time.Time { return now }
	uploader := &allMediaUploader{}
	scope := "account-reference-expiry"
	data := []byte("processed sticker bytes")
	contentKey := KeyFor(scope, KindSticker, data)
	referenceKey := KeyFor(scope, KindSticker, []byte("source identity"))

	if _, err := cache.UploadMedia(context.Background(), uploader, scope, KindSticker, contentKey, data, MediaOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := cache.SaveMediaReference(scope, KindSticker, referenceKey, contentKey); err != nil {
		t.Fatal(err)
	}

	now = now.Add(24*time.Hour + time.Second)
	if _, err := cache.GetMediaMessageByReference(scope, KindSticker, referenceKey, MediaOptions{}); err != ErrCacheMiss {
		t.Fatalf("expired reference lookup error = %v, want ErrCacheMiss", err)
	}
}

func TestInvalidateMediaReferenceRemovesStaleUploadRecord(t *testing.T) {
	cache, err := Open(filepath.Join(t.TempDir(), "media.json"))
	if err != nil {
		t.Fatal(err)
	}
	uploader := &allMediaUploader{}
	scope := "account-reference-invalidation"
	data := []byte("processed sticker bytes")
	contentKey := KeyFor(scope, KindSticker, data)
	referenceKey := KeyFor(scope, KindSticker, []byte("source identity"))

	if _, err := cache.UploadMedia(context.Background(), uploader, scope, KindSticker, contentKey, data, MediaOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := cache.SaveMediaReference(scope, KindSticker, referenceKey, contentKey); err != nil {
		t.Fatal(err)
	}
	if err := cache.InvalidateMediaReference(scope, KindSticker, referenceKey); err != nil {
		t.Fatal(err)
	}

	if _, err := cache.GetMediaMessageByReference(scope, KindSticker, referenceKey, MediaOptions{}); err != ErrCacheMiss {
		t.Fatalf("invalidated reference lookup error = %v, want ErrCacheMiss", err)
	}
	if _, err := cache.GetMediaMessage(scope, KindSticker, contentKey, MediaOptions{}); err != ErrCacheMiss {
		t.Fatalf("invalidated upload lookup error = %v, want ErrCacheMiss", err)
	}
}

