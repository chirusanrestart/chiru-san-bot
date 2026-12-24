package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gen2brain/vpx/webp"
)

const (
	maxGPUFrameBatchFrames     = 32
	maxGPUFrameBatchInputBytes = 32 << 20
	gpuFrameOutputBytes        = stickerSize * stickerSize * 4
)

func frameWebPName(index int) string {
	return fmt.Sprintf("frame-%06d.webp", index+1)
}

func validateRGBAFrameBatch(frames []*image.NRGBA) (int, int, error) {
	if len(frames) == 0 || len(frames) > maxGPUFrameBatchFrames {
		return 0, 0, fmt.Errorf("frame batch must contain between 1 and %d frames", maxGPUFrameBatchFrames)
	}

	var width, height int
	var totalBytes int64
	for index, frame := range frames {
		if frame == nil {
			return 0, 0, fmt.Errorf("frame %d is nil", index+1)
		}
		bounds := frame.Bounds()
		frameWidth, frameHeight := bounds.Dx(), bounds.Dy()
		if err := validateImageDimensions(frameWidth, frameHeight); err != nil {
			return 0, 0, fmt.Errorf("frame %d: %w", index+1, err)
		}
		if bounds.Min != (image.Point{}) || frame.Stride != frameWidth*4 ||
			int64(len(frame.Pix)) != int64(frameWidth)*int64(frameHeight)*4 {
			return 0, 0, fmt.Errorf("frame %d must use a tightly packed RGBA buffer", index+1)
		}
		if index == 0 {
			width, height = frameWidth, frameHeight
		} else if frameWidth != width || frameHeight != height {
			return 0, 0, fmt.Errorf("frame %d dimensions %dx%d do not match batch dimensions %dx%d", index+1, frameWidth, frameHeight, width, height)
		}

		totalBytes += int64(len(frame.Pix))
		if totalBytes > maxGPUFrameBatchInputBytes {
			return 0, 0, fmt.Errorf("combined frame input exceeds %d MiB", maxGPUFrameBatchInputBytes>>20)
		}
	}
	return width, height, nil
}

func resizeRGBAFramesWithVulkan(
	frames []*image.NRGBA,
	contentWidth, contentHeight, offsetX, offsetY int,
) ([]*image.NRGBA, string, error) {
	width, height, err := validateRGBAFrameBatch(frames)
	if err != nil {
		return nil, "", err
	}
	if contentWidth <= 0 || contentHeight <= 0 ||
		contentWidth > stickerSize || contentHeight > stickerSize ||
		offsetX < 0 || offsetY < 0 ||
		offsetX+contentWidth > stickerSize || offsetY+contentHeight > stickerSize {
		return nil, "", errors.New("invalid Vulkan output geometry")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	command := exec.CommandContext(
		ctx,
		resolveVulkanHelperPath(),
		"resize-rgba-batch",
		strconv.Itoa(width),
		strconv.Itoa(height),
		strconv.Itoa(contentWidth),
		strconv.Itoa(contentHeight),
		strconv.Itoa(offsetX),
		strconv.Itoa(offsetY),
		strconv.Itoa(len(frames)),
	)

	stdin, err := command.StdinPipe()
	if err != nil {
		return nil, "", fmt.Errorf("open Vulkan batch input: %w", err)
	}
	stdout, err := command.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, "", fmt.Errorf("open Vulkan batch output: %w", err)
	}
	var diagnostics bytes.Buffer
	command.Stderr = &diagnostics
	if err := command.Start(); err != nil {
		_ = stdin.Close()
		return nil, "", fmt.Errorf("start Vulkan batch helper: %w", err)
	}

	writeDone := make(chan error, 1)
	go func() {
		var writeErr error
		for index, frame := range frames {
			if _, err := io.Copy(stdin, bytes.NewReader(frame.Pix)); err != nil {
				writeErr = fmt.Errorf("write Vulkan frame %d: %w", index+1, err)
				break
			}
		}
		if closeErr := stdin.Close(); writeErr == nil && closeErr != nil {
			writeErr = fmt.Errorf("close Vulkan batch input: %w", closeErr)
		}
		writeDone <- writeErr
	}()

	outputs := make([]*image.NRGBA, len(frames))
	var readErr error
	for index := range outputs {
		output := image.NewNRGBA(image.Rect(0, 0, stickerSize, stickerSize))
		if _, err := io.ReadFull(stdout, output.Pix); err != nil {
			readErr = fmt.Errorf("read Vulkan output frame %d: %w", index+1, err)
			break
		}
		outputs[index] = output
	}

	if readErr == nil {
		extraOutput, err := io.ReadAll(stdout)
		if err != nil {
			readErr = fmt.Errorf("finish reading Vulkan output: %w", err)
		} else if len(extraOutput) != 0 {
			readErr = fmt.Errorf("Vulkan helper returned %d unexpected trailing output bytes", len(extraOutput))
		}
	}

	if readErr != nil {
		_ = stdin.Close()
		if command.Process != nil {
			_ = command.Process.Kill()
		}
	}
	waitErr := command.Wait()
	writeErr := <-writeDone
	if ctx.Err() != nil {
		return nil, "", fmt.Errorf("Vulkan batch timeout: %w", ctx.Err())
	}
	if readErr != nil {
		return nil, "", readErr
	}
	if writeErr != nil {
		return nil, "", writeErr
	}
	if waitErr != nil {
		reason := strings.Join(strings.Fields(diagnostics.String()), " ")
		if reason == "" {
			reason = waitErr.Error()
		}
		return nil, "", fmt.Errorf("Vulkan batch helper failed: %s", reason)
	}

	status := strings.TrimSpace(diagnostics.String())
	fields := strings.SplitN(status, "|", 4)
	if len(fields) != 4 || fields[0] != "VULKAN_OK" || fields[1] != "GPU" ||
		strings.TrimSpace(fields[2]) == "" ||
		fields[3] != fmt.Sprintf("frames=%d", len(frames)) {
		return nil, "", fmt.Errorf("Vulkan helper returned an invalid batch status: %q", status)
	}
	if len(outputs) != len(frames) || gpuFrameOutputBytes != len(outputs[0].Pix) {
		return nil, "", errors.New("Vulkan helper output frame validation failed")
	}
	return outputs, strings.TrimSpace(fields[2]), nil
}

