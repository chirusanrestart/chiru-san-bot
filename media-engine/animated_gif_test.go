package main

import (
	"bytes"
	"image"
	"image/color"
	"image/gif"
	"os"
	"path/filepath"
	"testing"

	deepwebp "github.com/deepteams/webp"
)

func TestConvertGIFToAnimatedWebP(t *testing.T) {
	palette := color.Palette{
		color.NRGBA{R: 255, A: 255},
		color.NRGBA{B: 255, A: 255},
		color.NRGBA{},
	}
	first := image.NewPaletted(image.Rect(0, 0, 8, 8), palette)
	second := image.NewPaletted(image.Rect(0, 0, 8, 8), palette)
	for y := 0; y < 8; y++ {
		for x := 0; x < 8; x++ {
			first.SetColorIndex(x, y, 0)
			second.SetColorIndex(x, y, 1)
		}
	}

	var source bytes.Buffer
	err := gif.EncodeAll(&source, &gif.GIF{
		Image:    []*image.Paletted{first, second},
		Delay:    []int{5, 7},
		LoopCount: 0,
		Config: image.Config{
			ColorModel: palette,
			Width:      8,
			Height:     8,
		},
	})
	if err != nil {
		t.Fatalf("encode source GIF: %v", err)
	}

	dir := t.TempDir()
	inputPath := filepath.Join(dir, "source.gif")
	outputPath := filepath.Join(dir, "animated.webp")
	if err := os.WriteFile(inputPath, source.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := convertGIFToAnimatedWebP(inputPath, outputPath, 76); err != nil {
		t.Fatalf("convertGIFToAnimatedWebP returned error: %v", err)
	}

	output, err := os.Open(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	defer output.Close()

	features, err := deepwebp.GetFeatures(output)
	if err != nil {
		t.Fatalf("output is not valid WebP: %v", err)
	}
	if !features.HasAnimation {
		t.Fatal("expected animated WebP output")
	}
	if features.FrameCount != 2 {
		t.Fatalf("expected 2 frames, got %d", features.FrameCount)
	}
	if features.Width != stickerSize || features.Height != stickerSize {
		t.Fatalf("expected %dx%d output, got %dx%d", stickerSize, stickerSize, features.Width, features.Height)
	}
}

func TestCloneNRGBAIsIndependent(t *testing.T) {
	source := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	source.SetNRGBA(0, 0, color.NRGBA{R: 10, A: 255})

	clone := cloneNRGBA(source)
	clone.SetNRGBA(0, 0, color.NRGBA{R: 20, A: 255})

	if got := source.NRGBAAt(0, 0).R; got != 10 {
		t.Fatalf("source changed after modifying clone: got %d", got)
	}
}
