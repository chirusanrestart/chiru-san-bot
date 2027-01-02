package main

import (
	"errors"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
)

func usage() string {
	return "Chiru Media Engine\n\n" +
		"Usage:\n" +
		"  chiru-media-engine sticker-webp INPUT OUTPUT [QUALITY]\n" +
		"  chiru-media-engine gif-sticker-webp INPUT.gif OUTPUT.webp [QUALITY]\n" +
		"  chiru-media-engine video-sticker-webp INPUT OUTPUT [QUALITY] [MAX_OUTPUT_BYTES] [gpu]\n" +
		"  chiru-media-engine webp-to-png INPUT OUTPUT\n" +
		"  chiru-media-engine gpu-sticker-webp INPUT OUTPUT [QUALITY]\n" +
		"  chiru-media-engine gpu-frame-batch OUTPUT_DIR QUALITY INPUT_1 [INPUT_2 ...]\n" +
		"  chiru-media-engine gpu-probe image|video\n" +
		"\n" +
		"Commands:\n" +
		"  sticker-webp        Convert a still image into a 512x512 WebP sticker.\n" +
		"  gif-sticker-webp    Convert an animated GIF with the experimental pure-Go encoder.\n" +
		"  video-sticker-webp  Decode video, Vulkan-resize frames in gpu mode, and encode animated WebP with Go.\n" +
		"  webp-to-png         Decode the first WebP frame into a PNG image.\n" +
		"  gpu-sticker-webp    Decode a still image in Go, require Vulkan resize, and encode WebP with Go.\n" +
		"  gpu-frame-batch     Resize 1-32 still frames in one Vulkan session; Vulkan is required.\n" +
		"  gpu-probe           Inspect GPU properties, Vulkan Compute and Vulkan Video H.264 extensions.\n"
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New(usage())
	}

	if len(args) == 1 && (args[0] == "--help" || args[0] == "-h" || args[0] == "help") {
		fmt.Print(usage())
		return nil
	}

	switch args[0] {
	case "gpu-probe":
		if len(args) != 2 || (args[1] != "image" && args[1] != "video") {
			return errors.New("gpu-probe expects image|video")
		}
		report, err := probeVulkanCapabilities()
		if err != nil {
			return err
		}
		fmt.Printf("media=%s\n%s\n", args[1], report)
		if args[1] == "image" {
			fmt.Println("gpu_image_decode=not_implemented; no CPU decoder was invoked")
		} else {
			if strings.Contains(report, "VULKAN_VIDEO_H264_READY|") {
				fmt.Println("gpu_video_decode_capability=available; H.264 4:2:0 8-bit profile and sampled decode output were reported by the driver")
				fmt.Println("gpu_video_decode_backend=not_integrated; no MediaCodec or Go decoder was invoked")
			} else {
				fmt.Println("gpu_video_decode_capability=unavailable; required Vulkan Video H.264 queue/profile/output format was not confirmed")
				fmt.Println("gpu_video_decode_backend=disabled; no MediaCodec or Go decoder was invoked")
			}
		}
		return nil
	case "sticker-webp":
		if len(args) < 3 || len(args) > 4 {
			return errors.New("sticker-webp expects INPUT OUTPUT [QUALITY]\n" + usage())
		}
		quality := 80
		if len(args) == 4 {
			parsedQuality, err := strconv.Atoi(args[3])
			if err != nil {
				return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[3])
			}
			quality = parsedQuality
		}
		if quality < 1 || quality > 100 {
			return fmt.Errorf("invalid quality %d: must be from 1 to 100", quality)
		}
		return convertStickerToWebP(args[1], args[2], quality)

	case "gpu-sticker-webp":
		if len(args) < 3 || len(args) > 4 {
			return errors.New("gpu-sticker-webp expects INPUT OUTPUT [QUALITY]\n" + usage())
		}
		quality := 80
		if len(args) == 4 {
			parsedQuality, err := strconv.Atoi(args[3])
			if err != nil {
				return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[3])
			}
			quality = parsedQuality
		}
		if quality < 1 || quality > 100 {
			return fmt.Errorf("invalid quality %d: must be from 1 to 100", quality)
		}
		report, err := convertGPUStickerToWebP(args[1], args[2], quality)
		if err != nil {
			return err
		}
		fmt.Println(report)
		return nil

	case "gpu-frame-batch":
		if len(args) < 4 || len(args) > maxGPUFrameBatchFrames+3 {
			return errors.New("gpu-frame-batch expects OUTPUT_DIR QUALITY INPUT_1 [INPUT_2 ...] (1-32 frames)\n" + usage())
		}
		quality, err := strconv.Atoi(args[2])
		if err != nil || quality < 1 || quality > 100 {
			return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[2])
		}
		report, err := convertGPUFrameBatchToWebP(args[3:], args[1], quality)
		if err != nil {
			return err
		}
		fmt.Println(report)
		return nil

	case "video-sticker-webp":
		if len(args) < 3 || len(args) > 6 {
			return errors.New("video-sticker-webp expects INPUT OUTPUT [QUALITY] [MAX_OUTPUT_BYTES] [gpu]\n" + usage())
		}
		quality := defaultVideoQuality
		if len(args) >= 4 {
			parsedQuality, err := strconv.Atoi(args[3])
			if err != nil || parsedQuality < 1 || parsedQuality > 100 {
				return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[3])
			}
			quality = parsedQuality
		}
		maxOutputBytes := maxAnimatedStickerOutput
		if len(args) >= 5 {
			parsedLimit, err := strconv.Atoi(args[4])
			if err != nil || parsedLimit < 1 || parsedLimit > maxAnimatedStickerOutput {
				return fmt.Errorf("invalid output byte limit %q: must be an integer from 1 to %d", args[4], maxAnimatedStickerOutput)
			}
			maxOutputBytes = parsedLimit
		}
		options := videoStickerOptions{}
		if len(args) == 6 {
			if args[5] != "gpu" {
				return fmt.Errorf("invalid video sticker mode %q: use gpu", args[5])
			}
			options.requireVulkanResize = true
			options.decoderSelection = "gpu"
		}
		report, err := convertVideoToAnimatedWebP(args[1], args[2], quality, maxOutputBytes, options)
		if err != nil {
			return err
		}
		fmt.Println(report)
		return nil

	case "gif-sticker-webp":
		if len(args) < 3 || len(args) > 4 {
			return errors.New("gif-sticker-webp expects INPUT.gif OUTPUT.webp [QUALITY]\n" + usage())
		}
		quality := 76
		if len(args) == 4 {
			parsedQuality, err := strconv.Atoi(args[3])
			if err != nil {
				return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[3])
			}
			quality = parsedQuality
		}
		return convertGIFToAnimatedWebP(args[1], args[2], quality)

	case "webp-to-png":
		if len(args) != 3 {
			return errors.New("webp-to-png expects INPUT OUTPUT\n" + usage())
		}
		return convertWebPToPNG(args[1], args[2])

	default:
		return fmt.Errorf("unknown command %q\n%s", args[0], usage())
	}
}

func main() {
	// Restore Go 1.25+ container-aware parallelism, including automatic updates.
	runtime.SetDefaultGOMAXPROCS()
	fmt.Fprintf(os.Stderr, "chiru-media-engine: Go parallelism: GOMAXPROCS=%d, detected CPUs=%d\n", runtime.GOMAXPROCS(0), runtime.NumCPU())
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "chiru-media-engine:", err)
		os.Exit(2)
	}
}
