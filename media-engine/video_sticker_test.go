package main

import (
	"bytes"
	"errors"
	"image"
	"image/color"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	deepwebp "github.com/deepteams/webp"
	"github.com/deepteams/webp/animation"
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

func TestVideoFrameSamplerSelectsNoMoreThan15FPS(t *testing.T) {
	sampler, err := newVideoFrameSampler(30, 0)
	if err != nil {
		t.Fatal(err)
	}
	for _, sample := range []struct {
		pts      int64
		selected bool
	}{
		{pts: 0, selected: true},
		{pts: 1, selected: false},
		{pts: 2, selected: true},
		{pts: 3, selected: false},
		{pts: 4, selected: true},
	} {
		selected, stop, err := sampler.selectFrame(sample.pts)
		if err != nil {
			t.Fatal(err)
		}
		if stop {
			t.Fatalf("sampler stopped unexpectedly at PTS %d", sample.pts)
		}
		if selected != sample.selected {
			t.Fatalf("PTS %d selected=%v, want %v", sample.pts, selected, sample.selected)
		}
	}
}

func TestVideoFrameSamplerEnforcesDurationAndFrameLimits(t *testing.T) {
	sampler, err := newVideoFrameSampler(30, 0)
	if err != nil {
		t.Fatal(err)
	}
	selectedCount := 0
	for pts := int64(0); pts <= int64(maxVideoStickerFrames*2+2); pts++ {
		selected, stop, err := sampler.selectFrame(pts)
		if err != nil {
			t.Fatal(err)
		}
		if stop {
			break
		}
		if selected {
			selectedCount++
		}
	}
	if selectedCount != maxVideoStickerFrames {
		t.Fatalf("selected %d frames, want the hard limit %d", selectedCount, maxVideoStickerFrames)
	}
	if selectedCount > maxVideoStickerFrames {
		t.Fatalf("selected more than %d frames", maxVideoStickerFrames)
	}
}

func TestVideoFrameSamplerRejectsNonMonotonicPTSAndSkipsDuplicates(t *testing.T) {
	sampler, err := newVideoFrameSampler(30, 0)
	if err != nil {
		t.Fatal(err)
	}
	if selected, _, err := sampler.selectFrame(0); err != nil || !selected {
		t.Fatalf("first frame selected=%v err=%v", selected, err)
	}
	if selected, _, err := sampler.selectFrame(0); err != nil || selected {
		t.Fatalf("duplicate PTS selected=%v err=%v, want skipped", selected, err)
	}
	if _, _, err := sampler.selectFrame(2); err != nil {
		t.Fatal(err)
	}
	if _, _, err := sampler.selectFrame(1); err == nil {
		t.Fatal("expected non-monotonic PTS to be rejected")
	}
}

func TestFlushVideoFrameBatchBuildsAnimatedWebP(t *testing.T) {
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", t.TempDir()+"/missing-vulkan-helper")
	var output bytes.Buffer
	encoder := animation.NewEncoder(&output, stickerSize, stickerSize, &animation.EncodeOptions{
		Quality: 76, LoopCount: 0,
	})
	if encoder == nil {
		t.Fatal("expected animated WebP encoder")
	}

	first := image.NewNRGBA(image.Rect(0, 0, 8, 8))
	second := image.NewNRGBA(image.Rect(0, 0, 8, 8))
	first.SetNRGBA(1, 1, color.NRGBA{R: 255, A: 255})
	second.SetNRGBA(6, 6, color.NRGBA{B: 255, A: 255})
	batch := []videoAnimationFrame{
		{pixels: first, duration: 100 * time.Millisecond},
		{pixels: second, duration: 120 * time.Millisecond},
	}
	stats := videoEncodeStats{}
	if err := flushVideoFrameBatch(encoder, batch, &stats); err != nil {
		_ = encoder.Close()
		t.Fatalf("flushVideoFrameBatch returned error: %v", err)
	}
	if err := encoder.Close(); err != nil {
		t.Fatalf("finalize animated WebP: %v", err)
	}
	if stats.frames != 2 || stats.cpuFrames != 2 || stats.gpuFrames != 0 {
		t.Fatalf("unexpected backend/frame stats: %+v", stats)
	}

	features, err := deepwebp.GetFeatures(bytes.NewReader(output.Bytes()))
	if err != nil {
		t.Fatalf("inspect output WebP: %v", err)
	}
	if !features.HasAnimation {
		t.Fatal("expected animated WebP output")
	}
	if features.FrameCount != 2 {
		t.Fatalf("got %d frames, want 2", features.FrameCount)
	}
	if features.Width != stickerSize || features.Height != stickerSize {
		t.Fatalf("got %dx%d output, want %dx%d", features.Width, features.Height, stickerSize, stickerSize)
	}
}

func TestFinalVideoFramePreservesLowFrameRateTrackDuration(t *testing.T) {
	sampler, err := newVideoFrameSampler(50, 50)
	if err != nil {
		t.Fatal(err)
	}
	if sampler.intervalTicks != 4 {
		t.Fatalf("sampler interval=%d, want 4 ticks", sampler.intervalTicks)
	}
	got, err := sampler.finalFrameDurationTicks(40, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got != 10 {
		t.Fatalf("final frame duration=%d ticks, want full 10-tick source interval", got)
	}
}

func TestFinalVideoFrameUsesFPSIntervalWhenTrackDurationIsUnknown(t *testing.T) {
	sampler, err := newVideoFrameSampler(50, 0)
	if err != nil {
		t.Fatal(err)
	}
	got, err := sampler.finalFrameDurationTicks(40, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got != sampler.intervalTicks {
		t.Fatalf("final frame duration=%d ticks, want sample interval %d", got, sampler.intervalTicks)
	}
}

func TestFinalVideoFrameDurationIsCappedAtStickerLimit(t *testing.T) {
	sampler, err := newVideoFrameSampler(100, 3000)
	if err != nil {
		t.Fatal(err)
	}
	got, err := sampler.finalFrameDurationTicks(1500, 0)
	if err != nil {
		t.Fatal(err)
	}
	if got != 10 {
		t.Fatalf("final frame duration=%d ticks, want 10 ticks to 15.1s limit", got)
	}
}

func TestVideoFrameBatchMemoryLimit(t *testing.T) {
	const limit = int64(maxGPUFrameBatchInputBytes)
	if videoFrameBatchWouldExceedLimit(24<<20, 8<<20) {
		t.Fatal("batch exactly at the memory limit should be accepted")
	}
	if !videoFrameBatchWouldExceedLimit(24<<20, (8<<20)+1) {
		t.Fatal("batch above the memory limit should flush before appending")
	}
	if videoFrameBatchWouldExceedLimit(0, limit+1) {
		t.Fatal("a single oversized frame must be admitted so it can use the CPU fallback")
	}
	if !videoFrameBatchWouldExceedLimit(limit+1, 1) {
		t.Fatal("an already oversized batch must be flushed")
	}
}

func TestConvertVideoToAnimatedWebPRealContainers(t *testing.T) {
	if os.Getenv("RUN_GO_VIDEO_STICKER_INTEGRATION") != "1" {
		t.Skip("set RUN_GO_VIDEO_STICKER_INTEGRATION=1 to generate real MP4/WebM fixtures with FFmpeg")
	}
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg is only needed to generate synthetic test fixtures")
	}

	tests := []struct {
		name      string
		extension string
		args      []string
	}{
		{
			name:      "MP4 H264 with B-frames",
			extension: ".mp4",
			args: []string{
				"-hide_banner", "-loglevel", "error", "-y",
				"-f", "lavfi", "-i", "testsrc2=size=96x64:rate=24",
				"-t", "1.2", "-an", "-c:v", "libx264", "-preset", "ultrafast",
				"-profile:v", "main", "-bf", "3", "-g", "24",
				"-pix_fmt", "yuv420p", "-movflags", "+faststart",
			},
		},
		{
			name:      "WebM VP8",
			extension: ".webm",
			args: []string{
				"-hide_banner", "-loglevel", "error", "-y",
				"-f", "lavfi", "-i", "testsrc2=size=96x64:rate=10",
				"-t", "0.6", "-an", "-c:v", "libvpx", "-deadline", "realtime",
				"-cpu-used", "8", "-b:v", "100k", "-pix_fmt", "yuv420p",
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			dir := t.TempDir()
			input := filepath.Join(dir, "source"+test.extension)
			output := filepath.Join(dir, "sticker.webp")
			args := append(append([]string(nil), test.args...), input)
			cmd := exec.Command(ffmpeg, args...)
			if outputBytes, err := cmd.CombinedOutput(); err != nil {
				t.Fatalf("create synthetic %s fixture: %v: %s", test.name, err, outputBytes)
			}

			existingOutput := []byte("existing output must survive an over-budget encode")
			if err := os.WriteFile(output, existingOutput, 0o600); err != nil {
				t.Fatal(err)
			}
			if _, err := convertVideoToAnimatedWebP(input, output, 76, 1); err == nil {
				t.Fatal("expected a one-byte output budget to be rejected")
			} else if !strings.Contains(err.Error(), "decode_passes=1") ||
				!strings.Contains(err.Error(), "encode_attempts=4") {
				t.Fatalf("size retries should reuse one decode pass and make at most four encodes: %v", err)
			}
			preservedOutput, err := os.ReadFile(output)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(preservedOutput, existingOutput) {
				t.Fatalf("over-budget conversion modified existing output: %q", preservedOutput)
			}

			report, err := convertVideoToAnimatedWebP(input, output, 76, maxAnimatedStickerOutput)
			if err != nil {
				t.Fatalf("convertVideoToAnimatedWebP: %v", err)
			}
			if !strings.Contains(report, "decoder=go-avkit") || !strings.Contains(report, "encoder=Go-WebP") {
				t.Fatalf("unexpected backend report: %s", report)
			}

			file, err := os.Open(output)
			if err != nil {
				t.Fatal(err)
			}
			features, featureErr := deepwebp.GetFeatures(file)
			closeErr := file.Close()
			if featureErr != nil {
				t.Fatalf("inspect output WebP: %v", featureErr)
			}
			if closeErr != nil {
				t.Fatal(closeErr)
			}
			if !features.HasAnimation || features.FrameCount < 2 {
				t.Fatalf("expected a multi-frame animated WebP, got animation=%v frames=%d", features.HasAnimation, features.FrameCount)
			}
			if features.Width != stickerSize || features.Height != stickerSize {
				t.Fatalf("got %dx%d output, want %dx%d", features.Width, features.Height, stickerSize, stickerSize)
			}
			info, err := os.Stat(output)
			if err != nil {
				t.Fatal(err)
			}
			if info.Size() <= 0 || info.Size() > maxAnimatedStickerOutput {
				t.Fatalf("output size %d outside [1,%d]", info.Size(), maxAnimatedStickerOutput)
			}
		})
	}
}

func TestVideoFrameToNRGBAAcceptsPadded420Strides(t *testing.T) {
	frame := &decode.Frame{
		Y: []byte{
			16, 32, 48, 0,
			64, 80, 96, 0,
			112, 128, 144,
		},
		Cb: []byte{96, 160, 0, 112, 176},
		Cr: []byte{160, 96, 0, 176, 112},
		YStride: 4, CStride: 3,
		Width: 3, Height: 3,
		Chroma: decode.Chroma420, BitDepth: 8, BitDepthC: 8,
	}
	got, err := videoFrameToNRGBA(frame)
	if err != nil {
		t.Fatalf("padded video planes should be accepted: %v", err)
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
		t.Fatal("padded video frame did not preserve its expected RGBA pixels")
	}
}

func TestFinalVideoFrameUsesLastObservedIntervalWhenTrackDurationIsUnknown(t *testing.T) {
	sampler, err := newVideoFrameSampler(50, 0)
	if err != nil {
		t.Fatal(err)
	}
	if sampler.intervalTicks != 4 {
		t.Fatalf("sampler interval=%d, want 4 ticks", sampler.intervalTicks)
	}
	got, err := sampler.finalFrameDurationTicks(40, 10)
	if err != nil {
		t.Fatal(err)
	}
	if got != 10 {
		t.Fatalf("final frame duration=%d ticks, want last observed 10-tick interval", got)
	}
}

func TestVideoWebPByteLimitWriterStopsBeforeExceedingBudget(t *testing.T) {
	var output bytes.Buffer
	writer := &videoWebPByteLimitWriter{
		dst:      &output,
		maxBytes: 4,
	}
	if n, err := writer.Write([]byte("1234")); err != nil || n != 4 {
		t.Fatalf("exact-limit write got n=%d err=%v, want n=4 err=nil", n, err)
	}
	if n, err := writer.Write([]byte("5")); n != 0 || !errors.Is(err, errVideoWebPOutputLimit) {
		t.Fatalf("over-limit write got n=%d err=%v, want output limit error", n, err)
	}
	if output.String() != "1234" {
		t.Fatalf("writer emitted unexpected bytes %q", output.String())
	}
}

func TestResizeVideoFrameBatchRequiresVulkanWhenRequested(t *testing.T) {
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", filepath.Join(t.TempDir(), "missing-vulkan-helper"))
	frames := []*image.NRGBA{
		image.NewNRGBA(image.Rect(0, 0, 8, 8)),
		image.NewNRGBA(image.Rect(0, 0, 8, 8)),
	}

	resized, usedGPU, err := resizeVideoFrameBatch(frames, true)
	if err == nil || !strings.Contains(err.Error(), "Vulkan GPU resize is required") {
		t.Fatalf("expected strict Vulkan resize failure, got %v", err)
	}
	if usedGPU || resized != nil {
		t.Fatalf("strict Vulkan failure must not return CPU-resized frames: gpu=%v frames=%d", usedGPU, len(resized))
	}
}
