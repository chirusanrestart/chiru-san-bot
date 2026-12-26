package main

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/imroc/req/v3"
)

const (
	maxRequestBody   = 1 << 20
	maxHeaderMetadata = 64 << 10
)

var hopByHop = map[string]bool{
	"connection": true, "keep-alive": true, "proxy-authenticate": true,
	"proxy-authorization": true, "te": true, "trailer": true,
	"transfer-encoding": true, "upgrade": true,
}

type forwardedHeader [2]string

type bridge struct {
	token  string
	client *req.Client
}

func main() {
	token := os.Getenv("CHIRU_WREQ_TOKEN")
	if len(token) < 32 {
		log.Fatal("CHIRU_WREQ_TOKEN must contain at least 32 characters")
	}

	// req/v3 uses uTLS for the ClientHello and supports HTTP/1.1 and HTTP/2.
	// The Chrome profile is the initial compatibility profile; certificate
	// verification remains enabled by the library defaults.
	client := req.C().
		SetTLSFingerprintChrome().
		SetTimeout(0)

	b := &bridge{token: token, client: client}
	mux := http.NewServeMux()
	mux.HandleFunc("/request", b.handle)

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}
	fmt.Printf("READY %d\n", listener.Addr().(*net.TCPAddr).Port)
	if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	http.Error(w, message, status)
}

func decodeHeader(r *http.Request, name string) (string, error) {
	raw := r.Header.Get(name)
	if raw == "" {
		return "", errors.New("missing bridge metadata")
	}
	decoded, err := base64.RawURLEncoding.DecodeString(raw)
	if err != nil {
		return "", errors.New("invalid bridge metadata")
	}
	return string(decoded), nil
}

func (b *bridge) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.URL.Path != "/request" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	provided := []byte(r.Header.Get("X-Chiru-Token"))
	expected := []byte(b.token)
	if len(provided) != len(expected) || subtle.ConstantTimeCompare(provided, expected) != 1 {
		writeError(w, http.StatusUnauthorized, "bridge authentication failed")
		return
	}

	target, err := decodeHeader(r, "X-Chiru-Target-URL")
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	parsed, err := url.ParseRequestURI(target)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		writeError(w, http.StatusBadRequest, "only absolute HTTP and HTTPS URLs are supported")
		return
	}
	if parsed.User != nil {
		writeError(w, http.StatusBadRequest, "URL credentials are not supported")
		return
	}

	method := r.Header.Get("X-Chiru-Target-Method")
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodOptions:
	default:
		writeError(w, http.StatusBadRequest, "unsupported HTTP method")
		return
	}

	encodedHeaders := r.Header.Get("X-Chiru-Target-Headers")
	if encodedHeaders == "" || len(encodedHeaders) > maxHeaderMetadata {
		writeError(w, http.StatusBadRequest, "missing or oversized target headers")
		return
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(encodedHeaders)
	if err != nil || len(headerBytes) > maxHeaderMetadata {
		writeError(w, http.StatusBadRequest, "invalid or oversized target headers")
		return
	}
	var headers []forwardedHeader
	if err := json.Unmarshal(headerBytes, &headers); err != nil {
		writeError(w, http.StatusBadRequest, "invalid target header list")
		return
	}

	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBody))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "request body exceeds the 1 MiB limit")
		return
	}

	out := b.client.R().SetBody(body)
	for _, pair := range headers {
		name, value := pair[0], pair[1]
		lower := strings.ToLower(name)
		if hopByHop[lower] || lower == "host" || lower == "content-length" {
			continue
		}
		out.SetHeader(name, value)
	}

	upstream, err := out.Send(method, parsed.String())
	if err != nil {
		log.Printf("[Go uTLS] upstream request failed: %v", err)
		writeError(w, http.StatusBadGateway, "upstream request failed")
		return
	}
	defer upstream.Body.Close()

	status := upstream.StatusCode
	if status < 100 || status > 599 {
		writeError(w, http.StatusBadGateway, "invalid upstream status")
		return
	}
	for name, values := range upstream.Header {
		lower := strings.ToLower(name)
		if hopByHop[lower] || lower == "x-chiru-remote-status" || lower == "x-chiru-final-url" {
			continue
		}
		for _, value := range values {
			w.Header().Add(name, value)
		}
	}
	w.Header().Set("X-Chiru-Remote-Status", fmt.Sprintf("%d", status))
	w.Header().Set("X-Chiru-Remote-Reason", http.StatusText(status))
	finalURL := target
	if upstream.Response != nil && upstream.Response.Request != nil && upstream.Response.Request.URL != nil {
		finalURL = upstream.Response.Request.URL.String()
	}
	w.Header().Set("X-Chiru-Final-URL", finalURL)
	w.WriteHeader(http.StatusOK)

	if method != http.MethodHead {
		if _, err := io.Copy(w, upstream.Body); err != nil {
			log.Printf("[Go uTLS] response stream interrupted: %v", err)
		}
	}
}
