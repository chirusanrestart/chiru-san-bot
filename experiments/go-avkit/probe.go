package main

import (
	"encoding/json"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/go-avkit/avkit/container"
	"github.com/go-avkit/decode"
)

const (
	defaultProbeMaxFrames       = 120
	maxProbeMaxFrames           = 300
	maxProbeInputBytes    int64 = 64 << 20
	maxProbeAudioOutputBytes    = 16 << 20
)

const probeUsage = "Usage: go-avkit probe INPUT [MAX_FRAMES]\n" +
	"Decode up to MAX_FRAMES from every video track and decode audio tracks.\n" +
	"Defaults: 120 video frames, 64 MiB input, 16 MiB decoded PCM output.\n"

type probeTrack struct {
	ID                  uint32 `json:"id"`
	Kind                string `json:"kind"`
	Codec               string `json:"codec"`
	Width               int    `json:"width,omitempty"`
	Height              int    `json:"height,omitempty"`
	Channels            int    `json:"channels,omitempty"`
	SampleRate          int    `json:"sample_rate,omitempty"`
	DecodedFrames       int    `json:"decoded_frames,omitempty"`
	FirstFrameWidth     int    `json:"first_frame_width,omitempty"`
	FirstFrameHeight    int    `json:"first_frame_height,omitempty"`
	FirstFramePTS       int64  `json:"first_frame_pts,omitempty"`
	LastFramePTS        int64  `json:"last_frame_pts,omitempty"`
	FrameLimitReached   bool   `json:"frame_limit_reached,omitempty"`
	DecodedAudioBuffers int    `json:"decoded_audio_buffers,omitempty"`
	DecodedAudioSamples int    `json:"decoded_audio_samples,omitempty"`
	DecodedAudioBytes   int64  `json:"decoded_audio_bytes,omitempty"`
}

type probeReport struct {
	InputPath           string       `json:"input_path"`
	InputBytes          int64        `json:"input_bytes"`
	GOOS                string       `json:"goos"`
	GOARCH              string       `json:"goarch"`
	CPUCount            int          `json:"cpu_count"`
	GOMAXPROCS          int          `json:"gomaxprocs"`
	FileDurationSeconds float64      `json:"file_duration_seconds,omitempty"`
	VideoFrameLimit     int          `json:"video_frame_limit"`
	ElapsedMilliseconds int64        `json:"elapsed_milliseconds"`
	TotalAllocatedBytes uint64       `json:"total_allocated_bytes"`
	Tracks              []probeTrack `json:"tracks"`
}

func parseProbeArgs(args []string) (string, int, error) {
	if len(args) < 1 || len(args) > 2 {
		return "", 0, fmt.Errorf("%s", probeUsage)
	}

	inputPath := args[0]
	if strings.TrimSpace(inputPath) == "" {
		return "", 0, fmt.Errorf("input path cannot be empty")
	}

	maxFrames := defaultProbeMaxFrames
	if len(args) == 2 {
		parsed, err := strconv.Atoi(args[1])
		if err != nil || parsed < 1 || parsed > maxProbeMaxFrames {
			return "", 0, fmt.Errorf("MAX_FRAMES must be an integer from 1 to %d", maxProbeMaxFrames)
		}
		maxFrames = parsed
	}

	return inputPath, maxFrames, nil
}

