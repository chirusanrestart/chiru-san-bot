package main

import (
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestOpenVideoFrameDecoderRejectsUnknownSelection(t *testing.T) {
	_, err := openVideoFrameDecoder("unused.mp4", "automatic")
	if err == nil || !strings.Contains(err.Error(), "unsupported video decoder") {
		t.Fatalf("unknown decoder selection error = %v", err)
	}
}

func TestOpenVideoFrameDecoderForcedGoDoesNotProbeMediaCodec(t *testing.T) {
	if runtime.GOOS == "android" {
		t.Skip("host-side selection test")
	}

	missing := filepath.Join(t.TempDir(), "missing.mp4")
	_, err := openVideoFrameDecoder(missing, "go")
	if err == nil || !strings.Contains(err.Error(), "stat video input") {
		t.Fatalf("forced Go decoder error = %v, want input stat error", err)
	}
	if strings.Contains(err.Error(), "MediaCodec") {
		t.Fatalf("forced Go decoder unexpectedly probed MediaCodec: %v", err)
	}
}

func TestOpenVideoFrameDecoderAutoFallsBackToGoWhenMediaCodecIsUnavailable(t *testing.T) {
	if runtime.GOOS == "android" {
		t.Skip("Android may have a working MediaCodec decoder")
	}

	missing := filepath.Join(t.TempDir(), "missing.mp4")
	_, err := openVideoFrameDecoder(missing, "auto")
	if err == nil ||
		!strings.Contains(err.Error(), "MediaCodec unavailable") ||
		!strings.Contains(err.Error(), "stat video input") {
		t.Fatalf("auto decoder error = %v, want MediaCodec fallback followed by Go input error", err)
	}
}

func TestOpenVideoFrameDecoderForcedMediaCodecDoesNotFallbackOnHost(t *testing.T) {
	if runtime.GOOS == "android" {
		t.Skip("forced MediaCodec is supported only on Android")
	}

	_, err := openVideoFrameDecoder(filepath.Join(t.TempDir(), "missing.mp4"), "mediacodec")
	if err == nil || !strings.Contains(err.Error(), "only available on Android") {
		t.Fatalf("forced MediaCodec error = %v, want unsupported-platform error", err)
	}
}
