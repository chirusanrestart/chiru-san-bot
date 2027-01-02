package main

import (
	"errors"
	"fmt"
	"io"
	"iter"
	"log"
	"os"
	"runtime"
	"strings"

	"github.com/go-avkit/avkit/container"
	"github.com/go-avkit/decode"
)

type videoFrameDecoder interface {
	Name() string
	Timescale() uint32
	Duration() uint64
	Next() (*decode.Frame, error)
	Close() error
}

type goVideoFrameDecoder struct {
	closeReader func() error
	nextFrame   func() (*decode.Frame, error, bool)
	stop        func()
	timescale   uint32
	duration    uint64
	closed      bool
}

func openGoVideoFrameDecoder(inputPath string) (*goVideoFrameDecoder, error) {
	info, err := os.Stat(inputPath)
	if err != nil {
		return nil, fmt.Errorf("stat video input: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("video input must be a regular file")
	}
	if info.Size() <= 0 || info.Size() > maxInputBytes {
		return nil, fmt.Errorf("video input size must be between 1 and %d bytes", maxInputBytes)
	}

	reader, closeReader, err := container.OpenFile(inputPath)
	if err != nil {
		return nil, fmt.Errorf("open video container: %w", err)
	}
	abort := func(cause error) (*goVideoFrameDecoder, error) {
		_ = closeReader()
		return nil, cause
	}

	trackID, err := decode.FirstVideoTrack(reader)
	if err != nil {
		return abort(fmt.Errorf("find video track: %w", err))
	}
	var videoTrack *container.Track
	for _, track := range reader.File().VideoTracks() {
		if track.ID == trackID {
			copy := track
			videoTrack = &copy
			break
		}
	}
	if videoTrack == nil {
		return abort(errors.New("video track metadata was not found"))
	}
	if videoTrack.Timescale == 0 {
		return abort(errors.New("video track timescale is zero"))
	}

	next, stop := iter.Pull2(decode.Frames(reader, trackID, decode.Config{}))
	return &goVideoFrameDecoder{
		closeReader: closeReader,
		nextFrame: next,
		stop: stop,
		timescale: videoTrack.Timescale,
		duration: videoTrack.Duration,
	}, nil
}

func (decoder *goVideoFrameDecoder) Name() string { return "go-avkit" }
func (decoder *goVideoFrameDecoder) Timescale() uint32 { return decoder.timescale }
func (decoder *goVideoFrameDecoder) Duration() uint64 { return decoder.duration }

func (decoder *goVideoFrameDecoder) Next() (*decode.Frame, error) {
	if decoder == nil || decoder.closed || decoder.nextFrame == nil {
		return nil, errors.New("Go video decoder is closed")
	}
	frame, err, ok := decoder.nextFrame()
	if !ok {
		return nil, io.EOF
	}
	if err != nil {
		return nil, err
	}
	if frame == nil {
		return nil, errors.New("Go video decoder returned a nil frame")
	}
	return frame, nil
}

func (decoder *goVideoFrameDecoder) Close() error {
	if decoder == nil || decoder.closed {
		return nil
	}
	decoder.closed = true
	if decoder.stop != nil {
		decoder.stop()
		decoder.stop = nil
	}
	if decoder.closeReader != nil {
		err := decoder.closeReader()
		decoder.closeReader = nil
		return err
	}
	return nil
}

func openVideoFrameDecoder(inputPath, selection string) (videoFrameDecoder, error) {
	selection = strings.ToLower(strings.TrimSpace(selection))
	if selection == "" {
		selection = "auto"
	}
	switch selection {
	case "gpu":
		if runtime.GOOS == "android" {
			decoder, err := openMediaCodecVideoFrameDecoder(inputPath)
			if err != nil {
				return nil, fmt.Errorf("GPU sticker mode requires Android hardware MediaCodec; software fallback is disabled: %w", err)
			}
			return decoder, nil
		}
		return nil, errors.New("Vulkan Video H.264 decoder is not implemented for this platform yet; .gpu will not fall back to a CPU decoder")
	case "go":
		return openGoVideoFrameDecoder(inputPath)
	case "mediacodec":
		decoder, err := openMediaCodecVideoFrameDecoder(inputPath)
		if err != nil {
			return nil, fmt.Errorf("open forced MediaCodec decoder: %w", err)
		}
		return decoder, nil
	case "auto":
		hardware, hardwareErr := openMediaCodecVideoFrameDecoder(inputPath)
		if hardwareErr == nil {
			return hardware, nil
		}
		log.Printf("chiru-media-engine: Android MediaCodec unavailable: %v; falling back to Go decoder", hardwareErr)
		software, softwareErr := openGoVideoFrameDecoder(inputPath)
		if softwareErr != nil {
			return nil, fmt.Errorf("MediaCodec unavailable (%v); Go decoder: %w", hardwareErr, softwareErr)
		}
		return software, nil
	default:
		return nil, fmt.Errorf("unsupported video decoder selection %q: use auto, mediacodec, go, or gpu", selection)
	}
}

// shouldFallbackToGo allows automatic fallback only when MediaCodec failed
// before returning even one frame. A later failure is a real decode failure.
func shouldFallbackToGo(selection string, stats videoEncodeStats, streamErr error) bool {
	selection = strings.ToLower(strings.TrimSpace(selection))
	if selection == "" {
		selection = "auto"
	}
	return streamErr != nil &&
		selection == "auto" &&
		stats.decoder == "Android-MediaCodec" &&
		stats.decodedFrames == 0
}
