package api_test

import (
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/domain"
)

func TestFeedTagFilterBeforePagination(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	archive, _ := domain.CreateArchive("Reading")
	first, _ := domain.CreateTag("Travel", "#123456")
	second, _ := domain.CreateTag("History", "#234567")
	both := []string{first.ID, second.ID}
	// Consecutive inserts can share a clock tick, in which case random
	// UUIDs determine their order. Make the relevance and date orders differ.
	create := func(day int, body string, tags []string) string {
		t.Helper()
		moment, err := domain.CreateMoment(archive.ID, "", "Voyage", body, tags)
		if err != nil {
			t.Fatal(err)
		}
		stamp := time.Date(2025, 1, day, 0, 0, 0, 0, time.UTC)
		if _, err := db.DB.Exec("UPDATE moments SET timestamp = ? WHERE id = ?", stamp, moment.ID); err != nil {
			t.Fatal(err)
		}
		return moment.ID
	}
	oldest := create(1, "Voyage voyage voyage", both)
	newer := create(2, "A long account of the sea", both)
	create(3, "", both[:1])

	for _, search := range []string{"", "voyage"} {
		query := url.Values{"tags": {first.ID + "," + second.ID + "," + first.ID}, "q": {search}, "limit": {"1"}, "order": {"recent"}}
		for _, expected := range []string{newer, oldest} {
			status, page := env.doList(t, "GET", "/api/v1/moments?"+query.Encode())
			if status != http.StatusOK || len(page) != 1 || page[0]["id"] != expected {
				t.Fatalf("search %q, expected %s, got %d %v", search, expected, status, page)
			}
			query.Set("cursor_ts", page[0]["timestamp"].(string))
			query.Set("cursor_id", expected)
		}
	}
}
