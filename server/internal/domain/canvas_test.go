package domain

import (
	"errors"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/models"
)

func TestConvertCanvasNodeKeepsConnectionsAndChecksSource(t *testing.T) {
	setupDB(t)
	canvas, err := CreateCanvas("Planning", nil)
	if err != nil {
		t.Fatal(err)
	}
	archive, err := CreateArchive("Ideas")
	if err != nil {
		t.Fatal(err)
	}
	list, err := CreateTodoList("general", "Actions", nil)
	if err != nil {
		t.Fatal(err)
	}
	text, err := CreateCanvasNode(canvas.ID, "text", 0, 0, 300, 200, "**Pitch**", nil)
	if err != nil {
		t.Fatal(err)
	}
	sticky, err := CreateCanvasNode(canvas.ID, "sticky", 400, 0, 180, 160, "Call editor", nil)
	if err != nil {
		t.Fatal(err)
	}
	edge, err := CreateCanvasEdge(canvas.ID, text.ID, sticky.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ConvertCanvasNode(text.ID, text.Kind, "Outdated", archive.ID, "", "Draft"); !errors.Is(err, ErrCanvasSourceChanged) {
		t.Fatalf("stale content: %v", err)
	}
	converted, err := ConvertCanvasNode(text.ID, text.Kind, text.Content, archive.ID, "", "Draft")
	if err != nil {
		t.Fatal(err)
	}
	if converted.Node.Kind != "moment-ref" || converted.Node.Content != converted.Moment.ID || converted.Moment.Content != text.Content {
		t.Fatalf("unexpected Moment conversion: %+v", converted)
	}
	if _, err := ConvertCanvasNode(text.ID, text.Kind, text.Content, archive.ID, "", "Draft"); !errors.Is(err, ErrCanvasSourceChanged) {
		t.Fatalf("retry: %v", err)
	}
	converted, err = ConvertCanvasNode(sticky.ID, sticky.Kind, sticky.Content, list.ID, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if converted.Node.Kind != "task-ref" || converted.Node.Content != converted.Task.ID || converted.Task.Text != sticky.Content {
		t.Fatalf("unexpected Task conversion: %+v", converted)
	}
	after, err := GetCanvas(canvas.ID)
	if err != nil || len(after.Edges) != 1 || after.Edges[0].ID != edge.ID {
		t.Fatalf("connection after conversion: %+v %v", after, err)
	}
}

// A node kind the client can create has to survive the round trip. Kinds not on
// the allow-list are rewritten to text, so a kind added to the client and
// forgotten here does not fail loudly: it silently becomes a text node holding
// an id, which is why this test enumerates the whole set rather than the two
// that were added last.
func TestCreateCanvasNode_PersistsEveryKnownKind(t *testing.T) {
	setupDB(t)
	canvas, err := CreateCanvas("Board", nil)
	if err != nil {
		t.Fatalf("create canvas: %v", err)
	}

	kinds := []string{
		models.CanvasNodeMomentRef,
		models.CanvasNodeText,
		models.CanvasNodeImage,
		models.CanvasNodeSticky,
		models.CanvasNodeShape,
		models.CanvasNodeLink,
		models.CanvasNodeTodoRef,
		models.CanvasNodeProjectRef,
		models.CanvasNodeCanvasRef,
		models.CanvasNodeDocRef,
		models.CanvasNodeTaskRef,
		models.CanvasNodeCardRef,
		models.CanvasNodeAgendaRef,
	}
	for _, kind := range kinds {
		node, err := CreateCanvasNode(canvas.ID, kind, 0, 0, 100, 100, "", nil)
		if err != nil {
			t.Fatalf("create %s node: %v", kind, err)
		}
		if node.Kind != kind {
			t.Errorf("kind %q was stored as %q", kind, node.Kind)
		}
	}
}

func TestCreateCanvasNode_UnknownKindFallsBackToText(t *testing.T) {
	setupDB(t)
	canvas, err := CreateCanvas("Board", nil)
	if err != nil {
		t.Fatalf("create canvas: %v", err)
	}
	node, err := CreateCanvasNode(canvas.ID, "wormhole", 0, 0, 100, 100, "", nil)
	if err != nil {
		t.Fatalf("create node: %v", err)
	}
	if node.Kind != models.CanvasNodeText {
		t.Errorf("unknown kind stored as %q, want %q", node.Kind, models.CanvasNodeText)
	}
}
