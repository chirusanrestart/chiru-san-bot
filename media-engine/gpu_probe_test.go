package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestProbeVulkanCapabilitiesReturnsPhysicalDeviceReport(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "fake-vulkan")
	script := "#!/bin/sh\n[ \"$1\" = \"probe\" ] || exit 8\nprintf '%s\\n' 'VULKAN_GPU|PowerVR Test|api=1.3.0|compute_queue=1|video_queue_ext=1|video_decode_queue_ext=1|h264_decode_ext=1|h264_decode_queue=1|h264_baseline_420_8bit=0|h264_main_420_8bit=0|h264_high_420_8bit=1|h264_decode_ready=1|h264_high_max_level=41|h264_high_max_extent=1920x1080
VULKAN_VIDEO_H264_READY|PowerVR Test'\n"
	if err := os.WriteFile(helper, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", helper)

	report, err := probeVulkanCapabilities()
	if err != nil {
		t.Fatalf("probeVulkanCapabilities returned error: %v", err)
	}
	if !strings.Contains(report, "VULKAN_GPU|PowerVR Test") ||
		!strings.Contains(report, "compute_queue=1") ||
		!strings.Contains(report, "h264_high_420_8bit=1") || !strings.Contains(report, "h264_decode_ready=1") || !strings.Contains(report, "VULKAN_VIDEO_H264_READY|PowerVR Test") {
		t.Fatalf("unexpected Vulkan capability report: %q", report)
	}
}

func TestProbeVulkanCapabilitiesFailsWhenHelperIsMissing(t *testing.T) {
	t.Setenv("CHIRU_MEDIA_VULKAN_BIN", filepath.Join(t.TempDir(), "missing-helper"))
	if _, err := probeVulkanCapabilities(); err == nil {
		t.Fatal("expected a missing Vulkan helper to fail instead of falling back")
	}
}
