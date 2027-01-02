//go:build !android || !cgo

package main

import "errors"

func openMediaCodecVideoFrameDecoder(string) (videoFrameDecoder, error) {
	return nil, errors.New("MediaCodec unavailable: native decoder is only available on Android with cgo")
}
