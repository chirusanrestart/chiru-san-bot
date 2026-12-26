package main

import (
	"encoding/base64"
	"fmt"
	"io"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/imroc/req/v3"
)

func TestHandleRejectsMissingToken(t *testing.T) {
	b := &bridge{token: "01234567890123456789012345678901", client: req.C()}
	r := httptest.NewRequest(http.MethodPost, "/request", nil)
	w := httptest.NewRecorder()
	b.handle(w, r)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want %d", w.Code, http.StatusUnauthorized)
	}
}

func TestHandleForwardsAndStreamsResponse(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		if got := r.Header.Get("X-Test"); got != "bridge" {
			t.Errorf("X-Test = %q, want bridge", got)
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.WriteHeader(http.StatusPartialContent)
		_, _ = io.WriteString(w, "streamed-body")
	}))
	defer upstream.Close()

	b := &bridge{token: "01234567890123456789012345678901", client: req.C()}
	headers, _ := encodeTestHeaders(t, [][2]string{{"X-Test", "bridge"}})
	r := httptest.NewRequest(http.MethodPost, "/request", nil)
	r.Header.Set("X-Chiru-Token", b.token)
	r.Header.Set("X-Chiru-Target-URL", base64.RawURLEncoding.EncodeToString([]byte(upstream.URL+"/media")))
	r.Header.Set("X-Chiru-Target-Method", http.MethodGet)
	r.Header.Set("X-Chiru-Target-Headers", headers)

	w := httptest.NewRecorder()
	b.handle(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("local status = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	if got := w.Header().Get("X-Chiru-Remote-Status"); got != fmt.Sprint(http.StatusPartialContent) {
		t.Fatalf("remote status = %q, want 206", got)
	}
	if got := w.Body.String(); got != "streamed-body" {
		t.Fatalf("body = %q, want streamed-body", got)
	}
}

func encodeTestHeaders(t *testing.T, headers [][2]string) (string, error) {
	t.Helper()
	data, err := json.Marshal(headers)
	if err != nil {
		t.Fatal(err)
	}
	return base64.RawURLEncoding.EncodeToString(data), nil
}
