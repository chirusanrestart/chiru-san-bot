package main

import (
	"errors"
	"fmt"
	"image"
	"io"
	"os"
	"time"
)

const videoFrameCacheFrameBytes int64 = stickerSize * stickerSize * 4

// videoFrameCache spools packed 512x512 NRGBA frames to disk. Durations remain
// in a small bounded slice; the frame payload itself is never retained in RAM.
type videoFrameCache struct {
	file        *os.File
	path        string
	maxFrames   int
	maxBytes    int64
	frameCount  int
	bytesWritten int64
	durations   []time.Duration
	closed      bool
}

func newVideoFrameCache(tempDir string, maxFrames int) (*videoFrameCache, error) {
	if maxFrames <= 0 {
		return nil, fmt.Errorf("video frame cache maximum must be positive, got %d", maxFrames)
	}
	maxInt64 := int64(^uint64(0) >> 1)
	if int64(maxFrames) > maxInt64/videoFrameCacheFrameBytes {
		return nil, errors.New("video frame cache byte limit overflows")
	}
	if tempDir == "" {
		tempDir = os.TempDir()
	}

	file, err := os.CreateTemp(tempDir, "chiru-video-frames-*.cache")
	if err != nil {
		return nil, fmt.Errorf("create video frame cache: %w", err)
	}
	return &videoFrameCache{
		file:      file,
		path:      file.Name(),
		maxFrames: maxFrames,
		maxBytes:  int64(maxFrames) * videoFrameCacheFrameBytes,
	}, nil
}

func (cache *videoFrameCache) Append(frame *image.NRGBA, duration time.Duration) error {
	if cache == nil || cache.file == nil || cache.closed {
		return errors.New("video frame cache is closed")
	}
	if frame == nil {
		return errors.New("video frame cache cannot append a nil frame")
	}
	if duration <= 0 {
		return errors.New("video frame cache duration must be positive")
	}
	if frame.Rect != image.Rect(0, 0, stickerSize, stickerSize) ||
		frame.Stride != stickerSize*4 || int64(len(frame.Pix)) != videoFrameCacheFrameBytes {
		return fmt.Errorf("video frame cache requires packed %dx%d NRGBA frames", stickerSize, stickerSize)
	}
	if cache.frameCount >= cache.maxFrames {
		return fmt.Errorf("video frame cache frame limit reached (%d)", cache.maxFrames)
	}
	if cache.bytesWritten > cache.maxBytes-videoFrameCacheFrameBytes {
		return errors.New("video frame cache byte limit reached")
	}

	n, err := cache.file.Write(frame.Pix)
	if err != nil {
		return fmt.Errorf("write video frame cache: %w", err)
	}
	if n != len(frame.Pix) {
		return io.ErrShortWrite
	}
	cache.bytesWritten += int64(n)
	cache.frameCount++
	cache.durations = append(cache.durations, duration)
	return nil
}

func (cache *videoFrameCache) Replay(consume func(*image.NRGBA, time.Duration) error) error {
	if cache == nil || cache.file == nil || cache.closed {
		return errors.New("video frame cache is closed")
	}
	if consume == nil {
		return errors.New("video frame cache replay callback is nil")
	}
	if len(cache.durations) != cache.frameCount {
		return errors.New("video frame cache duration index is corrupt")
	}
	if err := cache.file.Sync(); err != nil {
		return fmt.Errorf("sync video frame cache: %w", err)
	}
	if _, err := cache.file.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("rewind video frame cache: %w", err)
	}

	for index, duration := range cache.durations {
		if duration <= 0 {
			return fmt.Errorf("video frame cache frame %d has invalid duration", index+1)
		}
		frame := image.NewNRGBA(image.Rect(0, 0, stickerSize, stickerSize))
		if _, err := io.ReadFull(cache.file, frame.Pix); err != nil {
			return fmt.Errorf("read video frame cache frame %d: %w", index+1, err)
		}
		if err := consume(frame, duration); err != nil {
			return fmt.Errorf("consume video frame cache frame %d: %w", index+1, err)
		}
	}

	var trailing [1]byte
	n, err := io.ReadFull(cache.file, trailing[:])
	if n != 0 {
		return errors.New("video frame cache contains unexpected trailing data")
	}
	if err != io.EOF {
		if err == nil {
			return errors.New("video frame cache could not confirm end of file")
		}
		return fmt.Errorf("check video frame cache end: %w", err)
	}
	return nil
}

func (cache *videoFrameCache) Close() error {
	if cache == nil || cache.closed {
		return nil
	}
	cache.closed = true

	var closeErr error
	if cache.file != nil {
		closeErr = cache.file.Close()
	}
	removeErr := os.Remove(cache.path)
	if errors.Is(removeErr, os.ErrNotExist) {
		removeErr = nil
	}
	if closeErr != nil {
		closeErr = fmt.Errorf("close video frame cache: %w", closeErr)
	}
	if removeErr != nil {
		removeErr = fmt.Errorf("remove video frame cache: %w", removeErr)
	}
	return errors.Join(closeErr, removeErr)
}
