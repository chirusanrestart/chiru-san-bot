package main

import (
	"errors"
	"fmt"
	"image"
	"io"
	"log"
	"math"
	"os"
	"strings"
	"time"

	"github.com/deepteams/webp/animation"
	"github.com/go-avkit/decode"
)

const (
	maxVideoStickerDuration = 15100 * time.Millisecond
	maxVideoStickerFPS      = 15
	maxVideoStickerFrames   = 227
	defaultVideoQuality     = 76
)

var errVideoWebPOutputLimit = errors.New("animated WebP output exceeds byte limit")

type videoWebPByteLimitWriter struct {
	dst       io.Writer
	maxBytes  int64
	written   int64
}

func (w *videoWebPByteLimitWriter) Write(data []byte) (int, error) {
	if w == nil || w.dst == nil || w.maxBytes < 0 || w.written < 0 || w.written > w.maxBytes {
		return 0, errors.New("invalid animated WebP byte limit writer")
	}
	if int64(len(data)) > w.maxBytes-w.written {
		return 0, errVideoWebPOutputLimit
	}
	n, err := w.dst.Write(data)
	w.written += int64(n)
	if err == nil && n != len(data) {
		return n, io.ErrShortWrite
	}
	return n, err
}

type videoFrameSampler struct {
	initialized     bool
	firstPTS        int64
	lastPTS         int64
	nextPTS         int64
	intervalTicks      int64
	maxDurationTick    int64
	trackDurationTicks int64
	selectedFrames     int
}

func newVideoFrameSampler(timescale uint32, trackDuration uint64) (*videoFrameSampler, error) {
	interval, err := videoFrameIntervalTicks(timescale)
	if err != nil {
		return nil, err
	}
	maxDurationTicks, err := videoDurationToTicks(maxVideoStickerDuration, timescale)
	if err != nil {
		return nil, err
	}
	trackDurationTicks := int64(0)
	if trackDuration > 0 {
		if trackDuration < uint64(maxDurationTicks) {
			maxDurationTicks = int64(trackDuration)
			trackDurationTicks = int64(trackDuration)
		} else {
			trackDurationTicks = maxDurationTicks
		}
	}
	if maxDurationTicks <= 0 {
		return nil, errors.New("video track has no usable duration")
	}
	return &videoFrameSampler{
		intervalTicks:      interval,
		maxDurationTick:    maxDurationTicks,
		trackDurationTicks: trackDurationTicks,
	}, nil
}

func (s *videoFrameSampler) finalFrameDurationTicks(relativePTS, lastObservedIntervalTicks int64) (int64, error) {
	if s == nil {
		return 0, errors.New("video frame sampler is nil")
	}
	remainingTicks := s.maxDurationTick - relativePTS
	if remainingTicks <= 0 {
		return 0, errors.New("video ended without a usable final frame duration")
	}

	durationTicks := s.intervalTicks
	if lastObservedIntervalTicks > 0 {
		durationTicks = lastObservedIntervalTicks
	}
	if s.trackDurationTicks > relativePTS {
		durationTicks = s.trackDurationTicks - relativePTS
	}
	if durationTicks > remainingTicks {
		durationTicks = remainingTicks
	}
	if durationTicks <= 0 {
		return 0, errors.New("video final frame duration is invalid")
	}
	return durationTicks, nil
}

func (s *videoFrameSampler) selectFrame(pts int64) (selected, stop bool, err error) {
	if s == nil {
		return false, false, errors.New("video frame sampler is nil")
	}
	if !s.initialized {
		s.initialized = true
		s.firstPTS = pts
		s.lastPTS = pts
		s.nextPTS = pts
	} else {
		if pts < s.lastPTS {
			return false, false, fmt.Errorf("video presentation timestamps are not monotonic: %d follows %d", pts, s.lastPTS)
		}
		if pts == s.lastPTS {
			return false, false, nil
		}
		s.lastPTS = pts
	}

	if s.selectedFrames >= maxVideoStickerFrames {
		return false, true, nil
	}
	if s.firstPTS < 0 && pts > math.MaxInt64+s.firstPTS {
		return false, false, errors.New("video presentation timestamp range overflows")
	}
	relativePTS := pts - s.firstPTS
	if relativePTS < 0 {
		return false, false, errors.New("video presentation timestamp precedes the first frame")
	}
	if relativePTS >= s.maxDurationTick {
		return false, true, nil
	}
	if pts < s.nextPTS {
		return false, false, nil
	}
	if pts > math.MaxInt64-s.intervalTicks {
		return false, false, errors.New("video presentation timestamp cannot be advanced safely")
	}

	s.selectedFrames++
	s.nextPTS = pts + s.intervalTicks
	return true, false, nil
}

