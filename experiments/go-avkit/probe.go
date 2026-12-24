package main

import (
	"fmt"
	"runtime"

	_ "github.com/go-avkit/avkit/container"
	_ "github.com/go-avkit/decode"
)

func main() {
	fmt.Printf("Chiru go-avkit software decoder probe | GOOS=%s GOARCH=%s\n", runtime.GOOS, runtime.GOARCH)
	fmt.Println("Pure-Go container and decoder packages linked successfully.")
	fmt.Println("Runtime decode support still requires real MP4/WebM fixtures and device benchmarks.")
}
