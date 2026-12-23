package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestResolveWhatsmeowDatabasePathUsesDedicatedDefault(t *testing.T) {
	t.Setenv("WHATSMEOW_DB_FILE", "")
	t.Setenv("AUTH_DB_FILE", "")

	got, err := resolveWhatsmeowDatabasePath()
	if err != nil {
		t.Fatalf("resolve dedicated Whatsmeow database path: %v", err)
	}

	want, err := filepath.Abs(filepath.Join("data", "whatsmeow.sqlite"))
	if err != nil {
		t.Fatalf("resolve expected database path: %v", err)
	}
	if got != want {
		t.Fatalf("unexpected Whatsmeow database path: got %q, want %q", got, want)
	}

	baileysPath, err := filepath.Abs(filepath.Join("data", "auth.sqlite"))
	if err != nil {
		t.Fatalf("resolve Baileys database path: %v", err)
	}
	if got == baileysPath {
		t.Fatalf("Whatsmeow default must not share Baileys database %q", baileysPath)
	}
}

func TestResolveWhatsmeowDatabasePathRejectsBaileysDatabase(t *testing.T) {
	sharedRelative := filepath.Join("test-data", "shared.sqlite")
	sharedAbsolute, err := filepath.Abs(sharedRelative)
	if err != nil {
		t.Fatalf("resolve shared database path: %v", err)
	}

	t.Setenv("WHATSMEOW_DB_FILE", sharedRelative)
	t.Setenv("AUTH_DB_FILE", sharedAbsolute)

	_, err = resolveWhatsmeowDatabasePath()
	if err == nil {
		t.Fatal("expected shared Baileys/Whatsmeow database path to be rejected")
	}
	if !strings.Contains(err.Error(), "must point to different files") {
		t.Fatalf("unexpected error for shared database path: %v", err)
	}
}

func TestResolveWhatsmeowDatabasePathCreatesParentDirectory(t *testing.T) {
	root := t.TempDir()
	whatsmeowPath := filepath.Join(root, "whatsmeow", "session.sqlite")
	baileysPath := filepath.Join(root, "baileys", "auth.sqlite")
	t.Setenv("WHATSMEOW_DB_FILE", whatsmeowPath)
	t.Setenv("AUTH_DB_FILE", baileysPath)

	got, err := resolveWhatsmeowDatabasePath()
	if err != nil {
		t.Fatalf("resolve custom Whatsmeow database path: %v", err)
	}
	if got != whatsmeowPath {
		t.Fatalf("unexpected custom database path: got %q, want %q", got, whatsmeowPath)
	}
	if _, err := filepath.Glob(filepath.Dir(got)); err != nil {
		t.Fatalf("inspect Whatsmeow database directory: %v", err)
	}
}
