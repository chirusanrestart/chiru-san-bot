package main

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const testBridgeToken = "test-token-with-at-least-thirty-two-characters"

func encoded(value []byte) string {
	return base64.RawURLEncoding.EncodeToString(value)
}

func makeBridgeRequest(t *testing.T, token, target, method string, headers [][2]string, body []byte) *http.Request {
	t.Helper()
	headerJSON, err := json.Marshal(headers)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodPost, "/request", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		request.Header.Set("X-Chiru-Token", token)
	}
	request.Header.Set("X-Chiru-Target-URL", encoded([]byte(target)))
	request.Header.Set("X-Chiru-Target-Method", method)
	request.Header.Set("X-Chiru-Target-Headers", encoded(headerJSON))
	return request
}

func testBridgeHandler(client *http.Client) http.Handler {
	return newBridgeHandler(testBridgeToken, client)
}

func TestBridgeRejectsMissingOrInvalidToken(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Fatal("unauthenticated request reached upstream")
	}))
	defer upstream.Close()

	handler := testBridgeHandler(upstream.Client())
	for _, token := range []string{"", "wrong-token-with-at-least-thirty-two-chars"} {
		request := makeBridgeRequest(t, token, upstream.URL, http.MethodGet, nil, nil)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("token %q: status = %d, want %d", token, response.Code, http.StatusUnauthorized)
		}
	}
}

func TestBridgeRejectsInvalidURLMethodAndMetadata(t *testing.T) {
	handler := testBridgeHandler(http.DefaultClient)
	tests := []struct {
		name   string
		target string
		method string
	}{
		{name: "relative URL", target: "/video", method: http.MethodGet},
		{name: "FTP URL", target: "ftp://example.com/video", method: http.MethodGet},
		{name: "URL credentials", target: "https://user:pass@example.com/video", method: http.MethodGet},
		{name: "unsupported method", target: "https://example.com/video", method: http.MethodTrace},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			request := makeBridgeRequest(t, testBridgeToken, test.target, test.method, nil, nil)
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want %d; body=%q", response.Code, http.StatusBadRequest, response.Body.String())
			}
		})
	}

	request := makeBridgeRequest(t, testBridgeToken, "https://example.com/video", http.MethodGet, nil, nil)
	request.Header.Set("X-Chiru-Target-Headers", "%%%")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("malformed metadata status = %d, want %d", response.Code, http.StatusBadRequest)
	}
}

func TestBridgeRejectsOversizedRequestBodyAndHeaderMetadata(t *testing.T) {
	handler := testBridgeHandler(http.DefaultClient)

	largeBody := bytes.Repeat([]byte("x"), maxRequestBody+1)
	request := makeBridgeRequest(t, testBridgeToken, "https://example.com/upload", http.MethodPost, nil, largeBody)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("large body status = %d, want %d", response.Code, http.StatusRequestEntityTooLarge)
	}

	largeHeaders, err := json.Marshal([][2]string{{"X-Large", strings.Repeat("a", maxHeaderMetadata)}})
	if err != nil {
		t.Fatal(err)
	}
	request = makeBridgeRequest(t, testBridgeToken, "https://example.com/", http.MethodGet, nil, nil)
	request.Header.Set("X-Chiru-Target-Headers", encoded(largeHeaders))
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusBadRequest {
		t.Fatalf("large metadata status = %d, want %d", response.Code, http.StatusBadRequest)
	}
}

func TestBridgeForwardsAllowedHeadersAndPreservesRemoteStatus(t *testing.T) {
	var gotMarker, gotPrivate string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotMarker = r.Header.Get("X-Request-Marker")
		gotPrivate = r.Header.Get("X-Private-Hop")
		w.Header().Set("X-Upstream-Result", "preserved")
		w.Header().Set("Connection", "X-Secret-Response")
		w.Header().Set("X-Secret-Response", "must-not-leak")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = io.WriteString(w, "rate limited")
	}))
	defer upstream.Close()

	handler := testBridgeHandler(upstream.Client())
	headers := [][2]string{
		{"X-Request-Marker", "from-yt-dlp"},
		{"Connection", "X-Private-Hop"},
		{"X-Private-Hop", "must-not-forward"},
	}
	request := makeBridgeRequest(t, testBridgeToken, upstream.URL, http.MethodGet, headers, nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("local envelope status = %d, want 200", response.Code)
	}
	if response.Header().Get("X-Chiru-Remote-Status") != "429" {
		t.Fatalf("remote status = %q, want 429", response.Header().Get("X-Chiru-Remote-Status"))
	}
	if response.Header().Get("X-Upstream-Result") != "preserved" {
		t.Fatalf("upstream header not forwarded: %v", response.Header())
	}
	if response.Header().Get("X-Secret-Response") != "" {
		t.Fatalf("hop-by-hop response header leaked: %v", response.Header())
	}
	if gotMarker != "from-yt-dlp" || gotPrivate != "" {
		t.Fatalf("forwarded headers marker=%q private=%q", gotMarker, gotPrivate)
	}
	if response.Body.String() != "rate limited" {
		t.Fatalf("body = %q, want rate limited", response.Body.String())
	}
}

