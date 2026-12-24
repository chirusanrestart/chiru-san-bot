package mediacache

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
	"time"
)

const sqliteNamespace = "whatsmeow-media-cache:v1"

type recordStore interface {
	saveEntry(key string, record uploadRecord) error
	deleteEntry(key string) error
	close() error
}

type nodeSQLiteRequest struct {
	ID        uint64          `json:"id"`
	Operation string          `json:"operation"`
	Namespace string          `json:"namespace"`
	Key       string          `json:"key,omitempty"`
	Record    json.RawMessage `json:"record,omitempty"`
}

type nodeSQLiteResponse struct {
	ID      uint64                     `json:"id"`
	OK      bool                       `json:"ok"`
	Error   string                     `json:"error,omitempty"`
	Entries map[string]json.RawMessage `json:"entries,omitempty"`
}

type nodeSQLiteRecordStore struct {
	reader *bufio.Reader
	writer *bufio.Writer
	mu     sync.Mutex
	nextID uint64
}

// OpenNodeSQLite connects the media cache to a Node.js process that owns the
// database through node:sqlite. input receives Node responses and output sends
// JSON-line requests to Node. The streams must be dedicated to this protocol.
func OpenNodeSQLite(input io.Reader, output io.Writer) (*Cache, error) {
	if input == nil || output == nil {
		return nil, errors.New("Node SQLite bridge input and output are required")
	}

	store := &nodeSQLiteRecordStore{
		reader: bufio.NewReader(input),
		writer: bufio.NewWriter(output),
	}
	entries, err := store.loadEntries()
	if err != nil {
		return nil, fmt.Errorf("load media cache through Node SQLite: %w", err)
	}

	cache := &Cache{
		entries: entries,
		now:     time.Now,
		locks:   make(map[string]*keyedMutex),
		store:   store,
	}
	if err := cache.PruneExpired(); err != nil {
		return nil, fmt.Errorf("prune expired Node SQLite media cache entries: %w", err)
	}
	return cache, nil
}

// OpenNodeSQLiteFromStdio uses stdin for Node responses and stdout for
// requests. Go logs must use stderr while this bridge is active.
func OpenNodeSQLiteFromStdio() (*Cache, error) {
	return OpenNodeSQLite(os.Stdin, os.Stdout)
}

func (s *nodeSQLiteRecordStore) loadEntries() (map[string]uploadRecord, error) {
	response, err := s.request(nodeSQLiteRequest{Operation: "load"})
	if err != nil {
		return nil, err
	}

	entries := make(map[string]uploadRecord, len(response.Entries))
	for key, raw := range response.Entries {
		var record uploadRecord
		if err := json.Unmarshal(raw, &record); err != nil {
			return nil, fmt.Errorf("decode Node SQLite cache row %q: %w", key, err)
		}
		entries[key] = record
	}
	return entries, nil
}

func (s *nodeSQLiteRecordStore) saveEntry(key string, record uploadRecord) error {
	raw, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("encode Node SQLite media cache record: %w", err)
	}
	_, err = s.request(nodeSQLiteRequest{
		Operation: "save",
		Key:       key,
		Record:    raw,
	})
	if err != nil {
		return fmt.Errorf("save media cache record through Node SQLite: %w", err)
	}
	return nil
}

func (s *nodeSQLiteRecordStore) deleteEntry(key string) error {
	_, err := s.request(nodeSQLiteRequest{
		Operation: "delete",
		Key:       key,
	})
	if err != nil {
		return fmt.Errorf("delete media cache record through Node SQLite: %w", err)
	}
	return nil
}

func (s *nodeSQLiteRecordStore) request(request nodeSQLiteRequest) (nodeSQLiteResponse, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.nextID++
	request.ID = s.nextID
	request.Namespace = sqliteNamespace

	encoded, err := json.Marshal(request)
	if err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("encode Node SQLite bridge request: %w", err)
	}
	if _, err := s.writer.Write(encoded); err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("write Node SQLite bridge request: %w", err)
	}
	if err := s.writer.WriteByte('\n'); err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("terminate Node SQLite bridge request: %w", err)
	}
	if err := s.writer.Flush(); err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("flush Node SQLite bridge request: %w", err)
	}

	line, err := s.reader.ReadBytes('\n')
	if err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("read Node SQLite bridge response: %w", err)
	}
	var response nodeSQLiteResponse
	if err := json.Unmarshal(line, &response); err != nil {
		return nodeSQLiteResponse{}, fmt.Errorf("decode Node SQLite bridge response: %w", err)
	}
	if response.ID != request.ID {
		return nodeSQLiteResponse{}, fmt.Errorf(
			"Node SQLite bridge response ID mismatch: got %d, want %d",
			response.ID, request.ID,
		)
	}
	if !response.OK {
		if response.Error == "" {
			response.Error = "Node SQLite operation failed"
		}
		return nodeSQLiteResponse{}, errors.New(response.Error)
	}
	return response, nil
}

// The Node process owns the streams and database, so closing the cache must
// not close stdin/stdout or terminate the parent process.
func (s *nodeSQLiteRecordStore) close() error {
	return nil
}
