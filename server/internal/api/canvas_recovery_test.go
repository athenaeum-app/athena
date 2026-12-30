package api_test

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/athenaeum-app/athena/server/internal/db"
	"github.com/athenaeum-app/athena/server/internal/domain"
	"github.com/athenaeum-app/athena/server/internal/permissions"
	"github.com/athenaeum-app/athena/server/internal/sync"
)

const recoveryPath = "/api/v1/canvases/recovery"
const recoverPath = "/api/v1/canvases/recover"

func TestCanvasRecovery(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	directory := t.TempDir()
	domain.Config.DBPath = filepath.Join(directory, "test.db")
	canvas, err := domain.CreateCanvas("Original", nil)
	if err != nil {
		t.Fatal(err)
	}
	style := `{"color":"#112233"}`
	first, err := domain.CreateCanvasNode(canvas.ID, "text", -17, 12, 300, 110, "Saved", &style)
	if err != nil {
		t.Fatal(err)
	}
	second, err := domain.CreateCanvasNode(canvas.ID, "agenda-ref", 200, 12, 260, 110, "all", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := domain.CreateCanvasEdge(canvas.ID, first.ID, second.ID); err != nil {
		t.Fatal(err)
	}
	path := "/api/v1/canvases/" + canvas.ID
	_, original := env.do(t, "GET", path, nil)
	other, err := domain.CreateCanvas("Other", nil)
	if err != nil {
		t.Fatal(err)
	}
	backup, err := sync.CreateBackupNow(domain.Config.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	digest := func() [32]byte {
		data, err := os.ReadFile(filepath.Join(sync.BackupDir(domain.Config.DBPath), backup.Name))
		if err != nil {
			t.Fatal(err)
		}
		return sha256.Sum256(data)
	}
	before := digest()
	newTitle := "Later work"
	if _, err := domain.UpdateCanvas(other.ID, &newTitle); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"audit", "backup"} {
		if status, _ := env.do(t, "DELETE", path, nil); status != http.StatusOK {
			t.Fatalf("delete: %d", status)
		}
		request := map[string]any{"id": canvas.ID}
		query := ""
		if source == "backup" {
			// A backup must work even after audit retention has elapsed.
			if _, err := db.DB.Exec("DELETE FROM audit_log WHERE action='canvas.delete'"); err != nil {
				t.Fatal(err)
			}
			request["backup"] = backup.Name
			query = "?backup=" + backup.Name
		}
		status, snapshots := env.doList(t, "GET", recoveryPath+query)
		if status != http.StatusOK || len(snapshots) != 1 || snapshots[0]["id"] != canvas.ID ||
			snapshots[0]["node_count"] != float64(2) || snapshots[0]["edge_count"] != float64(1) {
			t.Fatalf("list %s: %d %v", source, status, snapshots)
		}
		preview := recoveryPath + "/" + canvas.ID + query
		if source == "audit" {
			request["audit_id"] = snapshots[0]["audit_id"]
			preview += fmt.Sprintf("?audit_id=%v", request["audit_id"])
		}
		if status, data := env.do(t, "GET", preview, nil); status != http.StatusOK || !reflect.DeepEqual(original, data) {
			t.Fatalf("preview %s: %d %v", source, status, data)
		}
		if live, err := domain.GetCanvas(canvas.ID); err != nil || live != nil {
			t.Fatalf("preview restored canvas: %v %v", live, err)
		}
		if status, data := env.do(t, "POST", recoverPath, request); status != http.StatusCreated || !reflect.DeepEqual(original, data) {
			t.Fatalf("recover %s: %d %v", source, status, data)
		}
		if status, data := env.do(t, "GET", path, nil); status != http.StatusOK || !reflect.DeepEqual(original, data) {
			t.Fatalf("reloaded %s: %d %v", source, status, data)
		}
		if status, snapshots := env.doList(t, "GET", recoveryPath+query); status != http.StatusOK || len(snapshots) != 0 {
			t.Fatalf("active Canvas still offered: %d %v", status, snapshots)
		}
		if status, _ := env.do(t, "POST", recoverPath, request); status != http.StatusConflict {
			t.Fatalf("duplicate recovery: %d", status)
		}
	}
	if live, err := domain.GetCanvas(other.ID); err != nil || live == nil || live.Title != newTitle {
		t.Fatalf("other canvas changed: %v %v", live, err)
	}
	if digest() != before {
		t.Fatal("backup changed")
	}
	if _, err := os.Stat(filepath.Join(directory, "RESTORE_PENDING")); !os.IsNotExist(err) {
		t.Fatalf("whole library restore staged: %v", err)
	}
}

func TestCanvasRecoveryPermissions(t *testing.T) {
	env := newTestEnv(t)
	if status, _ := env.do(t, "GET", recoveryPath, nil); status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated: %d", status)
	}
	env.registerOwner(t)
	member := env.invite(t, "member")
	_, users := env.doList(t, "GET", "/api/v1/users/all")
	var memberID string
	for _, user := range users {
		if user["username"] == "member" {
			memberID = user["id"].(string)
		}
	}
	for _, permission := range []permissions.Flag{permissions.ManageCanvas, permissions.ManageBackups} {
		status, role := env.do(t, "POST", "/api/v1/roles", map[string]any{
			"name": fmt.Sprintf("Role%d", permission), "color": "#abcdef", "position": 5, "permissions": permission,
		})
		if status != http.StatusCreated {
			t.Fatalf("role: %d %v", status, role)
		}
		if status, _ := env.do(t, "PATCH", "/api/v1/users/"+memberID+"/roles", map[string]any{"role_ids": []any{role["id"]}}); status != http.StatusOK {
			t.Fatalf("assign role: %d", status)
		}
		for _, path := range []string{recoveryPath, recoveryPath + "/test?audit_id=1"} {
			if status, _ := member.do(t, "GET", path, nil); status != http.StatusForbidden {
				t.Fatalf("read with permission %d: %d", permission, status)
			}
		}
		if status, _ := member.do(t, "POST", recoverPath, map[string]any{"audit_id": 1, "id": "test"}); status != http.StatusForbidden {
			t.Fatalf("write with permission %d: %d", permission, status)
		}
	}
}

func TestCanvasRecoveryRejectsUnsafeSources(t *testing.T) {
	env := newTestEnv(t)
	env.registerOwner(t)
	if status, _ := env.do(t, "GET", recoveryPath+"?backup=../test.db", nil); status != http.StatusNotFound {
		t.Fatalf("non-backup: %d", status)
	}
	for _, request := range []map[string]any{
		{"id": "test", "audit_id": 1, "backup": "example.db"},
		{"id": "test", "nodes": []any{}, "edges": []any{}},
	} {
		if status, _ := env.do(t, "POST", recoverPath, request); status != http.StatusBadRequest {
			t.Fatalf("invalid source: %d", status)
		}
	}
}
