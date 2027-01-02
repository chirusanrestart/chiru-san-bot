package main

import (
	"errors"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)


func TestOpenVideoFrameDecoderGPURejectsNonVulkanDecoders(t *testing.T) {
	_, err := openVideoFrameDecoder(filepath.Join(t.TempDir(), "missing.mp4"), "gpu")
	if err == nil || !strings.Contains(err.Error(), "Vulkan Video H.264 decoder is not integrated") {
		t.Fatalf("GPU decoder error = %v, want strict Vulkan Video integration error", err)
	}
	if strings.Contains(err.Error(), "MediaCodec") == false || strings.Contains(err.Error(), "Go CPU decoding") == false {
		t.Fatalf("GPU decoder error must state that MediaCodec and Go CPU decoding are forbidden: %v", err)
	}
}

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
	if !strings.HasPrefix(err.Error(), "stat video input:") {
		t.Fatalf("forced Go decoder did not follow the stat-only path: %v", err)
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


func TestAutomaticMediaCodecFallbackStopsAfterFirstDecodedFrame(t *testing.T) {
	decodeErr := errors.New("fake decoder failure")
	tests := []struct {
		name string
		selection string
		stats videoEncodeStats
		err error
		want bool
	}{
		{name: "before first frame", selection: "auto", stats: videoEncodeStats{decoder: "Android-MediaCodec"}, err: decodeErr, want: true},
		{name: "after decoded frame", selection: "auto", stats: videoEncodeStats{decoder: "Android-MediaCodec", decodedFrames: 1}, err: decodeErr, want: false},
		{name: "forced MediaCodec", selection: "mediacodec", stats: videoEncodeStats{decoder: "Android-MediaCodec"}, err: decodeErr, want: false},
		{name: "Go decoder", selection: "auto", stats: videoEncodeStats{decoder: "go-avkit"}, err: decodeErr, want: false},
		{name: "no error", selection: "auto", stats: videoEncodeStats{decoder: "Android-MediaCodec"}, want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := shouldFallbackToGo(test.selection, test.stats, test.err); got != test.want {
				t.Fatalf("shouldFallbackToGo() = %v, want %v", got, test.want)
			}
		})
	}
}
