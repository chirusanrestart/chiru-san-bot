package main

import (
	"encoding/json"
	"testing"

	"google.golang.org/protobuf/encoding/protojson"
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
