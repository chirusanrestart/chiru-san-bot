package main

import (
	"strconv"
	"testing"
)

func TestParseProbeArgsUsesBoundedDefault(t *testing.T) {
	input, frames, err := parseProbeArgs([]string{"video with spaces.mp4"})
	if err != nil {
		t.Fatalf("parseProbeArgs returned error: %v", err)
	}
	if input != "video with spaces.mp4" {
		t.Fatalf("input path changed: got %q", input)
	}
	if frames != defaultProbeMaxFrames {
		t.Fatalf("default frame limit = %d, want %d", frames, defaultProbeMaxFrames)
	}
}

func TestParseProbeArgsAcceptsExplicitLimit(t *testing.T) {
	_, frames, err := parseProbeArgs([]string{"clip.webm", "240"})
	if err != nil {
		t.Fatalf("parseProbeArgs returned error: %v", err)
	}
	if frames != 240 {
		t.Fatalf("frame limit = %d, want 240", frames)
	}
}

func TestParseProbeArgsRejectsUnsafeLimits(t *testing.T) {
	for _, value := range []string{"0", "-1", "301", "many"} {
		t.Run(value, func(t *testing.T) {
			if _, _, err := parseProbeArgs([]string{"clip.mp4", value}); err == nil {
				t.Fatalf("parseProbeArgs accepted invalid frame limit %q", value)
			}
		})
	}
}

func TestParseProbeArgsRejectsMissingOrExtraArguments(t *testing.T) {
	cases := [][]string{
		nil,
		{"clip.mp4", "10", "extra"},
		{"   "},
	}
	for index, args := range cases {
		t.Run(strconv.Itoa(index), func(t *testing.T) {
			if _, _, err := parseProbeArgs(args); err == nil {
				t.Fatalf("parseProbeArgs accepted invalid arguments: %#v", args)
			}
		})
	}
}