func planeContainsFrameData(plane []byte, stride, rows, rowWidth int) bool {
	if stride < rowWidth || rows <= 0 || rowWidth <= 0 {
		return false
	}
	maxInt := int(^uint(0) >> 1)
	if rows-1 > (maxInt-rowWidth)/stride {
		return false
	}
	requiredBytes := (rows-1)*stride + rowWidth
	return len(plane) >= requiredBytes
}

func videoFrameToNRGBA(frame *decode.Frame) (*image.NRGBA, error) {
	if frame == nil {
		return nil, errors.New("decoded video frame is nil")
	}
	if frame.Corrupt {
		return nil, errors.New("decoded video frame is corrupt")
	}
	if frame.Chroma != decode.Chroma420 {
		return nil, fmt.Errorf("unsupported video chroma format %d: only 4:2:0 is supported", frame.Chroma)
	}
	if frame.BitDepth != 8 || frame.BitDepthC != 8 {
		return nil, fmt.Errorf("unsupported video bit depth Y=%d C=%d: only 8-bit is supported", frame.BitDepth, frame.BitDepthC)
	}
	if err := validateImageDimensions(frame.Width, frame.Height); err != nil {
		return nil, err
	}

	chromaWidth, chromaHeight := frame.ChromaSize()
	if !planeContainsFrameData(frame.Y, frame.YStride, frame.Height, frame.Width) ||
		!planeContainsFrameData(frame.Cb, frame.CStride, chromaHeight, chromaWidth) ||
		!planeContainsFrameData(frame.Cr, frame.CStride, chromaHeight, chromaWidth) {
		return nil, errors.New("decoded video frame has an invalid stride or truncated YUV plane")
	}

	source := &image.YCbCr{
		Y:              frame.Y,
		Cb:             frame.Cb,
		Cr:             frame.Cr,
		YStride:        frame.YStride,
		CStride:        frame.CStride,
		SubsampleRatio: image.YCbCrSubsampleRatio420,
		Rect:           image.Rect(0, 0, frame.Width, frame.Height),
	}
	return contiguousNRGBA(source)
}

func videoTicksToDuration(ticks int64, timescale uint32) (time.Duration, error) {
	if ticks < 0 {
		return 0, errors.New("video timestamp delta cannot be negative")
	}
	if timescale == 0 {
		return 0, errors.New("video track timescale is zero")
	}

	scale := int64(timescale)
	seconds := ticks / scale
	remainder := ticks % scale
	if seconds > math.MaxInt64/int64(time.Second) {
		return 0, errors.New("video timestamp duration overflows time.Duration")
	}
	baseNanoseconds := seconds * int64(time.Second)
	fractionalNanoseconds := (remainder * int64(time.Second)) / scale
	if baseNanoseconds > math.MaxInt64-fractionalNanoseconds {
		return 0, errors.New("video timestamp duration overflows time.Duration")
	}
	return time.Duration(baseNanoseconds + fractionalNanoseconds), nil
}

func videoDurationToTicks(duration time.Duration, timescale uint32) (int64, error) {
	if duration < 0 {
		return 0, errors.New("video duration cannot be negative")
	}
	if timescale == 0 {
		return 0, errors.New("video track timescale is zero")
	}
	scale := int64(timescale)
	seconds := int64(duration / time.Second)
	remainder := int64(duration % time.Second)
	if seconds > math.MaxInt64/scale {
		return 0, errors.New("video duration exceeds track timestamp range")
	}
	whole := seconds * scale
	fraction := (remainder * scale) / int64(time.Second)
	if whole > math.MaxInt64-fraction {
		return 0, errors.New("video duration exceeds track timestamp range")
	}
	return whole + fraction, nil
}

