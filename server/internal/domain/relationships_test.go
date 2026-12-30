package domain

import (
	"testing"

	"github.com/athenaeum-app/athena/server/internal/db"
)

func TestRelationshipsIncludeOnlyVisibleLiveReferences(t *testing.T) {
	setupDB(t)
	_, err := db.DB.Exec(`
		INSERT INTO archives (id, name) VALUES ('archive', 'Inbox');
		INSERT INTO moments (id, archive_id, title, content) VALUES
			('legacy_1', 'archive', 'Origin', '::todo:todo_1:: ::project:project_1:: ::agenda:: ::agenda:tasks:: [[legacy_1]] [[missing]]'),
			('legacy_2', 'archive', 'Second', '[[legacy_1]] [[legacy_1]]'),
			('deleted', 'archive', 'Deleted', '[[legacy_1]]');
		UPDATE moments SET deleted_at=CURRENT_TIMESTAMP WHERE id='deleted';
		INSERT INTO chat_messages (id,content) VALUES ('chat_1','[[legacy_1]]');
		INSERT INTO projects (id,title,overview) VALUES ('project_1','Garden','[[legacy_1]]');
		INSERT INTO project_milestones (id,project_id) VALUES ('milestone_1','project_1');
		INSERT INTO project_cards (id,project_id,milestone_id,body) VALUES ('card_1','project_1','milestone_1','[[legacy_1]]');
		INSERT INTO project_documents (id,project_id,kind,body) VALUES ('doc_01','project_1','document','[[legacy_1]]');
		INSERT INTO todo_lists (id,title) VALUES ('todo_1','Work');
		INSERT INTO todo_items (id,list_id,text,moment_id) VALUES ('task_1','todo_1','Write','legacy_1');
		INSERT INTO canvases (id,title) VALUES ('canvas_1','Research');
		INSERT INTO canvas_nodes (id,canvas_id,kind,content) VALUES
			('node_1','canvas_1','moment-ref','legacy_1'),
			('node_2','canvas_1','text','[[legacy_1]] ::task:task_1:: ::doc:doc_01:: ::card:card_1::'),
			('node_3','canvas_1','sticky','[[legacy_1]]'),
			('node_4','canvas_1','text','[[deleted]]');`)
	if err != nil {
		t.Fatal(err)
	}
	load := func(kind, id string, moments, chat bool) *Relationships {
		t.Helper()
		result, err := RelationshipsFor(t.Context(), kind, id, moments, chat)
		if err != nil || result == nil {
			t.Fatalf("relationships for %s: %v", id, err)
		}
		return result
	}
	result := load("moment", "legacy_1", true, true)
	if len(result.Incoming) != 8 || result.Incoming[0].NodeID != "node_1" || result.Incoming[1].NodeID != "node_2" {
		t.Fatalf("unexpected incoming: %+v", result.Incoming)
	}
	if len(result.Outgoing) != 4 || result.Outgoing[0].ID != "all" || result.Outgoing[1].ID != "tasks" {
		t.Fatalf("unexpected outgoing: %+v", result.Outgoing)
	}
	if restricted := load("moment", "legacy_1", true, false); len(restricted.Incoming) != 7 {
		t.Fatalf("chat permission: %+v", restricted)
	}
	if restricted := load("canvas", "canvas_1", false, false); len(restricted.Outgoing) != 3 {
		t.Fatalf("moment permission: %+v", restricted)
	}
	canvas := load("canvas", "canvas_1", true, true)
	if len(canvas.Outgoing) != 4 || canvas.Outgoing[1].ProjectID != "project_1" || canvas.Outgoing[3].ListID != "todo_1" {
		t.Fatalf("missing navigation data: %+v", canvas)
	}
	project := load("project", "project_1", true, true)
	if len(project.Outgoing) != 3 || project.Outgoing[0].Kind != "card" || project.Outgoing[1].Kind != "doc" {
		t.Fatalf("project members: %+v", project)
	}
	list := load("todo", "todo_1", true, true)
	if len(list.Outgoing) != 1 || list.Outgoing[0].Kind != "task" {
		t.Fatalf("list members: %+v", list)
	}
	if result, err := RelationshipsFor(t.Context(), "moment", "deleted", true, true); err != nil || result != nil {
		t.Fatalf("deleted moment: %v %v", result, err)
	}
}

func TestRelationshipCodeSamples(t *testing.T) {
	body := "`[[inline]]` and [[visible]]\n~~~ts\n[[hidden]]\n~~~\n```\n::todo:sample::"
	refs := bodyReferences(body)
	if len(refs) != 1 || !refs[referenceKey{"moment", "visible"}] {
		t.Fatalf("unexpected references: %+v", refs)
	}
}
