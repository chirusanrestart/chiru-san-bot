package main

import (
	"strings"
	"testing"
)

func TestRunRejectsMalformedQualityBeforeOpeningInput(t *testing.T) {
	for _, quality := range []string{"", "80x", "abc", "0", "101"} {
		t.Run(quality, func(t *testing.T) {
			err := run([]string{"sticker-webp", "missing-input.png", "output.webp", quality})
			if err == nil {
				t.Fatalf("expected invalid quality %q to be rejected", quality)
			}
			if strings.Contains(err.Error(), "stat input") {
				t.Fatalf("quality %q reached file processing before validation: %v", quality, err)
			}
		})
	}
}

func TestRunRejectsUnknownCommand(t *testing.T) {
	err := run([]string{"run-shell"})
	if err == nil || !strings.Contains(err.Error(), "unknown command") {
		t.Fatalf("expected unknown command error, got %v", err)
	}
}

func TestRunRejectsInvalidVideoStickerArgumentsBeforeOpeningInput(t *testing.T) {
	tests := []struct {
		name string
		args []string
		want string
	}{
		{name: "quality below range", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "0"}, want: "invalid quality"},
		{name: "quality above range", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "101"}, want: "invalid quality"},
		{name: "non-numeric quality", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "fast"}, want: "invalid quality"},
		{name: "zero output budget", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "76", "0"}, want: "invalid output byte limit"},
		{name: "oversized output budget", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "76", "1000001"}, want: "invalid output byte limit"},
		{name: "non-numeric output budget", args: []string{"video-sticker-webp", "missing-input.mp4", "output.webp", "76", "large"}, want: "invalid output byte limit"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := run(test.args)
			if err == nil || !strings.Contains(err.Error(), test.want) {
				t.Fatalf("expected %q validation error, got %v", test.want, err)
			}
			if strings.Contains(err.Error(), "stat video input") {
				t.Fatalf("invalid arguments reached file processing: %v", err)
			}
		})
	}
}