func probeMediaFile(inputPath string, maxFrames int) (probeReport, error) {
	info, err := os.Stat(inputPath)
	if err != nil {
		return probeReport{}, fmt.Errorf("stat input: %w", err)
	}
	if !info.Mode().IsRegular() {
		return probeReport{}, fmt.Errorf("input must be a regular file")
	}
	if info.Size() <= 0 {
		return probeReport{}, fmt.Errorf("input file is empty")
	}
	if info.Size() > maxProbeInputBytes {
		return probeReport{}, fmt.Errorf("input exceeds the %d MiB probe limit", maxProbeInputBytes>>20)
	}

	started := time.Now()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	report := probeReport{
		InputPath:       inputPath,
		InputBytes:      info.Size(),
		GOOS:            runtime.GOOS,
		GOARCH:          runtime.GOARCH,
		CPUCount:        runtime.NumCPU(),
		GOMAXPROCS:      runtime.GOMAXPROCS(0),
		VideoFrameLimit: maxFrames,
		Tracks:          make([]probeTrack, 0, 2),
	}

	reader, closeReader, err := container.OpenFile(inputPath)
	if err != nil {
		return report, fmt.Errorf("open media container: %w", err)
	}
	readerClosed := false
	defer func() {
		if !readerClosed {
			_ = closeReader()
		}
	}()

	if reader.Truncated() {
		return report, fmt.Errorf("input container is truncated")
	}
	if mediaFile := reader.File(); mediaFile != nil {
		report.FileDurationSeconds = mediaFile.DurationSeconds()
	}

	trackIDs := reader.TrackIDs()
	if len(trackIDs) == 0 {
		return report, fmt.Errorf("no media tracks found")
	}

	decodedMediaTracks := 0
	for _, trackID := range trackIDs {
		config, err := reader.TrackConfig(trackID)
		if err != nil {
			return report, fmt.Errorf("read track %d configuration: %w", trackID, err)
		}

		track := probeTrack{
			ID:         trackID,
			Kind:       config.Kind.String(),
			Codec:      config.Codec,
			Width:      config.Width,
			Height:     config.Height,
			Channels:   config.Channels,
			SampleRate: config.SampleRate,
		}

		switch config.Kind {
		case container.Video:
			decodedMediaTracks++
			for frame, frameErr := range decode.Frames(reader, trackID, decode.Config{}) {
				if frameErr != nil {
					return report, fmt.Errorf("decode video track %d (%s): %w", trackID, config.Codec, frameErr)
				}
				if frame == nil {
					return report, fmt.Errorf("video track %d returned an empty frame", trackID)
				}

				if track.DecodedFrames == 0 {
					track.FirstFrameWidth = frame.Width
					track.FirstFrameHeight = frame.Height
					track.FirstFramePTS = frame.PTS
				}
				track.LastFramePTS = frame.PTS
				track.DecodedFrames++

				if track.DecodedFrames >= maxFrames {
					track.FrameLimitReached = true
					break
				}
			}
			if track.DecodedFrames == 0 {
				return report, fmt.Errorf("video track %d decoded no frames", trackID)
			}

		case container.Audio:
			decodedMediaTracks++
			buffers, decodeErr := decode.DecodeAudioTrack(
				reader,
				trackID,
				decode.AudioConfig{MaxOutputBytes: maxProbeAudioOutputBytes},
			)
			if decodeErr != nil {
				return report, fmt.Errorf("decode audio track %d (%s): %w", trackID, config.Codec, decodeErr)
			}
			track.DecodedAudioBuffers = len(buffers)
			for _, buffer := range buffers {
				if track.SampleRate == 0 {
					track.SampleRate = buffer.SampleRate
				}
				if track.Channels == 0 {
					track.Channels = buffer.Channels
				}
				track.DecodedAudioSamples += buffer.Samples()
				track.DecodedAudioBytes += int64(len(buffer.Data))
			}
			if track.DecodedAudioBytes == 0 {
				return report, fmt.Errorf("audio track %d decoded no PCM samples", trackID)
			}
		}

		report.Tracks = append(report.Tracks, track)
	}

	if decodedMediaTracks == 0 {
		return report, fmt.Errorf("no supported audio or video tracks found")
	}

	if err := closeReader(); err != nil {
		return report, fmt.Errorf("close media container: %w", err)
	}
	readerClosed = true

	var after runtime.MemStats
	runtime.ReadMemStats(&after)
	report.ElapsedMilliseconds = time.Since(started).Milliseconds()
	report.TotalAllocatedBytes = after.TotalAlloc - before.TotalAlloc

	return report, nil
}

func runProbe(args []string) error {
	inputPath, maxFrames, err := parseProbeArgs(args)
	if err != nil {
		return err
	}

	report, err := probeMediaFile(inputPath, maxFrames)
	if err != nil {
		return err
	}

	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(report)
}

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "probe":
			if err := runProbe(os.Args[2:]); err != nil {
				fmt.Fprintln(os.Stderr, "go-avkit probe:", err)
				os.Exit(2)
			}
			return
		case "-h", "--help", "help":
			fmt.Print(probeUsage)
			return
		default:
			fmt.Fprint(os.Stderr, probeUsage)
			os.Exit(2)
		}
	}

	fmt.Printf("Chiru go-avkit software decoder probe | GOOS=%s GOARCH=%s\n", runtime.GOOS, runtime.GOARCH)
	fmt.Println("Pure-Go container and decoder packages linked successfully.")
	fmt.Println("Runtime check: go-avkit probe INPUT [MAX_FRAMES]")
}
