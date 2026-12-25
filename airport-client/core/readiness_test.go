package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestReadyMarkerIsSessionBoundAndDoesNotOverwriteFiles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ready")
	t.Setenv("CLASHNOVA_READY_FILE", path)
	t.Setenv("CLASHNOVA_READY_TOKEN", "test-session")
	if err := writeReady(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "test-session" {
		t.Fatalf("%q: %v", data, err)
	}
	if err := writeReady(); err == nil {
		t.Fatal("must not overwrite an existing marker")
	}
	t.Setenv("CLASHNOVA_READY_FILE", "")
	if err := writeReady(); err != nil {
		t.Fatal(err)
	}
}
