package api_test

import (
	"net/http"
	"net/url"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/domain"
)

func TestFeedTagFilterBeforePagination(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	archive, _ := domain.CreateArchive("Reading")
	first, _ := domain.CreateTag("Travel", "#123456")
	second, _ := domain.CreateTag("History", "#234567")
	both := []string{first.ID, second.ID}
	oldest, _ := domain.CreateMoment(archive.ID, "", "Voyage", "Voyage voyage voyage", both)
	newer, _ := domain.CreateMoment(archive.ID, "", "Voyage", "A long account of the sea", both)
	_, _ = domain.CreateMoment(archive.ID, "", "Voyage", "", both[:1])

	for _, search := range []string{"", "voyage"} {
		query := url.Values{"tags": {first.ID + "," + second.ID + "," + first.ID}, "q": {search}, "limit": {"1"}, "order": {"recent"}}
		for _, expected := range []string{newer.ID, oldest.ID} {
			status, page := env.doList(t, "GET", "/api/v1/moments?"+query.Encode())
			if status != http.StatusOK || len(page) != 1 || page[0]["id"] != expected {
				t.Fatalf("search %q, expected %s, got %d %v", search, expected, status, page)
			}
			query.Set("cursor_ts", page[0]["timestamp"].(string))
			query.Set("cursor_id", expected)
		}
	}
}
