package mediacache

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

const sqliteNamespace = "whatsmeow-media-cache:v1"

type recordStore interface {
	saveEntry(key string, record uploadRecord) error
	deleteEntry(key string) error
	close() error
}

type sqliteRecordStore struct {
	db *sql.DB
}

// OpenSQLite uses the bot's existing SQLite database and its gacha_records
// table. It does not create a second database or modify other namespaces.
func OpenSQLite(databasePath string) (*Cache, error) {
	if strings.TrimSpace(databasePath) == "" {
		return nil, errors.New("SQLite database path cannot be empty")
	}
	if databasePath == ":memory:" {
		return nil, errors.New("shared bot SQLite cache requires a persistent database path")
	}

	absolutePath, err := filepath.Abs(databasePath)
	if err != nil {
		return nil, fmt.Errorf("resolve bot SQLite path: %w", err)
	}
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o700); err != nil {
		return nil, fmt.Errorf("create bot SQLite directory: %w", err)
	}

	dsn := "file:" + filepath.ToSlash(absolutePath) +
		"?_busy_timeout=5000&_journal_mode=WAL&_synchronous=FULL"
	db, err := sql.Open("sqlite3", dsn)
	if err != nil {
		return nil, fmt.Errorf("open bot SQLite database: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	fail := func(err error) (*Cache, error) {
		_ = db.Close()
		return nil, err
	}
	if err := db.Ping(); err != nil {
		return fail(fmt.Errorf("connect to bot SQLite database: %w", err))
	}
	if _, err := db.Exec("PRAGMA busy_timeout = 5000"); err != nil {
		return fail(fmt.Errorf("configure SQLite busy timeout: %w", err))
	}
	var journalMode string
	if err := db.QueryRow("PRAGMA journal_mode = WAL").Scan(&journalMode); err != nil {
		return fail(fmt.Errorf("enable SQLite WAL: %w", err))
	}
	if !strings.EqualFold(journalMode, "wal") {
		return fail(fmt.Errorf("bot SQLite did not enable WAL (mode: %s)", journalMode))
	}
	if _, err := db.Exec("PRAGMA synchronous = FULL"); err != nil {
		return fail(fmt.Errorf("configure SQLite synchronous mode: %w", err))
	}

	// This is the same schema already created by src/services/gachaDatabase.js.
	if _, err := db.Exec(
		"CREATE TABLE IF NOT EXISTS gacha_records (" +
			"namespace TEXT NOT NULL, record_key TEXT NOT NULL, data_json TEXT NOT NULL, " +
			"PRIMARY KEY (namespace, record_key)) WITHOUT ROWID",
	); err != nil {
		return fail(fmt.Errorf("ensure shared bot SQLite table: %w", err))
	}
	if err := os.Chmod(absolutePath, 0o600); err != nil {
		return fail(fmt.Errorf("secure bot SQLite database permissions: %w", err))
	}

	cache := &Cache{
		entries: make(map[string]uploadRecord),
		now:     time.Now,
		locks:   make(map[string]*keyedMutex),
		store:   &sqliteRecordStore{db: db},
	}
	rows, err := db.Query(
		"SELECT record_key, data_json FROM gacha_records WHERE namespace = ?",
		sqliteNamespace,
	)
	if err != nil {
		return fail(fmt.Errorf("load media cache from bot SQLite: %w", err))
	}
	for rows.Next() {
		var key, raw string
		if err := rows.Scan(&key, &raw); err != nil {
			_ = rows.Close()
			return fail(fmt.Errorf("read media cache row: %w", err))
		}
		var record uploadRecord
		if err := json.Unmarshal([]byte(raw), &record); err != nil {
			_ = rows.Close()
			return fail(fmt.Errorf("decode media cache row %q: %w", key, err))
		}
		cache.entries[key] = record
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return fail(fmt.Errorf("iterate media cache rows: %w", err))
	}
	if err := rows.Close(); err != nil {
		return fail(fmt.Errorf("close media cache rows: %w", err))
	}
	return cache, nil
}

// OpenSQLiteFromEnv follows the Node bot's GACHA_DB_FILE setting and default.
func OpenSQLiteFromEnv() (*Cache, error) {
	databasePath := strings.TrimSpace(os.Getenv("GACHA_DB_FILE"))
	if databasePath == "" {
		legacyPath := strings.TrimSpace(os.Getenv("GACHA_DATA_FILE"))
		if legacyPath == "" {
			legacyPath = strings.TrimSpace(os.Getenv("MULTIGACHA_DATA_FILE"))
		}
		if legacyPath != "" {
			databasePath = legacyPath
			if strings.HasSuffix(strings.ToLower(databasePath), ".json") {
				databasePath = databasePath[:len(databasePath)-len(".json")] + ".sqlite"
			}
		} else {
			databasePath = filepath.Join("data", "gacha.sqlite")
		}
	}
	return OpenSQLite(databasePath)
}

func (s *sqliteRecordStore) saveEntry(key string, record uploadRecord) error {
	raw, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("encode SQLite media cache record: %w", err)
	}
	_, err = s.db.Exec(
		"INSERT INTO gacha_records (namespace, record_key, data_json) VALUES (?, ?, ?) "+
			"ON CONFLICT(namespace, record_key) DO UPDATE SET data_json = excluded.data_json",
		sqliteNamespace, key, string(raw),
	)
	if err != nil {
		return fmt.Errorf("save media cache record to bot SQLite: %w", err)
	}
	return nil
}

func (s *sqliteRecordStore) deleteEntry(key string) error {
	if _, err := s.db.Exec(
		"DELETE FROM gacha_records WHERE namespace = ? AND record_key = ?",
		sqliteNamespace, key,
	); err != nil {
		return fmt.Errorf("delete media cache record from bot SQLite: %w", err)
	}
	return nil
}

func (s *sqliteRecordStore) close() error {
	return s.db.Close()
}
