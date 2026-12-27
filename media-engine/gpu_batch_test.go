package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gen2brain/vpx/webp"
)

func TestValidateRGBAFrameBatchRejectsEmptyAndTooManyFrames(t *testing.T) {
	if _, _, err := validateRGBAFrameBatch(nil); err == nil {
		t.Fatal("expected empty frame batch to be rejected")
	}

	frames := make([]*image.NRGBA, maxGPUFrameBatchFrames+1)
	for index := range frames {
		frames[index] = image.NewNRGBA(image.Rect(0, 0, 1, 1))
	}
	if _, _, err := validateRGBAFrameBatch(frames); err == nil {
		t.Fatal("expected oversized frame count to be rejected")
	}
}

func TestValidateRGBAFrameBatchRejectsDifferentDimensions(t *testing.T) {
	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 2, 2)),
		image.NewNRGBA(image.Rect(0, 0, 3, 2)),
	}
	if _, _, err := validateRGBAFrameBatch(frames); err == nil {
		t.Fatal("expected frames with different dimensions to be rejected")
	}
}

func TestValidateRGBAFrameBatchRejectsCombinedInputOverLimit(t *testing.T) {
	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 2048, 2048)),
		image.NewNRGBA(image.Rect(0, 0, 2048, 2048)),
		image.NewNRGBA(image.Rect(0, 0, 1, 1)),
	}
	if _, _, err := validateRGBAFrameBatch(frames); err == nil {
		t.Fatal("expected combined RGBA input above 32 MiB to be rejected")
	}
}


func TestValidateRGBAFrameBatchRejectsNonContiguousBuffer(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	subImage := source.SubImage(image.Rect(1, 1, 3, 3)).(*image.NRGBA)
	if _, _, err := validateRGBAFrameBatch([]*image.NRGBA{subImage}); err == nil {
		t.Fatal("expected a non-contiguous RGBA subimage to be rejected")
	}
}

func TestResizeRGBAFramesWithVulkanPreservesFrameOrder(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "fake-vulkan")
	script := "#!/bin/sh\ncat\nprintf 'VULKAN_OK|GPU|test-device|frames=2\\n' >&2\n"
	if err := os.WriteFile(helper, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", helper)

	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
	}
	frames[0].SetNRGBA(10, 10, color.NRGBA{R: 255, A: 255})
	frames[1].SetNRGBA(20, 20, color.NRGBA{G: 255, A: 255})

	outputs, device, err := resizeRGBAFramesWithVulkan(frames, 512, 512, 0, 0)
	if err != nil {
		t.Fatalf("resizeRGBAFramesWithVulkan returned error: %v", err)
	}
	if device != "test-device" {
		t.Fatalf("unexpected device %q", device)
	}
	if len(outputs) != len(frames) {
		t.Fatalf("got %d output frames, want %d", len(outputs), len(frames))
	}
	if got := outputs[0].NRGBAAt(10, 10); got.R != 255 || got.A != 255 {
		t.Fatalf("first frame changed: %#v", got)
	}
	if got := outputs[1].NRGBAAt(20, 20); got.G != 255 || got.A != 255 {
		t.Fatalf("second frame changed or reordered: %#v", got)
	}
}


func TestResizeRGBAFramesWithVulkanRejectsTruncatedOutput(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "fake-vulkan")
	script := "#!/bin/sh\nhead -c 32\nprintf 'VULKAN_OK|GPU|test-device|frames=2\\n' >&2\n"
	if err := os.WriteFile(helper, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", helper)

	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
	}
	if _, _, err := resizeRGBAFramesWithVulkan(frames, 512, 512, 0, 0); err == nil {
		t.Fatal("expected truncated Vulkan output to be rejected")
	}
}

func TestResizeRGBAFramesWithVulkanRejectsWrongFrameCount(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "fake-vulkan")
	script := "#!/bin/sh\ncat\nprintf 'VULKAN_OK|GPU|test-device|frames=1\\n' >&2\n"
	if err := os.WriteFile(helper, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", helper)

	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
		image.NewNRGBA(image.Rect(0, 0, 512, 512)),
	}
	if _, _, err := resizeRGBAFramesWithVulkan(frames, 512, 512, 0, 0); err == nil {
		t.Fatal("expected helper frame-count mismatch to be rejected")
	}
}

func TestConvertGPUFrameBatchFallsBackToCPUAndWritesWebPFrames(t *testing.T) {
	directory := t.TempDir()
	inputPaths := make([]string, 2)
	for index := range inputPaths {
		source := image.NewNRGBA(image.Rect(0, 0, 4, 2))
		source.SetNRGBA(index, 0, color.NRGBA{R: uint8(100 + index), A: 255})
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, source); err != nil {
			t.Fatal(err)
		}
		inputPath := filepath.Join(directory, "input-"+string(rune('1'+index))+".png")
		if err := os.WriteFile(inputPath, encoded.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
		inputPaths[index] = inputPath
	}

	outputDir := filepath.Join(directory, "frames")
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", filepath.Join(directory, "missing-vulkan-helper"))
	report, err := convertGPUFrameBatchToWebP(inputPaths, outputDir, 80)
	if err != nil {
		t.Fatalf("convertGPUFrameBatchToWebP returned error: %v", err)
	}
	if !strings.HasPrefix(report, "backend=CPU;") {
		t.Fatalf("expected CPU fallback report, got %q", report)
	}

	for index := range inputPaths {
		outputPath := filepath.Join(outputDir, frameWebPName(index))
		file, err := os.Open(outputPath)
		if err != nil {
			t.Fatalf("open output frame %d: %v", index, err)
		}
		config, err := webp.DecodeConfig(file)
		_ = file.Close()
		if err != nil {
			t.Fatalf("decode output frame %d: %v", index, err)
		}
		if config.Width != stickerSize || config.Height != stickerSize {
			t.Fatalf("frame %d has dimensions %dx%d", index, config.Width, config.Height)
		}
	}
}

func TestRunGPUFrameBatchRejectsInvalidQualityBeforeOpeningInputs(t *testing.T) {
	err := run([]string{"gpu-frame-batch", t.TempDir(), "101", "missing-input.png"})
	if err == nil || strings.Contains(err.Error(), "stat input") {
		t.Fatalf("expected quality validation before file access, got %v", err)
	}
}
