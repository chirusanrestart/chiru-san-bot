package main

import (
	"testing"

	"go.mau.fi/whatsmeow/proto/waE2E"
	"google.golang.org/protobuf/proto"
)

func TestBuildAudioStickerMessageAttachesAudioToSticker(t *testing.T) {
	sticker := &waE2E.Message{
		StickerMessage: &waE2E.StickerMessage{
			Mimetype: proto.String("image/webp"),
			IsAnimated: proto.Bool(true),
		},
	}
	audio := &waE2E.Message{
		AudioMessage: &waE2E.AudioMessage{
			Mimetype: proto.String("audio/ogg; codecs=opus"),
			PTT: proto.Bool(true),
			FileLength: proto.Uint64(42),
		},
	}

	message, err := buildAudioStickerMessage(sticker, audio)
	if err != nil {
		t.Fatal(err)
	}
	if message.GetStickerMessage() == nil {
		t.Fatal("expected a sticker message")
	}
	attached, ok := message.GetStickerMessage().Audio.(*waE2E.StickerMessage_AudioMessage)
	if !ok || attached.AudioMessage == nil {
		t.Fatal("expected the audioMessage oneof inside StickerMessage")
	}
	if attached.AudioMessage.GetMimetype() != "audio/ogg; codecs=opus" {
		t.Fatalf("unexpected audio mimetype: %q", attached.AudioMessage.GetMimetype())
	}
	if !attached.AudioMessage.GetPTT() {
		t.Fatal("expected sound-sticker audio to be marked as push-to-talk")
	}
	if !message.GetStickerMessage().GetIsAnimated() {
		t.Fatal("expected the sticker to retain its animated flag")
	}
}

func TestBuildAudioStickerMessageRejectsMissingMedia(t *testing.T) {
	tests := []struct {
		name string
		sticker *waE2E.Message
		audio *waE2E.Message
	}{
		{name: "missing sticker", audio: &waE2E.Message{AudioMessage: &waE2E.AudioMessage{}}},
		{name: "missing audio", sticker: &waE2E.Message{StickerMessage: &waE2E.StickerMessage{}}},
		{name: "nil messages"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := buildAudioStickerMessage(tt.sticker, tt.audio); err == nil {
				t.Fatal("expected missing media to be rejected")
			}
		})
	}
}