func videoFrameIntervalTicks(timescale uint32) (int64, error) {
	if timescale == 0 {
		return 0, errors.New("video track timescale is zero")
	}
	interval := (int64(timescale) + maxVideoStickerFPS - 1) / maxVideoStickerFPS
	if interval < 1 {
		interval = 1
	}
	return interval, nil
}

type videoAnimationFrame struct {
	pixels   *image.NRGBA
	duration time.Duration
}

type videoEncodeStats struct {
	frames        int
	decodedFrames int
	gpuFrames     int
	cpuFrames     int
	decoder       string
}

type videoStickerOptions struct {
	requireVulkanResize bool
	decoderSelection    string
}

func resizeVideoFrameBatch(frames []*image.NRGBA, requireVulkan bool) ([]*image.NRGBA, bool, error) {
	if len(frames) == 0 {
		return nil, false, errors.New("video frame batch is empty")
	}

	width, height, validationErr := validateRGBAFrameBatch(frames)
	if validationErr == nil {
		contentWidth, contentHeight, offsetX, offsetY, geometryErr := gpuFitGeometry(width, height, stickerSize)
		if geometryErr == nil {
			resized, device, gpuErr := resizeRGBAFramesWithVulkan(
				frames, contentWidth, contentHeight, offsetX, offsetY,
			)
			if gpuErr == nil {
				log.Printf("chiru-media-engine: video resize backend=Vulkan-GPU device=%q frames=%d", device, len(frames))
				return resized, true, nil
			}
			if requireVulkan {
				return nil, false, fmt.Errorf("Vulkan GPU resize is required for every video frame: %w", gpuErr)
			}
			validationErr = fmt.Errorf("Vulkan helper failed: %w", gpuErr)
		} else {
			validationErr = fmt.Errorf("Vulkan geometry unavailable: %w", geometryErr)
		}
	} else {
		validationErr = fmt.Errorf("invalid Vulkan frame batch: %w", validationErr)
	}

	if requireVulkan {
		return nil, false, fmt.Errorf("Vulkan GPU resize is required: %w", validationErr)
	}

	log.Printf("chiru-media-engine: video resize backend=CPU fallback=true frames=%d reason=%s", len(frames), validationErr)
	resized := make([]*image.NRGBA, len(frames))
	for index, frame := range frames {
		fitted, err := fitToSquare(frame, stickerSize)
		if err != nil {
			return nil, false, fmt.Errorf("CPU resize video frame %d: %w", index+1, err)
		}
		resized[index] = fitted
	}
	return resized, false, nil
}

func videoFrameBatchWouldExceedLimit(currentBytes, nextFrameBytes int64) bool {
	if currentBytes < 0 || nextFrameBytes < 0 || currentBytes > maxGPUFrameBatchInputBytes {
		return true
	}
	return currentBytes > 0 && nextFrameBytes > maxGPUFrameBatchInputBytes-currentBytes
}

func flushVideoFrameBatch(encoder *animation.AnimEncoder, batch []videoAnimationFrame, stats *videoEncodeStats) error {
	if len(batch) == 0 {
		return nil
	}
	pixels := make([]*image.NRGBA, len(batch))
	for index, frame := range batch {
		if frame.pixels == nil {
			return fmt.Errorf("video frame %d has no pixels", index+1)
		}
		if frame.duration <= 0 {
			return fmt.Errorf("video frame %d has an invalid duration", index+1)
		}
		pixels[index] = frame.pixels
	}

	resized, usedGPU, resizeErr := resizeVideoFrameBatch(pixels, false)
	if resizeErr != nil {
		return resizeErr
	}
	if len(resized) != len(batch) {
		return errors.New("video frame resize returned an unexpected frame count")
	}
	for index, frame := range resized {
		if err := encoder.AddFrame(frame, batch[index].duration); err != nil {
			return fmt.Errorf("append animated WebP frame %d: %w", stats.frames+1, err)
		}
		stats.frames++
		if usedGPU {
			stats.gpuFrames++
		} else {
			stats.cpuFrames++
		}
	}
	return nil
}

