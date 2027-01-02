package main

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gen2brain/vpx/webp"
)

func TestFitToSquarePreservesAspectRatioAndTransparentPadding(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 4, 2))
	for y := 0; y < 2; y++ {
		for x := 0; x < 4; x++ {
			source.SetNRGBA(x, y, color.NRGBA{R: 220, G: 30, B: 40, A: 255})
		}
	}

	got, err := fitToSquare(source, 512)
	if err != nil {
		t.Fatalf("fitToSquare returned error: %v", err)
	}
	if got.Bounds() != image.Rect(0, 0, 512, 512) {
		t.Fatalf("unexpected bounds: %v", got.Bounds())
	}
	if alpha := got.NRGBAAt(256, 32).A; alpha != 0 {
		t.Fatalf("expected transparent padding above image, alpha=%d", alpha)
	}
	if pixel := got.NRGBAAt(256, 256); pixel.A == 0 || pixel.R < 180 {
		t.Fatalf("expected source pixels in centered content, got %#v", pixel)
	}
}

func TestValidateImageDimensionsRejectsOversizedImages(t *testing.T) {
	if err := validateImageDimensions(4097, 4096); err == nil {
		t.Fatal("expected pixel limit error")
	}
	if err := validateImageDimensions(4000, 4000); err != nil {
		t.Fatalf("expected dimensions within limit, got %v", err)
	}
	if err := validateImageDimensions(0, 10); err == nil {
		t.Fatal("expected zero-width image to be rejected")
	}
}

func TestParseJPEGOrientationReadsExifTag(t *testing.T) {
	for _, orientation := range []int{1, 2, 3, 4, 5, 6, 7, 8} {
		data := jpegWithExifOrientation(byte(orientation))
		if got := parseJPEGOrientation(data); got != orientation {
			t.Fatalf("orientation %d: got %d", orientation, got)
		}
	}
}

func TestApplyOrientationSixRotatesClockwise(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 2, 3))
	values := [][]uint8{{1, 2}, {3, 4}, {5, 6}}
	for y := range values {
		for x := range values[y] {
			v := values[y][x]
			source.SetNRGBA(x, y, color.NRGBA{R: v, A: 255})
		}
	}

	got := applyOrientation(source, 6)
	if got.Bounds().Dx() != 3 || got.Bounds().Dy() != 2 {
		t.Fatalf("expected 3x2 output, got %v", got.Bounds())
	}
	want := [][]uint8{{5, 3, 1}, {6, 4, 2}}
	for y := range want {
		for x := range want[y] {
			pixel := color.NRGBAModel.Convert(got.At(x, y)).(color.NRGBA)
			if pixel.R != want[y][x] {
				t.Fatalf("pixel (%d,%d): got %d, want %d", x, y, pixel.R, want[y][x])
			}
		}
	}
}

func TestConvertStickerToWebPProduces512SquareImage(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "source.png")
	outputPath := filepath.Join(dir, "sticker.webp")

	source := image.NewNRGBA(image.Rect(0, 0, 3, 2))
	source.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 255})
	file, err := os.Create(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(file, source); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	if err := convertStickerToWebP(inputPath, outputPath, 80); err != nil {
		t.Fatalf("convertStickerToWebP returned error: %v", err)
	}

	output, err := os.Open(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	config, err := webp.DecodeConfig(output)
	if err != nil {
		t.Fatalf("output is not valid WebP: %v", err)
	}
	if config.Width != 512 || config.Height != 512 {
		t.Fatalf("expected 512x512 WebP, got %dx%d", config.Width, config.Height)
	}
}

func TestConvertWebPToPNGPreservesAlpha(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "source.webp")
	outputPath := filepath.Join(dir, "output.png")

	source := image.NewNRGBA(image.Rect(0, 0, 2, 1))
	source.SetNRGBA(0, 0, color.NRGBA{R: 200, G: 10, B: 20, A: 0})
	source.SetNRGBA(1, 0, color.NRGBA{R: 10, G: 200, B: 30, A: 128})

	file, err := os.Create(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := webp.Encode(file, source, webp.EncodeOptions{Lossless: true}); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	if err := convertWebPToPNG(inputPath, outputPath); err != nil {
		t.Fatalf("convertWebPToPNG returned error: %v", err)
	}

	output, err := os.Open(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()
	decoded, err := png.Decode(output)
	if err != nil {
		t.Fatalf("output is not valid PNG: %v", err)
	}
	first := color.NRGBAModel.Convert(decoded.At(0, 0)).(color.NRGBA)
	second := color.NRGBAModel.Convert(decoded.At(1, 0)).(color.NRGBA)
	if first.A != 0 || second.A != 128 {
		t.Fatalf("alpha was not preserved: first=%d second=%d", first.A, second.A)
	}
}

func TestConvertStickerRejectsInvalidInputWithoutCreatingOutput(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "invalid.jpg")
	outputPath := filepath.Join(dir, "output.webp")
	if err := os.WriteFile(inputPath, []byte("not an image"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := convertStickerToWebP(inputPath, outputPath, 80); err == nil {
		t.Fatal("expected invalid image error")
	}
	if _, err := os.Stat(outputPath); !os.IsNotExist(err) {
		t.Fatalf("output should not exist after failed conversion, stat error=%v", err)
	}
}

func jpegWithExifOrientation(orientation byte) []byte {
	tiff := []byte{
		'I', 'I', 42, 0, 8, 0, 0, 0,
		1, 0,
		0x12, 0x01, 3, 0, 1, 0, 0, 0,
		orientation, 0, 0, 0,
		0, 0, 0, 0,
	}
	payload := append([]byte("Exif\x00\x00"), tiff...)
	segmentLength := len(payload) + 2
	jpeg := []byte{0xff, 0xd8, 0xff, 0xe1, byte(segmentLength >> 8), byte(segmentLength)}
	jpeg = append(jpeg, payload...)
	return append(jpeg, 0xff, 0xd9)
}

func TestDecodeImageReadsWebPInput(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "source.webp")

	source := image.NewNRGBA(image.Rect(0, 0, 5, 3))
	source.SetNRGBA(2, 1, color.NRGBA{R: 30, G: 180, B: 220, A: 255})
	file, err := os.Create(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := webp.Encode(file, source, webp.EncodeOptions{Lossless: true}); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	decoded, err := decodeImage(inputPath)
	if err != nil {
		t.Fatalf("decodeImage rejected a valid WebP input: %v", err)
	}
	if decoded.Bounds().Dx() != 5 || decoded.Bounds().Dy() != 3 {
		t.Fatalf("expected 5x3 source bounds, got %v", decoded.Bounds())
	}
}


func TestConvertGPUStickerRequiresVulkanInsteadOfUsingCPUResize(t *testing.T) {
	dir := t.TempDir()
	inputPath := filepath.Join(dir, "source.png")
	outputPath := filepath.Join(dir, "sticker.webp")
	source := image.NewNRGBA(image.Rect(0, 0, 3, 2))
	source.SetNRGBA(1, 0, color.NRGBA{R: 240, G: 30, B: 20, A: 255})

	file, err := os.Create(inputPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(file, source); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}

	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", filepath.Join(dir, "missing-vulkan-helper"))
	if _, err := convertGPUStickerToWebP(inputPath, outputPath, 80); err == nil ||
		!strings.Contains(err.Error(), "Vulkan GPU resize is required") {
		t.Fatalf("expected hard Vulkan failure instead of CPU fallback, got %v", err)
	}
	if _, err := os.Stat(outputPath); !os.IsNotExist(err) {
		t.Fatalf("output must not exist after Vulkan failure, stat error=%v", err)
	}
}
