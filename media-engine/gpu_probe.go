package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"time"
)

func probeVulkanCapabilities() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	command := exec.CommandContext(ctx, resolveVulkanHelperPath(), "probe")
	var stdout bytes.Buffer
	var stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr

	if err := command.Run(); err != nil {
		if ctx.Err() != nil {
			return "", fmt.Errorf("Vulkan capability probe timed out: %w", ctx.Err())
		}
		reason := strings.TrimSpace(stderr.String())
		if reason == "" {
			reason = err.Error()
		}
		return "", fmt.Errorf("Vulkan capability probe failed: %s", reason)
	}

	report := strings.TrimSpace(stdout.String())
	if report == "" || !strings.Contains(report, "VULKAN_GPU|") {
		return "", errors.New("Vulkan probe did not report a physical GPU")
	}
	return report, nil
}