func flushVideoFrameCacheBatch(cache *videoFrameCache, batch []videoAnimationFrame, stats *videoEncodeStats, requireVulkan bool) error {
	if cache == nil || stats == nil {
		return errors.New("video frame cache or encode stats is nil")
	}
	if len(batch) == 0 {
		return nil
	}
	pixels := make([]*image.NRGBA, len(batch))
	for index, frame := range batch {
		if frame.pixels == nil {
			return fmt.Errorf("video frame %d has no pixels", index+1)
		}
		if frame.duration <= 0 {
			return fmt.Errorf("video frame %d has an invalid duration", index+1)
		}
		pixels[index] = frame.pixels
	}

	resized, usedGPU, err := resizeVideoFrameBatch(pixels, requireVulkan)
	if err != nil {
		return err
	}
	if len(resized) != len(batch) {
		return errors.New("video frame resize returned an unexpected frame count")
	}
	for index, frame := range resized {
		if err := cache.Append(frame, batch[index].duration); err != nil {
			return fmt.Errorf("cache resized video frame %d: %w", index+1, err)
		}
		stats.frames++
		if usedGPU {
			stats.gpuFrames++
		} else {
			stats.cpuFrames++
		}
	}
	return nil
}

func streamVideoFrames(decoder videoFrameDecoder, cache *videoFrameCache, requireVulkan bool) (videoEncodeStats, error) {
	stats := videoEncodeStats{}
	if decoder == nil || cache == nil {
		return stats, errors.New("video frame decoder or cache is nil")
	}
	timescale := decoder.Timescale()
	if timescale == 0 {
		return stats, errors.New("video decoder track timescale is zero")
	}
	stats.decoder = decoder.Name()

	sampler, err := newVideoFrameSampler(timescale, decoder.Duration())
	if err != nil {
		return stats, err
	}
	batch := make([]videoAnimationFrame, 0, maxGPUFrameBatchFrames)
	var batchBytes int64
	var pendingPixels *image.NRGBA
	var pendingPTS int64
	var lastObservedIntervalTicks int64

	flush := func() error {
		if err := flushVideoFrameCacheBatch(cache, batch, &stats, requireVulkan); err != nil {
			return err
		}
		for index := range batch {
			batch[index] = videoAnimationFrame{}
		}
		batch = batch[:0]
		batchBytes = 0
		return nil
	}

	for {
		decoded, decodeErr := decoder.Next()
		if errors.Is(decodeErr, io.EOF) {
			break
		}
		if decodeErr != nil {
			return stats, fmt.Errorf("decode video frame with %s: %w", decoder.Name(), decodeErr)
		}
		if decoded == nil {
			return stats, fmt.Errorf("%s decoder returned a nil frame", decoder.Name())
		}
		stats.decodedFrames++
		selected, stop, selectErr := sampler.selectFrame(decoded.PTS)
		if selectErr != nil {
			return stats, selectErr
		}
		if stop {
			break
		}
		if !selected {
			continue
		}
		if pendingPixels != nil {
			pendingBytes := int64(len(pendingPixels.Pix))
			if videoFrameBatchWouldExceedLimit(batchBytes, pendingBytes) {
				if err := flush(); err != nil {
					return stats, err
				}
			}
			deltaTicks := decoded.PTS - pendingPTS
			duration, durationErr := videoTicksToDuration(deltaTicks, timescale)
			if durationErr != nil {
				return stats, durationErr
			}
			if duration <= 0 {
				return stats, errors.New("video decoder produced a zero-length frame interval")
			}
			lastObservedIntervalTicks = deltaTicks
			batch = append(batch, videoAnimationFrame{pixels: pendingPixels, duration: duration})
			batchBytes += pendingBytes
			if len(batch) >= maxGPUFrameBatchFrames || batchBytes >= maxGPUFrameBatchInputBytes {
				if err := flush(); err != nil {
					return stats, err
				}
			}
		}
		pixels, frameErr := videoFrameToNRGBA(decoded)
		if frameErr != nil {
			return stats, frameErr
		}
		pendingPixels = pixels
		pendingPTS = decoded.PTS
	}

	if pendingPixels != nil {
		relativePTS := pendingPTS - sampler.firstPTS
		remainingTicks, remainingErr := sampler.finalFrameDurationTicks(relativePTS, lastObservedIntervalTicks)
		if remainingErr != nil {
			return stats, remainingErr
		}
		duration, durationErr := videoTicksToDuration(remainingTicks, timescale)
		if durationErr != nil {
			return stats, durationErr
		}
		if duration <= 0 {
			return stats, errors.New("video final frame duration is too short")
		}
		batch = append(batch, videoAnimationFrame{pixels: pendingPixels, duration: duration})
	}
	if err := flush(); err != nil {
		return stats, err
	}
	if stats.frames == 0 {
		return stats, errors.New("video contains no usable frames")
	}
	return stats, nil
}

