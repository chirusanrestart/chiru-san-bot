package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"image"
	"image/color"
	stdDraw "image/draw"
	_ "image/gif"
	_ "image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"

	"github.com/gen2brain/vpx/webp"
	xdraw "golang.org/x/image/draw"
)

const (
	maxInputBytes  int64 = 64 << 20
	maxInputPixels int64 = 16 << 20
	stickerSize          = 512
	jpegHeaderLimit      = 1 << 20
)

func validateImageDimensions(width, height int) error {
	if width <= 0 || height <= 0 {
		return fmt.Errorf("invalid image dimensions %dx%d", width, height)
	}
	if int64(width)*int64(height) > maxInputPixels {
		return fmt.Errorf("image dimensions %dx%d exceed the %d-pixel limit", width, height, maxInputPixels)
	}
	return nil
}

func decodeImage(inputPath string) (image.Image, error) {
	info, err := os.Stat(inputPath)
	if err != nil {
		return nil, fmt.Errorf("stat input: %w", err)
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("input must be a regular file")
	}
	if info.Size() <= 0 || info.Size() > maxInputBytes {
		return nil, fmt.Errorf("input size must be between 1 and %d bytes", maxInputBytes)
	}

	file, err := os.Open(inputPath)
	if err != nil {
		return nil, fmt.Errorf("open input: %w", err)
	}
	defer file.Close()

	config, format, err := image.DecodeConfig(file)
	if err != nil {
		return nil, fmt.Errorf("decode image header: %w", err)
	}
	if err := validateImageDimensions(config.Width, config.Height); err != nil {
		return nil, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return nil, fmt.Errorf("rewind input: %w", err)
	}

	var decoded image.Image
	if format == "webp" {
		decoded, err = webp.Decode(file, webp.Options{
			AutoRotate:     true,
			FrameSizeLimit: int(maxInputPixels),
			Threads:        1,
		})
	} else {
		decoded, _, err = image.Decode(file)
	}
	if err != nil {
		return nil, fmt.Errorf("decode image: %w", err)
	}

	if format == "jpeg" {
		header := make([]byte, jpegHeaderLimit)
		n, readErr := file.ReadAt(header, 0)
		if readErr != nil && readErr != io.EOF {
			return nil, fmt.Errorf("read JPEG metadata: %w", readErr)
		}
		if orientation := parseJPEGOrientation(header[:n]); orientation != 1 {
			decoded = applyOrientation(decoded, orientation)
		}
	}

	if err := validateImageDimensions(decoded.Bounds().Dx(), decoded.Bounds().Dy()); err != nil {
		return nil, err
	}
	return decoded, nil
}

func fitToSquare(src image.Image, size int) (*image.NRGBA, error) {
	if src == nil {
		return nil, errors.New("source image is nil")
	}
	if size <= 0 {
		return nil, fmt.Errorf("invalid target size %d", size)
	}
	bounds := src.Bounds()
	if err := validateImageDimensions(bounds.Dx(), bounds.Dy()); err != nil {
		return nil, err
	}

	scaleX := float64(size) / float64(bounds.Dx())
	scaleY := float64(size) / float64(bounds.Dy())
	scale := scaleX
	if scaleY < scale {
		scale = scaleY
	}
	width := int(float64(bounds.Dx())*scale + 0.5)
	height := int(float64(bounds.Dy())*scale + 0.5)
	if width < 1 {
		width = 1
	}
	if height < 1 {
		height = 1
	}
	if width > size {
		width = size
	}
	if height > size {
		height = size
	}

	resized := image.NewNRGBA(image.Rect(0, 0, width, height))
	xdraw.CatmullRom.Scale(resized, resized.Bounds(), src, bounds, stdDraw.Src, nil)

	canvas := image.NewNRGBA(image.Rect(0, 0, size, size))
	offsetX := (size - width) / 2
	offsetY := (size - height) / 2
	destination := image.Rect(offsetX, offsetY, offsetX+width, offsetY+height)
	stdDraw.Draw(canvas, destination, resized, image.Point{}, stdDraw.Src)
	return canvas, nil
}

func convertStickerToWebP(inputPath, outputPath string, quality int) error {
	if quality < 1 || quality > 100 {
		return fmt.Errorf("quality must be from 1 to 100, got %d", quality)
	}
	decoded, err := decodeImage(inputPath)
	if err != nil {
		return err
	}
	fitted, err := fitToSquare(decoded, stickerSize)
	if err != nil {
		return fmt.Errorf("fit image for sticker: %w", err)
	}

	return writeAtomically(outputPath, func(dst io.Writer) error {
		return webp.Encode(dst, fitted, webp.EncodeOptions{
			Quality: quality,
			Method:  0,
			Exact:   true,
			Threads: 1,
		})
	})
}

