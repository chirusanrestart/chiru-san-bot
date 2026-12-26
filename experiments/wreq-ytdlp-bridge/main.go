package main

import (
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"time"
)

func run() error {
	token := os.Getenv("CHIRU_WREQ_TOKEN")
	if err := validateBridgeToken(token); err != nil {
		return err
	}
	client, err := newUpstreamClient(nil)
	if err != nil {
		return err
	}

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("listen on loopback: %w", err)
	}
	server := &http.Server{
		Handler:           newBridgeHandler(token, client),
		ReadHeaderTimeout: 10 * time.Second,
	}
	port := listener.Addr().(*net.TCPAddr).Port
	if _, err := fmt.Fprintf(os.Stdout, "READY %d
", port); err != nil {
		_ = listener.Close()
		return fmt.Errorf("write ready signal: %w", err)
	}
	if err := os.Stdout.Sync(); err != nil {
		_ = listener.Close()
		return fmt.Errorf("flush ready signal: %w", err)
	}
	log.Printf("[Chiru uTLS] loopback bridge ready on 127.0.0.1:%d", port)

	err = server.Serve(listener)
	if errors.Is(err, http.ErrServerClosed) {
		return nil
	}
	return err
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
