package main

import (
	"image"
	"reflect"
	"testing"
	"time"

	"github.com/go-avkit/decode"
)

func TestVideoFrameToNRGBAAcceptsEightBit420(t *testing.T) {
	frame := &decode.Frame{
		Y:        []byte{16, 32, 48, 64, 80, 96, 112, 128, 144},
		Cb:       []byte{96, 160, 112, 176},
		Cr:       []byte{160, 96, 176, 112},
		YStride:  3,
		CStride:  2,
		Width:    3,
		Height:   3,
		Chroma:   decode.Chroma420,
		BitDepth: 8,
		BitDepthC: 8,
	}

	got, err := videoFrameToNRGBA(frame)
	if err != nil {
		t.Fatalf("videoFrameToNRGBA returned error: %v", err)
	}
	source := &image.YCbCr{
		Y: frame.Y, Cb: frame.Cb, Cr: frame.Cr,
		YStride: frame.YStride, CStride: frame.CStride,
		SubsampleRatio: image.YCbCrSubsampleRatio420,
		Rect: image.Rect(0, 0, frame.Width, frame.Height),
	}
	want, err := contiguousNRGBA(source)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("decoded YUV frame did not preserve the expected RGBA pixels")
	}
}

func TestVideoFrameToNRGBARejectsUnsupportedFrames(t *testing.T) {
	base := &decode.Frame{
		Y: []byte{16, 32, 48, 64}, Cb: []byte{128}, Cr: []byte{128},
		YStride: 2, CStride: 1, Width: 2, Height: 2,
		Chroma: decode.Chroma420, BitDepth: 8, BitDepthC: 8,
	}

	tests := []struct {
		name string
		edit func(*decode.Frame)
	}{
		{name: "nil", edit: func(frame *decode.Frame) {}},
		{name: "corrupt", edit: func(frame *decode.Frame) { frame.Corrupt = true }},
		{name: "non-420", edit: func(frame *decode.Frame) { frame.Chroma = decode.Chroma422 }},
		{name: "ten-bit", edit: func(frame *decode.Frame) { frame.BitDepth = 10 }},
		{name: "chroma-ten-bit", edit: func(frame *decode.Frame) { frame.BitDepthC = 10 }},
		{name: "short-luma", edit: func(frame *decode.Frame) { frame.Y = frame.Y[:2] }},
		{name: "short-chroma", edit: func(frame *decode.Frame) { frame.Cb = nil }},
		{name: "bad-stride", edit: func(frame *decode.Frame) { frame.YStride = 1 }},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			var frame *decode.Frame
			if test.name != "nil" {
				clone := *base
				clone.Y = append([]byte(nil), base.Y...)
				clone.Cb = append([]byte(nil), base.Cb...)
				clone.Cr = append([]byte(nil), base.Cr...)
				test.edit(&clone)
				frame = &clone
			}
			if _, err := videoFrameToNRGBA(frame); err == nil {
				t.Fatal("expected unsupported or invalid frame to be rejected")
			}
		})
	}
}

func TestVideoTicksToDurationUsesTrackTimescale(t *testing.T) {
	got, err := videoTicksToDuration(1510, 100)
	if err != nil {
		t.Fatalf("videoTicksToDuration returned error: %v", err)
	}
	if got != 15*time.Second+100*time.Millisecond {
		t.Fatalf("got %s, want 15.1s", got)
	}
}

func TestVideoTicksToDurationRejectsInvalidValues(t *testing.T) {
	for _, test := range []struct {
		ticks int64
		scale uint32
	}{
		{ticks: 1, scale: 0},
		{ticks: -1, scale: 1000},
	} {
		if _, err := videoTicksToDuration(test.ticks, test.scale); err == nil {
			t.Fatalf("expected invalid ticks=%d timescale=%d to fail", test.ticks, test.scale)
		}
	}
}

func TestVideoFrameIntervalTicksTargetsAtMost15FPS(t *testing.T) {
	got, err := videoFrameIntervalTicks(30)
	if err != nil {
		t.Fatal(err)
	}
	if got != 2 {
		t.Fatalf("got %d ticks, want 2", got)
	}
	got, err = videoFrameIntervalTicks(10)
	if err != nil {
		t.Fatal(err)
	}
	if got != 1 {
		t.Fatalf("low timescale interval got %d, want at least 1 tick", got)
	}
	if _, err := videoFrameIntervalTicks(0); err == nil {
		t.Fatal("expected a zero timescale to be rejected")
	}
}
