package main

import (
	"bytes"
	"crypto/subtle"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	utls "github.com/refraction-networking/utls"
)

const (
	maxRequestBody   = 1 << 20
	maxHeaderMetadata = 64 << 10
	maxRedirects     = 10
	maxMethodLength  = 16
)

var hopByHopHeaders = map[string]struct{}{
	"connection":          {},
	"keep-alive":          {},
	"proxy-authenticate":  {},
	"proxy-authorization": {},
	"proxy-connection":    {},
	"te":                  {},
	"trailer":             {},
	"transfer-encoding":   {},
	"upgrade":             {},
}

func newUpstreamClient(config *tls.Config) (*http.Client, error) {
	tlsConfig := &tls.Config{MinVersion: tls.VersionTLS12}
	if config != nil {
		tlsConfig = config.Clone()
	}
	if tlsConfig.InsecureSkipVerify {
		return nil, errors.New("TLS certificate verification cannot be disabled")
	}
	if tlsConfig.MinVersion == 0 {
		tlsConfig.MinVersion = tls.VersionTLS12
	}
	if tlsConfig.MinVersion < tls.VersionTLS12 {
		return nil, errors.New("TLS versions below 1.2 are not supported")
	}

	transport := &utls.Transport{
		ClientHelloID:          utls.HelloChrome_Auto,
		TLSConfig:              tlsConfig,
		TLSHandshakeTimeout:    30 * time.Second,
		ResponseHeaderTimeout:  30 * time.Second,
		IdleConnTimeout:        90 * time.Second,
		MaxIdleConns:            64,
		MaxIdleConnsPerHost:     8,
	}
	return &http.Client{
		Transport: transport,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}, nil
}

func newBridgeHandler(token string, client *http.Client) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		serveBridgeRequest(writer, request, token, client)
	})
}

func serveBridgeRequest(writer http.ResponseWriter, request *http.Request, token string, client *http.Client) {
	if request.Method != http.MethodPost || request.URL.Path != "/request" {
		http.NotFound(writer, request)
		return
	}
	if len(token) < 32 {
		http.Error(writer, "bridge is not configured", http.StatusServiceUnavailable)
		return
	}

	suppliedToken := request.Header.Get("X-Chiru-Token")
	if !tokensMatch(suppliedToken, token) {
		http.Error(writer, "bridge authentication failed", http.StatusUnauthorized)
		return
	}
	if client == nil {
		http.Error(writer, "bridge transport is not configured", http.StatusServiceUnavailable)
		return
	}

	target, err := decodeMetadata(request.Header.Get("X-Chiru-Target-URL"), maxHeaderMetadata)
	if err != nil {
		http.Error(writer, "invalid target URL metadata", http.StatusBadRequest)
		return
	}
	method := request.Header.Get("X-Chiru-Target-Method")
	if len(method) == 0 || len(method) > maxMethodLength {
		http.Error(writer, "missing or invalid target method", http.StatusBadRequest)
		return
	}
	method = strings.ToUpper(method)
	if !supportedMethod(method) {
		http.Error(writer, "unsupported HTTP method", http.StatusBadRequest)
		return
	}

	targetURL, err := parseTargetURL(string(target))
	if err != nil {
		http.Error(writer, "only absolute HTTP and HTTPS URLs without embedded credentials are supported", http.StatusBadRequest)
		return
	}

	headerBytes, err := decodeMetadata(request.Header.Get("X-Chiru-Target-Headers"), maxHeaderMetadata)
	if err != nil || len(headerBytes) > maxHeaderMetadata {
		http.Error(writer, "invalid or oversized target headers", http.StatusBadRequest)
		return
	}
	var forwardedHeaders [][2]string
	if err := json.Unmarshal(headerBytes, &forwardedHeaders); err != nil {
		http.Error(writer, "invalid target header list", http.StatusBadRequest)
		return
	}
	for _, header := range forwardedHeaders {
		if !validHeaderName(header[0]) || !validHeaderValue(header[1]) {
			http.Error(writer, "invalid target header", http.StatusBadRequest)
			return
		}
	}

	body, err := io.ReadAll(io.LimitReader(request.Body, maxRequestBody+1))
	if err != nil {
		http.Error(writer, "could not read request body", http.StatusBadRequest)
		return
	}
	if len(body) > maxRequestBody {
		http.Error(writer, "request body exceeds the 1 MiB limit", http.StatusRequestEntityTooLarge)
		return
	}

	outgoing, err := http.NewRequestWithContext(request.Context(), method, targetURL.String(), bytes.NewReader(body))
	if err != nil {
		http.Error(writer, "could not create upstream request", http.StatusBadRequest)
		return
	}
	connectionHeaders := connectionHeaderNames(forwardedHeaders)
	for _, header := range forwardedHeaders {
		name := http.CanonicalHeaderKey(header[0])
		lowerName := strings.ToLower(name)
		if _, isHopByHop := hopByHopHeaders[lowerName]; isHopByHop {
			continue
		}
		if _, namedByConnection := connectionHeaders[lowerName]; namedByConnection {
			continue
		}
		if lowerName == "host" || lowerName == "content-length" ||
			lowerName == "x-chiru-token" || strings.HasPrefix(lowerName, "x-chiru-target-") {
			continue
		}
		outgoing.Header.Add(name, header[1])
	}
	if outgoing.Header.Get("Accept-Encoding") == "" {
		outgoing.Header.Set("Accept-Encoding", "identity")
	}

	upstream, err := client.Do(outgoing)
	if err != nil {
		log.Printf("[Chiru uTLS] upstream request failed: %v", err)
		http.Error(writer, "upstream request failed", http.StatusBadGateway)
		return
	}
	defer upstream.Body.Close()

	finalURL := targetURL.String()
	if upstream.Request != nil && upstream.Request.URL != nil {
		finalURL = upstream.Request.URL.String()
	}
	copyResponseHeaders(writer.Header(), upstream.Header)
	writer.Header().Set("X-Chiru-Remote-Status", strconv.Itoa(upstream.StatusCode))
	writer.Header().Set("X-Chiru-Final-URL", finalURL)

	writer.WriteHeader(http.StatusOK)
	if err := streamResponseBody(writer, upstream.Body); err != nil {
		log.Printf("[Chiru uTLS] response stream ended with an error: %v", err)
	}
}

