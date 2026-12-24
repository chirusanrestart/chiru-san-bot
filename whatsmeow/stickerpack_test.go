package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image"
	"image/jpeg"
	"os"
	"path/filepath"
	"testing"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

func TestDecodeStickerPackMetadata(t *testing.T) {
	raw := json.RawMessage(`{
		"stickerPackID":"pack-test",
		"name":"Chiru test",
		"publisher":"Chiru",
		"packDescription":"Pacote de teste",
		"stickerPackOrigin":"USER_CREATED",
		"stickerPackSize":"123",
		"trayIconFileName":"pack-test.webp",
		"stickers":[{
			"fileName":"sticker.webp",
			"isAnimated":false,
			"emojis":["🌸"],
			"accessibilityLabel":"",
			"isLottie":false,
			"mimetype":"image/webp"
		}]
	}`)
	pack, err := decodeStickerPackMetadata(raw)
	if err != nil {
		t.Fatal(err)
	}
	if pack.GetStickerPackID() != "pack-test" || pack.GetName() != "Chiru test" {
		t.Fatalf("unexpected pack metadata: %s", pack)
	}
	if len(pack.GetStickers()) != 1 || pack.GetStickers()[0].GetFileName() != "sticker.webp" {
		t.Fatalf("unexpected sticker metadata: %s", pack.GetStickers())
	}
	if pack.GetStickerPackOrigin().String() != "USER_CREATED" {
		t.Fatalf("unexpected sticker pack origin: %s", pack.GetStickerPackOrigin())
	}
}

func TestDecodeStickerPackMetadataRejectsInvalidInputs(t *testing.T) {
	tests := []struct {
		name string
		raw  json.RawMessage
	}{
		{name: "empty", raw: nil},
		{name: "missing pack id", raw: json.RawMessage(`{"name":"missing id","trayIconFileName":"x.webp","stickers":[{"fileName":"a.webp","mimetype":"image/webp"}]}`)},
		{name: "empty stickers", raw: json.RawMessage(`{"stickerPackID":"empty","trayIconFileName":"x.webp","stickers":[]}`)},
		{name: "missing tray icon", raw: json.RawMessage(`{"stickerPackID":"missing-icon","stickers":[{"fileName":"a.webp","mimetype":"image/webp"}]}`)},
		{name: "unsupported sticker mimetype", raw: json.RawMessage(`{"stickerPackID":"bad-mime","trayIconFileName":"x.webp","stickers":[{"fileName":"a.webp","mimetype":"image/png"}]}`)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := decodeStickerPackMetadata(tt.raw); err == nil {
				t.Fatal("expected invalid metadata to be rejected")
			}
		})
	}
}

func TestStickerPackMetadataMatchesWhatsmeowProtoJSON(t *testing.T) {
	raw := []byte(`{"stickerPackID":"proto-json","stickers":[{"fileName":"one.webp","mimetype":"image/webp"}],"trayIconFileName":"cover.webp"}`)
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(decoded)
	if err != nil {
		t.Fatal(err)
	}
	pack, err := decodeStickerPackMetadata(encoded)
	if err != nil {
		t.Fatal(err)
	}
	roundTrip, err := protojson.Marshal(pack)
	if err != nil {
		t.Fatal(err)
	}
	if len(roundTrip) == 0 {
		t.Fatal("expected protojson to encode sticker pack metadata")
	}
}


func TestReadStickerPackThumbnailRequires252JPEG(t *testing.T) {
	var buffer bytes.Buffer
	if err := jpeg.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, 252, 252)), &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}

	filePath := filepath.Join(t.TempDir(), "thumbnail.jpg")
	if err := os.WriteFile(filePath, buffer.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	data, width, height, err := readStickerPackThumbnail(filePath)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) == 0 || width != 252 || height != 252 {
		t.Fatalf("unexpected thumbnail result: bytes=%d dimensions=%dx%d", len(data), width, height)
	}
}

func TestReadStickerPackThumbnailRejectsWrongDimensions(t *testing.T) {
	var buffer bytes.Buffer
	if err := jpeg.Encode(&buffer, image.NewRGBA(image.Rect(0, 0, 250, 252)), &jpeg.Options{Quality: 80}); err != nil {
		t.Fatal(err)
	}

	filePath := filepath.Join(t.TempDir(), "thumbnail.jpg")
	if err := os.WriteFile(filePath, buffer.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, _, _, err := readStickerPackThumbnail(filePath); err == nil {
		t.Fatal("expected a non-252x252 JPEG thumbnail to be rejected")
	}
}

func TestReadStickerPackThumbnailRejectsNonJPEG(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "thumbnail.jpg")
	if err := os.WriteFile(filePath, []byte("not a JPEG image"), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, _, _, err := readStickerPackThumbnail(filePath); err == nil {
		t.Fatal("expected invalid JPEG data to be rejected")
	}
}

func TestValidateStickerPackArchiveMatchesMetadata(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "pack.zip")
	file, err := os.Create(filePath)
	if err != nil {
		t.Fatal(err)
	}

	archive := zip.NewWriter(file)
	for name, content := range map[string]string{
		"tray.webp":    "tray image",
		"sticker.webp": "sticker image",
	} {
		entry, createErr := archive.Create(name)
		if createErr != nil {
			t.Fatal(createErr)
		}
		if _, writeErr := entry.Write([]byte(content)); writeErr != nil {
			t.Fatal(writeErr)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	pack := &waE2E.StickerPackMessage{
		TrayIconFileName: proto.String("tray.webp"),
		Stickers: []*waE2E.StickerPackMessage_Sticker{
			{FileName: proto.String("sticker.webp"), Mimetype: proto.String("image/webp")},
		},
	}
	if err := validateStickerPackArchive(filePath, pack); err != nil {
		t.Fatal(err)
	}
}

func TestValidateStickerPackArchiveRejectsUndeclaredEntry(t *testing.T) {
	filePath := filepath.Join(t.TempDir(), "pack.zip")
	file, err := os.Create(filePath)
	if err != nil {
		t.Fatal(err)
	}

	archive := zip.NewWriter(file)
	for _, name := range []string{"tray.webp", "sticker.webp", "extra.webp"} {
		entry, createErr := archive.Create(name)
		if createErr != nil {
			t.Fatal(createErr)
		}
		if _, writeErr := entry.Write([]byte("image")); writeErr != nil {
			t.Fatal(writeErr)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	pack := &waE2E.StickerPackMessage{
		TrayIconFileName: proto.String("tray.webp"),
		Stickers: []*waE2E.StickerPackMessage_Sticker{
			{FileName: proto.String("sticker.webp"), Mimetype: proto.String("image/webp")},
		},
	}
	if err := validateStickerPackArchive(filePath, pack); err == nil {
		t.Fatal("expected undeclared ZIP entry to be rejected")
	}
}


func TestDecodeDownloadableStickerPackMessage(t *testing.T) {
	raw := json.RawMessage(`{"stickerPackID":"incoming-pack","directPath":"/mms/sticker-pack/test"}`)
	message, err := decodeDownloadableMessage("sticker_pack", raw)
	if err != nil {
		t.Fatal(err)
	}
	pack, ok := message.(*waE2E.StickerPackMessage)
	if !ok {
		t.Fatalf("expected StickerPackMessage, got %T", message)
	}
	if pack.GetStickerPackID() != "incoming-pack" || pack.GetDirectPath() != "/mms/sticker-pack/test" {
		t.Fatalf("unexpected decoded sticker pack: %s", pack)
	}
}
