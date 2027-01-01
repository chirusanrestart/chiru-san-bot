package main

import (
	"reflect"
	"testing"
)

func TestAdaptiveGIFWebPQualities(t *testing.T) {
	tests := []struct {
		name     string
		request  int
		expected []int
	}{
		{name: "default GIF quality", request: 76, expected: []int{76, 66, 56, 46, 36, 26, 25}},
		{name: "quality already at floor", request: 25, expected: []int{25}},
		{name: "quality below floor", request: 20, expected: []int{20}},
		{name: "maximum quality", request: 100, expected: []int{100, 90, 80, 70, 60, 50, 40, 30, 25}},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			if got := adaptiveGIFWebPQualities(testCase.request); !reflect.DeepEqual(got, testCase.expected) {
				t.Fatalf("adaptiveGIFWebPQualities(%d) = %v, want %v", testCase.request, got, testCase.expected)
			}
		})
	}
}

func TestVideoAdaptiveWebPQualitiesAreBounded(t *testing.T) {
	tests := []struct {
		name     string
		request  int
		expected []int
	}{
		{name: "normal video quality", request: 76, expected: []int{76, 66, 56, 46}},
		{name: "maximum quality", request: 100, expected: []int{100, 90, 80, 70}},
		{name: "at floor", request: 25, expected: []int{25}},
		{name: "below floor is preserved", request: 20, expected: []int{20}},
		{name: "clamps high input", request: 110, expected: []int{100, 90, 80, 70}},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			got := videoAdaptiveWebPQualities(testCase.request)
			if !reflect.DeepEqual(got, testCase.expected) {
				t.Fatalf("videoAdaptiveWebPQualities(%d) = %v, want %v", testCase.request, got, testCase.expected)
			}
			if len(got) > 4 {
				t.Fatalf("video quality ladder has %d attempts, maximum is 4", len(got))
			}
		})
	}
}
