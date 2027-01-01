package main

import (
	"encoding/json"
	"testing"

	"go.mau.fi/whatsmeow/proto/waE2E"
)

func TestDecodeDownloadableMessageSupportsMediaTypes(t *testing.T) {
	raw := json.RawMessage(`{
		"directPath": "/v/t62/test-media",
		"mediaKey": "MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE="
	}`)

	tests := []struct {
		kind string
		want string
	}{
		{kind: "image", want: "*waE2E.ImageMessage"},
		{kind: "video", want: "*waE2E.VideoMessage"},
		{kind: "audio", want: "*waE2E.AudioMessage"},
		{kind: "document", want: "*waE2E.DocumentMessage"},
		{kind: "sticker", want: "*waE2E.StickerMessage"},
	}

	for _, tc := range tests {
		t.Run(tc.kind, func(t *testing.T) {
			message, err := decodeDownloadableMessage(tc.kind, raw)
			if err != nil {
				t.Fatal(err)
			}
			switch message.(type) {
			case *waE2E.ImageMessage:
				if tc.want != "*waE2E.ImageMessage" { t.Fatalf("got %T, want %s", message, tc.want) }
			case *waE2E.VideoMessage:
				if tc.want != "*waE2E.VideoMessage" { t.Fatalf("got %T, want %s", message, tc.want) }
			case *waE2E.AudioMessage:
				if tc.want != "*waE2E.AudioMessage" { t.Fatalf("got %T, want %s", message, tc.want) }
			case *waE2E.DocumentMessage:
				if tc.want != "*waE2E.DocumentMessage" { t.Fatalf("got %T, want %s", message, tc.want) }
			case *waE2E.StickerMessage:
				if tc.want != "*waE2E.StickerMessage" { t.Fatalf("got %T, want %s", message, tc.want) }
			default:
				t.Fatalf("got unsupported type %T, want %s", message, tc.want)
			}
		})
	}
}

func TestDecodeDownloadableMessageRejectsUnknownKind(t *testing.T) {
	_, err := decodeDownloadableMessage("sticker-pack", json.RawMessage(`{}`))
	if err == nil {
		t.Fatal("expected unsupported media kind error")
	}
}
