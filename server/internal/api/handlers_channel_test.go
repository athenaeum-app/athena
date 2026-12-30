package api_test

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestReleaseChannel(t *testing.T) {
	const path = "/api/v1/settings/channel"
	env := newTestEnv(t)
	env.registerOwner(t)
	member := env.invite(t, "reader")
	t.Setenv("ATHENA_CHANNEL_DIR", "")
	change := map[string]any{"action": "experimental"}
	if status, _ := env.do(t, "POST", path, change); status != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured channel manager accepted request: %d", status)
	}
	dir := t.TempDir()
	t.Setenv("ATHENA_CHANNEL_DIR", dir)
	statusPath := filepath.Join(dir, "status.json")
	for _, statusJSON := range []string{`{"channel":"stable"}`, `{"channel":"stable","experimentalAvailable":false}`} {
		if err := os.WriteFile(statusPath, []byte(statusJSON), 0600); err != nil {
			t.Fatal(err)
		}
		if status, _ := env.do(t, "POST", path, change); status != http.StatusConflict {
			t.Fatalf("unavailable preview accepted: %d", status)
		}
	}
	if err := os.WriteFile(statusPath, []byte(`{"channel":"stable","experimentalAvailable":true,"version":"v2","recoveryAt":"2026-12-08T14:30:01Z"}`), 0600); err != nil {
		t.Fatal(err)
	}
	if status, info := member.do(t, "GET", path, nil); status != http.StatusOK || info["channel"] != "stable" || len(info) != 1 {
		t.Fatalf("member should see only the current channel: %d %v", status, info)
	}
	if status, _ := member.do(t, "POST", path, change); status != http.StatusForbidden {
		t.Fatalf("member channel change: %d", status)
	}
	for action, expected := range map[string]int{
		"unknown":  http.StatusBadRequest,
		"recover":  http.StatusConflict,
		"rollback": http.StatusConflict,
		"stable":   http.StatusConflict,
	} {
		status, _ := env.do(t, "POST", path, map[string]any{"action": action, "recoveryAt": "2020-12-08T14:30:01Z"})
		if status != expected {
			t.Fatalf("%s: got %d, want %d", action, status, expected)
		}
	}
	if status, result := env.do(t, "POST", path, change); status != http.StatusAccepted {
		t.Fatalf("request experimental: %d %v", status, result)
	}
	if status, info := env.do(t, "GET", path, nil); status != http.StatusOK || info["busy"] != true || info["channel"] != "stable" {
		t.Fatalf("a request must not change the reported running channel: %d %v", status, info)
	}
	restore := map[string]any{"action": "recover", "recoveryAt": "2026-12-08T14:30:01Z"}
	if status, _ := env.do(t, "POST", path, restore); status != http.StatusConflict {
		t.Fatalf("second request with pending change: %d", status)
	}
	requestPath := filepath.Join(dir, "request.json")
	if body, err := os.ReadFile(requestPath); err != nil || string(body) != "{\"action\":\"experimental\"}\n" {
		t.Fatalf("unexpected command %q: %v", body, err)
	}
	if err := os.Remove(requestPath); err != nil {
		t.Fatal(err)
	}
	if status, _ := env.do(t, "POST", path, restore); status != http.StatusAccepted {
		t.Fatalf("recover approved point: %d", status)
	}
	if err := os.Remove(requestPath); err != nil {
		t.Fatal(err)
	}
	stale := time.Now().Add(-3 * time.Minute)
	if err := os.Chtimes(statusPath, stale, stale); err != nil {
		t.Fatal(err)
	}
	if status, _ := env.do(t, "POST", path, change); status != http.StatusServiceUnavailable {
		t.Fatalf("stale manager: %d", status)
	}
}