func convertGPUFrameBatchToWebP(inputPaths []string, outputDir string, quality int) (string, error) {
	if len(inputPaths) == 0 || len(inputPaths) > maxGPUFrameBatchFrames {
		return "", fmt.Errorf("frame batch must contain between 1 and %d input files", maxGPUFrameBatchFrames)
	}
	if quality < 1 || quality > 100 {
		return "", fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}
	if strings.TrimSpace(outputDir) == "" {
		return "", errors.New("output directory is empty")
	}

	frames := make([]*image.NRGBA, 0, len(inputPaths))
	var totalInputBytes int64
	var expectedWidth, expectedHeight int
	for index, inputPath := range inputPaths {
		decoded, err := decodeImage(inputPath)
		if err != nil {
			return "", fmt.Errorf("decode input frame %d: %w", index+1, err)
		}
		bounds := decoded.Bounds()
		width, height := bounds.Dx(), bounds.Dy()
		if err := validateImageDimensions(width, height); err != nil {
			return "", fmt.Errorf("input frame %d: %w", index+1, err)
		}
		if index == 0 {
			expectedWidth, expectedHeight = width, height
		} else if width != expectedWidth || height != expectedHeight {
			return "", fmt.Errorf("input frame %d dimensions %dx%d do not match batch dimensions %dx%d", index+1, width, height, expectedWidth, expectedHeight)
		}
		frameBytes := int64(width) * int64(height) * 4
		if frameBytes > maxGPUFrameBatchInputBytes-totalInputBytes {
			return "", fmt.Errorf("combined frame input exceeds %d MiB", maxGPUFrameBatchInputBytes>>20)
		}
		normalized, err := contiguousNRGBA(decoded)
		if err != nil {
			return "", fmt.Errorf("normalize input frame %d: %w", index+1, err)
		}
		if int64(len(normalized.Pix)) != frameBytes {
			return "", fmt.Errorf("input frame %d did not normalize to a tightly packed RGBA buffer", index+1)
		}
		totalInputBytes += frameBytes
		frames = append(frames, normalized)
	}

	width, height, err := validateRGBAFrameBatch(frames)
	if err != nil {
		return "", err
	}
	contentWidth, contentHeight, offsetX, offsetY, err := gpuFitGeometry(width, height, stickerSize)
	if err != nil {
		return "", fmt.Errorf("calculate batch frame geometry: %w", err)
	}

	fittedFrames, device, vulkanErr := resizeRGBAFramesWithVulkan(
		frames, contentWidth, contentHeight, offsetX, offsetY,
	)
	report := ""
	if vulkanErr != nil {
		fittedFrames = make([]*image.NRGBA, len(frames))
		for index, frame := range frames {
			fittedFrames[index], err = fitToSquare(frame, stickerSize)
			if err != nil {
				return "", fmt.Errorf("CPU fallback for frame %d: %w", index+1, err)
			}
		}
		reason := strings.Join(strings.Fields(vulkanErr.Error()), " ")
		if len(reason) > 180 {
			reason = reason[:180]
		}
		report = "backend=CPU; fallback=" + reason
	} else {
		report = fmt.Sprintf("backend=Vulkan-GPU; device=%s; frames=%d", device, len(fittedFrames))
	}

	for index, frame := range fittedFrames {
		outputPath := filepath.Join(outputDir, frameWebPName(index))
		if err := writeAtomically(outputPath, func(dst io.Writer) error {
			return webp.Encode(dst, frame, webp.EncodeOptions{
				Quality: quality,
				Method:  0,
				Exact:   true,
				Threads: 1,
			})
		}); err != nil {
			return "", fmt.Errorf("encode output frame %d: %w", index+1, err)
		}
	}
	return report, nil
}