func convertWebPToPNG(inputPath, outputPath string) error {
	info, err := os.Stat(inputPath)
	if err != nil {
		return fmt.Errorf("stat input: %w", err)
	}
	if !info.Mode().IsRegular() {
		return errors.New("input must be a regular file")
	}
	if info.Size() <= 0 || info.Size() > maxInputBytes {
		return fmt.Errorf("input size must be between 1 and %d bytes", maxInputBytes)
	}

	file, err := os.Open(inputPath)
	if err != nil {
		return fmt.Errorf("open input: %w", err)
	}
	defer file.Close()

	config, err := webp.DecodeConfig(file)
	if err != nil {
		return fmt.Errorf("decode WebP header: %w", err)
	}
	if err := validateImageDimensions(config.Width, config.Height); err != nil {
		return nil, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return fmt.Errorf("rewind WebP: %w", err)
	}

	decoded, err := webp.Decode(file, webp.Options{
		AutoRotate:     true,
		FrameSizeLimit: int(maxInputPixels),
		Threads:        1,
	})
	if err != nil {
		return fmt.Errorf("decode WebP: %w", err)
	}

	return writeAtomically(outputPath, func(dst io.Writer) error {
		return png.Encode(dst, decoded)
	})
}

func writeAtomically(outputPath string, encode func(io.Writer) error) error {
	directory := filepath.Dir(outputPath)
	base := filepath.Base(outputPath)
	if base == "." || base == string(filepath.Separator) || base == "" {
		return errors.New("invalid output path")
	}
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return fmt.Errorf("create output directory: %w", err)
	}

	temp, err := os.CreateTemp(directory, "."+base+".*.tmp")
	if err != nil {
		return fmt.Errorf("create temporary output: %w", err)
	}
	tempPath := temp.Name()
	defer os.Remove(tempPath)

	if err := encode(temp); err != nil {
		_ = temp.Close()
		return fmt.Errorf("encode output: %w", err)
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return fmt.Errorf("sync output: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("close output: %w", err)
	}
	if err := os.Rename(tempPath, outputPath); err != nil {
		return fmt.Errorf("publish output: %w", err)
	}
	return nil
}

func parseJPEGOrientation(data []byte) int {
	if len(data) < 4 || data[0] != 0xff || data[1] != 0xd8 {
		return 1
	}

	for offset := 2; offset+4 <= len(data); {
		if data[offset] != 0xff {
			return 1
		}
		for offset < len(data) && data[offset] == 0xff {
			offset++
		}
		if offset >= len(data) {
			return 1
		}
		marker := data[offset]
		offset++
		if marker == 0xd9 || marker == 0xda {
			return 1
		}
		if marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7) {
			continue
		}
		if offset+2 > len(data) {
			return 1
		}
		segmentLength := int(binary.BigEndian.Uint16(data[offset : offset+2]))
		if segmentLength < 2 || offset+segmentLength > len(data) {
			return 1
		}
		segment := data[offset+2 : offset+segmentLength]
		if marker == 0xe1 && len(segment) >= 14 && string(segment[:6]) == "Exif\x00\x00" {
			if orientation := parseTIFFOrientation(segment[6:]); orientation >= 1 && orientation <= 8 {
				return orientation
			}
		}
		offset += segmentLength
	}
	return 1
}

func parseTIFFOrientation(data []byte) int {
	if len(data) < 8 {
		return 1
	}
	var order binary.ByteOrder
	switch string(data[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 1
	}
	if order.Uint16(data[2:4]) != 42 {
		return 1
	}
	ifdOffset := uint64(order.Uint32(data[4:8]))
	if ifdOffset+2 > uint64(len(data)) {
		return 1
	}
	offset := int(ifdOffset)
	count := int(order.Uint16(data[offset : offset+2]))
	offset += 2
	for index := 0; index < count; index++ {
		entryOffset := offset + index*12
		if entryOffset+12 > len(data) {
			return 1
		}
		entry := data[entryOffset : entryOffset+12]
		if order.Uint16(entry[:2]) != 0x0112 {
			continue
		}
		if order.Uint16(entry[2:4]) != 3 || order.Uint32(entry[4:8]) < 1 {
			return 1
		}
		value := int(order.Uint16(entry[8:10]))
		if value >= 1 && value <= 8 {
			return value
		}
		return 1
	}
	return 1
}

func applyOrientation(src image.Image, orientation int) image.Image {
	if src == nil || orientation < 2 || orientation > 8 {
		return src
	}
	bounds := src.Bounds()
	width, height := bounds.Dx(), bounds.Dy()
	swapsDimensions := orientation >= 5
	outWidth, outHeight := width, height
	if swapsDimensions {
		outWidth, outHeight = height, width
	}
	output := image.NewNRGBA(image.Rect(0, 0, outWidth, outHeight))

	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			var dx, dy int
			switch orientation {
			case 2:
				dx, dy = width-1-x, y
			case 3:
				dx, dy = width-1-x, height-1-y
			case 4:
				dx, dy = x, height-1-y
			case 5:
				dx, dy = y, x
			case 6:
				dx, dy = height-1-y, x
			case 7:
				dx, dy = height-1-y, width-1-x
			case 8:
				dx, dy = y, width-1-x
			}
			converted := color.NRGBAModel.Convert(src.At(bounds.Min.X+x, bounds.Min.Y+y)).(color.NRGBA)
			output.SetNRGBA(dx, dy, converted)
		}
	}
	return output
}
