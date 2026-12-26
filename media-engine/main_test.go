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
