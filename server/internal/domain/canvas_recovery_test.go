package domain

import (
	"errors"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/models"
)

func TestRecoverCanvasIsAtomic(t *testing.T) {
	setupDB(t)
	live, err := CreateCanvas("Keep", nil)
	if err != nil {
		t.Fatal(err)
	}
	node, err := CreateCanvasNode(live.ID, "text", 0, 0, 200, 100, "Keep me", nil)
	if err != nil {
		t.Fatal(err)
	}
	missingAuthor := "deleted-user"
	snapshot := &models.Canvas{
		ID: "missing", AuthorID: &missingAuthor,
		Nodes: []models.CanvasNode{
			{ID: "first", CanvasID: "missing", Kind: "text"},
			{ID: node.ID, CanvasID: "missing", Kind: "text"},
		},
		Edges: []models.CanvasEdge{{ID: "edge", CanvasID: "missing", FromNode: "first", ToNode: node.ID}},
	}
	if err := RecoverCanvas(t.Context(), snapshot); !errors.Is(err, ErrCanvasConflict) {
		t.Fatalf("collision: %v", err)
	}
	if restored, err := GetCanvas("missing"); err != nil || restored != nil {
		t.Fatalf("partial restore: %+v %v", restored, err)
	}
	if kept, err := GetCanvas(live.ID); err != nil || kept == nil || len(kept.Nodes) != 1 || kept.Nodes[0].Content != "Keep me" {
		t.Fatalf("existing work changed: %+v %v", kept, err)
	}
	snapshot.Nodes[1].ID = "second"
	if err := RecoverCanvas(t.Context(), snapshot); !errors.Is(err, ErrCanvasSnapshot) {
		t.Fatalf("edge to another Canvas: %v", err)
	}
	snapshot.AuthorID = &missingAuthor
	snapshot.Edges[0].ToNode = "second"
	if err := RecoverCanvas(t.Context(), snapshot); err != nil || snapshot.AuthorID != nil {
		t.Fatalf("recover with removed author: %v %v", err, snapshot.AuthorID)
	}
}
