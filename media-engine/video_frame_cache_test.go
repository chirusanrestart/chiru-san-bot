package main

import (
	"image"
	"image/color"
	"os"
	"strings"
	"testing"
	"time"
)

func makeVideoCacheFrame(value uint8) *image.NRGBA {
	frame := image.NewNRGBA(image.Rect(0, 0, stickerSize, stickerSize))
	frame.SetNRGBA(23, 37, color.NRGBA{R: value, G: value / 2, B: 255 - value, A: 255})
	return frame
}

func TestVideoFrameCacheRoundTripsFramesAndDurations(t *testing.T) {
	cache, err := newVideoFrameCache(t.TempDir(), 2)
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	first := makeVideoCacheFrame(64)
	second := makeVideoCacheFrame(192)
	if err := cache.Append(first, 100*time.Millisecond); err != nil {
		t.Fatalf("append first frame: %v", err)
	}
	if err := cache.Append(second, 140*time.Millisecond); err != nil {
		t.Fatalf("append second frame: %v", err)
	}

	wantPixels := []color.NRGBA{
		{R: 64, G: 32, B: 191, A: 255},
		{R: 192, G: 96, B: 63, A: 255},
	}
	wantDurations := []time.Duration{100 * time.Millisecond, 140 * time.Millisecond}
	index := 0
	if err := cache.Replay(func(frame *image.NRGBA, duration time.Duration) error {
		if index >= len(wantPixels) {
			t.Fatalf("cache replay returned extra frame %d", index+1)
		}
		if frame.Bounds() != image.Rect(0, 0, stickerSize, stickerSize) {
			t.Fatalf("frame %d bounds = %v", index+1, frame.Bounds())
		}
		if got := frame.NRGBAAt(23, 37); got != wantPixels[index] {
			t.Fatalf("frame %d pixel = %+v, want %+v", index+1, got, wantPixels[index])
		}
		if duration != wantDurations[index] {
			t.Fatalf("frame %d duration = %s, want %s", index+1, duration, wantDurations[index])
		}
		index++
		return nil
	}); err != nil {
		t.Fatalf("replay cache: %v", err)
	}
	if index != len(wantPixels) {
		t.Fatalf("replayed %d frames, want %d", index, len(wantPixels))
	}
}

func TestVideoFrameCacheRejectsInvalidFramesAndFrameLimit(t *testing.T) {
	cache, err := newVideoFrameCache(t.TempDir(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()

	if err := cache.Append(nil, time.Second); err == nil {
		t.Fatal("nil frame should be rejected")
	}
	if err := cache.Append(image.NewNRGBA(image.Rect(0, 0, 8, 8)), time.Second); err == nil {
		t.Fatal("non-512x512 frame should be rejected")
	}
	if err := cache.Append(makeVideoCacheFrame(1), time.Second); err != nil {
		t.Fatal(err)
	}
	if err := cache.Append(makeVideoCacheFrame(2), time.Second); err == nil || !strings.Contains(err.Error(), "frame limit") {
		t.Fatalf("second frame error = %v, want frame limit error", err)
	}
}

func TestVideoFrameCacheRejectsTruncatedRecords(t *testing.T) {
	cache, err := newVideoFrameCache(t.TempDir(), 1)
	if err != nil {
		t.Fatal(err)
	}
	defer cache.Close()
	if err := cache.Append(makeVideoCacheFrame(80), 100*time.Millisecond); err != nil {
		t.Fatal(err)
	}
	if err := cache.file.Truncate(12); err != nil {
		t.Fatal(err)
	}
	if err := cache.Replay(func(*image.NRGBA, time.Duration) error { return nil }); err == nil {
		t.Fatal("truncated cache record should be rejected")
	}
}

func TestVideoFrameCacheCloseRemovesTemporaryFile(t *testing.T) {
	cache, err := newVideoFrameCache(t.TempDir(), 1)
	if err != nil {
		t.Fatal(err)
	}
	path := cache.path
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}
	if err := cache.Close(); err != nil {
		t.Fatalf("second Close should be harmless: %v", err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("cache file still exists or stat returned unexpected error: %v", err)
	}
}