func streamResponseBody(writer http.ResponseWriter, body io.Reader) error {
	flusher, canFlush := writer.(http.Flusher)
	buffer := make([]byte, 32<<10)
	emptyReads := 0
	for {
		n, readErr := body.Read(buffer)
		if n > 0 {
			emptyReads = 0
			written, writeErr := writer.Write(buffer[:n])
			if writeErr != nil {
				return writeErr
			}
			if written != n {
				return io.ErrShortWrite
			}
			if canFlush {
				flusher.Flush()
			}
		} else if readErr == nil {
			emptyReads++
			if emptyReads >= 100 {
				return io.ErrNoProgress
			}
		}
		if readErr != nil {
			if errors.Is(readErr, io.EOF) {
				return nil
			}
			return readErr
		}
	}
}

func tokensMatch(supplied, expected string) bool {
	if len(supplied) != len(expected) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(supplied), []byte(expected)) == 1
}

func decodeMetadata(value string, limit int) ([]byte, error) {
	if value == "" || len(value) > base64.RawURLEncoding.EncodedLen(limit)+4 {
		return nil, errors.New("metadata is missing or oversized")
	}
	decoded, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return nil, err
	}
	if len(decoded) > limit {
		return nil, errors.New("metadata is oversized")
	}
	return decoded, nil
}

func parseTargetURL(value string) (*url.URL, error) {
	parsed, err := url.Parse(value)
	if err != nil {
		return nil, err
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	if (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Host == "" || parsed.Hostname() == "" || parsed.Opaque != "" {
		return nil, errors.New("unsupported target URL")
	}
	if parsed.User != nil {
		return nil, errors.New("URL credentials are not allowed")
	}
	parsed.Fragment = ""
	return parsed, nil
}

func supportedMethod(method string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodOptions:
		return true
	default:
		return false
	}
}

func validHeaderName(name string) bool {
	if name == "" {
		return false
	}
	for i := 0; i < len(name); i++ {
		ch := name[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
			(ch >= '0' && ch <= '9') || strings.ContainsRune("!#$%&'*+-.^_`|~", rune(ch))) {
			return false
		}
	}
	return true
}

func validHeaderValue(value string) bool {
	for i := 0; i < len(value); i++ {
		ch := value[i]
		if ch == '\r' || ch == '\n' || (ch < 0x20 && ch != '\t') || ch == 0x7f {
			return false
		}
	}
	return true
}

func connectionHeaderNames(headers [][2]string) map[string]struct{} {
	names := make(map[string]struct{})
	for _, header := range headers {
		if strings.EqualFold(header[0], "Connection") {
			for _, name := range strings.Split(header[1], ",") {
				name = strings.ToLower(strings.TrimSpace(name))
				if name != "" {
					names[name] = struct{}{}
				}
			}
		}
	}
	return names
}

func copyResponseHeaders(destination, source http.Header) {
	connectionHeaders := make(map[string]struct{})
	for _, value := range source.Values("Connection") {
		for _, name := range strings.Split(value, ",") {
			name = strings.ToLower(strings.TrimSpace(name))
			if name != "" {
				connectionHeaders[name] = struct{}{}
			}
		}
	}
	for name, values := range source {
		lowerName := strings.ToLower(name)
		if _, isHopByHop := hopByHopHeaders[lowerName]; isHopByHop {
			continue
		}
		if _, namedByConnection := connectionHeaders[lowerName]; namedByConnection {
			continue
		}
		if lowerName == "x-chiru-remote-status" || lowerName == "x-chiru-final-url" {
			continue
		}
		for _, value := range values {
			destination.Add(name, value)
		}
	}
}

func validateBridgeToken(token string) error {
	if len(token) < 32 {
		return fmt.Errorf("CHIRU_WREQ_TOKEN must contain at least 32 characters")
	}
	return nil
}