func decodeVideoToFrameCache(inputPath string, cache *videoFrameCache, options videoStickerOptions) (videoEncodeStats, error) {
	selection := strings.ToLower(strings.TrimSpace(options.decoderSelection))
	if selection == "" {
		selection = strings.ToLower(strings.TrimSpace(os.Getenv("CHIRU_VIDEO_STICKER_DECODER")))
	}
	if selection == "" {
		selection = "auto"
	}

	decoder, err := openVideoFrameDecoder(inputPath, selection)
	if err != nil {
		return videoEncodeStats{}, err
	}
	log.Printf("chiru-media-engine: video decoder selected=%s requested=%s", decoder.Name(), selection)
	streamStats, streamErr := streamVideoFrames(decoder, cache, options.requireVulkanResize)
	closeErr := decoder.Close()

	if shouldFallbackToGo(selection, streamStats, streamErr) {
		log.Printf("chiru-media-engine: Android MediaCodec failed before producing a frame: %v; retrying decode with Go", streamErr)
		software, fallbackOpenErr := openGoVideoFrameDecoder(inputPath)
		if fallbackOpenErr != nil {
			return streamStats, fmt.Errorf(
				"MediaCodec failed before emitting a frame (%v); Go fallback failed: %w",
				streamErr, fallbackOpenErr,
			)
		}
		fallbackStats, fallbackStreamErr := streamVideoFrames(software, cache, options.requireVulkanResize)
		fallbackCloseErr := software.Close()
		if fallbackStreamErr != nil {
			return fallbackStats, fmt.Errorf(
				"MediaCodec failed before emitting a frame (%v); Go fallback failed: %w",
				streamErr, fallbackStreamErr,
			)
		}
		if fallbackCloseErr != nil {
			return fallbackStats, fmt.Errorf("close Go video decoder after MediaCodec fallback: %w", fallbackCloseErr)
		}
		return fallbackStats, nil
	}

	if streamErr != nil {
		return streamStats, streamErr
	}
	if closeErr != nil {
		return streamStats, fmt.Errorf("close %s video decoder: %w", decoder.Name(), closeErr)
	}
	return streamStats, nil
}

func encodeVideoFrameCacheAtQuality(cache *videoFrameCache, outputPath string, quality, maxOutputBytes int, stats videoEncodeStats) (string, error) {
	if cache == nil {
		return "", errors.New("video frame cache is nil")
	}
	if len(requestedOptions) > 1 {
		return "", errors.New("at most one video sticker options value may be supplied")
	}
	var options videoStickerOptions
	if len(requestedOptions) == 1 {
		options = requestedOptions[0]
	}
	if quality < 1 || quality > 100 {
		return "", fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}
	if maxOutputBytes < 1 || maxOutputBytes > maxAnimatedStickerOutput {
		return "", fmt.Errorf("output byte limit must be from 1 to %d, got %d", maxAnimatedStickerOutput, maxOutputBytes)
	}
	if outputPath == "" {
		return "", errors.New("output path is empty")
	}

	err := writeAtomically(outputPath, func(dst io.Writer) error {
		limitedOutput := &videoWebPByteLimitWriter{
			dst:      dst,
			maxBytes: int64(maxOutputBytes),
		}
		encoder := animation.NewEncoder(limitedOutput, stickerSize, stickerSize, &animation.EncodeOptions{
			Quality:   quality,
			LoopCount: 0,
		})
		if encoder == nil {
			return errors.New("create animated WebP encoder: invalid canvas dimensions")
		}
		replayErr := cache.Replay(func(frame *image.NRGBA, duration time.Duration) error {
			if err := encoder.AddFrame(frame, duration); err != nil {
				return fmt.Errorf("append animated WebP frame: %w", err)
			}
			return nil
		})
		closeErr := encoder.Close()
		if replayErr != nil {
			return replayErr
		}
		if closeErr != nil {
			return fmt.Errorf("finalize animated WebP: %w", closeErr)
		}
		return nil
	})
	if err != nil {
		return "", err
	}

	outputInfo, err := os.Stat(outputPath)
	if err != nil {
		return "", fmt.Errorf("stat animated WebP output: %w", err)
	}
	if outputInfo.Size() <= 0 || outputInfo.Size() > int64(maxOutputBytes) {
		_ = os.Remove(outputPath)
		return "", fmt.Errorf("%w: output is %d bytes; limit is %d", errVideoWebPOutputLimit, outputInfo.Size(), maxOutputBytes)
	}

	backend := "CPU"
	if stats.gpuFrames > 0 && stats.cpuFrames == 0 {
		backend = "Vulkan-GPU"
	} else if stats.gpuFrames > 0 && stats.cpuFrames > 0 {
		backend = "hybrid"
	}
	return fmt.Sprintf(
		"backend=%s; decoder=%s; encoder=Go-WebP; frames=%d; gpu_frames=%d; cpu_frames=%d; quality=%d",
		backend, stats.decoder, stats.frames, stats.gpuFrames, stats.cpuFrames, quality,
	), nil
}