func TestBridgeFollowsRedirectsAndReportsFinalURL(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "/final", http.StatusFound)
			return
		}
		_, _ = io.WriteString(w, "final payload")
	}))
	defer upstream.Close()

	client, err := newUpstreamClient(nil)
	if err != nil {
		t.Fatal(err)
	}
	handler := testBridgeHandler(client)
	request := makeBridgeRequest(t, testBridgeToken, upstream.URL+"/start", http.MethodGet, nil, nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("local status = %d, want 200", response.Code)
	}
	if response.Header().Get("X-Chiru-Remote-Status") != "200" {
		t.Fatalf("remote status = %q, want 200", response.Header().Get("X-Chiru-Remote-Status"))
	}
	if !strings.HasSuffix(response.Header().Get("X-Chiru-Final-URL"), "/final") {
		t.Fatalf("final URL = %q", response.Header().Get("X-Chiru-Final-URL"))
	}
	if response.Body.String() != "final payload" {
		t.Fatalf("body = %q", response.Body.String())
	}
}

func TestBridgeLimitsRedirects(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/loop", http.StatusFound)
	}))
	defer upstream.Close()

	client, err := newUpstreamClient(nil)
	if err != nil {
		t.Fatal(err)
	}
	handler := testBridgeHandler(client)
	request := makeBridgeRequest(t, testBridgeToken, upstream.URL+"/loop", http.MethodGet, nil, nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("local status = %d, want 200", response.Code)
	}
	if response.Header().Get("X-Chiru-Remote-Status") != "302" {
		t.Fatalf("remote status = %q, want 302 after redirect limit", response.Header().Get("X-Chiru-Remote-Status"))
	}
}

func TestBridgeStreamsResponseBodyIncrementally(t *testing.T) {
	releaseSecondChunk := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			t.Fatal("upstream ResponseWriter does not support flushing")
		}
		_, _ = io.WriteString(w, "first")
		flusher.Flush()
		<-releaseSecondChunk
		_, _ = io.WriteString(w, "second")
	}))
	defer upstream.Close()

	local := httptest.NewServer(testBridgeHandler(upstream.Client()))
	defer local.Close()

	request, err := http.NewRequest(http.MethodGet, local.URL+"/request", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("X-Chiru-Token", testBridgeToken)
	request.Header.Set("X-Chiru-Target-URL", encoded([]byte(upstream.URL)))
	request.Header.Set("X-Chiru-Target-Method", http.MethodGet)
	request.Header.Set("X-Chiru-Target-Headers", encoded([]byte("[]")))

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()

	first := make([]byte, 5)
	if _, err := io.ReadFull(response.Body, first); err != nil {
		close(releaseSecondChunk)
		t.Fatalf("read first chunk: %v", err)
	}
	if string(first) != "first" {
		close(releaseSecondChunk)
		t.Fatalf("first chunk = %q, want first", first)
	}
	close(releaseSecondChunk)

	remaining, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(remaining) != "second" {
		t.Fatalf("remaining body = %q, want second", remaining)
	}
}

func TestUTLSTransportVerifiesTrustedAndUntrustedCertificates(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "secure")
	}))
	defer server.Close()

	client, err := newUpstreamClient(nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Get(server.URL); err == nil {
		t.Fatal("untrusted certificate unexpectedly succeeded")
	}

	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	trustedClient, err := newUpstreamClient(&tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	response, err := trustedClient.Get(server.URL)
	if err != nil {
		t.Fatalf("trusted TLS request failed: %v", err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if string(body) != "secure" {
		t.Fatalf("body = %q, want secure", body)
	}
}

func TestBridgeRejectsUnsafeTLSConfig(t *testing.T) {
	if _, err := newUpstreamClient(&tls.Config{InsecureSkipVerify: true}); err == nil {
		t.Fatal("insecure TLS configuration unexpectedly accepted")
	}
}

func TestBridgeResponseBodyHasNoTotalDownloadTimeout(t *testing.T) {
	client, err := newUpstreamClient(nil)
	if err != nil {
		t.Fatal(err)
	}
	if client.Timeout != 0 {
		t.Fatalf("client total timeout = %v, want 0 to permit large media streams", client.Timeout)
	}
	if _, ok := client.Transport.(*utlsTransportMarker); ok {
		t.Fatal("unexpected marker transport")
	}
}

func TestBridgeRejectsRequestBodyWhenReadLimitIsExceeded(t *testing.T) {
	handler := testBridgeHandler(http.DefaultClient)
	request := makeBridgeRequest(t, testBridgeToken, "https://example.com/upload", http.MethodPost, nil, bytes.Repeat([]byte("z"), maxRequestBody+1))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	if response.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("status = %d, want 413", response.Code)
	}
}

func TestBridgeRedirectLimitValueIsStable(t *testing.T) {
	if maxRedirects != 10 {
		t.Fatalf("maxRedirects = %d, want 10", maxRedirects)
	}
	_ = fmt.Sprintf("%d", maxRedirects)
	_ = time.Second
}
