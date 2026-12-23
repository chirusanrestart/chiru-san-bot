package mediacache

import (
	"context"
	"database/sql"
	"crypto/sha256"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"go.mau.fi/whatsmeow"
)

func TestSQLiteBackendSharesBotGachaRecordsTable(t *testing.T) {
	databasePath := os.Getenv("CHIRU_SHARED_SQLITE_TEST_PATH")
	if databasePath == "" {
		databasePath = filepath.Join(t.TempDir(), "data", "gacha.sqlite")
		if err := os.MkdirAll(filepath.Dir(databasePath), 0o700); err != nil {
			t.Fatal(err)
		}
		seed, err := sql.Open("sqlite3", databasePath)
		if err != nil {
			t.Fatal(err)
		}
		_, err = seed.Exec(
			"CREATE TABLE gacha_records (namespace TEXT NOT NULL, record_key TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY (namespace, record_key)) WITHOUT ROWID",
		)
		if err == nil {
			_, err = seed.Exec(
				"INSERT INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?)",
				"gacha", "existing-node-record", `{"owner":"node"}`,
			)
		}
		if closeErr := seed.Close(); err == nil {
			err = closeErr
		}
		if err != nil {
			t.Fatal(err)
		}
	}

	verificationDB, err := sql.Open("sqlite3", databasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer verificationDB.Close()
	var existing string
	if err := verificationDB.QueryRow(
		"SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?",
		"gacha", "existing-node-record",
	).Scan(&existing); err != nil {
		t.Fatalf("expected existing Node bot row before Go opens the DB: %v", err)
	}
	if existing != `{"owner":"node"}` {
		t.Fatalf("unexpected pre-existing Node row: %s", existing)
	}

	cache, err := OpenSQLite(databasePath)
	if err != nil {
		t.Fatal(err)
	}
	scope := "15551234567@s.whatsapp.net"
	data := []byte("processed image bytes")
	key := KeyFor(scope, KindImage, data)
	uploader := &allMediaUploader{}
	message, err := cache.UploadMedia(context.Background(), uploader, scope, KindImage, key, data, MediaOptions{
		Mimetype: "image/jpeg",
		Caption:  "SQLite interop",
	})
	if err != nil {
		t.Fatal(err)
	}
	if message.GetImageMessage() == nil {
		t.Fatal("expected ImageMessage from SQLite-backed cache")
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	reopened, err := OpenSQLite(databasePath)
	if err != nil {
		t.Fatal(err)
	}
	cached, err := reopened.GetMediaMessage(scope, KindImage, key, MediaOptions{Caption: "second recipient"})
	if err != nil {
		t.Fatal(err)
	}
	if cached.GetImageMessage().GetCaption() != "second recipient" {
		t.Fatal("per-send caption was not applied after SQLite reload")
	}
	if err := reopened.Close(); err != nil {
		t.Fatal(err)
	}

	var mediaJSON string
	if err := verificationDB.QueryRow(
		"SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?",
		sqliteNamespace, cacheEntryIDForTest(scope, KindImage, key),
	).Scan(&mediaJSON); err != nil {
		t.Fatalf("Node-compatible gacha_records row missing: %v", err)
	}
	var persisted uploadRecord
	if err := json.Unmarshal([]byte(mediaJSON), &persisted); err != nil {
		t.Fatal(err)
	}
	if persisted.URL == "" || len(persisted.MediaKey) != 32 {
		t.Fatal("SQLite row did not preserve WhatsApp upload metadata")
	}

	var integrity string
	if err := verificationDB.QueryRow("PRAGMA integrity_check").Scan(&integrity); err != nil {
		t.Fatal(err)
	}
	if integrity != "ok" {
		t.Fatalf("SQLite integrity_check = %q", integrity)
	}
}

func cacheEntryIDForTest(scope string, kind MediaKind, key string) string {
	entryID, err := mediaEntryID(scope, kind, key)
	if err != nil {
		panic(err)
	}
	return entryID
}

func TestSQLiteBackendDoesNotOverwriteOtherNamespaces(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "gacha.sqlite")
	db, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(
		"CREATE TABLE gacha_records (namespace TEXT NOT NULL, record_key TEXT NOT NULL, data_json TEXT NOT NULL, PRIMARY KEY (namespace, record_key)) WITHOUT ROWID",
	)
	if err == nil {
		_, err = db.Exec(
			"INSERT INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?)",
			"gacha", "furina", `{"level":99}`,
		)
	}
	if closeErr := db.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		t.Fatal(err)
	}

	cache, err := OpenSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	data := []byte("sticker bytes")
	scope := "account"
	key := KeyFor(scope, KindSticker, data)
	if _, err := cache.UploadMedia(context.Background(), &allMediaUploader{}, scope, KindSticker, key, data, MediaOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	check, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	defer check.Close()
	var raw string
	if err := check.QueryRow(
		"SELECT data_json FROM gacha_records WHERE namespace = ? AND record_key = ?",
		"gacha", "furina",
	).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var preserved map[string]int
	if err := json.Unmarshal([]byte(raw), &preserved); err != nil {
		t.Fatal(err)
	}
	if preserved["level"] != 99 {
		t.Fatalf("existing gacha row changed: %s", raw)
	}
	if _, err := check.Exec(
		"SELECT 1 FROM gacha_records WHERE namespace = ? LIMIT 1",
		sqliteNamespace,
	); err != nil {
		t.Fatal(err)
	}
	_ = sha256.Size
	_ = whatsmeow.MediaImage
}
