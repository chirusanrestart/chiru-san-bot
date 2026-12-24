package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"time"

	"github.com/shibukawa/hwmediacodec"
)

func main() {
	fmt.Printf("Chiru hwmediacodec probe | GOOS=%s GOARCH=%s
", runtime.GOOS, runtime.GOARCH)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	capabilities, err := hwmediacodec.Probe(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "probe failed: %v
", err)
		os.Exit(1)
	}
	if len(capabilities) == 0 {
		fmt.Println("No supported hardware codec was reported by this device/runtime.")
		return
	}

	for _, capability := range capabilities {
		fmt.Printf("%+v
", capability)
	}
}
