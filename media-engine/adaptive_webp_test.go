package main

import (
	"reflect"
	"testing"
)

func TestAdaptiveWebPQualities(t *testing.T) {
	tests := []struct {
		name     string
		request  int
		expected []int
	}{
		{name: "default video quality", request: 76, expected: []int{76, 66, 56, 46, 36, 26, 25}},
		{name: "quality already at floor", request: 25, expected: []int{25}},
		{name: "quality below floor", request: 20, expected: []int{20}},
		{name: "maximum quality", request: 100, expected: []int{100, 90, 80, 70, 60, 50, 40, 30, 25}},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			if got := adaptiveWebPQualities(testCase.request); !reflect.DeepEqual(got, testCase.expected) {
				t.Fatalf("adaptiveWebPQualities(%d) = %v, want %v", testCase.request, got, testCase.expected)
			}
		})
	}
}
