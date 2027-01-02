package main

import (
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"io"
	"os"
	"time"

	_ "github.com/deepteams/webp"
	"github.com/deepteams/webp/animation"
)

const (
	maxGIFFrames             = 300
	maxAnimatedStickerOutput = 1_000_000
	maxAnimatedStickerTime   = 10 * time.Second
)

// convertGIFToAnimatedWebP is an experimental pure-Go animated WebP path.
// Video containers such as MP4/WebM still require a separate decoder.
func convertGIFToAnimatedWebP(inputPath, outputPath string, quality int) error {
	if quality < 1 || quality > 100 {
		return fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}
	var lastErr error
	for _, attemptQuality := range adaptiveWebPQualities(quality) {
		err := convertGIFToAnimatedWebPAtQuality(inputPath, outputPath, attemptQuality)
		if err == nil {
			return nil
		}
		lastErr = err
		if !errors.Is(err, errAnimatedWebPOutputLimit) {
			return err
		}
	}
	return fmt.Errorf("GIF still exceeds %d bytes after adaptive quality attempts: %w", maxAnimatedStickerOutput, lastErr)
}

var errAnimatedWebPOutputLimit = errors.New("animated WebP output exceeds byte limit")

func convertGIFToAnimatedWebPAtQuality(inputPath, outputPath string, quality int) error {
	if quality < 1 || quality > 100 {
		return fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}

	info, err := os.Stat(inputPath)
	if err != nil {
		return fmt.Errorf("stat GIF input: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("GIF input must be a regular file")
	}
	if info.Size() <= 0 || info.Size() > maxInputBytes {
		return fmt.Errorf("GIF input size must be between 1 and %d bytes", maxInputBytes)
	}

	file, err := os.Open(inputPath)
	if err != nil {
		return fmt.Errorf("open GIF input: %w", err)
	}
	defer file.Close()

	decoded, err := gif.DecodeAll(io.LimitReader(file, maxInputBytes+1))
	if err != nil {
		return fmt.Errorf("decode GIF: %w", err)
	}
	if err := validateImageDimensions(decoded.Config.Width, decoded.Config.Height); err != nil {
		return err
	}
	if len(decoded.Image) == 0 {
		return errors.New("GIF contains no frames")
	}
	if len(decoded.Image) > maxGIFFrames {
		return fmt.Errorf("GIF contains %d frames; limit is %d", len(decoded.Image), maxGIFFrames)
	}

	loopCount := decoded.LoopCount
	if loopCount < 0 {
		loopCount = 1
	}

	err = writeAtomically(outputPath, func(dst io.Writer) error {
		encoder := animation.NewEncoder(dst, stickerSize, stickerSize, &animation.EncodeOptions{
			Quality:   quality,
			LoopCount: loopCount,
		})
		if encoder == nil {
			return errors.New("create animated WebP encoder: invalid canvas dimensions")
		}

		canvasBounds := image.Rect(0, 0, decoded.Config.Width, decoded.Config.Height)
		canvas := image.NewNRGBA(canvasBounds)
		var previousRect image.Rectangle
		var previousDisposal byte
		var restore *image.NRGBA
		var elapsed time.Duration

		for index, frame := range decoded.Image {
			if index > 0 {
				switch previousDisposal {
				case gif.DisposalBackground:
					draw.Draw(canvas, previousRect, image.NewUniform(color.NRGBA{}), image.Point{}, draw.Src)
				case gif.DisposalPrevious:
					if restore != nil {
						canvas = restore
					}
				}
			}

			disposal := byte(gif.DisposalNone)
			if index < len(decoded.Disposal) {
				disposal = decoded.Disposal[index]
			}
			if disposal == gif.DisposalPrevious {
				restore = cloneNRGBA(canvas)
			} else {
				restore = nil
			}

			frameRect := frame.Bounds().Intersect(canvasBounds)
			if frameRect.Empty() {
				_ = encoder.Close()
				return fmt.Errorf("GIF frame %d is outside the logical canvas", index)
			}
			draw.Draw(canvas, frameRect, frame, frameRect.Min, draw.Over)

			duration := 100 * time.Millisecond
			if index < len(decoded.Delay) && decoded.Delay[index] > 0 {
				duration = time.Duration(decoded.Delay[index]) * 10 * time.Millisecond
			}
			remaining := maxAnimatedStickerTime - elapsed
			if remaining <= 0 {
				break
			}
			if duration > remaining {
				duration = remaining
			}

			fitted, fitErr := fitToSquare(canvas, stickerSize)
			if fitErr != nil {
				_ = encoder.Close()
				return fmt.Errorf("fit GIF frame %d: %w", index, fitErr)
			}
			if addErr := encoder.AddFrame(fitted, duration); addErr != nil {
				_ = encoder.Close()
				return fmt.Errorf("encode GIF frame %d: %w", index, addErr)
			}

			elapsed += duration
			previousRect = frameRect
			previousDisposal = disposal
			if elapsed >= maxAnimatedStickerTime {
				break
			}
		}

		if elapsed == 0 {
			_ = encoder.Close()
			return errors.New("GIF has no usable frame duration")
		}
		return encoder.Close()
	})
	if err != nil {
		return err
	}

	outputInfo, err := os.Stat(outputPath)
	if err != nil {
		return fmt.Errorf("stat animated WebP output: %w", err)
	}
	if outputInfo.Size() <= 0 || outputInfo.Size() > maxAnimatedStickerOutput {
		_ = os.Remove(outputPath)
		return fmt.Errorf("%w: output is %d bytes; limit is %d", errAnimatedWebPOutputLimit, outputInfo.Size(), maxAnimatedStickerOutput)
	}
	return nil
}

func cloneNRGBA(source *image.NRGBA) *image.NRGBA {
	if source == nil {
		return nil
	}
	clone := image.NewNRGBA(source.Bounds())
	copy(clone.Pix, source.Pix)
	return clone
}
