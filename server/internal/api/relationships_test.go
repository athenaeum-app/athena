package api_test

import (
	"net/http"
	"testing"
)

func TestRelationshipAccess(t *testing.T) {
	env := newTestEnv(t)
	const path = "/api/v1/relationships?kind=agenda&id=all"
	if status, _ := env.do(t, "GET", path, nil); status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status: %d", status)
	}
	env.registerOwner(t)
	status, result := env.do(t, "GET", path, nil)
	if status != http.StatusOK || result["incoming"] == nil || result["outgoing"] == nil {
		t.Fatalf("empty agenda connections: %d %v", status, result)
	}
	if status, _ := env.do(t, "GET", "/api/v1/relationships?kind=moment&id=missing", nil); status != http.StatusNotFound {
		t.Fatalf("missing target status: %d", status)
	}
}
