package main

import (
	"errors"
	"fmt"
	"os"
)

func usage() string {
	return "Chiru Media Engine\n\n" +
		"Usage:\n" +
		"  chiru-media-engine sticker-webp INPUT OUTPUT [QUALITY]\n" +
		"  chiru-media-engine webp-to-png INPUT OUTPUT\n" +
		"\n" +
		"Commands:\n" +
		"  sticker-webp  Fit a still image into a transparent 512x512 WebP sticker.\n" +
		"  webp-to-png   Decode the first WebP frame into a PNG image.\n"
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
	case "sticker-webp":
		if len(args) < 3 || len(args) > 4 {
			return errors.New("sticker-webp expects INPUT OUTPUT [QUALITY]\n" + usage())
		}
		quality := 80
		if len(args) == 4 {
			if _, err := fmt.Sscanf(args[3], "%d", &quality); err != nil {
				return fmt.Errorf("invalid quality %q: must be an integer from 1 to 100", args[3])
			}
		}
		if quality < 1 || quality > 100 {
			return fmt.Errorf("invalid quality %d: must be from 1 to 100", quality)
		}
		return convertStickerToWebP(args[1], args[2], quality)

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
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "chiru-media-engine:", err)
		os.Exit(2)
	}
}
