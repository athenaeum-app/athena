package api_test

import (
	"net/http"
	"testing"
)

func TestCollectCanvas(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	const path = "/api/v1/canvases/collect"
	node := func(kind, content string) map[string]any {
		return map[string]any{"kind": kind, "content": content, "w": 200, "h": 150}
	}
	request := map[string]any{
		"title": "Research",
		"nodes": []any{node("agenda-ref", "tasks"), node("text", "Notes")},
		"edges": []any{map[string]int{"from": 0, "to": 1}, map[string]int{"from": 1, "to": 0}},
	}
	status, canvas := env.do(t, "POST", path, request)
	if status != http.StatusCreated || len(canvas["nodes"].([]any)) != 2 || len(canvas["edges"].([]any)) != 1 {
		t.Fatalf("create: %d %+v", status, canvas)
	}
	id := canvas["id"].(string)
	request["canvas_id"] = id
	for _, invalid := range []any{
		node("canvas-ref", id),
		node("unknown", "unexpected"),
	} {
		request["nodes"] = []any{node("text", "must roll back"), invalid}
		if status, _ := env.do(t, "POST", path, request); status != http.StatusBadRequest {
			t.Fatalf("invalid node status: %d", status)
		}
	}
	request["nodes"] = []any{node("agenda-ref", "projects")}
	if status, _ := env.do(t, "POST", path, request); status != http.StatusBadRequest {
		t.Fatalf("edge to nonexistent node: %d", status)
	}
	delete(request, "edges")
	request["title"] = "Ignored on append"
	status, updated := env.do(t, "POST", path, request)
	if status != http.StatusOK || updated["title"] != "Research" || len(updated["nodes"].([]any)) != 3 || len(updated["edges"].([]any)) != 1 {
		t.Fatalf("append after rollbacks: %d %+v", status, updated)
	}
}
