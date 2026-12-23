package main

import (
	"context"
	"os"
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
	info, err := os.Stat(filepath.Dir(got))
	if err != nil {
		t.Fatalf("stat Whatsmeow database directory: %v", err)
	}
	if !info.IsDir() {
		t.Fatalf("Whatsmeow database parent is not a directory: %q", filepath.Dir(got))
	}
}

func TestWhatsmeowSessionStoreCreatesOnlyItsDedicatedDatabase(t *testing.T) {
	root := t.TempDir()
	whatsmeowPath := filepath.Join(root, "whatsmeow", "session.sqlite")
	baileysPath := filepath.Join(root, "baileys", "auth.sqlite")
	t.Setenv("WHATSMEOW_DB_FILE", whatsmeowPath)
	t.Setenv("AUTH_DB_FILE", baileysPath)

	databasePath, err := resolveWhatsmeowDatabasePath()
	if err != nil {
		t.Fatalf("resolve Whatsmeow database path: %v", err)
	}

	container, err := sqlstore.New(context.Background(), "sqlite3", sqliteDSN(databasePath), nil)
	if err != nil {
		t.Fatalf("initialize Whatsmeow SQLStore: %v", err)
	}
	if err := container.Close(); err != nil {
		t.Fatalf("close Whatsmeow SQLStore: %v", err)
	}

	header := make([]byte, 16)
	file, err := os.Open(whatsmeowPath)
	if err != nil {
		t.Fatalf("open dedicated Whatsmeow database: %v", err)
	}
	_, readErr := file.Read(header)
	closeErr := file.Close()
	if readErr != nil {
		t.Fatalf("read SQLite header: %v", readErr)
	}
	if closeErr != nil {
		t.Fatalf("close dedicated database file: %v", closeErr)
	}
	if string(header) != "SQLite format 3\\x00" {
		t.Fatalf("Whatsmeow SQLStore did not create a SQLite database; header: %q", header)
	}

	if _, err := os.Stat(baileysPath); !os.IsNotExist(err) {
		t.Fatalf("Whatsmeow must not create or modify the Baileys database at %q (stat error: %v)", baileysPath, err)
	}
}
