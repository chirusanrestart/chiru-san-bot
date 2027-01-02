//go:build android && cgo

package main

/*
#cgo LDFLAGS: -lmediandk -landroid
#include <stdlib.h>
#include "android_mediacodec.h"
*/
import "C"

import (
	"errors"
	"fmt"
	"io"
	"os"
	"unsafe"

	"github.com/go-avkit/decode"
)

type mediaCodecVideoFrameDecoder struct {
	handle   *C.ChiruMediaCodec
	duration uint64
	closed   bool
}

func openMediaCodecVideoFrameDecoder(inputPath string) (videoFrameDecoder, error) {
	info, err := os.Stat(inputPath)
	if err != nil {
		return nil, fmt.Errorf("stat video input: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > maxInputBytes {
		return nil, fmt.Errorf("video input must be a regular file between 1 and %d bytes", maxInputBytes)
	}

	path := C.CString(inputPath)
	defer C.free(unsafe.Pointer(path))
	var errorBuffer [512]C.char
	handle := C.chiru_mediacodec_open(path, &errorBuffer[0], C.size_t(len(errorBuffer)))
	if handle == nil {
		reason := C.GoString(&errorBuffer[0])
		if reason == "" {
			reason = "native MediaCodec initialization failed"
		}
		return nil, errors.New(reason)
	}

	durationUS := int64(C.chiru_mediacodec_duration_us(handle))
	var duration uint64
	if durationUS > 0 {
		if uint64(durationUS) > ^uint64(0)/1000 {
			C.chiru_mediacodec_close(handle)
			return nil, errors.New("MediaCodec video duration overflows nanoseconds")
		}
		duration = uint64(durationUS) * 1000
	}
	return &mediaCodecVideoFrameDecoder{handle: handle, duration: duration}, nil
}

func (decoder *mediaCodecVideoFrameDecoder) Name() string { return "Android-MediaCodec" }
func (decoder *mediaCodecVideoFrameDecoder) Timescale() uint32 { return 1_000_000_000 }
func (decoder *mediaCodecVideoFrameDecoder) Duration() uint64 { return decoder.duration }

func (decoder *mediaCodecVideoFrameDecoder) Next() (*decode.Frame, error) {
	if decoder == nil || decoder.closed || decoder.handle == nil {
		return nil, errors.New("MediaCodec decoder is closed")
	}
	var nativeFrame C.ChiruMediaCodecFrame
	var errorBuffer [512]C.char
	result := int(C.chiru_mediacodec_next(
		decoder.handle, &nativeFrame, &errorBuffer[0], C.size_t(len(errorBuffer)),
	))
	if result == 0 {
		return nil, io.EOF
	}
	if result < 0 {
		reason := C.GoString(&errorBuffer[0])
		if reason == "" {
			reason = "native MediaCodec decode failed"
		}
		return nil, errors.New(reason)
	}
	defer C.chiru_mediacodec_release_frame(&nativeFrame)

	width, height := int(nativeFrame.width), int(nativeFrame.height)
	if err := validateImageDimensions(width, height); err != nil {
		return nil, fmt.Errorf("MediaCodec frame dimensions: %w", err)
	}
	chromaWidth, chromaHeight := (width+1)/2, (height+1)/2
	if nativeFrame.y == nil || nativeFrame.cb == nil || nativeFrame.cr == nil {
		return nil, errors.New("MediaCodec returned a frame with a missing YUV plane")
	}
	return &decode.Frame{
		Y: C.GoBytes(unsafe.Pointer(nativeFrame.y), C.int(width*height)),
		Cb: C.GoBytes(unsafe.Pointer(nativeFrame.cb), C.int(chromaWidth*chromaHeight)),
		Cr: C.GoBytes(unsafe.Pointer(nativeFrame.cr), C.int(chromaWidth*chromaHeight)),
		YStride: width,
		CStride: chromaWidth,
		Width: width,
		Height: height,
		Chroma: decode.Chroma420,
		BitDepth: 8,
		BitDepthC: 8,
		PTS: int64(nativeFrame.pts_ns),
	}, nil
}

func (decoder *mediaCodecVideoFrameDecoder) Close() error {
	if decoder == nil || decoder.closed {
		return nil
	}
	decoder.closed = true
	if decoder.handle != nil {
		C.chiru_mediacodec_close(decoder.handle)
		decoder.handle = nil
	}
	return nil
}
