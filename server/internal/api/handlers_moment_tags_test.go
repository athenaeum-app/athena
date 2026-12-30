package api_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/domain"
)

func TestBulkTagEditsAndUndo(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	archive, _ := domain.CreateArchive("Shared")
	original, _ := domain.CreateTag("Original", "#222")
	newTag, _ := domain.CreateTag("Fresh", "#333")
	first, _ := domain.CreateMoment(archive.ID, "", "One", "", []string{original.ID})
	second, _ := domain.CreateMoment(archive.ID, "", "Two", "", nil)
	const path = "/api/v1/moment-tags"
	request := map[string]any{
		"moment_ids": []string{first.ID, second.ID},
		"tag_ids":    []string{original.ID, newTag.ID},
	}
	guest := env.invite(t, "guest")
	if status, _ := guest.do(t, "POST", path, request); status != http.StatusForbidden {
		t.Fatalf("guest edited other authors' Moments: %d", status)
	}
	if status, _ := env.do(t, "POST", path, map[string]any{
		"moment_ids": []string{first.ID, "missing"}, "tag_ids": []string{newTag.ID},
	}); status != http.StatusNotFound {
		t.Fatalf("missing target: %d", status)
	}
	status, body := env.do(t, "POST", path, request)
	if status != http.StatusOK || len(body["changes"].([]any)) != 3 {
		t.Fatalf("add: %d %v", status, body)
	}
	_, repeated := env.do(t, "POST", path, request)
	if len(repeated["changes"].([]any)) != 0 {
		t.Fatalf("repeating an add: %v", repeated)
	}
	undo := map[string]any{"undo": body["changes"]}
	if status, _ := guest.do(t, "POST", path, undo); status != http.StatusForbidden {
		t.Fatalf("guest undid another user's tag changes: %d", status)
	}
	if status, body := env.do(t, "POST", path, undo); status != http.StatusOK {
		t.Fatalf("undo: %d %v", status, body)
	}
	restored, _ := domain.GetMoment(first.ID)
	empty, _ := domain.GetMoment(second.ID)
	if !slices.Equal(restored.TagIDs, first.TagIDs) || len(empty.TagIDs) != 0 || !restored.UpdatedAt.After(first.UpdatedAt) {
		t.Fatalf("incorrect undo: %+v %+v", restored, empty)
	}
	request["remove"] = true
	status, body = env.do(t, "POST", path, request)
	if status != http.StatusOK || len(body["changes"].([]any)) != 1 {
		t.Fatalf("remove: %d %v", status, body)
	}
}
