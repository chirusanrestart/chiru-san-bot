# Go uTLS bridge for yt-dlp

Experimental replacement for the Rust/wreq bridge. It preserves the existing loopback protocol consumed by `scripts/yt-dlp-wreq.py`, so yt-dlp remains responsible for extraction, format selection and media downloads.

## Build

```sh
cd experiments/go-utls-ytdlp-bridge
go mod tidy
GOOS=android GOARCH=arm GOARM=7 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/chiru-http-bridge-android-armv7 .
GOOS=android GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/chiru-http-bridge-android-arm64 .
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o dist/chiru-http-bridge-linux-amd64 .
```

The helper binds only to loopback on an ephemeral port, requires a per-process bearer token, accepts HTTP/HTTPS targets, caps request bodies at 1 MiB and streams upstream response bodies. TLS certificate verification is not disabled.

The initial uTLS profile is the Chrome auto ClientHello. JA3/JA4 are properties calculated from the ClientHello observed on the wire; validate the emitted fingerprint with an independent local/test endpoint rather than treating a profile name as proof of a specific JA3/JA4 value.

This is an opt-in experiment. It does not change the default downloader or enable itself automatically.