func convertVideoToAnimatedWebP(inputPath, outputPath string, quality, maxOutputBytes int, requestedOptions ...videoStickerOptions) (string, error) {
	if quality < 1 || quality > 100 {
		return "", fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}
	if maxOutputBytes < 1 || maxOutputBytes > maxAnimatedStickerOutput {
		return "", fmt.Errorf("output byte limit must be from 1 to %d, got %d", maxAnimatedStickerOutput, maxOutputBytes)
	}
	if outputPath == "" {
		return "", errors.New("output path is empty")
	}

	cache, err := newVideoFrameCache(os.TempDir(), maxVideoStickerFrames)
	if err != nil {
		return "", err
	}
	defer func() { _ = cache.Close() }()

	stats, err := decodeVideoToFrameCache(inputPath, cache, options)
	if err != nil {
		return "", err
	}
	qualities := videoAdaptiveWebPQualities(quality)
	log.Printf(
		"chiru-media-engine: video pipeline decoder=%s decoded_frames=%d output_frames=%d resize_vulkan_frames=%d resize_cpu_frames=%d encoder=Go-WebP quality_ladder=%v output_limit=%d",
		stats.decoder, stats.decodedFrames, stats.frames, stats.gpuFrames, stats.cpuFrames, qualities, maxOutputBytes,
	)

	var lastErr error
	encodeAttempts := 0
	for _, attemptQuality := range qualities {
		encodeAttempts++
		log.Printf("chiru-media-engine: Go-WebP encode attempt=%d/%d quality=%d output_limit=%d", encodeAttempts, len(qualities), attemptQuality, maxOutputBytes)
		report, encodeErr := encodeVideoFrameCacheAtQuality(
			cache, outputPath, attemptQuality, maxOutputBytes, stats,
		)
		if encodeErr == nil {
			log.Printf("chiru-media-engine: Go-WebP encode succeeded: %s", report)
			report += fmt.Sprintf("; decode_passes=1; encode_attempts=%d", encodeAttempts)
			if attemptQuality != quality {
				report += fmt.Sprintf("; adaptive_quality=%d", attemptQuality)
			}
			return report, nil
		}
		lastErr = encodeErr
		log.Printf("chiru-media-engine: Go-WebP encode attempt failed: quality=%d error=%v", attemptQuality, encodeErr)
		if !errors.Is(encodeErr, errVideoWebPOutputLimit) {
			return "", fmt.Errorf("video WebP encode failed after decode_passes=1 encode_attempts=%d: %w", encodeAttempts, encodeErr)
		}
	}
	log.Printf("chiru-media-engine: video sticker failed: output exceeds %d-byte budget after %d Go-WebP attempts; last_error=%v", maxOutputBytes, encodeAttempts, lastErr)
	return "", fmt.Errorf(
		"video still exceeds %d bytes after adaptive quality attempts (decode_passes=1 encode_attempts=%d): %w",
		maxOutputBytes, encodeAttempts, lastErr,
	)
}
