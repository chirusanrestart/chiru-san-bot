package mediacache

import (
	"encoding/json"
	"net"
	"os"
	"testing"
	"time"
)

type bridgeTestRequest struct {
	ID        uint64          `json:"id"`
	Operation string          `json:"operation"`
	Namespace string          `json:"namespace"`
	Key       string          `json:"key,omitempty"`
	Record    json.RawMessage `json:"record,omitempty"`
}

type bridgeTestResponse struct {
	ID      uint64                     `json:"id"`
	OK      bool                       `json:"ok"`
	Error   string                     `json:"error,omitempty"`
	Entries map[string]json.RawMessage `json:"entries,omitempty"`
}

func TestNodeSQLiteBridgeWireProtocol(t *testing.T) {
	client, server := net.Pipe()
	serverResult := make(chan map[string]json.RawMessage, 1)
	serverError := make(chan error, 1)

	go func() {
		defer server.Close()
		decoder := json.NewDecoder(server)
		encoder := json.NewEncoder(server)
		records := map[string]json.RawMessage{}
		seed, _ := json.Marshal(uploadRecord{
			URL:       "https://example.invalid/seeded",
			MediaKey:  []byte("01234567890123456789012345678901"),
			ExpiresAt: time.Now().Add(time.Hour),
		})
		records["seeded"] = seed

		for {
			var request bridgeTestRequest
			if err := decoder.Decode(&request); err != nil {
				if err.Error() == "EOF" {
					serverResult <- records
					serverError <- nil
					return
				}
				serverError <- err
				return
			}
			if request.Namespace != sqliteNamespace {
				serverError <- errUnexpectedNamespace
				return
			}

			response := bridgeTestResponse{ID: request.ID, OK: true}
			switch request.Operation {
			case "load":
				response.Entries = records
			case "save":
				records[request.Key] = request.Record
			case "delete":
				delete(records, request.Key)
			default:
				response.OK = false
				response.Error = "unsupported operation"
			}
			if err := encoder.Encode(response); err != nil {
				serverError <- err
				return
			}
		}
	}()

	cache, err := OpenNodeSQLite(client, client)
	if err != nil {
		t.Fatal(err)
	}
	if seeded, ok := cache.entries["seeded"]; !ok || len(seeded.MediaKey) != 32 {
		t.Fatal("Node SQLite load did not populate the in-memory cache")
	}

	record := uploadRecord{
		URL:       "https://example.invalid/new",
		MediaKey:  []byte("abcdefghijklmnopqrstuvwxyz123456"),
		ExpiresAt: time.Now().Add(time.Hour),
	}
	if err := cache.store.saveEntry("new-entry", record); err != nil {
		t.Fatal(err)
	}
	if err := cache.store.deleteEntry("seeded"); err != nil {
		t.Fatal(err)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}
	_ = client.Close()

	records := <-serverResult
	if err := <-serverError; err != nil {
		t.Fatal(err)
	}
	if _, ok := records["new-entry"]; !ok {
		t.Fatal("save operation was not sent to the Node bridge")
	}
	if _, ok := records["seeded"]; ok {
		t.Fatal("delete operation was not sent to the Node bridge")
	}
}

var errUnexpectedNamespace = &testError{"unexpected namespace"}

type testError struct{ message string }

func (e *testError) Error() string { return e.message }

// TestNodeSQLiteBridgeHelper is invoked by the Node integration test as a child
// process. Its stdout is reserved for bridge messages, so success exits without
// the Go test runner printing a trailing PASS line into the protocol stream.
func TestNodeSQLiteBridgeHelper(t *testing.T) {
	if os.Getenv("CHIRU_NODE_SQLITE_HELPER") != "1" {
		t.Skip("helper test is only used by the Node SQLite bridge integration test")
	}

	cache, err := OpenNodeSQLiteFromStdio()
	if err != nil {
		t.Fatal(err)
	}
	seeded, ok := cache.entries["seeded-node-record"]
	if !ok || len(seeded.MediaKey) != 32 {
		t.Fatal("Go did not load the Node-created media cache row")
	}

	record := uploadRecord{
		URL:              "https://mmg.whatsapp.net/bridge-check.enc",
		DirectPath:       "/v/t62/bridge-check.enc",
		MediaKey:         []byte("01234567890123456789012345678901"),
		FileEncSHA256:    make([]byte, 32),
		FileSHA256:       make([]byte, 32),
		FileLength:       123,
		StreamingSidecar: []byte("bridge-sidecar"),
		UploadedAt:       time.Now(),
		ExpiresAt:        time.Now().Add(time.Hour),
	}
	if err := cache.store.saveEntry("temporary-node-record", record); err != nil {
		t.Fatal(err)
	}
	if err := cache.store.deleteEntry("temporary-node-record"); err != nil {
		t.Fatal(err)
	}
	if err := cache.store.saveEntry("go-written-record", record); err != nil {
		t.Fatal(err)
	}
	if err := cache.Close(); err != nil {
		t.Fatal(err)
	}

	os.Exit(0)
}
